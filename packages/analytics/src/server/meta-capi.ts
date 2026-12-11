/**
 * Meta Conversions API sender built on `capi-param-builder-nodejs` and plain `fetch`, which
 * replaced the sender built on the 31MB `facebook-nodejs-business-sdk`, since removed, with
 * ~0.5MB of parameter building.
 *
 * The wire payload is byte-identical to what the business SDK's `ServerEvent.normalize()`
 * produces — enforced by a differential test that runs both builders over the same events.
 * Where the two libraries normalize differently (the business SDK keeps punctuation in names,
 * spaces in multi-word last names, accents in cities; the param builder strips them per the
 * current documented rules), this module follows the business SDK so that switching senders
 * cannot change a single hash Meta receives. The param builder is used where the two provably
 * agree — email, phone, gender, country — and its adoption-tracking appendix (`<hash>.<token>`)
 * is stripped for the same reason.
 *
 * One deliberate difference on valid input: an app event's `extinfo` is the documented 16-string
 * array, not the business SDK's sparse object, which Meta rejects (see `EXTINFO_LENGTH`).
 *
 * Two deliberate behavior differences from the business SDK, both on invalid input only:
 * an invalid field (malformed email, non-ISO country, letters in a phone) is dropped from
 * user_data instead of throwing inside `execute()` and costing the whole batch; an invalid
 * currency is uppercased and forwarded instead of rejected. Valid input is unaffected.
 *
 * https://developers.facebook.com/docs/marketing-api/conversions-api/using-the-api
 * https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/customer-information-parameters
 */
import { createHash } from 'node:crypto';
import { fetch } from '@shware/utils';
import { PII_DATA_TYPE, ParamBuilder } from 'capi-param-builder-nodejs';
import { IGNORED_EVENTS } from '../third-parties/ignored-events';
import { adEvents } from '../third-parties/integration';
import type { MetaAdsOptions } from '../third-parties/meta-pixel';
import { isStandardFBEvent, mapFBEvent } from '../track/fbq';
import type { TrackEvent, TrackTags, UserProvidedData } from '../track/types';
import { resolveActionSource } from './action-source';
import { metaFbc, metaFbp } from './click-ids';
import { ConversionsApiError } from './conversions-api-error';
import { eventTimeMs } from './event-time';
import { pageLocation } from './page-location';
import { type ConversionDestination, conversionDestination } from './setup-conversions';

/**
 * Matches the Graph API version the pinned business SDK speaks (`FacebookAdsApi.VERSION`). Meta
 * keeps each Graph API version for about two years from its release, then requests to it fail,
 * so this must be bumped with each release (or overridden through `apiVersion`).
 */
const API_VERSION = 'v24.0';

const USER_ASSIGNED_COUNTRIES: string[] = ['xk'];
function normalizeCountry(input: string | undefined): string | undefined {
  const country = input?.split(/[-_]/).at(0)?.toLowerCase();
  if (!country) return undefined;
  return USER_ASSIGNED_COUNTRIES.includes(country) ? undefined : country;
}

/**
 * Lazy for the same reason as the session and the token bucket (see setup/session.ts):
 * Cloudflare Workers refuse some work in module scope, and nothing here is per-request state.
 */
let paramBuilder: ParamBuilder | undefined;

/**
 * Normalize and hash one PII value through the param builder, stripped to the bare SHA-256 the
 * business SDK sends: the builder appends a `.<language-token>` adoption marker that Meta's
 * endpoint tolerates but the business SDK never produced. Pre-hashed input passes through, as
 * it does in the business SDK.
 */
function pii(value: string | undefined, dataType: string): string | undefined {
  if (!value) return undefined;
  const built = (paramBuilder ??= new ParamBuilder()).getNormalizedAndHashedPII(value, dataType);
  return built?.split('.').at(0) ?? undefined;
}

const SHA256_OR_MD5 = /^[a-f0-9]{64}$|^[a-f0-9]{32}$/;

/**
 * The business SDK's `normalizeAndHash` for the fields where the param builder normalizes
 * differently (names, city, state, zip): trim + lowercase, pass a pre-hashed value through,
 * apply the field rule, SHA-256. Field rules are copied from `ServerSideUtils` verbatim so the
 * differential test can hold the outputs equal.
 */
