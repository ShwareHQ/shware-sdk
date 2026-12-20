/**
 * TikTok Events API 2.0, for the events of a website.
 * https://business-api.tiktok.com/portal/docs/setup-guide-for-web/v1.3
 * https://business-api.tiktok.com/portal/docs/report-app-web-offline-or-crm-events/v1.3
 * https://business-api.tiktok.com/portal/docs/supported-events/v1.3
 */
import { createHash } from 'node:crypto';
import { fetch } from '@shware/utils';
import { IGNORED_EVENTS } from '../third-parties/ignored-events';
import { type AdsOptions, adEvents } from '../third-parties/integration';
import { type Properties, isStandardTTQEvent, mapTTQEvent, normalizeTTQPhone } from '../track/ttq';
import type { TrackEvent, UserProvidedData } from '../track/types';
import { type EventActionSource, resolveActionSource } from './action-source';
import { tiktokClickId, tiktokTtp } from './click-ids';
import { ConversionsApiError } from './conversions-api-error';
import { eventTimeMs } from './event-time';
import { pageLocation } from './page-location';
import { requestIpAddress, requestUserAgent } from './request-context';
import { type ConversionDestination, conversionDestination } from './setup-conversions';

const ENDPOINT = 'https://business-api.tiktok.com/open_api/v1.3/event/track/';

/** "If a request contains more than 1,000 events, the entire request will be rejected." */
const MAX_EVENTS_PER_REQUEST = 1000;

/**
 * What TikTok matches a website's event to a person on. `email`, `phone` and `external_id` are
 * normalized, then sent as lowercase SHA-256 hex strings; the rest is raw.
 */
export interface TikTokUser {
  /**
   * The click id TikTok appends to an ad's landing URL, up to 1,000 characters. Valid for as
   * long as the click-through window set in Attribution Manager.
   */
  ttclid?: string;
  /** Trimmed and lowercased before hashing. */
  email?: string[];
  /** E.164, the country code behind a `+`, before hashing (`normalizeTTQPhone`). */
  phone?: string[];
  /** The advertiser's own id of the user. */
  external_id?: string[];
  /** The pixel's `_ttp` cookie, unhashed. */
  ttp?: string;
  /** The public address of the user's device, IPv4 or IPv6; best sent with `user_agent`. */
  ip?: string;
  user_agent?: string;
  /** BCP 47 language identifier, e.g. `en-US`. */
  locale?: string;
}

export interface TikTokEvent {
  /** A standard event's name, case-sensitive, or the name of a custom event. */
  event: string;
  /** Unix timestamp in seconds, UTC. */
  event_time: number;
  /**
   * With `event_source_id` and `event`, what TikTok deduplicates on: of the copies it receives
   * within 48 hours — from the pixel and the Events API, or a retried request — it keeps the first.
   */
  event_id: string;
  user: TikTokUser;
  properties?: Properties;
  /** Required for a website's event, as is its `url`: the page the event happened on. */
  page: { url: string; referrer?: string };
}

