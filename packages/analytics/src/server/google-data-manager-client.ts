import type { TrackTags, UserProvidedData } from '../track/types';
import { ConversionsApiError } from './conversions-api-error';
import {
  type GoogleAdsConsent,
  MAX_EVENTS_PER_REQUEST,
  googleAdsAccount,
  googleMatchData,
  postDataManagerEvents,
} from './google-data-manager';

export interface GoogleDataManagerCredentials {
  clientId: string;
  clientSecret: string;
  /** OAuth refresh token with the datamanager scope. */
  refreshToken: string;
}

/** One web conversion. Supply raw matching data for this transaction only. */
export interface GoogleDataManagerEvent {
  transactionId: string;
  eventTimestamp: string | Date;
  conversionValue: number;
  currency: string;
  tags?: TrackTags;
  userData?: Pick<UserProvidedData, 'email' | 'phone_number'>;
  consent?: GoogleAdsConsent;
  cartData?: {
    /** GA4 uses itemId. Ads cart reporting additionally needs a Merchant Center product ID on every item. */
    items: readonly {
      itemId: string;
      merchantProductId?: string;
      quantity: number;
      unitPrice: number;
    }[];
  };
}

export interface Ga4DataManagerEvent extends GoogleDataManagerEvent {
  eventName: string;
  /** GA4 web client ID, independent of the OAuth client ID. */
  clientId?: string;
  userId?: string;
  additionalEventParameters?: readonly { parameterName: string; value: string }[];
}

interface Batch<T> {
  events: readonly T[];
  validateOnly?: boolean;
  /** Only set a request-wide default when it applies to all users in this batch. */
  consent?: GoogleAdsConsent;
}

export interface GoogleAdsBatch extends Batch<GoogleDataManagerEvent> {
  customerId: string;
  conversionActionId: string;
  loginAccountId?: string;
}

export interface Ga4Batch extends Batch<Ga4DataManagerEvent> {
  propertyId: string;
  measurementId: string;
}

export interface GoogleDataManagerResult {
  /** Only a live request with a receipt can be marked as submitted. */
  requestId?: string;
  submittedTransactionIds: string[];
  skippedTransactionIds: string[];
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
  const account = googleAdsAccount(id);
  if (!/^\d{10}$/.test(account.accountId)) throw new TypeError('Invalid Google Ads account ID');
  return account;
}

function adsDestination({ customerId, conversionActionId, loginAccountId }: GoogleAdsBatch) {
  if (!/^[1-9]\d*$/.test(conversionActionId)) throw new TypeError('Invalid conversion action ID');
  return {
    operatingAccount: adsAccount(customerId),
    loginAccount: loginAccountId ? adsAccount(loginAccountId) : undefined,
    productDestinationId: conversionActionId,
  };
}

function ga4Destination({ propertyId, measurementId }: Ga4Batch) {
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

function ga4Event(event: Ga4DataManagerEvent) {
  const { eventName, clientId, userId, additionalEventParameters } = event;
  if (!eventName.trim()) throw new TypeError('Missing GA4 event name');
  return { ...webEvent(event, 'ga4'), eventName, clientId, userId, additionalEventParameters };
}

/**
 * Server-only OAuth client. Each call represents at most one receipt so callers can lease,
 * acknowledge and retry batches independently. https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest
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
      const response = await postDataManagerEvents(current.value, body, {
        retries: 0,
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
    async sendGoogleAdsEvents(batch: GoogleAdsBatch) {
      return send(batch, adsDestination(batch), (input) => {
        const event = webEvent(input, 'ads');
        return event.adIdentifiers || event.userData ? event : undefined;
      });
    },
    async sendGa4Events(batch: Ga4Batch) {
      return send(batch, ga4Destination(batch), ga4Event);
    },
  };
}
