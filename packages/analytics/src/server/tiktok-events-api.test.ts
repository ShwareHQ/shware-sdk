import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrackEvent } from '../track/types';
import { ConversionsApiError } from './conversions-api-error';
import {
  type CreateTikTokEventsDTO,
  getServerEvent,
  sendEvents,
  tiktokConversions,
} from './tiktok-events-api';

const CREATED_AT = '2026-12-20T10:00:00.500Z';
const PAGE = 'https://shop.example/checkout/done';

// oxlint-disable-next-line @typescript-eslint/no-explicit-any
function event(partial: Partial<TrackEvent<any>> = {}): TrackEvent<any> {
  return {
    id: 'event-1',
    name: 'purchase',
    tags: { page_location: PAGE },
    visitor_id: 'v1',
    session_id: 's1',
    platform: 'web',
    environment: 'production',
    properties: {
      value: 42,
      currency: 'usd',
      transaction_id: 'order-1',
      items: [{ item_id: 'sku-1', item_name: 'One', item_brand: 'Acme', price: 21, quantity: 2 }],
    },
    created_at: CREATED_AT,
    ...partial,
  };
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const ok = () => new Response('{"code":0,"message":"OK","request_id":"r1","data":{}}');

const fetchMock = vi.fn<typeof globalThis.fetch>();

function sent(call = 0) {
  const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
  return { url, init, body: JSON.parse(init.body as string) as CreateTikTokEventsDTO };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-20T10:01:00Z'));
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => ok());
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('getServerEvent', () => {
  it('builds the documented web event', () => {
    const tags = {
      page_location: PAGE,
      page_referrer: 'https://shop.example/cart',
      ttclid: 'E.C.P.click',
      _ttp: 'ttp-1',
      language: 'en-US',
      ip_address: '203.0.113.1',
      user_agent: 'Mozilla/5.0',
    };
    const data = {
      user_id: ' user_123 ',
      email: ' ALICE_abc@gmail.com ',
      phone_number: '(+1)2133734253',
    };

    expect(getServerEvent(event({ tags }), data)).toEqual({
      event: 'Purchase',
      event_time: 1797760800,
      event_id: 'event-1',
      user: {
        ttclid: 'E.C.P.click',
        // The hashes of TikTok's own examples for these inputs.
        email: ['848a771458438fc2ec420560d769fb9b9b86851ee338ec56517baabd79d3bb4f'],
        phone: ['9f7ec22d72092cd3c0b58726ed9c2d91b92e51a3f29837508fb2948bb22dd2fd'],
        external_id: ['80fba0ae1c48e3978e43e4efc365e14e12ea0c830ba8ba5b9a2dafc7e3f2ab8b'],
        ttp: 'ttp-1',
        ip: '203.0.113.1',
        user_agent: 'Mozilla/5.0',
        locale: 'en-US',
      },
      properties: {
        currency: 'USD',
        value: 42,
        order_id: 'order-1',
        content_type: 'product',
        content_ids: ['sku-1'],
        num_items: 2,
        contents: [
          {
            content_id: 'sku-1',
            content_name: 'One',
            content_category: undefined,
            brand: 'Acme',
            price: 21,
            quantity: 2,
          },
        ],
      },
      page: { url: PAGE, referrer: 'https://shop.example/cart' },
    });
  });

  it('takes the click id from the cookie on a page whose URL has none', () => {
    const later = event({ tags: { page_location: PAGE, _ttclid: 'FROM_COOKIE' } });
    expect(getServerEvent(later, {})?.user.ttclid).toBe('FROM_COOKIE');

    const landing = event({ tags: { page_location: PAGE, ttclid: 'URL', _ttclid: 'EARLIER' } });
    expect(getServerEvent(landing, {})?.user.ttclid).toBe('URL');
  });

  it('hashes every distinct email and phone number, and drops an unusable number', () => {
    const user = getServerEvent(event(), {
      email: ['a@x.io', 'A@x.io ', 'b@x.io'],
      phone_number: ['+1 (213) 373-4253', '0044 20 7946 0958', 'call me'],
    })?.user;

    expect(user?.email).toEqual([sha256('a@x.io'), sha256('b@x.io')]);
    expect(user?.phone).toEqual([sha256('+12133734253'), sha256('+442079460958')]);
  });

  it('sends the idempotency key as the event id when the event has one', () => {
    const tags = { page_location: PAGE, idempotency_key: 'key-1' };
    expect(getServerEvent(event({ tags }), {})?.event_id).toBe('key-1');
  });

  it('never stamps an event later than now', () => {
    const ahead = event({ created_at: '2026-12-20T10:05:00Z' });
    expect(getServerEvent(ahead, {})?.event_time).toBe(Date.parse('2026-12-20T10:01:00Z') / 1000);
  });

  it('reports an unmapped event under its own name, with no empty properties', () => {
    const custom = getServerEvent(event({ name: 'onboarding_completed', properties: {} }), {});
    expect(custom?.event).toBe('onboarding_completed');
    expect(custom).toHaveProperty('properties', undefined);
  });

  it('sends no placeholder or oversized click id, and falls back to the cookie', () => {
    const ttclid = (tags: object) =>
      getServerEvent(event({ tags: { page_location: PAGE, ...tags } }), {})?.user.ttclid;

    expect(ttclid({ ttclid: '__CLICKID__' })).toBeUndefined();
    expect(ttclid({ ttclid: 'x'.repeat(1001) })).toBeUndefined();
    expect(ttclid({ ttclid: '__CLICKID__', _ttclid: 'REAL' })).toBe('REAL');
    expect(ttclid({ _ttclid: '__CLICKID__' })).toBeUndefined();
  });

  it('leaves out what is not a website event', () => {
    expect(getServerEvent(event({ platform: 'ios' }), {})).toBeUndefined();
    expect(getServerEvent(event({ platform: 'unknown' }), {})).toBeUndefined();
    expect(getServerEvent(event(), {}, 'offline')).toBeUndefined();
    // `page.url` is required: without it the API refuses the whole request.
    expect(getServerEvent(event({ tags: {} }), {})).toBeUndefined();
  });
});

describe('sendEvents', () => {
  it('POSTs the batch under the pixel with the access token header', async () => {
    await sendEvents('token', 'CPIXEL', [event({ name: 'session_start' }), event()], {}, 'TEST1');

    const { url, init, body } = sent();
    expect(url).toBe('https://business-api.tiktok.com/open_api/v1.3/event/track/');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      'Access-Token': 'token',
      'Content-Type': 'application/json',
    });
    expect(body).toMatchObject({
      event_source: 'web',
      event_source_id: 'CPIXEL',
      test_event_code: 'TEST1',
    });
    expect(body.data.map((e) => e.event)).toEqual(['Purchase']); // session_start filtered out
  });

  it('sends no test event code unless given one', async () => {
    await sendEvents('token', 'CPIXEL', [event()]);
    expect(sent().body).not.toHaveProperty('test_event_code');
  });

  it('makes no request when no event is left', async () => {
    await sendEvents('token', 'CPIXEL', [
      event({ name: 'user_engagement' }),
      event({ platform: 'android' }),
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('splits a batch at the 1,000 events a request may carry', async () => {
    const events = Array.from({ length: 1001 }, (_, i) => event({ id: `e-${i}` }));
    await sendEvents('token', 'CPIXEL', events);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sent(0).body.data).toHaveLength(1000);
    expect(sent(1).body.data.map((e) => e.event_id)).toEqual(['e-1000']);
  });

  it('leaves out an event whose time cannot be read, which would fail the whole request', async () => {
    await sendEvents('token', 'CPIXEL', [event({ id: 'bad', created_at: '' }), event()]);

    const { data } = sent().body;
    expect(data.map((e) => e.event_id)).toEqual(['event-1']);
    expect(data[0].event_time).toBe(1797760800);
  });

  it("retries TikTok's rate limit, which it answers with a 401", async () => {
    const limited = '{"code":40100,"message":"Too many requests.","request_id":"r"}';
    fetchMock.mockImplementationOnce(async () => new Response(limited, { status: 401 }));

    const sending = sendEvents('token', 'CPIXEL', [event()]);
    await vi.runAllTimersAsync();
    await sending;

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry a 401 for a missing access token', async () => {
    const refused = '{"code":40104,"message":"Access token is empty.","request_id":"r"}';
    fetchMock.mockImplementation(async () => new Response(refused, { status: 401 }));

    await expect(sendEvents('', 'CPIXEL', [event()])).rejects.toMatchObject({
      status: 401,
      body: refused,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws the refusal, without the access token', async () => {
    const refusal = '{"code":40002,"message":"Invalid value for data.0.event_id","request_id":"r"}';
    fetchMock.mockImplementation(async () => new Response(refusal, { status: 400 }));

    const error = await sendEvents('secret-token', 'CPIXEL', [event()]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConversionsApiError);
    expect(error).toMatchObject({ platform: 'tiktok', status: 400, body: refusal });
    expect((error as Error).message).not.toContain('secret-token');
  });

  it('reads a 200 carrying an error code as the refusal it is', async () => {
    const refusal = '{"code":40001,"message":"No permission.","request_id":"r"}';
    fetchMock.mockImplementation(async () => new Response(refusal, { status: 200 }));

    await expect(sendEvents('token', 'CPIXEL', [event()])).rejects.toMatchObject({
      platform: 'tiktok',
      status: 200,
      body: refusal,
    });
  });
});

describe('tiktokConversions', () => {
  it("sends TikTok's standard events and customEvents, nothing else", async () => {
    const names = ['purchase', 'sign_up', 'add_to_cart', 'onboarding_completed', 'button_clicked'];
    const destination = tiktokConversions({
      accessToken: 't',
      pixelId: 'CPIXEL',
      customEvents: ['onboarding_completed'],
    });
    await destination.send(
      names.map((name) => event({ id: name, name, properties: undefined })),
      {}
    );

    expect(sent().body.data.map((e) => e.event)).toEqual([
      'Purchase',
      'CompleteRegistration',
      'AddToCart',
      'onboarding_completed',
    ]);
  });

  it('makes no request when nothing is left', async () => {
    const destination = tiktokConversions({ accessToken: 't', pixelId: 'CPIXEL' });
    await destination.send([event({ name: 'button_clicked' })], {});
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
