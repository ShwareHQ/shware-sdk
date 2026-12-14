/**
 * Google Ads conversion sender over the Data Manager API (`events:ingest`) — Google's
 * counterpart to Meta's Conversions API, and the mandated successor to the Google Ads API's
 * `UploadClickConversions`, which stopped accepting new adopters on 2026-06-15. Same shape as
 * the other senders here: a pure per-event builder, a `sendEvents` that rejects on failure,
 * credentials in headers and never in a URL or an error.
 *
 * Google's recommended deployment is *hybrid* ("boost your tag with additional data sources"):
 * this upload attaches to the SAME conversion action the gtag tag reports to, matched by
 * `transactionId` — a matched pair collapses into one conversion with the server data winning,
 * an unmatched upload is a recovered conversion. Both channels here are fed from the same
 * `track()` call, so the ids agree by construction. `transactionId` is therefore required in
 * that mode; this sender always sends one (the event id when there is no natural order id).
 *
 * The TrackEvent adapter accepts a short-lived access token. The companion batch client
 * (createGoogleDataManager) manages OAuth for scheduled uploads across different users.
 *
 * https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest
 * https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/upgrade/field-mappings
 * https://support.google.com/google-ads/answer/16542291 (hybrid: "boost your tag with
 * additional data sources" — the transaction-id matching contract this sender relies on)
 */
import { createHash } from 'node:crypto';
import { fetch } from '@shware/utils';
import { IGNORED_EVENTS } from '../third-parties/ignored-events';
import type { TrackEvent, TrackName, TrackTags, UserProvidedData } from '../track/types';
import { resolveActionSource } from './action-source';
import { googleClickIds } from './click-ids';
import { ConversionsApiError } from './conversions-api-error';
import { type ConversionDestination, conversionDestination } from './setup-conversions';

const ENDPOINT = 'https://datamanager.googleapis.com/v1/events:ingest';

/**
 * Event name → conversion action id, mirroring `LinkedinConversionConfig`: only configured
 * events upload, everything else is skipped silently. In the hybrid setup this is the id of
 * the SAME conversion action the gtag tag reports to. Keys are the names `track` accepts, so with
 * strict event names a typo or undeclared event is a compile error.
 */
export type GoogleAdsConversionConfig = { readonly [K in TrackName]?: number | string };

export interface GoogleAdsAuth {
  /** OAuth2 access token with the `datamanager` scope. Short-lived; the caller refreshes it. */
  accessToken: string;
  /** The Google Ads account the conversion actions live in. Dashes are tolerated: '123-456-7890'. */
  operatingAccountId: string;
  /** The manager account the OAuth user accesses through, when access is delegated. */
  loginAccountId?: string;
}

/**
 * EEA/UK/CH consent, applied request-wide. Google drops EEA conversions without granted
 * `adUserData` from bidding, so a host with consent signals should pass them.
 */
export interface GoogleAdsConsent {
  adUserData?: 'CONSENT_GRANTED' | 'CONSENT_DENIED' | 'CONSENT_STATUS_UNSPECIFIED';
  adPersonalization?: 'CONSENT_GRANTED' | 'CONSENT_DENIED' | 'CONSENT_STATUS_UNSPECIFIED';
}

/**
 * The kind of conversion action the events go to, which decides `eventSource`:
 * - `webpage` (default): the action the gtag tag reports to, as in the hybrid deployment this
 *   module is built for. Its `eventSource` is optional and, when set, "must be WEB" — any other
 *   value fails the request, and the request with it. Web events say `WEB`, others say nothing.
 * - `offline`: an action created for uploads (`UPLOAD_CLICKS`), where `eventSource` is required
 *   and any value goes: `WEB`, `APP` or `OTHER` from the event's platform.
 * https://developers.google.com/data-manager/api/devguides/events/google-ads/online/send-events
 */
export type GoogleAdsActionType = 'webpage' | 'offline';

export interface GoogleAdsConversionsOptions {
  /** Validates the payload server-side without recording conversions. */
  validateOnly?: boolean;
  consent?: GoogleAdsConsent;
  /** The kind of conversion action `config` points at; `webpage` by default. */
  actionType?: GoogleAdsActionType;
}

/**
 * Google's email normalization is Meta's minus one wrinkle: for @gmail.com/@googlemail.com the
 * username's dots and everything from '+' on are removed; for every other domain they are kept.
 * All whitespace goes — "leading, trailing and intermediate".
 * https://developers.google.com/data-manager/api/devguides/concepts/formatting
 */