function hashed(
  input: string | undefined,
  rule: (lowered: string) => string | undefined
): string | undefined {
  if (!input) return undefined;
  const lowered = input.trim().toLowerCase();
  if (!lowered) return undefined;
  if (SHA256_OR_MD5.test(lowered)) return lowered;
  const normalized = rule(lowered);
  if (normalized === undefined) return undefined;
  return createHash('sha256').update(normalized).digest('hex');
}

const nameRule = (v: string) => v;
const f5Rule = (v: string) => (v.length <= 5 ? v : v.slice(0, 5));
const cityStateRule = (v: string) => v.replace(/[0-9\s().-]/g, '');
const zipRule = (v: string) => {
  const zip = v.replace(/\s/g, '').split('-', 1)[0];
  return zip.length < 2 ? undefined : zip;
};

/**
 * Every multi-value field is deduplicated after hashing, order preserved — the SDK runs each
 * through `dedupArray` (a Set), `external_id` included.
 */
const dedupe = (hashes: (string | undefined)[]) =>
  Array.from(new Set(hashes.filter((hash): hash is string => hash !== undefined)));

const list = (hashes: (string | undefined)[]) => {
  const deduped = dedupe(hashes);
  return deduped.length > 0 ? deduped : undefined;
};

interface CapiUserData {
  em?: string[];
  ph?: string[];
  ge?: string[];
  fn?: string[];
  ln?: string[];
  ct?: string[];
  st?: string[];
  zp?: string[];
  country?: string[];
  external_id?: string[];
  client_ip_address?: string;
  client_user_agent?: string;
  fbc?: string;
  fbp?: string;
  fb_login_id?: string;
  page_id?: string;
  f5first?: string;
  f5last?: string;
  dobd?: string;
  dobm?: string;
  doby?: string;
  madid?: string;
}

function getUserData(tags: TrackTags, data: UserProvidedData, eventTimeMs: number): CapiUserData {
  const userData: CapiUserData = {};

  if (data.email) {
    const emails = Array.isArray(data.email) ? data.email : [data.email];
    userData.em = list(emails.map((email) => pii(email, PII_DATA_TYPE.EMAIL)));
  }
  if (data.phone_number) {
    const phones = Array.isArray(data.phone_number) ? data.phone_number : [data.phone_number];
    userData.ph = list(phones.map((phone) => pii(phone, PII_DATA_TYPE.PHONE)));
  }
  if (data.gender === 'female' || data.gender === 'male') {
    userData.ge = list([pii(data.gender === 'female' ? 'f' : 'm', PII_DATA_TYPE.GENDER)]);
  }
  if (data.address) {
    if (Array.isArray(data.address)) {
      // The SDK sets these lists unconditionally in the multi-address branch, so an all-empty
      // column still goes out as `[]` — kept for byte-equality with the current sender.
      userData.fn = dedupe(data.address.map((a) => hashed(a.first_name, nameRule)));
      userData.ln = dedupe(data.address.map((a) => hashed(a.last_name, nameRule)));
      userData.ct = dedupe(data.address.map((a) => hashed(a.city, cityStateRule)));
      userData.st = dedupe(data.address.map((a) => hashed(a.region, cityStateRule)));
      userData.zp = dedupe(data.address.map((a) => hashed(a.postal_code, zipRule)));
      userData.country = dedupe(
        data.address.map((a) => pii(normalizeCountry(a.country), PII_DATA_TYPE.COUNTRY))
      );
    } else {
      userData.fn = list([hashed(data.address.first_name, nameRule)]);
      userData.ln = list([hashed(data.address.last_name, nameRule)]);
      userData.ct = list([hashed(data.address.city, cityStateRule)]);
      userData.st = list([hashed(data.address.region, cityStateRule)]);
      userData.zp = list([hashed(data.address.postal_code, zipRule)]);
      userData.country = list([pii(normalizeCountry(data.address.country), PII_DATA_TYPE.COUNTRY)]);
      // The 5-character prefixes, exactly as the current sender builds them: sliced first, then
      // normalized. Only the single-address branch sets them, as before.
      userData.f5first = hashed(data.address.first_name?.slice(0, 5), f5Rule);
      userData.f5last = hashed(data.address.last_name?.slice(0, 5), f5Rule);
    }
  }
  if (data.birthday) {
    const { year, month, day } = data.birthday;
    if (/^\d{4}$/.test(year.toString())) {
      userData.doby = createHash('sha256').update(year.toString()).digest('hex');
    }
    if (month >= 1 && month <= 12) {
      userData.dobm = createHash('sha256').update(month.toString().padStart(2, '0')).digest('hex');
    }
    if (day >= 1 && day <= 31) {
      userData.dobd = createHash('sha256').update(day.toString().padStart(2, '0')).digest('hex');
    }
  }
  if (data.user_id && data.user_id.length !== 0) {
    // Unhashed, as the business SDK sends it. Meta documents hashing as recommended, not
    // required; changing it here would break continuity with every event sent so far.
    userData.external_id = [data.user_id];
  }
  if (data.ip_address) {
    userData.client_ip_address = data.ip_address;
  }
  if (data.user_agent) {
    userData.client_user_agent = data.user_agent;
  }
  if (data.fb_login_id) {
    userData.fb_login_id = data.fb_login_id;
  }
  if (data.fb_page_id) {
    userData.page_id = data.fb_page_id;
  }

  const fbc = metaFbc(tags, eventTimeMs);
  if (fbc) {
    userData.fbc = fbc;
  }
  const fbp = metaFbp(tags);
  if (fbp) {
    userData.fbp = fbp;
  }
  if (tags.advertising_id) {
    userData.madid = tags.advertising_id;
  }
  // The request that carried this event, as the server recorded it in the event's tags, outranks
  // the caller-wide `data` for both: a batch can hold events from several requests.
  if (tags.ip_address && typeof tags.ip_address === 'string') {
    userData.client_ip_address = tags.ip_address;
  }
  if (tags.user_agent && typeof tags.user_agent === 'string') {
    userData.client_user_agent = tags.user_agent;
  }

  return userData;
}

