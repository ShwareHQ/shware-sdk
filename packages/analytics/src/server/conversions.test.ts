import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { textRequestBody } from '../test/setup';
import type { TrackEvent } from '../track/types';
import { sendEvents as sendLinkedinEvents } from './linkedin-conversions-api';
import { getCapiEvent as metaServerEvent } from './meta-capi';
import { getServerEvent as openaiServerEvent } from './openai-conversions-api';
import { getServerEvent as redditServerEvent } from './reddit-conversions-api';

const CREATED_AT = '2026-01-10T12:00:00.000Z';
const CREATED_MS = Date.parse(CREATED_AT);
// fbclids in the shape of real ones: `metaFbc` sends no placeholder such as `fbclid=test`.
const FBCLID =
  'IwAR3kQm8ZtPx1LdVw5nYc0HbRj7Go2UeSa-FiK4oNrTlM6_pXyDqBvW9zCuEhJA_aem_AbCdEf0GhIjKlMnOpQrStUvWxYz1';
const OLD_FBCLID = `${FBCLID}_OLD`;
const NEW_FBCLID = `${FBCLID}_NEW`;

// oxlint-disable-next-line @typescript-eslint/no-explicit-any
function event(partial: Partial<TrackEvent<any>> = {}): TrackEvent<any> {
  return {
    id: 'event-1',
    name: 'purchase',
    tags: {},
    visitor_id: 'v1',
    session_id: 's1',
    platform: 'web',
    environment: 'production',
    properties: { value: 42, currency: 'usd', items: [] },
    created_at: CREATED_AT,
    ...partial,
  };
}