export function normalizeEmail(input: string): string {
  const email = input.replace(/\s+/g, '').toLowerCase();
  const at = email.lastIndexOf('@');
  if (at === -1) return email;
  let username = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    username = username.replace(/\./g, '').split('+', 1)[0] ?? '';
  }
  return `${username}@${domain}`;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function normalizeCurrency(input: unknown): string {
  if (typeof input !== 'string') return 'USD';
  const currency = input.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? currency : 'USD';
}

/** At most 10 userIdentifiers per event, per the API's hard limit. */
const MAX_USER_IDENTIFIERS = 10;

/** Hashes are hex strings, declared by `encoding: 'HEX'` on the request. */
function getUserIdentifiers(data: UserProvidedData): Record<string, string>[] {
  const identifiers: Record<string, string>[] = [];
  const emails = Array.isArray(data.email) ? data.email : data.email ? [data.email] : [];
  for (const email of emails) {
    const normalized = normalizeEmail(email);
    if (normalized) identifiers.push({ emailAddress: sha256(normalized) });
  }
  const phones = Array.isArray(data.phone_number)
    ? data.phone_number
    : data.phone_number
      ? [data.phone_number]
      : [];
  for (const phone of phones) {
    // Phones are already E.164 by the schema ('+' then digits); hash after a defensive trim.
    if (phone.trim()) identifiers.push({ phoneNumber: sha256(phone.trim()) });
  }
  return identifiers.slice(0, MAX_USER_IDENTIFIERS);
}

/** One entry of the `events` array. Field names are the REST (camelCase) spellings. */
export interface DataManagerEvent {
  destinationReferences: string[];
  transactionId: string;
  /** RFC 3339 — `created_at` as stored, unlike the legacy API's bespoke format. */
  eventTimestamp: string;
  /** Absent for a non-web event sent to a `webpage` action, which accepts `WEB` only. */
  eventSource?: 'WEB' | 'APP' | 'OTHER';
  conversionValue: number;
  currency: string;
  adIdentifiers?: { gclid?: string; gbraid?: string; wbraid?: string };
  userData?: { userIdentifiers: Record<string, string>[] };
}

/**
 * Builds one Event, or undefined when no conversion action is configured for the event's name.
 * The gclid goes with the gbraid when there are both — "we recommend setting both the GCLID and
 * GBRAID" — and otherwise one click id: gclid, else gbraid, else wbraid (nothing documents a
 * wbraid next to a gclid). https://developers.google.com/google-ads/api/docs/conversions/upload-clicks
 * Unlike
 * the legacy upload, an event with no click id at all is still worth sending when it carries
 * user identifiers — that is the enhanced-conversions match path.
 */
export function getDataManagerEvent(
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any
  event: TrackEvent<any>,
  config: GoogleAdsConversionConfig,
  data: UserProvidedData = {},
  actionType: GoogleAdsActionType = 'webpage'
): DataManagerEvent | undefined {
  const action = config[event.name as TrackName];
  if (!action) return undefined;

  const source = resolveActionSource(event.platform);
  const dmEvent: DataManagerEvent = {
    destinationReferences: [String(action)],
    // The hybrid-mode match key against the gtag tag's transaction_id: same track() call feeds
    // both channels, so they agree by construction for purchase-shaped events. The event id
    // covers conversions with no natural order id — but the gtag tracker only sends a
    // transaction_id when the properties carry one, so on a HYBRID action a non-purchase event
    // reported by both channels never matches and counts twice. Attach such events to a
    // standalone (API-only) conversion action instead.
    transactionId:
      typeof event.properties?.transaction_id === 'string'
        ? event.properties.transaction_id
        : event.id,
    eventTimestamp: new Date(event.created_at).toISOString(),
    eventSource:
      source === 'web'
        ? 'WEB'
        : actionType === 'webpage'
          ? undefined
          : source === 'app'
            ? 'APP'
            : 'OTHER',
    // Both mandatory, like the LinkedIn sender's defaults: 0 USD is Google's own convention
    // for value-less goals. The API has no partial-failure mode, so a malformed currency would
    // cost the whole batch — anything that isn't a 3-letter code falls back instead.
    conversionValue: typeof event.properties?.value === 'number' ? event.properties.value : 0,
    currency: normalizeCurrency(event.properties?.currency),
  };

  const match = googleMatchData(event.tags, data);
  if (!match.adIdentifiers && !match.userData) return undefined;
  return { ...dmEvent, ...match };
}

