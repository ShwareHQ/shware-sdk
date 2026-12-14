import { createHash } from 'node:crypto';
import type { TrackTags, UserProvidedData } from '../track/types';
import { googleClickIds } from './click-ids';
import { ConversionsApiError } from './conversions-api-error';

const MAX_EVENTS_PER_REQUEST = 2000;
const MAX_USER_IDENTIFIERS = 10;
const GA4_WINDOW_MS = 72 * 60 * 60 * 1000;
const GA4_CLOCK_SKEW_MS = 2 * 60 * 1000;

/**
 * Optional default for a batch or an individual buyer's consent.
 * @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/Consent#consentstatus | Consent status}
 */
export interface GoogleAdsConsent {
  adUserData?: 'CONSENT_GRANTED' | 'CONSENT_DENIED' | 'CONSENT_STATUS_UNSPECIFIED';
  adPersonalization?: 'CONSENT_GRANTED' | 'CONSENT_DENIED' | 'CONSENT_STATUS_UNSPECIFIED';
}

/**
 * Server-side OAuth credentials for a grant with the `datamanager` scope.
 * @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest#authorization-scopes | Required OAuth scope}
 * @see {@link https://developers.google.com/identity/protocols/oauth2/web-server#offline | Refreshing access tokens}
 */
export interface GoogleDataManagerCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

/**
 * One web conversion. Supply matching data for this transaction's buyer only.
 * @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest#event | Event fields}
 */
export interface GoogleDataManagerEvent {
  /** Use the same stable ID for the browser event and every retry. */
  transactionId: string;
  /**
   * Time of the conversion, as a Date or an ISO 8601 string with a time zone.
   * For GA4, the SDK clamps clock skew of up to two minutes ahead to the batch time.
   */
  eventTimestamp: string | Date;
  conversionValue: number;
  currency: string;
  /**
   * Tags from the selected session. The SDK resolves the Google click identifiers.
   * @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest#adidentifiers | AdIdentifiers}
   */
  tags?: TrackTags;
  /**
   * Supply raw email addresses and E.164 phone numbers. The SDK normalizes and hashes them.
   * @see {@link https://developers.google.com/data-manager/api/devguides/concepts/formatting#userdata_format | User data formatting}
   */
  userData?: Pick<UserProvidedData, 'email' | 'phone_number'>;
  /**
   * This buyer's consent overrides the batch default.
   * @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/Consent | Consent signals}
   */
  consent?: GoogleAdsConsent;
  /**
   * GA4 uses itemId. The SDK omits the Ads cart if any item lacks a Merchant Center product ID.
   * @see {@link https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events#add_item | Google Ads cart items}
   * @see {@link https://developers.google.com/data-manager/api/devguides/events/analytics/online/send-events#add_cart_data | GA4 cart data}
   */
  cartData?: {
    items: readonly {
      itemId: string;
      merchantProductId?: string;
      quantity: number;
      unitPrice: number;
    }[];
  };
}

/**
 * GA4 web events need a client ID, user ID, GCLID or user-provided data within the last 72 hours.
 * @see {@link https://developers.google.com/data-manager/api/devguides/events/analytics/online/send-events#identifier_requirements | GA4 identifiers}
 * @see {@link https://developers.google.com/data-manager/api/devguides/events/analytics/online/send-events#event_field_requirements | GA4 event fields}
 * @see {@link https://developers.google.com/data-manager/api/devguides/events/analytics/online/send-events#add_event_parameters | Additional event parameters}
 */
export interface GA4DataManagerEvent extends GoogleDataManagerEvent {
  eventName: string;
  /** GA4 web client ID, independent of the OAuth client ID. */
  clientId?: string;
  userId?: string;
  additionalEventParameters?: readonly { parameterName: string; value: string }[];
}

/**
 * One ingestion request with up to 2,000 events.
 * @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest#request-body | Request fields and limits}
 */
interface Batch<T> {
  events: readonly T[];
  /** Set to true to validate the request without recording events. Defaults to false. */
  validateOnly?: boolean;
  /** Only set a request-wide default when it applies to all users in this batch. */
  consent?: GoogleAdsConsent;
}

/**
 * One UPLOAD_CLICKS action (Website — Import from clicks). Set loginAccountId for manager access.
 * @see {@link https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events#prepare_destinations | Ads conversion destination}
 * @see {@link https://developers.google.com/data-manager/api/devguides/concepts/destinations#ads-manager-access | Manager accounts}
 */
export interface GoogleAdsBatch extends Batch<GoogleDataManagerEvent> {
  customerId: string;
  conversionActionId: string;
  loginAccountId?: string;
}

