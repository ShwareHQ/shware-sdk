import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type GA4DataManagerEvent, createGoogleDataManager } from './index';

const credentials = {
  clientId: 'oauth-client',
  clientSecret: 'secret',
  refreshToken: 'refresh-token',
};
const ads = { customerId: '123-456-7890', conversionActionId: '123' };
const ga4 = { propertyId: '123456', measurementId: 'G-ABC123' };
const purchase: GA4DataManagerEvent = {
  transactionId: 'first',
  eventTimestamp: '2026-09-01T08:00:00+08:00',
  conversionValue: 25,
  currency: 'usd',
  cartData: { items: [{ itemId: 'sku', quantity: 1, unitPrice: 25 }] },
  eventName: 'purchase',
  userId: 'buyer',
  clientId: '123.456',
  additionalEventParameters: [{ parameterName: 'type', value: 'new_purchase' }],
};
const oauth = 'https://oauth2.googleapis.com/token';
const ingest = 'https://datamanager.googleapis.com/v1/events:ingest';
const fetchMock = vi.fn<typeof fetch>();
const token = (value = 'access') => Response.json({ access_token: value, expires_in: 3600 });
const receipt = () => Response.json({ requestId: 'receipt' });
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const uploads = () =>
  fetchMock.mock.calls
    .filter(([url]) => url === ingest)
    .map(([, init]) => JSON.parse(init?.body as string));