export interface CreateTikTokEventsDTO {
  event_source: 'web';
  /** The Pixel Code, as the Events API calls a pixel's id. */
  event_source_id: string;
  /**
   * From the pixel's Test Events tab: the events show there, and are used for neither reporting
   * nor optimization.
   */
  test_event_code?: string;
  data: TikTokEvent[];
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function list<T>(field: T | T[] | undefined): T[] {
  if (!field) return [];
  return Array.isArray(field) ? field : [field];
}

/** The distinct non-empty values, hashed, or undefined when there are none. */
function hashed(items: (string | undefined)[]): string[] | undefined {
  const result = [...new Set(items.filter((item): item is string => !!item))];
  return result.length > 0 ? result.map(sha256) : undefined;
}

function getUser(
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any
  event: TrackEvent<any>,
  data: UserProvidedData
): TikTokUser {
  return {
    ttclid: tiktokClickId(event.tags),
    email: hashed(list(data.email).map((email) => email.trim().toLowerCase())),
    phone: hashed(list(data.phone_number).map(normalizeTTQPhone)),
    external_id: hashed([data.user_id?.trim()]),
    ttp: tiktokTtp(event.tags),
    // The event's own request context (its tags) outranks the caller-wide `data`.
    ip: requestIpAddress(event.tags, data),
    user_agent: requestUserAgent(event.tags, data),
    locale: event.tags.language || undefined,
  };
}

/**
 * The event as the Events API takes it, or `undefined` when it is not a website's event: the
 * API takes a `web` event only with the URL of its page, an app's events only from an allowlisted
 * advertiser under a TikTok App ID, and an offline one under an Offline Event Set ID — neither of
 * which a pixel is.
 */
export function getServerEvent(
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any
  event: TrackEvent<any>,
  data: UserProvidedData,
  actionSource?: EventActionSource
): TikTokEvent | undefined {
  if (resolveActionSource(event.platform, actionSource) !== 'web') return undefined;
  const url = pageLocation(event.tags);
  if (!url) return undefined;

  const mapped = mapTTQEvent(event.name, event.properties);
  const properties = Object.values<unknown>(mapped.properties).some((value) => value !== undefined)
    ? mapped.properties
    : undefined;

  return {
    event: mapped.event,
    event_time: Math.floor(eventTimeMs(event.created_at) / 1000),
    event_id: event.tags.idempotency_key ?? event.id,
    user: getUser(event, data),
    properties,
    page: { url, referrer: event.tags.page_referrer || undefined },
  };
}

/**
 * The API answers a refused request with a 4XX or 5XX status, and every answer with a `code` in
 * its body, 0 for a success; a 200 carrying another code is read as the refusal it says it is.
 * https://business-api.tiktok.com/portal/docs/responses-and-errors/v1.3
 */
async function assertAccepted(response: Response): Promise<void> {
  const body = await response.text();
  if (!response.ok) throw new ConversionsApiError('tiktok', response.status, body);
  let code: unknown;
  try {
    code = (JSON.parse(body) as { code?: unknown }).code;
  } catch {
    return;
  }
  if (typeof code === 'number' && code !== 0) {
    throw new ConversionsApiError('tiktok', response.status, body);
  }
}

/** "Too many requests (exceeded API quota limit)": the endpoint's 1,000 queries per second. */
const RATE_LIMITED = 40100;
const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

/**
 * What a later attempt may get past: the statuses `fetch` retries by default, and TikTok's rate
 * limit, which it answers with a 401 — the status of a missing access token too (code 40104),
 * which no retry will fix, so the code in the body decides.
 */
async function shouldRetry(response: Response): Promise<boolean> {
  if (RETRY_STATUSES.has(response.status)) return true;
  if (response.status !== 401) return false;
  try {
    return ((await response.json()) as { code?: unknown }).code === RATE_LIMITED;
  } catch {
    return false;
  }
}

export async function sendEvents(
  accessToken: string,
  pixelId: string,
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any
  events: TrackEvent<any>[],
  data: UserProvidedData = {},
  testEventCode?: string,
  actionSource?: EventActionSource
) {
  const serverEvents = events
    .filter((event) => !IGNORED_EVENTS.includes(event.name))
    // An unreadable time would go out as `event_time: null`, which fails the whole request.
    .filter((event) => !Number.isNaN(Date.parse(event.created_at)))
    .map((event) => getServerEvent(event, data, actionSource))
    .filter((event): event is TikTokEvent => event !== undefined);

  for (let i = 0; i < serverEvents.length; i += MAX_EVENTS_PER_REQUEST) {
    const dto: CreateTikTokEventsDTO = {
      event_source: 'web',
      event_source_id: pixelId,
      test_event_code: testEventCode,
      data: serverEvents.slice(i, i + MAX_EVENTS_PER_REQUEST),
    };

    const response = await fetch(ENDPOINT, {
      method: 'POST',
      // Retried although a POST: the platform deduplicates on the `event_id` each event carries.
      retries: 3,
      retryCondition: shouldRetry,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Access-Token': accessToken,
      },
      body: JSON.stringify(dto),
    });
    await assertAccepted(response);
  }
}

/** TikTok's configuration: the pixel the events are measured by, and what it receives. */
export interface TikTokConversionsOptions extends AdsOptions {
  /** The pixel's id in Events Manager; the Events API calls it the Pixel Code. */
  pixelId: string;
  /** Generated in the pixel's settings, in Events Manager. */
  accessToken: string;
  /** Sends the events as test events: see `CreateTikTokEventsDTO.test_event_code`. */
  testEventCode?: string;
}

/**
 * TikTok's Events API: the events `mapTTQEvent` maps to a TikTok standard event, and
 * `customEvents`. Only what happened on the website is sent (see `getServerEvent`).
 */
export function tiktokConversions(options: TikTokConversionsOptions): ConversionDestination {
  return conversionDestination(adEvents(isStandardTTQEvent, options.customEvents), (events, data) =>
    sendEvents(options.accessToken, options.pixelId, events, data, options.testEventCode)
  );
}