/**
 * One GA4 property and its web data stream (G-…).
 * @see {@link https://developers.google.com/data-manager/api/devguides/events/analytics/online/send-events#prepare_destinations | GA4 property and measurement IDs}
 */
export interface GA4Batch extends Batch<GA4DataManagerEvent> {
  propertyId: string;
  measurementId: string;
}

/** A local skip. Only a future timestamp can become eligible by waiting alone. */
export type GoogleDataManagerSkippedEvent = { transactionId: string } & (
  | { reason: 'missing_identifier' | 'too_old'; retryable: false }
  | { reason: 'future_timestamp'; retryable: true; retryAt: string }
);

/**
 * Google returns the receipt and warnings. The SDK tracks submitted and skipped IDs locally.
 * @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest#response-body | Ingestion response}
 */
export interface GoogleDataManagerResult {
  /** Identifies the request for diagnostics. Attribution is processed separately. */
  requestId?: string;
  /** Empty for validation or when no event was sent. */
  submittedTransactionIds: string[];
  /** One entry per skipped input in input order. retryAt is the original timestamp in UTC. */
  skippedEvents: GoogleDataManagerSkippedEvent[];
  /** The same entries projected to their transaction IDs for existing callers. */
  skippedTransactionIds: string[];
  /** @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/FieldWarning | Field warning details} */
  fieldWarnings: { reason?: string; field?: string; description?: string }[];
}

// Never echo Google's free-form messages, descriptions, metadata or rejected values.
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function enumCode(value: unknown) {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,99}$/.test(value) ? value : undefined;
}

/** @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/ErrorReason | Data Manager error reasons} */
function errorSummary(operation: string, body: unknown) {
  const error = record(body) ? body.error : undefined;
  if (
    typeof error === 'string' &&
    /^(invalid_(client|grant|request|scope)|unauthorized_client|unsupported_grant_type|temporarily_unavailable|server_error)$/.test(
      error
    )
  ) {
    return { operation, error };
  }
  if (!record(error)) return { operation };
  const status = enumCode(error.status);
  const fieldViolations = [];
  for (const detail of Array.isArray(error.details) ? error.details : []) {
    if (!record(detail) || !Array.isArray(detail.fieldViolations)) continue;
    for (const violation of detail.fieldViolations) {
      if (!record(violation)) continue;
      const reason = enumCode(violation.reason);
      const path = violation.field;
      const field =
        typeof path === 'string' &&
        path.length <= 200 &&
        /^(events|destinations|consent|encoding|validate_?only)(?:\[\d+\])?(?:\.[a-zA-Z_]+(?:\[\d+\])?)*$/.test(
          path
        )
          ? path
          : undefined;
      if (field || reason) fieldViolations.push({ field, reason });
    }
  }
  return status || fieldViolations.length ? { operation, status, fieldViolations } : { operation };
}

async function readResponse(response: Response, operation: string) {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const summary = errorSummary(operation, body);
    throw new ConversionsApiError('google', response.status, JSON.stringify(summary));
  }
  if (!record(body)) {
    throw new Error(`Invalid Google ${operation} response`);
  }
  return body;
}

async function refresh({ clientId, clientSecret, refreshToken }: GoogleDataManagerCredentials) {
  const now = Date.now();
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const { access_token, expires_in } = await readResponse(response, 'token refresh');
  if (typeof access_token !== 'string' || !access_token.trim()) {
    throw new Error('Missing Google access token');
  }
  // Use a token with unknown lifetime only for the current request.
  const lifetime = typeof expires_in === 'number' ? expires_in : 0;
  return { value: access_token, expiresAt: now + (lifetime - 60) * 1000 };
}

function adsAccount(id: string) {
  const accountId = id.replace(/-/g, '');
  if (!/^\d{10}$/.test(accountId)) throw new TypeError('Invalid Google Ads account ID');
  return { accountType: 'GOOGLE_ADS', accountId };
}

function adsDestination({ customerId, conversionActionId, loginAccountId }: GoogleAdsBatch) {
  if (!/^[1-9]\d*$/.test(conversionActionId)) throw new TypeError('Invalid conversion action ID');
  return {
    operatingAccount: adsAccount(customerId),
    loginAccount: loginAccountId ? adsAccount(loginAccountId) : undefined,
    productDestinationId: conversionActionId,
  };
}

function ga4Destination({ propertyId, measurementId }: GA4Batch) {
  if (!/^\d+$/.test(propertyId) || !/^G-[A-Z0-9]+$/i.test(measurementId)) {
    throw new TypeError('Invalid GA4 web destination');
  }
  const property = { accountType: 'GOOGLE_ANALYTICS_PROPERTY', accountId: propertyId };
  return {
    operatingAccount: property,
    loginAccount: property,
    productDestinationId: measurementId.toUpperCase(),
  };
}