/** Both TrackEvent forwarding and scheduled uploads use the same matching rules. */
export function googleMatchData(tags: TrackTags, data: UserProvidedData) {
  const match: Pick<DataManagerEvent, 'adIdentifiers' | 'userData'> = {};
  const { gclid, gbraid, wbraid } = googleClickIds({
    ...tags,
    gclid: tags.gclid?.trim(),
    gbraid: tags.gbraid?.trim(),
    wbraid: tags.wbraid?.trim(),
  });
  if (gclid) match.adIdentifiers = gbraid ? { gclid, gbraid } : { gclid };
  else if (gbraid) match.adIdentifiers = { gbraid };
  else if (wbraid) match.adIdentifiers = { wbraid };

  const userIdentifiers = getUserIdentifiers(data);
  if (userIdentifiers.length) match.userData = { userIdentifiers };
  return match;
}

export interface DataManagerResponse {
  requestId?: string;
}

/** The API takes at most 2000 events per request. */
export const MAX_EVENTS_PER_REQUEST = 2000;

export function googleAdsAccount(id: string) {
  return { accountType: 'GOOGLE_ADS', accountId: id.replace(/-/g, '') };
}

export function postDataManagerEvents(
  accessToken: string,
  body: string,
  options: { retries: number; signal?: AbortSignal }
) {
  return fetch(ENDPOINT, {
    method: 'POST',
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body,
  });
}

/**
 * Uploads the configured conversions from a batch of events. An unusable event is skipped; a
 * failed request rejects (a `ConversionsApiError`, or the fetch error), as with every sender here,
 * and sends no further ones. The
 * Data Manager API has no partial-failure mode — a rejected request costs the whole batch, so
 * the builder is strict about only emitting events the API can accept. A batch beyond the
 * 2000-event request cap goes out as sequential requests; the first response is returned.
 */
export async function sendEvents(
  auth: GoogleAdsAuth,
  config: GoogleAdsConversionConfig,
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any
  events: TrackEvent<any>[],
  data: UserProvidedData = {},
  options: GoogleAdsConversionsOptions = {}
): Promise<DataManagerResponse | undefined> {
  const dmEvents = events
    .filter((event) => !IGNORED_EVENTS.includes(event.name))
    .map((event) => getDataManagerEvent(event, config, data, options.actionType))
    .filter((dmEvent): dmEvent is DataManagerEvent => dmEvent !== undefined);
  if (dmEvents.length === 0) return undefined;

  const operatingAccount = googleAdsAccount(auth.operatingAccountId);
  // One destination per conversion action present in the batch; each event points at its own
  // through destinationReferences, so mixed-action batches go out as one request.
  const loginAccount = auth.loginAccountId ? googleAdsAccount(auth.loginAccountId) : undefined;
  const actions = Array.from(new Set(dmEvents.flatMap((dmEvent) => dmEvent.destinationReferences)));
  const destinations = actions.map((action) => {
    const destination: Record<string, unknown> = {
      reference: action,
      operatingAccount,
      productDestinationId: action,
    };
    if (loginAccount) destination.loginAccount = loginAccount;
    return destination;
  });

  let firstResponse: DataManagerResponse | undefined;
  for (let offset = 0; offset < dmEvents.length; offset += MAX_EVENTS_PER_REQUEST) {
    const chunk = dmEvents.slice(offset, offset + MAX_EVENTS_PER_REQUEST);
    const body: Record<string, unknown> = {
      destinations,
      events: chunk,
      validateOnly: options.validateOnly ?? false,
    };
    if (chunk.some((dmEvent) => dmEvent.userData)) {
      body.encoding = 'HEX';
    }
    if (options.consent) {
      body.consent = options.consent;
    }

    const response = await postDataManagerEvents(auth.accessToken, JSON.stringify(body), {
      retries: 3,
    });
    // The first failed request ends the batch: sending it again sends every request again, and
    // the platform deduplicates the ones that had gone through.
    if (!response.ok) {
      throw new ConversionsApiError('google', response.status, await response.text());
    }
    firstResponse ??= (await response.json()) as DataManagerResponse;
  }
  return firstResponse;
}

/** Google Ads through the Data Manager API: the events in `conversions`, each as its action. */
export function googleAdsConversions(
  options: GoogleAdsConversionsOptions & {
    auth: GoogleAdsAuth;
    conversions: GoogleAdsConversionConfig;
  }
): ConversionDestination {
  return conversionDestination(
    (name) => options.conversions[name as TrackName] !== undefined,
    (events, data) => sendEvents(options.auth, options.conversions, events, data, options)
  );
}
