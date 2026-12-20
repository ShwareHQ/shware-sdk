// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Link } from '../link/index';

const fetchMock = vi.fn<typeof globalThis.fetch>();

async function load() {
  vi.stubGlobal('fetch', fetchMock);
  const { baseOptions, memoryStorage, jsonResponse } = await import('../test/setup');
  const storage = memoryStorage();
  const setup = await import('../setup/index');
  setup.setupAnalytics(baseOptions({ storage }));
  const web = await import('./index');
  // `web` exports its own `storage`; ours goes under a distinct name.
  return { memory: storage, jsonResponse, ...web };
}

function link(partial: Partial<Link>): Link {
  return {
    id: 'l1',
    created_at: '2026-01-01T00:00:00Z',
    name: 'test',
    url: 'x',
    ...partial,
  } as Link;
}

beforeEach(() => {
  vi.resetModules();
  fetchMock.mockReset();
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('getTags', () => {
  it('reports the page it runs on', async () => {
    const { getTags } = await load();
    window.history.replaceState(null, '', '/pricing?q=1');
    document.title = 'Pricing';

    const tags = await getTags();

    expect(tags.page_location).toBe(window.location.href);
    expect(tags.page_location).toContain('/pricing?q=1');
    expect(tags.page_title).toBe('Pricing');
    expect(tags.device_id).toBeTruthy();
    expect(tags.screen_resolution).toMatch(/^\d+x\d+$/);
  });

  it('gives every event of a page load the same page_load_id and a navigation a new one', async () => {
    const { getTags } = await load();
    window.history.replaceState(null, '', '/pricing');

    const first = await getTags();
    const second = await getTags();
    expect(first.page_load_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(second.page_load_id).toBe(first.page_load_id);

    // A hash change or a tracking-parameter cleanup sends no page_view: the same page load.
    window.history.replaceState(null, '', '/pricing?utm_source=bing&msclkid=abc');
    expect((await getTags()).page_load_id).toBe(first.page_load_id);
    window.history.replaceState(null, '', '/pricing#faq');
    expect((await getTags()).page_load_id).toBe(first.page_load_id);

    // A query change is a page view, and so a new page load.
    window.history.replaceState(null, '', '/pricing?plan=pro');
    const withQuery = await getTags();
    expect(withQuery.page_load_id).not.toBe(first.page_load_id);

    // A route change is a new page load; returning to the path is another one, not the first.
    window.history.replaceState(null, '', '/checkout');
    const third = await getTags();
    expect(third.page_load_id).not.toBe(withQuery.page_load_id);
    window.history.replaceState(null, '', '/pricing');
    expect((await getTags()).page_load_id).not.toBe(first.page_load_id);
  });

  it("takes document.referrer for the document's first page and the previous page after", async () => {
    vi.spyOn(document, 'referrer', 'get').mockReturnValue('https://www.google.com/');
    const { getTags, getPageReferrer } = await load();
    window.history.replaceState(null, '', '/?utm_source=bing');

    expect((await getTags()).page_referrer).toBe('https://www.google.com/');
    // A tracking-parameter cleanup or a hash change is the same page: its referrer stays.
    window.history.replaceState(null, '', '/#faq');
    expect((await getTags()).page_referrer).toBe('https://www.google.com/');

    // An in-app navigation: the previous page, as its URL last was, not the site the visit came from.
    window.history.replaceState(null, '', '/pricing');
    expect((await getTags()).page_referrer).toBe('http://localhost:3000/#faq');
    expect(getPageReferrer()).toBe('http://localhost:3000/#faq');
    window.history.replaceState(null, '', '/pricing?plan=pro');
    expect(getPageReferrer()).toBe('http://localhost:3000/pricing');
  });

  it('strips credential parameters from page_location and page_referrer', async () => {
    vi.spyOn(document, 'referrer', 'get').mockReturnValue(
      'https://accounts.example.com/authorize?client_id=c&state=s1'
    );
    const { getTags, getPageLocation } = await load();
    window.history.replaceState(null, '', '/callback?code=abc&state=xyz&utm_source=x');

    const tags = await getTags();
    expect(tags.page_location).toBe('http://localhost:3000/callback?utm_source=x');
    expect(getPageLocation()).toBe('http://localhost:3000/callback?utm_source=x');
    expect(tags.page_referrer).toBe('https://accounts.example.com/authorize?client_id=c');
    expect(tags.utm_source).toBe('x');

    // The next page's referrer is the redacted URL too.
    window.history.replaceState(null, '', '/account');
    expect((await getTags()).page_referrer).toBe('http://localhost:3000/callback?utm_source=x');
  });

  it('reports no referrer for a first page opened directly', async () => {
    const { getTags } = await load();
    expect((await getTags()).page_referrer).toBeUndefined();
  });

  it('reads ad click ids from the query string', async () => {
    const { getTags } = await load();
    window.history.replaceState(
      null,
      '',
      '/?gclid=G123&fbclid=F456&wbraid=W1&gbraid=B1&utm_source=google'
    );

    const tags = await getTags();

    expect(tags).toMatchObject({
      gclid: 'G123',
      fbclid: 'F456',
      wbraid: 'W1',
      gbraid: 'B1',
      utm_source: 'google',
    });
  });

  it("reads Snapchat's ScCid as it is spelled, and OpenAI's and Pinterest's click ids", async () => {
    const { getTags } = await load();
    window.history.replaceState(null, '', '/?ScCid=S1&oppref=O1&epik=E1');

    expect(await getTags()).toMatchObject({ ScCid: 'S1', oppref: 'O1', epik: 'E1' });
  });

  it("reads the search ads' network and match type from the final URL suffix", async () => {
    const { getTags } = await load();
    window.history.replaceState(null, '', '/?gclid=G1&utm_medium=cpc&network=s&match_type=a');

    expect(await getTags()).toMatchObject({ gclid: 'G1', network: 's', match_type: 'a' });
  });

  it('keeps the ad cookies under their own names, apart from the URL click ids', async () => {
    const { getTags } = await load();
    const cookies = {
      _fbp: 'fb.1.1700000000000.987654',
      _fbc: 'fb.1.1700000000000.CLK1',
      _gcl_aw: 'GCL.1700000000.G_FROM_COOKIE',
      _gcl_gb: 'GCL.1700000000.W_FROM_COOKIE',
      _uetmsclkid: '_uetdd4afcccb1c94a4cad9544dd7e5006ab',
      _rdt_uuid: '1700000000000.7c73f2ae-a433-4d7b-9838-f467da98f48e',
      _rdt_cid: 'RDT_FROM_COOKIE',
      __oppref: 'OPP_FROM_COOKIE',
      __obref: '123e4567-e89b-42d3-a456-426614174000',
      _ttp: 'UqBuLHl7TuWsDXUu-ViOGOLA5YP',
    };
    for (const [name, value] of Object.entries(cookies)) document.cookie = `${name}=${value}`;
    // The Insight Tag's cookie has the URL parameter's name.
    document.cookie = 'li_fat_id=LI_FROM_COOKIE';
    // So has TikTok's click cookie.
    document.cookie = 'ttclid=TT_FROM_COOKIE';

    const tags = await getTags();

    expect(tags).toMatchObject({
      ...cookies,
      _li_fat_id: 'LI_FROM_COOKIE',
      _ttclid: 'TT_FROM_COOKIE',
    });
    // A cookie never stands in for a click id: those name the visit's channel.
    for (const key of [
      'fbclid',
      'gclid',
      'wbraid',
      'msclkid',
      'rdt_cid',
      'li_fat_id',
      'oppref',
      'ttclid',
    ]) {
      expect(tags).not.toHaveProperty(key, expect.anything());
    }
    expect(tags).not.toHaveProperty('fbc', expect.anything());
    expect(tags).not.toHaveProperty('fbp', expect.anything());
    expect(tags).not.toHaveProperty('rdt_uuid', expect.anything());

    window.history.replaceState(null, '', '/?rdt_cid=RDT_FROM_URL&li_fat_id=LI_FROM_URL');
    const landing = await getTags();
    expect(landing).toMatchObject({
      rdt_cid: 'RDT_FROM_URL',
      _rdt_cid: 'RDT_FROM_COOKIE',
      li_fat_id: 'LI_FROM_URL',
      _li_fat_id: 'LI_FROM_COOKIE',
    });

    for (const name of [...Object.keys(cookies), 'li_fat_id', 'ttclid']) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    }
  });

  it('snapshots the page before awaiting the link lookup', async () => {
    const { getTags, jsonResponse } = await load();
    window.history.replaceState(null, '', '/landing?s=abc');
    let resolveLink!: (r: Response) => void;
    fetchMock.mockReturnValue(
      new Promise((r) => {
        resolveLink = r;
      })
    );

    const pending = getTags();
    // The SPA navigates while the link request is in flight.
    window.history.replaceState(null, '', '/next-page');
    resolveLink(jsonResponse(link({ utm_source: 'newsletter' })));
    const tags = await pending;

    expect(tags.page_location).toContain('/landing?s=abc');
    expect(tags.utm_source).toBe('newsletter');
  });

  it('the link outranks the query string for utm params', async () => {
    const { getTags, jsonResponse } = await load();
    window.history.replaceState(null, '', '/?s=abc&utm_source=url-param');
    fetchMock.mockResolvedValue(jsonResponse(link({ utm_source: 'from-link' })));

    expect((await getTags()).utm_source).toBe('from-link');
  });

  it('fetches the link once per page, not once per event', async () => {
    const { getTags, jsonResponse } = await load();
    window.history.replaceState(null, '', '/?s=abc');
    fetchMock.mockResolvedValue(jsonResponse(link({})));

    await getTags();
    await getTags();
    await getTags();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('remembers that an id names no link, instead of asking again for every event', async () => {
    const { getTags, jsonResponse } = await load();
    window.history.replaceState(null, '', '/?s=abc');
    fetchMock.mockResolvedValue(jsonResponse('gone', 404));

    expect((await getTags()).utm_source).toBeUndefined();
    expect((await getTags()).utm_source).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a link lookup that failed for a reason other than the link', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getTags, jsonResponse } = await load();
    window.history.replaceState(null, '', '/?s=abc');
    // The first lookup fails outright: the retrying `fetch` sees a 503 on every attempt.
    fetchMock
      .mockResolvedValueOnce(jsonResponse('down', 503))
      .mockResolvedValueOnce(jsonResponse('down', 503))
      .mockResolvedValueOnce(jsonResponse('down', 503))
      .mockResolvedValueOnce(jsonResponse('down', 503))
      .mockResolvedValue(jsonResponse(link({ utm_source: 'recovered' })));

    const first = getTags();
    await vi.advanceTimersByTimeAsync(10_000); // ride out the retry backoff
    expect((await first).utm_source).toBeUndefined();
    expect((await getTags()).utm_source).toBe('recovered');
    vi.useRealTimers();
  });
});

describe('getDeviceId', () => {
  it('is stable across calls, via the configured storage', async () => {
    const { getDeviceId, memory } = await load();
    const id = getDeviceId();
    expect(getDeviceId()).toBe(id);
    expect(memory.map.get('device_id')).toBe(id);
  });
});

describe('storage', () => {
  it('round-trips through localStorage', async () => {
    const { storage } = await load();
    storage.setItem('k', 'v');
    expect(storage.getItem('k')).toBe('v');
    expect(window.localStorage.getItem('k')).toBe('v');
  });

  it('falls back to memory when localStorage throws', async () => {
    const { storage } = await load();
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });

    storage.setItem('k', 'v');
    expect(storage.getItem('k')).toBe('v');

    spy.mockRestore();
    getSpy.mockRestore();
  });
});