// Only Gmail and Googlemail ignore dots and plus suffixes in the local part.
function normalizeEmail(input: string): string {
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

function googleMatchData(tags: TrackTags, data: UserProvidedData) {
  const { gclid, gbraid, wbraid } = googleClickIds({
    ...tags,
    gclid: tags.gclid?.trim(),
    gbraid: tags.gbraid?.trim(),
    wbraid: tags.wbraid?.trim(),
  });
  // GCLID can accompany GBRAID. Only fall back to WBRAID when neither is present.
  const adIdentifiers: { gclid?: string; gbraid?: string; wbraid?: string } | undefined =
    gclid || gbraid ? { gclid, gbraid } : wbraid ? { wbraid } : undefined;
  const userIdentifiers: ({ emailAddress: string } | { phoneNumber: string })[] = [];
  for (const email of [data.email].flat()) {
    const normalized = email && normalizeEmail(email);
    if (normalized) userIdentifiers.push({ emailAddress: sha256(normalized) });
  }
  for (const phone of [data.phone_number].flat()) {
    const normalized = phone?.trim();
    if (normalized) userIdentifiers.push({ phoneNumber: sha256(normalized) });
  }
  return {
    adIdentifiers,
    userData: userIdentifiers.length
      ? { userIdentifiers: userIdentifiers.slice(0, MAX_USER_IDENTIFIERS) }
      : undefined,
  };
}

function timestamp(value: string | Date, index: number) {
  const invalid = () =>
    new TypeError(
      `events[${index}].eventTimestamp must be a valid Date or ISO 8601 timestamp with a time zone`
    );
  if (typeof value === 'string') {
    // Date.parse accepts local times and rolls e.g. February 30 into March.
    if (
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(
        value
      )
    )
      throw invalid();
    const day = value.slice(0, 10);
    const midnight = new Date(`${day}T00:00:00Z`);
    if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(day))
      throw invalid();
  }
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw invalid();
  return date;
}

function webEvent(event: GoogleDataManagerEvent, target: 'ads' | 'ga4', index: number, date: Date) {
  const { conversionValue, cartData, consent } = event;
  const transactionId = event.transactionId.trim();
  const currency = event.currency.trim().toUpperCase();
  if (!transactionId) throw new TypeError(`events[${index}].transactionId is required`);
  if (!Number.isFinite(conversionValue) || conversionValue < 0) {
    throw new TypeError(`events[${index}].conversionValue must be a finite non-negative value`);
  }
  if (!/^[A-Z]{3}$/.test(currency))
    throw new TypeError(`events[${index}].currency must be a three-letter code`);
  if (cartData && !cartData.items.length)
    throw new TypeError(`events[${index}].cartData.items must not be empty`);
  const items = cartData?.items.map((item, itemIndex) => {
    const itemId = item.itemId.trim();
    const { quantity, unitPrice } = item;
    if (!itemId || !Number.isSafeInteger(quantity) || quantity < 1 || !Number.isFinite(unitPrice)) {
      throw new TypeError(`Invalid events[${index}].cartData.items[${itemIndex}]`);
    }
    return {
      itemId,
      quantity,
      unitPrice,
      merchantProductId: target === 'ads' ? item.merchantProductId?.trim() : undefined,
    };
  });
  // Never send a partial cart or invent a Merchant Center ID.
  const includeCart = items && (target === 'ga4' || items.every((item) => item.merchantProductId));
  const { adIdentifiers, userData } = googleMatchData(event.tags ?? {}, event.userData ?? {});
  return {
    transactionId,
    eventTimestamp: date.toISOString(),
    eventSource: 'WEB',
    conversionValue,
    currency,
    cartData: includeCart ? { items } : undefined,
    consent,
    adIdentifiers,
    userData,
  };
}

function skip(
  transactionId: string,
  reason: 'missing_identifier' | 'too_old'
): GoogleDataManagerSkippedEvent {
  return { transactionId, reason, retryable: false };
}

function ga4Event(event: GA4DataManagerEvent, index: number, date: Date, now: number) {
  const eventName = event.eventName.trim();
  if (!eventName) throw new TypeError(`events[${index}].eventName is required`);
  const base = webEvent(event, 'ga4', index, date);
  const age = now - date.getTime();
  if (age >= GA4_WINDOW_MS) return skip(base.transactionId, 'too_old');
  const clientId = event.clientId?.trim() || undefined;
  const userId = event.userId?.trim() || undefined;
  const gclid = base.adIdentifiers?.gclid;
  if (!clientId && !userId && !gclid && !base.userData) {
    return skip(base.transactionId, 'missing_identifier');
  }
  if (age < -GA4_CLOCK_SKEW_MS) {
    return {
      transactionId: base.transactionId,
      reason: 'future_timestamp',
      retryable: true,
      retryAt: base.eventTimestamp,
    } satisfies GoogleDataManagerSkippedEvent;
  }
  return {
    ...base,
    // GA4 rejects even a few seconds in the future. Leave the caller's source date untouched.
    eventTimestamp: age < 0 ? new Date(now).toISOString() : base.eventTimestamp,
    adIdentifiers: gclid ? { gclid } : undefined,
    eventName,
    clientId,
    userId,
    additionalEventParameters: event.additionalEventParameters,
  };
}