beforeEach(() => {
  // Senders take the event's time, reading the clock only to keep it from running ahead of now. A
  // frozen clock far from created_at turns any Date.now() regression into a visible failure.
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-01T00:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('OpenAI', () => {
  it('is timed by the event, not by the send', () => {
    expect(openaiServerEvent(event(), {}).timestamp_ms).toBe(CREATED_MS);
  });

  it('maps the standard fields', () => {
    const out = openaiServerEvent(
      event({ tags: { page_location: 'https://x.test/p', idempotency_key: 'idem-1' } }),
      {}
    );
    expect(out).toMatchObject({
      id: 'idem-1',
      type: 'order_created',
      source_url: 'https://x.test/p',
      action_source: 'web',
      custom_event_name: undefined,
    });
  });

  it('passes the oppref of the landing URL, else the one the pixel kept', () => {
    const oppref = (tags: TrackEvent['tags']) => openaiServerEvent(event({ tags }), {}).oppref;
    expect(oppref({ oppref: 'opp-1', __oppref: 'opp-0' })).toBe('opp-1');
    expect(oppref({ __oppref: 'opp-0' })).toBe('opp-0');
    expect(oppref({})).toBeUndefined();
  });

  it('sends the pixel browser reference unhashed in user', () => {
    const out = openaiServerEvent(event({ tags: { __obref: 'ob-1' } }), {});
    expect(out.user?.obref).toBe('ob-1');
  });

  it('normalizes identifiers as the documentation examples do', () => {
    const out = openaiServerEvent(event(), {
      phone_number: '+1 (415) 555-2671',
      address: [{ first_name: 'Mary Jane', last_name: "O'Connor" }, { first_name: 'José' }],
    });
    // The normalization table of https://developers.openai.com/ads/conversions-api; the phone
    // digest is the one its user object example carries.
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    expect(out.user?.phone_numbers_sha256).toEqual([
      '758fbf68945f21c416814c539ab578876c8d98fb69e6da692def92cd52417fe0',
    ]);
    expect(out.user?.first_names_sha256).toEqual([sha('maryjane'), sha('josé')]);
    expect(out.user?.last_names_sha256).toEqual([sha('oconnor')]);
  });

  it('sends every email, address and the GAID as the plural fields', () => {
    const out = openaiServerEvent(event({ platform: 'android', tags: { advertising_id: 'g-1' } }), {
      email: [' Ada@Example.COM ', 'ada@example.com', 'b@example.com'],
      phone_number: '12345',
      user_id: ' u1 ',
      address: {
        city: ' San Francisco ',
        region: 'California',
        postal_code: '94107',
        country: 'us',
      },
    });
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    expect(out.user).toEqual({
      emails_sha256: [sha('ada@example.com'), sha('b@example.com')],
      // too short to be a phone number with its country code
      phone_numbers_sha256: undefined,
      external_ids_sha256: [sha('u1')],
      first_names_sha256: undefined,
      last_names_sha256: undefined,
      regions: ['California'],
      postal_codes: ['94107'],
      cities: ['San Francisco'],
      countries: ['US'],
      android_advertising_id: 'g-1',
      obref: undefined,
      ip_address: undefined,
      user_agent: undefined,
    });
    const ios = openaiServerEvent(event({ platform: 'ios', tags: { advertising_id: 'idfa' } }), {});
    expect(ios.user).toBeUndefined();
  });

  it('takes ip and user agent from the event tags, else from data, the tag winning', () => {
    const tagged = event({ tags: { ip_address: '198.51.100.7', user_agent: 'Tag/1.0' } });
    expect(openaiServerEvent(tagged, { user_id: 'u1' }).user).toMatchObject({
      ip_address: '198.51.100.7',
      user_agent: 'Tag/1.0',
    });
    expect(
      openaiServerEvent(event(), { ip_address: '203.0.113.9', user_agent: 'Data/1.0' }).user
    ).toMatchObject({ ip_address: '203.0.113.9', user_agent: 'Data/1.0' });
    expect(
      openaiServerEvent(tagged, { ip_address: '203.0.113.9', user_agent: 'Data/1.0' }).user
    ).toMatchObject({ ip_address: '198.51.100.7', user_agent: 'Tag/1.0' });
    // An empty tag is no value.
    const empty = event({ tags: { ip_address: '', user_agent: '' } });
    expect(openaiServerEvent(empty, { user_agent: 'Data/1.0' }).user).toMatchObject({
      ip_address: undefined,
      user_agent: 'Data/1.0',
    });
  });

  it('derives the action source from the platform and lets an override win', () => {
    expect(openaiServerEvent(event({ platform: 'ios' }), {}).action_source).toBe('mobile_app');
    expect(openaiServerEvent(event({ platform: 'unknown' }), {}).action_source).toBeUndefined();
    expect(openaiServerEvent(event(), {}, 'offline').action_source).toBe('offline');
  });

  it('names a custom event as the API allows, as the pixel names it', () => {
    const out = openaiServerEvent(event({ name: 'Sign Up.Clicked' as never, properties: {} }), {});
    expect(out.custom_event_name).toBe('sign_up_clicked');
  });

  it('keeps the original name on a custom event so it deduplicates with the pixel', () => {
    const out = openaiServerEvent(event({ name: 'my_custom_thing', properties: {} }), {});
    expect(out.type).toBe('custom');
    expect(out.custom_event_name).toBe('my_custom_thing');
  });
});

describe('Reddit', () => {
  it('is timed by the event, not by the send', () => {
    expect(redditServerEvent(event(), {}).event_at).toBe(CREATED_MS);
  });

  it('never times an event ahead of the send: a fast browser clock got whole batches refused', () => {
    const ahead = new Date(Date.now() + 5 * 60_000).toISOString();
    expect(redditServerEvent(event({ created_at: ahead }), {}).event_at).toBe(Date.now());
  });

  it('maps platform to action_source, with OTHER as the fallback: UNKNOWN is not one', () => {
    expect(redditServerEvent(event(), {}).action_source).toBe('WEBSITE');
    expect(redditServerEvent(event({ platform: 'android' }), {}).action_source).toBe('APP');
    expect(redditServerEvent(event({ platform: 'unknown' }), {}).action_source).toBe('OTHER');
    expect(redditServerEvent(event(), {}, 'offline').action_source).toBe('OTHER');
  });

  it('sends the page of a website event as event_source_url, for the domain and the click id', () => {
    const page = 'https://x.test/landing?rdt_cid=R1';
    expect(redditServerEvent(event({ tags: { page_location: page } }), {}).event_source_url).toBe(
      page
    );
    const app = event({ platform: 'ios', tags: { page_location: page } });
    expect(redditServerEvent(app, {}).event_source_url).toBeUndefined();
  });

  it('routes the advertising id by platform', () => {
    const tags = { advertising_id: 'ad-id-1' };
    expect(redditServerEvent(event({ platform: 'ios', tags }), {}).user).toMatchObject({
      idfa: 'ad-id-1',
      aaid: undefined,
    });
    expect(redditServerEvent(event({ platform: 'android', tags }), {}).user).toMatchObject({
      idfa: undefined,
      aaid: 'ad-id-1',
    });
  });

  it('takes ip and user agent from the event tags, else from data, the tag winning', () => {
    const tagged = event({ tags: { ip_address: '198.51.100.7', user_agent: 'Tag/1.0' } });
    expect(redditServerEvent(tagged, { user_id: 'u1' }).user).toMatchObject({
      ip_address: '198.51.100.7',
      user_agent: 'Tag/1.0',
    });
    expect(
      redditServerEvent(event(), { ip_address: '203.0.113.9', user_agent: 'Data/1.0' }).user
    ).toMatchObject({ ip_address: '203.0.113.9', user_agent: 'Data/1.0' });
    expect(
      redditServerEvent(tagged, { ip_address: '203.0.113.9', user_agent: 'Data/1.0' }).user
    ).toMatchObject({ ip_address: '198.51.100.7', user_agent: 'Tag/1.0' });
    expect(redditServerEvent(event({ tags: { user_agent: '' } }), {}).user?.user_agent).toBe(
      undefined
    );
  });

  it('uses the event id for deduplication', () => {
    const out = redditServerEvent(event(), {});
    expect(out.metadata?.conversion_id).toBe('event-1');
    expect(out.type.tracking_type).toBe('PURCHASE'); // server enum, uppercased
  });
});

describe('Meta', () => {
  const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

  it('is timed by the event, in seconds', () => {
    const out = metaServerEvent(event(), {});
    expect(out.event_time).toBe(Math.round(CREATED_MS / 1000));
  });

  it('never times an event ahead of the send, nor the _fbc it synthesizes', () => {
    const ahead = new Date(Date.now() + 5 * 60_000).toISOString();
    const out = metaServerEvent(event({ created_at: ahead, tags: { fbclid: FBCLID } }), {});
    expect(out.event_time).toBe(Math.round(Date.now() / 1000));
    expect(out.user_data.fbc).toBe(`fb.1.${Date.now()}.${FBCLID}`);
  });

  it('synthesizes _fbc from a bare fbclid at the event time', () => {
    const out = metaServerEvent(event({ tags: { fbclid: FBCLID } }), {});
    expect(out.user_data.fbc).toBe(`fb.1.${CREATED_MS}.${FBCLID}`);
  });

  it('keeps the _fbc cookie opened by the same click, for its creationTime', () => {
    const cookie = `fb.1.1768046000000.${FBCLID}`;
    const out = metaServerEvent(event({ tags: { _fbc: cookie, fbclid: FBCLID } }), {});
    expect(out.user_data.fbc).toBe(cookie);
  });

  it("keeps a same-click _fbc carrying Meta's appendix", () => {
    const cookie = `fb.1.1768046000000.${FBCLID}.AQAAAAAA`;
    const out = metaServerEvent(event({ tags: { _fbc: cookie, fbclid: FBCLID } }), {});
    expect(out.user_data.fbc).toBe(cookie);
  });

  it("lets this page's fbclid win over the cookie of an earlier click", () => {
    const tags = { _fbc: `fb.1.1767000000000.${OLD_FBCLID}`, fbclid: NEW_FBCLID };
    expect(metaServerEvent(event({ tags }), {}).user_data.fbc).toBe(
      `fb.1.${CREATED_MS}.${NEW_FBCLID}`
    );
  });

  it('falls back to the cookies on a page without a click id', () => {
    const tags = { _fbc: `fb.1.1767000000000.${OLD_FBCLID}`, _fbp: 'fb.1.1767000000000.42' };
    const out = metaServerEvent(event({ tags }), {});
    expect(out.user_data.fbc).toBe(`fb.1.1767000000000.${OLD_FBCLID}`);
    expect(out.user_data.fbp).toBe('fb.1.1767000000000.42');
  });

  it('still reads fbc / fbp from clients older than 9.0.0', () => {
    const tags = { fbc: `fb.1.1767000000000.${OLD_FBCLID}`, fbp: 'fb.1.1767000000000.42' };
    const out = metaServerEvent(event({ tags }), {});
    expect(out.user_data.fbc).toBe(`fb.1.1767000000000.${OLD_FBCLID}`);
    expect(out.user_data.fbp).toBe('fb.1.1767000000000.42');
  });

  it('always sends an action_source, falling back to other', () => {
    const ios = { platform: 'ios' as const, tags: { os_name: 'iOS' } };
    expect(metaServerEvent(event(), {}).action_source).toBe('website');
    expect(metaServerEvent(event(ios), {}, 'com.example.app').action_source).toBe('app');
    expect(metaServerEvent(event({ platform: 'unknown' }), {}).action_source).toBe('other');
  });

  it('sends an app event only with the app_data Meta requires of one, else as other', () => {
    const ios = { platform: 'ios' as const, tags: { os_name: 'iOS' } };
    expect(metaServerEvent(event(), {}, 'com.example.app').app_data).toBeUndefined();
    const app = metaServerEvent(event(ios), {}, 'com.example.app');
    expect(app.app_data).toMatchObject({
      advertiser_tracking_enabled: false,
      extinfo: expect.objectContaining({ 0: 'i2', 1: 'com.example.app' }),
    });
    // No package name, or a desktop OS Meta has no extinfo version for: not an app event.
    expect(metaServerEvent(event(ios), {}).action_source).toBe('other');
    const mac = { platform: 'macos' as const, tags: { os_name: 'macOS' } };
    const desktop = metaServerEvent(event(mac), {}, 'com.example.app');
    expect(desktop.action_source).toBe('other');
    expect(desktop.app_data).toBeUndefined();
  });

  it('says whether the user allowed tracking: an advertising id is only readable then', () => {
    const tags = { os_name: 'Android', advertising_id: 'gaid-1' };
    const out = metaServerEvent(event({ platform: 'android', tags }), {}, 'com.example.app');
    expect(out.app_data).toMatchObject({
      advertiser_tracking_enabled: true,
      extinfo: { 0: 'a2' },
    });
  });

  it('dedupes on the idempotency key when present', () => {
    expect(metaServerEvent(event(), {}).event_id).toBe('event-1');
    expect(metaServerEvent(event({ tags: { idempotency_key: 'idem-9' } }), {}).event_id).toBe(
      'idem-9'
    );
  });

  it('drops user-assigned country codes Meta cannot match (Kosovo)', () => {
    const single = metaServerEvent(event(), { address: { country: 'XK' } });
    expect(single.user_data.country).toBeUndefined();

    const list = metaServerEvent(event(), { address: [{ country: 'xk' }, { country: 'de' }] });
    expect(list.user_data.country).toEqual([sha256('de')]);
  });

  it('builds custom_data from the mapped event, catalog fields split out', () => {
    const { custom_data } = metaServerEvent(
      event({
        properties: {
          value: 99.5,
          currency: 'usd',
          transaction_id: 'txn-1',
          items: [
            {
              item_id: 'sku-1',
              item_name: 'One',
              item_category: 'plans',
              price: 49.75,
              quantity: 2,
            },
          ],
        },
      }),
      {}
    );

    expect(custom_data.value).toBe(99.5);
    expect(custom_data.currency).toBe('USD');
    expect(custom_data.content_ids).toEqual(['sku-1']);
    expect(custom_data.num_items).toBe(2);
    expect(custom_data.contents).toEqual([expect.objectContaining({ id: 'sku-1', quantity: 2 })]);
  });

  it('keeps unmapped custom event properties as custom_properties', () => {
    const { custom_data } = metaServerEvent(
      event({ name: 'plan_upgraded', properties: { plan: 'pro', seats: 5 } }),
      {}
    );
    expect(custom_data).toMatchObject({ plan: 'pro', seats: 5 });
  });

  it('stamps app events with the device extinfo for the right OS family', () => {
    const tags = { os_name: 'iOS', os_version: '19.0', release: '7.3.1', language: 'en-US' };
    const ios = metaServerEvent(event({ platform: 'ios', tags }), {}, 'com.example.app');
    expect(ios.app_data).toMatchObject({ extinfo: expect.objectContaining({ 0: 'i2' }) });

    const android = metaServerEvent(
      event({ platform: 'android', tags: { ...tags, os_name: 'Android' } }),
      {},
      'com.example.app'
    );
    expect(android.app_data).toMatchObject({ extinfo: expect.objectContaining({ 0: 'a2' }) });
  });
});

describe('LinkedIn', () => {
  const fetchMock = vi.fn<typeof globalThis.fetch>();
  const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends only configured events, timed by the event', async () => {
    await sendLinkedinEvents(
      'token',
      { purchase: 123 },
      [event(), event({ id: 'event-2', name: 'click' })],
      { user_id: 'u1' }
    );

    const body = JSON.parse(textRequestBody(fetchMock.mock.calls[0][1]));
    expect(body.elements).toHaveLength(1);
    expect(body.elements[0]).toMatchObject({
      eventId: 'event-1',
      conversion: 'urn:lla:llaPartnerConversion:123',
      conversionHappenedAt: CREATED_MS,
      conversionValue: { currencyCode: 'USD', amount: '42' },
    });
  });

  it('adds the IPv4 address and the Android advertising id to the user ids', async () => {
    await sendLinkedinEvents(
      'token',
      { purchase: 123 },
      [
        event({ platform: 'android', tags: { advertising_id: 'gaid-1' } }),
        event({ id: 'event-2' }),
      ],
      { ip_address: '203.0.113.7' }
    );
    const body = JSON.parse(textRequestBody(fetchMock.mock.calls[0][1]));
    expect(body.elements[0].user.userIds).toEqual([
      { idType: 'GOOGLE_AID', idValue: 'gaid-1' },
      { idType: 'PLAINTEXT_IP_ADDRESS', idValue: '203.0.113.7' },
    ]);
    expect(body.elements[1].user.userIds).toEqual([
      { idType: 'PLAINTEXT_IP_ADDRESS', idValue: '203.0.113.7' },
    ]);

    fetchMock.mockClear();
    await sendLinkedinEvents('token', { purchase: 123 }, [event()], {
      ip_address: '2001:db8::1', // IPv6 is not taken
      user_id: 'u1',
    });
    const v6 = JSON.parse(textRequestBody(fetchMock.mock.calls[0][1]));
    expect(v6.elements[0].user.userIds).toEqual([]);
  });

  it("takes each event's IPv4 address from its tags, else from data", async () => {
    await sendLinkedinEvents(
      'token',
      { purchase: 123 },
      [
        event({ tags: { ip_address: '198.51.100.7' } }),
        event({ id: 'event-2' }),
        // An IPv6 tag cannot be sent, so the IPv4 address in data still is.
        event({ id: 'event-3', tags: { ip_address: '2001:db8::1' } }),
      ],
      { ip_address: '203.0.113.7', email: 'a@b.co' }
    );
    const body = JSON.parse(textRequestBody(fetchMock.mock.calls[0][1]));
    const ips = body.elements.map((element: { user: { userIds: { idType: string }[] } }) =>
      element.user.userIds.filter(({ idType }) => idType === 'PLAINTEXT_IP_ADDRESS')
    );
    expect(ips).toEqual([
      [{ idType: 'PLAINTEXT_IP_ADDRESS', idValue: '198.51.100.7' }],
      [{ idType: 'PLAINTEXT_IP_ADDRESS', idValue: '203.0.113.7' }],
      [{ idType: 'PLAINTEXT_IP_ADDRESS', idValue: '203.0.113.7' }],
    ]);
    // The address still follows the email, as before.
    expect(body.elements[0].user.userIds.at(-1).idType).toBe('PLAINTEXT_IP_ADDRESS');

    fetchMock.mockClear();
    await sendLinkedinEvents(
      'token',
      { purchase: 123 },
      [event({ tags: { ip_address: '198.51.100.7' } })],
      {}
    );
    const tagOnly = JSON.parse(textRequestBody(fetchMock.mock.calls[0][1]));
    expect(tagOnly.elements[0].user.userIds).toEqual([
      { idType: 'PLAINTEXT_IP_ADDRESS', idValue: '198.51.100.7' },
    ]);
  });

  it('puts the first-party click id first among the user ids', async () => {
    await sendLinkedinEvents(
      'token',
      { purchase: 123 },
      [event({ tags: { li_fat_id: 'li-click-1' } })],
      { user_id: 'u1', email: 'a@b.co' }
    );

    const body = JSON.parse(textRequestBody(fetchMock.mock.calls[0][1]));
    const ids = body.elements[0].user.userIds;
    expect(ids[0]).toEqual({
      idType: 'LINKEDIN_FIRST_PARTY_ADS_TRACKING_UUID',
      idValue: 'li-click-1',
    });
    expect(ids.some((i: { idType: string }) => i.idType === 'SHA256_EMAIL')).toBe(true);
  });

  it('hashes the name into userInfo rather than sending it in the clear', async () => {
    await sendLinkedinEvents('token', { purchase: 123 }, [event()], {
      address: { first_name: "O'Brien", last_name: 'Lovelace', country: 'GB' },
    });

    const body = JSON.parse(textRequestBody(fetchMock.mock.calls[0][1]));
    const { userInfo } = body.elements[0].user;
    expect(userInfo.firstName).toBeUndefined();
    expect(userInfo.lastName).toBeUndefined();
    expect(userInfo.countryCode).toBe('GB');
    // Punctuation and case are normalized away, so "O'Brien" and "obrien" are one member.
    expect(userInfo.hashedFirstName).toBe(sha256('obrien'));
    expect(userInfo.hashedLastName).toBe(sha256('lovelace'));
  });

  it('normalizes case and padding out of an email before hashing it', async () => {
    await sendLinkedinEvents('token', { purchase: 123 }, [event()], {
      email: ' Ada@Example.COM ',
    });

    const body = JSON.parse(textRequestBody(fetchMock.mock.calls[0][1]));
    const [{ idType, idValue }] = body.elements[0].user.userIds;
    expect(idType).toBe('SHA256_EMAIL');
    expect(idValue).toBe(sha256('ada@example.com'));
  });

  it('drops an event with no identifier rather than failing the whole batch on it', async () => {
    // LinkedIn fails every element of a batch when one of them fails validation, so an
    // unmatchable event must not be allowed to travel with matchable ones.
    await sendLinkedinEvents('token', { purchase: 123 }, [event()], {});
    expect(fetchMock).not.toHaveBeenCalled();

    await sendLinkedinEvents('token', { purchase: 123 }, [event()], { user_id: 'u1' });
    const body = JSON.parse(textRequestBody(fetchMock.mock.calls[0][1]));
    expect(body.elements).toHaveLength(1);
    expect(body.elements[0].user).toMatchObject({ userIds: [], externalIds: ['u1'] });
  });

  it('sends nothing when no event matches the config', async () => {
    await sendLinkedinEvents('token', { purchase: 123 }, [event({ name: 'click' })], {});
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