const DELIVERY_CATEGORIES = ['in_store', 'curbside', 'home_delivery'];

// oxlint-disable-next-line @typescript-eslint/no-explicit-any
function getCustomData({ name, properties }: TrackEvent<any>): Record<string, unknown> {
  const [_, _name, fbEventProperties] = mapFBEvent(name, properties);
  const {
    value,
    currency,
    content_name,
    content_category,
    content_ids,
    contents,
    content_type,
    predicted_ltv,
    num_items,
    search_string,
    status,
    delivery_category,
    ...custom_properties
  } = fbEventProperties;

  const customData: Record<string, unknown> = {};
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- custom event properties may carry `value: null` at runtime despite the declared type
  if (value !== undefined && value !== null && Number.isFinite(Number.parseFloat(String(value)))) {
    customData.value = Number.parseFloat(String(value));
  }
  if (currency) {
    // The business SDK also validates against the ISO 4217 list and throws; here an unknown
    // code is forwarded uppercased rather than costing the batch.
    customData.currency = currency
      .trim()
      .toUpperCase()
      .replace(/[^A-Z]/g, '');
  }
  if (content_name) customData.content_name = content_name;
  if (content_category) customData.content_category = content_category;
  if (content_ids) customData.content_ids = content_ids;
  if (contents) {
    customData.contents = contents.map((c) => {
      const content: Record<string, unknown> = {};
      if (c.id) content.id = c.id;
      if (c.quantity) content.quantity = c.quantity;
      if (c.item_price) content.item_price = c.item_price;
      if (c.title) content.title = c.title;
      if (c.description) content.description = c.description;
      if (c.brand) content.brand = c.brand;
      if (c.category) content.category = c.category;
      const delivery = c.delivery_category?.trim().toLowerCase();
      if (delivery && DELIVERY_CATEGORIES.includes(delivery)) content.delivery_category = delivery;
      return content;
    });
  }
  if (content_type) customData.content_type = content_type;
  if (predicted_ltv) customData.predicted_ltv = predicted_ltv;
  if (num_items) customData.num_items = num_items;
  if (search_string) customData.search_string = search_string;
  if (status) customData.status = status.toString();
  const delivery = delivery_category?.trim().toLowerCase();
  if (delivery && DELIVERY_CATEGORIES.includes(delivery)) customData.delivery_category = delivery;

  return { ...customData, ...custom_properties };
}