export type GoogleDataManager = ReturnType<typeof createGoogleDataManager>;

/**
 * Server-only OAuth client. Each call represents at most one receipt so callers can lease,
 * acknowledge and retry batches independently.
 * @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest | Data Manager events.ingest}
 */
export function createGoogleDataManager(credentials: GoogleDataManagerCredentials) {
  const { clientId, clientSecret, refreshToken } = credentials;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new TypeError('Missing Google OAuth credentials');
  }

  let cached: Awaited<ReturnType<typeof refresh>> | undefined;
  let pending: ReturnType<typeof refresh> | undefined;

  async function token() {
    if (cached && cached.expiresAt > Date.now()) return cached;
    // Share an in-flight refresh across destinations, scoped to this client alone.
    pending ??= refresh({ clientId, clientSecret, refreshToken })
      .then((result) => {
        cached = result;
        return result;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }

  async function send<T extends GoogleDataManagerEvent>(
    batch: Batch<T>,
    destination: ReturnType<typeof adsDestination | typeof ga4Destination>,
    build: (
      event: T,
      index: number,
      date: Date,
      now: number
    ) => ReturnType<typeof webEvent> | GoogleDataManagerSkippedEvent
  ): Promise<GoogleDataManagerResult> {
    if (batch.events.length > MAX_EVENTS_PER_REQUEST) {
      throw new RangeError('Send at most 2000 events per Google Data Manager batch');
    }
    const skippedEvents: GoogleDataManagerSkippedEvent[] = [];
    const events = [];
    const now = Date.now();
    for (const [index, input] of batch.events.entries()) {
      const event = build(input, index, timestamp(input.eventTimestamp, index), now);
      if ('reason' in event) skippedEvents.push(event);
      else events.push(event);
    }
    const skippedTransactionIds = skippedEvents.map((event) => event.transactionId);
    if (!events.length) {
      return {
        submittedTransactionIds: [],
        skippedEvents,
        skippedTransactionIds,
        fieldWarnings: [],
      };
    }

    const validateOnly = batch.validateOnly ?? false;
    const body = JSON.stringify({
      destinations: [destination],
      events,
      encoding: 'HEX',
      consent: batch.consent,
      validateOnly,
    });
    async function upload() {
      const current = await token();
      const response = await fetch('https://datamanager.googleapis.com/v1/events:ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${current.value}`,
        },
        body,
        signal: AbortSignal.timeout(25_000),
      });
      // Another concurrent request may already have replaced this token.
      if (response.status === 401 && cached === current) cached = undefined;
      return response;
    }
    let response = await upload();
    if (response.status === 401) {
      await response.body?.cancel();
      response = await upload();
    }
    const { requestId, fieldWarnings } = await readResponse(response, 'events.ingest');
    if (!validateOnly && (typeof requestId !== 'string' || !requestId.trim())) {
      throw new Error('Missing Google Data Manager receipt');
    }
    return {
      requestId: typeof requestId === 'string' ? requestId : undefined,
      submittedTransactionIds: validateOnly ? [] : events.map((event) => event.transactionId),
      skippedEvents,
      skippedTransactionIds,
      fieldWarnings: Array.isArray(fieldWarnings) ? fieldWarnings : [],
    };
  }

  return {
    /**
     * Upload web conversions to a Google Ads UPLOAD_CLICKS action.
     * @see {@link https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events | Send Google Ads events}
     */
    async sendGoogleAdsEvents(batch: GoogleAdsBatch) {
      return send(batch, adsDestination(batch), (input, index, date) => {
        const event = webEvent(input, 'ads', index, date);
        return event.adIdentifiers || event.userData
          ? event
          : skip(event.transactionId, 'missing_identifier');
      });
    },
    /**
     * Upload multi-source events to a GA4 web stream.
     * @see {@link https://developers.google.com/data-manager/api/devguides/events/analytics/online/send-events | Send GA4 events}
     */
    async sendGA4Events(batch: GA4Batch) {
      return send(batch, ga4Destination(batch), ga4Event);
    },
  };
}
