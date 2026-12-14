import { createHash } from 'node:crypto';
import type { TrackTags, UserProvidedData } from '../track/types';
import { googleClickIds } from './click-ids';
import { ConversionsApiError } from './conversions-api-error';

const MAX_EVENTS_PER_REQUEST = 2000;
const MAX_USER_IDENTIFIERS = 10;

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
  /** Time of the conversion, as a Date or an ISO 8601 string with a time zone. */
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
 * GA4 multi-source event for a web stream. Only GA4 receives these additional fields.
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
 * One Google Ads conversion action. Supply loginAccountId for manager account access.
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

/**
 * Google returns the receipt and warnings. The SDK tracks submitted and skipped IDs locally.
 * @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest#response-body | Ingestion response}
 */
export interface GoogleDataManagerResult {
  /** Identifies the request for diagnostics. Attribution is processed separately. */
  requestId?: string;
  /** Empty for validation or when no event was sent. */
  submittedTransactionIds: string[];
  /** Ads transactions omitted because they had no usable matching identifiers. */
  skippedTransactionIds: string[];
  /** @see {@link https://developers.google.com/data-manager/api/reference/rest/v1/FieldWarning | Field warning details} */
  fieldWarnings: { reason?: string; field?: string; description?: string }[];
}

// Responses may echo credentials or customer fields. Never include the raw body in errors.
async function readResponse(response: Response, operation: string) {
  if (!response.ok) throw new ConversionsApiError('google', response.status, operation);
  const body: unknown = await response.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error(`Invalid Google ${operation} response`);
  }
  return body as Record<string, unknown>;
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
    productDestinationId: measurementId,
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
  const adIdentifiers = gclid || gbraid ? { gclid, gbraid } : wbraid ? { wbraid } : undefined;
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

function webEvent(event: GoogleDataManagerEvent, target: 'ads' | 'ga4') {
  const { transactionId, eventTimestamp, conversionValue, cartData, consent } = event;
  const currency = event.currency.trim().toUpperCase();
  if (!transactionId.trim() || !Number.isFinite(conversionValue) || !/^[A-Z]{3}$/.test(currency)) {
    throw new TypeError('Invalid Google conversion ID, value or currency');
  }
  if (
    cartData &&
    (!cartData.items.length ||
      cartData.items.some(
        (item) =>
          !item.itemId.trim() ||
          !Number.isSafeInteger(item.quantity) ||
          item.quantity < 1 ||
          !Number.isFinite(item.unitPrice)
      ))
  ) {
    throw new TypeError('Invalid Google cart item');
  }
  // Sending a partial cart misstates the order. Never guess a Merchant Center ID.
  const includeCart =
    cartData &&
    (target === 'ga4' || cartData.items.every((item) => item.merchantProductId?.trim()));
  // Allow-list fields so the same input can safely go to both destinations.
  return {
    transactionId,
    eventTimestamp: new Date(eventTimestamp).toISOString(),
    eventSource: 'WEB',
    conversionValue,
    currency,
    cartData: includeCart
      ? {
          items: cartData.items.map(({ itemId, quantity, unitPrice, merchantProductId }) => ({
            itemId,
            quantity,
            unitPrice,
            merchantProductId: target === 'ads' ? merchantProductId : undefined,
          })),
        }
      : undefined,
    consent,
    ...googleMatchData(event.tags ?? {}, event.userData ?? {}),
  };
}

function ga4Event(event: GA4DataManagerEvent) {
  const { eventName, clientId, userId, additionalEventParameters } = event;
  if (!eventName.trim()) throw new TypeError('Missing GA4 event name');
  return { ...webEvent(event, 'ga4'), eventName, clientId, userId, additionalEventParameters };
}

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
    build: (event: T) => ReturnType<typeof webEvent> | undefined
  ): Promise<GoogleDataManagerResult> {
    if (batch.events.length > MAX_EVENTS_PER_REQUEST) {
      throw new RangeError('Send at most 2000 events per Google Data Manager batch');
    }
    const skippedTransactionIds: string[] = [];
    const events = [];
    for (const input of batch.events) {
      const event = build(input);
      if (event) events.push(event);
      else skippedTransactionIds.push(input.transactionId);
    }
    if (!events.length)
      return { submittedTransactionIds: [], skippedTransactionIds, fieldWarnings: [] };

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
    if (response.status === 401) response = await upload();
    const { requestId, fieldWarnings } = await readResponse(response, 'events.ingest');
    if (!validateOnly && (typeof requestId !== 'string' || !requestId.trim())) {
      throw new Error('Missing Google Data Manager receipt');
    }
    return {
      requestId: typeof requestId === 'string' ? requestId : undefined,
      submittedTransactionIds: validateOnly ? [] : events.map((event) => event.transactionId),
      skippedTransactionIds,
      fieldWarnings: Array.isArray(fieldWarnings) ? fieldWarnings : [],
    };
  }

  return {
    /**
     * Upload a batch of offline conversions to Google Ads.
     * @see {@link https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events | Send Google Ads events}
     */
    async sendGoogleAdsEvents(batch: GoogleAdsBatch) {
      return send(batch, adsDestination(batch), (input) => {
        const event = webEvent(input, 'ads');
        return event.adIdentifiers || event.userData ? event : undefined;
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