/**
 * `extinfo` is the 16-element array of strings Meta documents for app events: "This parameter is
 * an array", and "all values are required and must be in the order indexed below. If a value is
 * missing, fill with an empty string as a placeholder." Indexes: 0 extinfo version, 1 package
 * name, 2 short version, 3 long version, 4 OS version, 5 device model, 6 locale, 7 timezone
 * abbreviation, 8 carrier, 9 screen width, 10 screen height, 11 screen density, 12 CPU cores,
 * 13 external storage size (GB), 14 free external storage (GB), 15 device timezone.
 *
 * The business SDK, and this sender until 16.10, sent an object keyed by index with the unknown
 * indexes left out and the screen size as numbers. In production (2026-12) every request carrying
 * an app event in that shape came back 400, `error_subcode` 2804043 ("Invalid extended device
 * info parameter"), which fails the whole request, web events included. This is the one place the
 * payload deliberately differs from the business SDK's.
 * https://developers.facebook.com/docs/marketing-api/conversions-api/app-events
 */
export const EXTINFO_LENGTH = 16;

/**
 * The `extinfo` version of an app event's OS — `i2` for iOS, `a2` for Android, the only two Meta
 * documents. Undefined for any other OS (a desktop app): such an event cannot carry the
 * `app_data` an app event requires, and is sent as `other`.
 * https://developers.facebook.com/docs/marketing-api/conversions-api/app-events
 */
export function metaExtinfoVersion(tags: TrackTags): 'i2' | 'a2' | undefined {
  if (tags.os_name === 'iOS' || tags.os_name === 'iPadOS') return 'i2';
  if (tags.os_name === 'Android') return 'a2';
  return undefined;
}

function getAppData(
  tags: TrackTags,
  appPackageName: string,
  version: 'i2' | 'a2'
): Record<string, unknown> {
  const extinfo: string[] = Array.from({ length: EXTINFO_LENGTH }, () => '');
  extinfo[0] = version;
  extinfo[1] = appPackageName;
  extinfo[2] = tags.release?.split('.').at(0) ?? '';
  extinfo[3] = tags.release ?? '';
  extinfo[4] = tags.os_version ?? '';
  extinfo[5] = tags.device_model_id ?? '';
  extinfo[6] = tags.language ?? '';
  if (tags.screen_width) extinfo[9] = String(tags.screen_width);
  if (tags.screen_height) extinfo[10] = String(tags.screen_height);
  if (tags.device_pixel_ratio) extinfo[11] = String(tags.device_pixel_ratio);

  // Required on every app event. An advertising id is only readable once the user allowed
  // tracking (ATT on iOS, the ad id setting on Android), so its presence is the answer.
  const appData: Record<string, unknown> = {
    extinfo,
    advertiser_tracking_enabled: !!tags.advertising_id,
  };
  if (tags.install_referrer) appData.install_referrer = tags.install_referrer;
  return appData;
}

/** One entry of the `data` array POSTed to `/{pixel_id}/events`. */
export interface CapiEvent {
  event_name: string;
  event_time: number;
  event_id: string;
  event_source_url?: string;
  action_source: 'app' | 'website' | 'other';
  user_data: CapiUserData;
  custom_data: Record<string, unknown>;
  app_data?: Record<string, unknown>;
}

/**
 * `action_source` is derived from `event.platform` alone: an OS platform is an app, `web` is a
 * website, and everything else — including a backend-built offline conversion, which should
 * declare `platform: 'unknown'` — lands in Meta's `other`, exactly where the business-SDK
 * sender put an explicit `'offline'` too.
 */
