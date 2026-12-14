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
    vi.useFakeTimers({ toFake: ['Date'] });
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
    fetchMock
      .mockResolvedValueOnce(token('expired'))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(token('new'));
    const gdm = createGoogleDataManager(credentials);
    await gdm.sendGA4Events({ ...ga4, events: [purchase] });
    expect(refreshes()).toHaveLength(2);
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

  it('does not retain a failed refresh or leak response contents', async () => {
    const gdm = createGoogleDataManager(credentials);
    fetchMock.mockResolvedValueOnce(new Response('secret', { status: 400 }));
    const batch = { ...ga4, events: [purchase] };
    await expect(gdm.sendGA4Events(batch)).rejects.toThrow(/token refresh$/);
    await expect(gdm.sendGA4Events(batch)).resolves.toMatchObject({ requestId: 'receipt' });
  });

  it('surfaces an Ads failure without leaking user data or blocking GA4 and rejects a missing live receipt', async () => {
    const gdm = createGoogleDataManager(credentials);
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(new Response('customer@example.com', { status: 403 }));
    await expect(
      gdm.sendGoogleAdsEvents({ ...ads, events: [{ ...purchase, tags: { wbraid: 'W' } }] })
    ).rejects.toThrow(/events.ingest$/);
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