const refreshes = () => fetchMock.mock.calls.filter(([url]) => url === oauth);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-01T01:00:00Z'));
  fetchMock.mockReset().mockImplementation(async (url) => {
    if (url === oauth) return token();
    if (url === ingest) return receipt();
    throw new Error('Unexpected URL');
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('createGoogleDataManager', () => {
  it('normalizes each email before hashing, preserves non-Gmail aliases and caps identifiers at ten', async () => {
    const gdm = createGoogleDataManager(credentials);
    const email = [
      ' First.Last+tag@googlemail.com ',
      'First.Last+tag@company.com',
      'ada lovelace@example.com',
    ];
    await gdm.sendGoogleAdsEvents({
      ...ads,
      events: [
        { ...purchase, userData: { email, phone_number: ' +15551234567 ' } },
        {
          ...purchase,
          transactionId: 'many',
          userData: { email: Array.from({ length: 11 }, (_, i) => `u${i}@example.com`) },
        },
      ],
    });
    const [first, many] = uploads()[0].events;
    expect(first.userData.userIdentifiers).toEqual([
      { emailAddress: hash('firstlast@googlemail.com') },
      { emailAddress: hash('first.last+tag@company.com') },
      { emailAddress: hash('adalovelace@example.com') },
      { phoneNumber: hash('+15551234567') },
    ]);
    expect(many.userData.userIdentifiers).toHaveLength(10);
  });

  it('keeps GCLID with GBRAID and only uses WBRAID on its own', async () => {
    const gdm = createGoogleDataManager(credentials);
    await gdm.sendGoogleAdsEvents({
      ...ads,
      events: [
        { ...purchase, tags: { gclid: ' G ', gbraid: 'B', wbraid: 'W' } },
        { ...purchase, transactionId: 'next', tags: { gclid: 'G', wbraid: 'W' } },
        { ...purchase, transactionId: 'last', tags: { wbraid: 'W' } },
      ],
    });
    const [both, click, braid] = uploads()[0].events;
    expect(both.adIdentifiers).toEqual({ gclid: 'G', gbraid: 'B' });
    expect(click.adIdentifiers).toEqual({ gclid: 'G' });
    expect(braid.adIdentifiers).toEqual({ wbraid: 'W' });
  });

  it('keeps each buyer’s identifiers, cart and consent separate and strips GA4 fields from Ads', async () => {
    const gdm = createGoogleDataManager(credentials);
    const cartData = {
      items: [{ itemId: 'sku', merchantProductId: 'feed-sku', quantity: 1, unitPrice: 25 }],
    };
    const result = await gdm.sendGoogleAdsEvents({
      ...ads,
      loginAccountId: '987-654-3210',
      events: [
        {
          ...purchase,
          cartData,
          tags: { gclid: 'click' },
          userData: { email: 'A.B+shop@Gmail.com' },
        },
        {
          ...purchase,
          transactionId: 'second',
          userData: { email: 'other@example.org' },
          consent: { adPersonalization: 'CONSENT_DENIED' },
        },
        { ...purchase, transactionId: 'third', tags: { gbraid: 'gb', wbraid: 'wb' } },
        { ...purchase, transactionId: 'fourth', tags: { gclsrc: 'ds', gclid: 'wrong-engine' } },
      ],
    });
    expect(result).toEqual({
      requestId: 'receipt',
      submittedTransactionIds: ['first', 'second', 'third'],
      skippedTransactionIds: ['fourth'],
      skippedEvents: [{ transactionId: 'fourth', reason: 'missing_identifier', retryable: false }],
      fieldWarnings: [],
    });
    const common = {
      eventSource: 'WEB',
      eventTimestamp: '2026-09-01T00:00:00.000Z',
      currency: 'USD',
      conversionValue: 25,
    };
    expect(uploads()).toEqual([
      {
        destinations: [
          {
            operatingAccount: { accountType: 'GOOGLE_ADS', accountId: '1234567890' },
            loginAccount: { accountType: 'GOOGLE_ADS', accountId: '9876543210' },
            productDestinationId: '123',
          },
        ],
        validateOnly: false,
        encoding: 'HEX',
        events: [
          {
            ...common,
            cartData,
            transactionId: 'first',
            adIdentifiers: { gclid: 'click' },
            userData: { userIdentifiers: [{ emailAddress: hash('ab@gmail.com') }] },
          },
          {
            ...common,
            transactionId: 'second',
            userData: { userIdentifiers: [{ emailAddress: hash('other@example.org') }] },
            consent: { adPersonalization: 'CONSENT_DENIED' },
          },
          { ...common, transactionId: 'third', adIdentifiers: { gbraid: 'gb' } },
        ],
      },
    ]);
  });

  it('retains GA4-only fields and requires no Ads identifier or live receipt for validation', async () => {
    const gdm = createGoogleDataManager(credentials);
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(Response.json({ fieldWarnings: [{ field: 'events[0]' }] }));
    const result = await gdm.sendGA4Events({ ...ga4, events: [purchase], validateOnly: true });
    expect(result.submittedTransactionIds).toEqual([]);
    expect(result.fieldWarnings).toHaveLength(1);
    const property = { accountType: 'GOOGLE_ANALYTICS_PROPERTY', accountId: ga4.propertyId };
    expect(uploads()).toEqual([
      {
        destinations: [
          {
            operatingAccount: property,
            loginAccount: property,
            productDestinationId: ga4.measurementId,
          },
        ],
        events: [
          {
            ...purchase,
            currency: 'USD',
            eventTimestamp: '2026-09-01T00:00:00.000Z',
            eventSource: 'WEB',
          },
        ],
        encoding: 'HEX',
        validateOnly: true,
      },
    ]);
  });

  it('requires one GA4 web identifier, trims values and leaves braids to Ads', async () => {
    const gdm = createGoogleDataManager(credentials);
    const input = { ...purchase, clientId: ' ', userId: '', eventName: ' purchase ' };
    const result = await gdm.sendGA4Events({
      ...ga4,
      measurementId: 'g-abc123',
      events: [
        { ...input, transactionId: ' missing ', userData: { email: '  ' } },
        { ...input, transactionId: 'gb', tags: { gbraid: 'gb' } },
        { ...input, transactionId: 'wb', tags: { wbraid: 'wb' } },
        { ...input, transactionId: ' click ', tags: { gclid: ' click ', gbraid: 'gb' } },
        { ...input, transactionId: 'client', clientId: ' 1.2 ', tags: { wbraid: 'wb' } },
        { ...input, transactionId: 'user', userId: ' user ', conversionValue: 0 },
        { ...input, transactionId: 'mail', userData: { email: 'a@example.com' } },
      ],
    });
    expect(result.skippedTransactionIds).toEqual(['missing', 'gb', 'wb']);
    expect(result.submittedTransactionIds).toEqual(['click', 'client', 'user', 'mail']);
    const [body] = uploads();
    expect(body.destinations[0].productDestinationId).toBe('G-ABC123');
    const [click, client, user, mail] = body.events;
    expect(click).toMatchObject({ transactionId: 'click', eventName: 'purchase' });
    expect(click.adIdentifiers).toEqual({ gclid: 'click' });
    expect(click).not.toHaveProperty('userId');
    expect(click).not.toHaveProperty('clientId');
    expect(client.clientId).toBe('1.2');
    expect(client).not.toHaveProperty('adIdentifiers');
    expect(user).toMatchObject({ userId: 'user', conversionValue: 0 });
    expect(mail.userData.userIdentifiers).toEqual([{ emailAddress: hash('a@example.com') }]);
  });

  it('applies the 72-hour limit only to GA4 and avoids OAuth when every event is skipped', async () => {
    const gdm = createGoogleDataManager(credentials);
    const hour = 3600_000;
    const older = {
      ...purchase,
      transactionId: 'old',
      eventTimestamp: new Date(Date.now() - 73 * hour),
      tags: { gbraid: 'gb' },
    };
    const future = {
      ...purchase,
      transactionId: 'future',
      eventTimestamp: new Date(Date.now() + hour),
    };
    const recent = {
      ...purchase,
      transactionId: 'ok',
      eventTimestamp: new Date(Date.now() - 60 * hour),
    };
    const skipped = await gdm.sendGA4Events({ ...ga4, events: [older, future] });
    expect(skipped.skippedTransactionIds).toEqual(['old', 'future']);
    expect(skipped.skippedEvents).toEqual([
      { transactionId: 'old', reason: 'too_old', retryable: false },
      {
        transactionId: 'future',
        reason: 'future_timestamp',
        retryable: true,
        retryAt: future.eventTimestamp.toISOString(),
      },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
    const result = await gdm.sendGA4Events({ ...ga4, events: [older, recent] });
    expect(result.submittedTransactionIds).toEqual(['ok']);
    expect(result.skippedTransactionIds).toEqual(['old']);
    const adsResult = await gdm.sendGoogleAdsEvents({ ...ads, events: [older] });
    expect(adsResult.submittedTransactionIds).toEqual(['old']);
  });

  it('clamps GA4 clock skew through two minutes and preserves the source timestamps', async () => {
    const gdm = createGoogleDataManager(credentials);
    const now = Date.now();
    const dates = [-1, 0, 5000, 120000, 120001].map((delta) => new Date(now + delta));
    const events = dates.map((eventTimestamp, i) => ({
      ...purchase,
      transactionId: String(i),
      eventTimestamp,
    }));
    const result = await gdm.sendGA4Events({ ...ga4, events });
    expect(result.submittedTransactionIds).toEqual(['0', '1', '2', '3']);
    expect(result.skippedTransactionIds).toEqual(['4']);
    expect(result.skippedEvents).toEqual([
      {
        transactionId: '4',
        reason: 'future_timestamp',
        retryable: true,
        retryAt: new Date(now + 120001).toISOString(),
      },
    ]);
    expect(
      uploads()[0].events.map((event: { eventTimestamp: string }) => event.eventTimestamp)
    ).toEqual([-1, 0, 0, 0].map((delta) => new Date(now + delta).toISOString()));
    expect(dates.map((d) => d.getTime() - now)).toEqual([-1, 0, 5000, 120000, 120001]);
    vi.setSystemTime(now + 120001);
    const retry = await gdm.sendGA4Events({ ...ga4, events: events.slice(4) });
    expect(retry.submittedTransactionIds).toEqual(['4']);
    expect(retry.skippedEvents).toEqual([]);
  });

  it('does not suggest retrying a future order without a usable identifier', async () => {
    const gdm = createGoogleDataManager(credentials);
    const result = await gdm.sendGA4Events({
      ...ga4,
      validateOnly: true,
      events: [
        {
          ...purchase,
          transactionId: ' missing ',
          userId: undefined,
          clientId: undefined,
          eventTimestamp: new Date(Date.now() + 300000),
        },
        {
          ...purchase,
          transactionId: 'expired',
          eventTimestamp: new Date(Date.now() - 72 * 3600000),
        },
        purchase,
      ],
    });
    expect(result.skippedEvents).toEqual([
      { transactionId: 'missing', reason: 'missing_identifier', retryable: false },
      { transactionId: 'expired', reason: 'too_old', retryable: false },
    ]);
    expect(result.skippedTransactionIds).toEqual(['missing', 'expired']);
    expect(uploads()[0].events).toHaveLength(1);
  });

  it('normalizes Ads cart IDs and omitted transaction IDs', async () => {
    const gdm = createGoogleDataManager(credentials);
    const result = await gdm.sendGoogleAdsEvents({
      ...ads,
      events: [
        { ...purchase, transactionId: ' skip ' },
        {
          ...purchase,
          transactionId: ' order ',
          tags: { wbraid: 'W' },
          cartData: {
            items: [
              {
                itemId: ' sku ',
                merchantProductId: ' feed-sku ',
                quantity: 1,
                unitPrice: 25,
              },
            ],
          },
        },
      ],
    });
    expect(result.skippedTransactionIds).toEqual(['skip']);
    expect(result.submittedTransactionIds).toEqual(['order']);
    expect(uploads()[0].events[0].cartData.items[0]).toMatchObject({
      itemId: 'sku',
      merchantProductId: 'feed-sku',
    });
  });

  it.each(['2026-09-01T01:00:00', '2026-02-30T01:00:00Z', 'not a date', new Date(Number.NaN)])(
    'rejects an invalid or ambiguous event timestamp %s before OAuth',
    async (eventTimestamp) => {
      const gdm = createGoogleDataManager(credentials);
      await expect(
        gdm.sendGA4Events({ ...ga4, events: [purchase, { ...purchase, eventTimestamp }] })
      ).rejects.toThrow('events[1].eventTimestamp');
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('identifies negative amounts and malformed cart rows by input index', async () => {
    const gdm = createGoogleDataManager(credentials);
    const events = [purchase, { ...purchase, conversionValue: -1 }];
    await expect(gdm.sendGoogleAdsEvents({ ...ads, events })).rejects.toThrow(
      'events[1].conversionValue'
    );
    await expect(gdm.sendGA4Events({ ...ga4, events })).rejects.toThrow(
      'events[1].conversionValue'
    );
    await expect(
      gdm.sendGA4Events({
        ...ga4,
        events: [
          purchase,
          { ...purchase, cartData: { items: [{ itemId: 'invalid', quantity: 0, unitPrice: 9 }] } },
        ],
      })
    ).rejects.toThrow('events[1].cartData.items[0]');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does no I/O for empty or unmatchable batches', async () => {
    const gdm = createGoogleDataManager(credentials);
    const result = await gdm.sendGoogleAdsEvents({
      ...ads,
      events: [{ ...purchase, tags: { gclid: ' ' }, userData: { email: ' ' } }],
    });
    expect(result.skippedTransactionIds).toEqual(['first']);
    expect(result.submittedTransactionIds).toEqual([]);
    await gdm.sendGA4Events({ ...ga4, events: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shares one refresh across concurrent calls, renews early and isolates client instances', async () => {
    const gdm = createGoogleDataManager(credentials);
    const batch = { ...ga4, events: [purchase] };
    await Promise.all([
      gdm.sendGA4Events(batch),
      gdm.sendGoogleAdsEvents({
        ...ads,
        events: [{ ...purchase, tags: { _gcl_aw: 'GCL.1770000000.abc' } }],
        consent: { adUserData: 'CONSENT_GRANTED' },
        validateOnly: true,
      }),
    ]);
    expect(refreshes()).toHaveLength(1);
    expect(Object.fromEntries(refreshes()[0]?.[1]?.body as URLSearchParams)).toEqual({
      grant_type: 'refresh_token',
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
    });
    const ad = uploads().find((body) => body.validateOnly);
    expect(ad.destinations[0]).not.toHaveProperty('loginAccount');
    expect(ad.consent).toEqual({ adUserData: 'CONSENT_GRANTED' });
    expect(ad.events[0].adIdentifiers).toEqual({ gclid: 'abc' });
    await gdm.sendGA4Events(batch);
    expect(refreshes()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 3550_000);
    await gdm.sendGA4Events(batch);
    expect(refreshes()).toHaveLength(2);
    await createGoogleDataManager({ ...credentials, refreshToken: 'other' }).sendGA4Events(batch);
    expect(refreshes()).toHaveLength(3);
  });

  it('refreshes once on a 401 and resends the same payload', async () => {
    const unauthorized = new Response('denied', { status: 401 });
    fetchMock
      .mockResolvedValueOnce(token('expired'))
      .mockResolvedValueOnce(unauthorized)
      .mockResolvedValueOnce(token('new'));
    const gdm = createGoogleDataManager(credentials);
    await gdm.sendGA4Events({ ...ga4, events: [purchase] });
    expect(refreshes()).toHaveLength(2);
    expect(unauthorized.bodyUsed).toBe(true);
    expect(uploads()[0]).toEqual(uploads()[1]);
    expect(fetchMock.mock.calls[3]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer new' });
  });

  it('stops after a second 401 and drops the rejected token', async () => {
    const gdm = createGoogleDataManager(credentials);
    const batch = { ...ga4, events: [purchase] };
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(gdm.sendGA4Events(batch)).rejects.toMatchObject({ status: 401 });
    expect(uploads()).toHaveLength(2);
    await gdm.sendGA4Events(batch);
    expect(refreshes()).toHaveLength(3);
  });

  it.each(['invalid_grant', 'invalid_client'])('preserves OAuth error %s only', async (error) => {
    const gdm = createGoogleDataManager(credentials);
    fetchMock.mockResolvedValueOnce(
      Response.json({ error, error_description: 'private-token' }, { status: 400 })
    );
    await expect(gdm.sendGA4Events({ ...ga4, events: [purchase] })).rejects.toMatchObject({
      status: 400,
      body: JSON.stringify({ operation: 'token refresh', error }),
    });
  });

  it('retains only safe RPC status, field paths and reason codes on rejection', async () => {
    const gdm = createGoogleDataManager(credentials);
    const response = Response.json(
      {
        error: {
          status: 'INVALID_ARGUMENT',
          message: 'buyer@example.org',
          details: [
            {
              fieldViolations: [
                {
                  field: 'events.events[0].event_timestamp',
                  reason: 'EVENT_TIME_INVALID',
                  description: 'private',
                },
                { field: 'events[1].cartData.items[0].quantity', reason: 'INVALID_NUMBER_FORMAT' },
                { field: 'private@example.org', reason: 'unsafe-message' },
              ],
            },
          ],
        },
      },
      { status: 400 }
    );
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(response);
    await expect(gdm.sendGA4Events({ ...ga4, events: [purchase] })).rejects.toMatchObject({
      status: 400,
      body: JSON.stringify({
        operation: 'events.ingest',
        status: 'INVALID_ARGUMENT',
        fieldViolations: [
          { field: 'events.events[0].event_timestamp', reason: 'EVENT_TIME_INVALID' },
          { field: 'events[1].cartData.items[0].quantity', reason: 'INVALID_NUMBER_FORMAT' },
        ],
      }),
    });
    expect(response.bodyUsed).toBe(true);
  });

  it('always returns a JSON error body when Google supplies no safe diagnostics', async () => {
    const gdm = createGoogleDataManager(credentials);
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(
      Response.json(
        {
          error: {
            message: 'private',
            details: [{ fieldViolations: [{ description: 'hidden' }] }],
          },
        },
        { status: 400 }
      )
    );
    await expect(gdm.sendGA4Events({ ...ga4, events: [purchase] })).rejects.toMatchObject({
      body: JSON.stringify({ operation: 'events.ingest' }),
    });
  });

  it('does not retain a failed refresh or leak response contents', async () => {
    const gdm = createGoogleDataManager(credentials);
    fetchMock.mockResolvedValueOnce(new Response('secret', { status: 400 }));
    const batch = { ...ga4, events: [purchase] };
    await expect(gdm.sendGA4Events(batch)).rejects.toMatchObject({
      body: JSON.stringify({ operation: 'token refresh' }),
    });
    await expect(gdm.sendGA4Events(batch)).resolves.toMatchObject({ requestId: 'receipt' });
  });

  it('surfaces an Ads failure without leaking user data or blocking GA4 and rejects a missing live receipt', async () => {
    const gdm = createGoogleDataManager(credentials);
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(new Response('customer@example.com', { status: 403 }));
    await expect(
      gdm.sendGoogleAdsEvents({ ...ads, events: [{ ...purchase, tags: { wbraid: 'W' } }] })
    ).rejects.toMatchObject({ body: JSON.stringify({ operation: 'events.ingest' }) });
    const batch = { ...ga4, events: [purchase] };
    await expect(gdm.sendGA4Events(batch)).resolves.toMatchObject({
      submittedTransactionIds: ['first'],
    });
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await expect(gdm.sendGA4Events(batch)).rejects.toThrow(/receipt/);
  });

  it('rejects invalid destinations, values and oversized batches before OAuth', async () => {
    const gdm = createGoogleDataManager(credentials);
    await expect(
      gdm.sendGoogleAdsEvents({ ...ads, customerId: 'bad', events: [purchase] })
    ).rejects.toThrow(/account ID/);
    await expect(
      gdm.sendGA4Events({ ...ga4, events: [{ ...purchase, conversionValue: Number.NaN }] })
    ).rejects.toThrow(/value/);
    await expect(
      gdm.sendGA4Events({ ...ga4, events: Array.from({ length: 2001 }, () => purchase) })
    ).rejects.toThrow(/2000/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