export function getCapiEvent(
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any
  event: TrackEvent<any>,
  data: UserProvidedData,
  appPackageName?: string
): CapiEvent {
  const eventTime = eventTimeMs(event.created_at);
  const [_, eventName] = mapFBEvent(event.name, event.properties);
  const source = resolveActionSource(event.platform);
  const version = metaExtinfoVersion(event.tags);
  const app =
    source === 'app' && appPackageName && version
      ? { packageName: appPackageName, version }
      : undefined;

  const capiEvent: CapiEvent = {
    event_name: eventName,
    event_time: Math.round(eventTime / 1000),
    event_id: event.tags.idempotency_key ?? event.id,
    // `action_source` is required; an offline conversion and an undeterminable platform both
    // land in Meta's catch-all, exactly as in the business-SDK sender. So does an app event that
    // cannot carry the `app_data` Meta requires of one: no package name, or a desktop OS.
    action_source: app ? 'app' : source === 'web' ? 'website' : 'other',
    user_data: getUserData(event.tags, data, eventTime),
    custom_data: getCustomData(event),
  };
  if (app) {
    capiEvent.app_data = getAppData(event.tags, app.packageName, app.version);
  }
  const eventSourceUrl = pageLocation(event.tags);
  if (eventSourceUrl) {
    capiEvent.event_source_url = eventSourceUrl;
  }
  return capiEvent;
}

export interface MetaConversionsOptions {
  /** Attaches `app_data`/extinfo to events whose platform resolves to an app. */
  appPackageName?: string;
  /** Routes the batch to Events Manager's Test Events tab instead of production. */
  testEventCode?: string;
  /** Graph API version, e.g. 'v24.0'. */
  apiVersion?: string;
}

export interface MetaConversionsResponse {
  events_received?: number;
  messages?: string[];
  fbtrace_id?: string;
}

/**
 * An `event_time` over 7 days old fails the whole request — "we return an error for the entire
 * request and process no events" — so such an event is left out; a minute's margin for the trip.
 * https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/server-event
 */
const MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000 - 60 * 1000;

/**
 * Sends the events to Meta's Conversions API. Rejects on a failed request — a
 * `ConversionsApiError`, or the fetch error — for the caller to handle. The token travels in the
 * JSON body, never in the URL, and is in neither error.
 */
export async function sendEvents(
  accessToken: string,
  pixelId: string,
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any
  events: TrackEvent<any>[],
  data: UserProvidedData = {},
  options: MetaConversionsOptions = {}
): Promise<MetaConversionsResponse | undefined> {
  const capiEvents = events
    .filter((event) => !IGNORED_EVENTS.includes(event.name))
    .filter((event) => Date.now() - Date.parse(event.created_at) <= MAX_EVENT_AGE_MS)
    .map((event) => getCapiEvent(event, data, options.appPackageName));
  if (capiEvents.length === 0) return undefined;
  // "The client_user_agent is required for website events" — taken from the event's
  // `tags.user_agent`, else `data.user_agent`; warn only when a website event has neither.
  if (
    capiEvents.some(
      (event) => event.action_source === 'website' && !event.user_data.client_user_agent
    )
  ) {
    console.warn(
      'Meta conversion: website events sent without client_user_agent (neither tags.user_agent nor data.user_agent)'
    );
  }

  const version = options.apiVersion ?? API_VERSION;
  const response = await fetch(`https://graph.facebook.com/${version}/${pixelId}/events`, {
    method: 'POST',
    // Retried although a POST: the platform deduplicates on the `event_id` each event carries.
    retries: 3,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      data: capiEvents,
      test_event_code: options.testEventCode,
      access_token: accessToken,
    }),
  });
  if (response.ok) return (await response.json()) as MetaConversionsResponse;
  throw new ConversionsApiError('meta', response.status, await response.text());
}

/**
 * Meta's Conversions API, sent the same events as `metaAds` in the browser: the ones Meta maps to
 * a standard event, and `customEvents`.
 */
export function metaConversions(
  options: MetaAdsOptions & MetaConversionsOptions & { accessToken: string }
): ConversionDestination {
  return conversionDestination(adEvents(isStandardFBEvent, options.customEvents), (events, data) =>
    sendEvents(options.accessToken, options.pixelId, events, data, options)
  );
}
