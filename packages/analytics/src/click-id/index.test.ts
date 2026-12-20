import { describe, expect, it } from 'vitest';
import {
  FBC_COOKIE,
  GCL_AW_COOKIE,
  GCL_GB_COOKIE,
  RDT_CID_COOKIE,
  TTCLID_COOKIE,
  UET_MSCLKID_COOKIE,
  formatMsclkid,
  formatUetMsclkid,
  isPlaceholderFbclid,
  isTtclid,
  parseFbc,
  parseGcl,
  parseUetMsclkid,
  resolveClickIdCookies,
  toSetCookieHeaders,
} from './index';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-01-01T00:00:00Z').getTime();

function fbcCookie(url: string, cookieHeader = '', now = NOW, extra = {}) {
  const { cookies, fbc } = resolveClickIdCookies({
    domain: null,
    url,
    cookieHeader,
    now,
    ...extra,
  });
  return { cookie: cookies.find((c) => c.name === FBC_COOKIE), fbc, cookies };
}

describe('parseFbc', () => {
  it('parses a well-formed value', () => {
    expect(parseFbc(`fb.1.${NOW}.ABC123`, NOW)).toEqual({
      raw: `fb.1.${NOW}.ABC123`,
      creationTime: NOW,
      fbclid: 'ABC123',
    });
  });

  it("reads the fbclid apart from Meta's appendix and keeps the value whole", () => {
    expect(parseFbc(`fb.1.${NOW}.ABC123.AQAAAAAA`, NOW)).toEqual({
      raw: `fb.1.${NOW}.ABC123.AQAAAAAA`,
      creationTime: NOW,
      fbclid: 'ABC123',
    });
  });

  it.each([
    ['empty', ''],
    ['garbage', 'not-an-fbc'],
    ['wrong prefix', `xx.1.${NOW}.ABC`],
    ['missing fbclid', `fb.1.${NOW}.`],
    ['empty appendix', `fb.1.${NOW}.ABC.`],
    ['too many segments', `fb.1.${NOW}.A.B.C`],
    ['seconds-precision creationTime', 'fb.1.1767225600.ABC'],
    ['non-numeric creationTime', 'fb.1.nope.ABC'],
    ['future creationTime', `fb.1.${NOW + 2 * DAY_MS}.ABC`],
  ])('rejects %s', (_label, value) => {
    expect(parseFbc(value, NOW)).toBeUndefined();
  });
});

describe('isPlaceholderFbclid', () => {
  it.each(['fbclid', 'FBCLID', 'Fbclid'])('excludes %j', (value) => {
    expect(isPlaceholderFbclid(value)).toBe(true);
  });

  // Meta documents no length or character set, so nothing else is guessed to be fake.
  it.each([
    'ABC123',
    'test',
    'a',
    'fbclid1',
    'IwAR2F4-dbP0l7Mn1IawQQGCINEz7PYXQvwjNwB_qa2ofrHyiLjcbCRxTDMgk',
  ])('lets %j through', (value) => {
    expect(isPlaceholderFbclid(value)).toBe(false);
  });
});

describe('resolveClickIdCookies — _fbc', () => {
  it('builds a fresh fbc from a new fbclid with a 90-day window', () => {
    const { cookie, fbc } = fbcCookie('https://shware.io/?fbclid=ABC123');
    expect(cookie).toMatchObject({
      name: '_fbc',
      value: `fb.1.${NOW}.ABC123`,
      maxAge: (90 * DAY_MS) / 1000,
    });
    expect(fbc).toBe(`fb.1.${NOW}.ABC123`);
  });

  it('does not rewrite the value when the same fbclid returns in the URL (preserves creationTime)', () => {
    const existing = `fb.1.${NOW}.ABC123`;
    const later = NOW + 30 * DAY_MS;
    const { cookie, fbc } = fbcCookie(
      'https://shware.io/?fbclid=ABC123',
      `_fbc=${existing}`,
      later
    );
    // Same fbclid → the value and creationTime survive; the default refresh re-issues it
    // unchanged at its remaining lifetime.
    expect(cookie).toMatchObject({ value: existing, maxAge: ((90 - 30) * DAY_MS) / 1000 });
    expect(fbc).toBe(existing);
  });

  it('opens a new window when a different fbclid arrives', () => {
    const later = NOW + 30 * DAY_MS;
    const { cookie, fbc } = fbcCookie(
      'https://shware.io/?fbclid=XYZ',
      `_fbc=fb.1.${NOW}.ABC123`,
      later
    );
    expect(cookie?.value).toBe(`fb.1.${later}.XYZ`);
    expect(cookie?.maxAge).toBe((90 * DAY_MS) / 1000);
    expect(fbc).toBe(`fb.1.${later}.XYZ`);
  });

  it('re-issues a valid cookie unchanged at remaining lifetime by default (ITP self-heal)', () => {
    const existing = `fb.1.${NOW}.ABC123`;
    const later = NOW + 10 * DAY_MS;
    const { cookie, fbc } = fbcCookie('https://shware.io/', `_fbc=${existing}`, later);
    expect(cookie?.value).toBe(existing);
    expect(cookie?.maxAge).toBe(((90 - 10) * DAY_MS) / 1000);
    expect(fbc).toBe(existing);
  });

  it('treats a cookie with an appendix as the same click, and re-issues it byte-identical', () => {
    const existing = `fb.1.${NOW}.ABC123.AQAAAAAA`;
    const { cookie, fbc } = fbcCookie(
      'https://shware.io/?fbclid=ABC123',
      `_fbc=${existing}`,
      NOW + DAY_MS
    );
    expect(cookie).toMatchObject({ value: existing, maxAge: (89 * DAY_MS) / 1000 });
    expect(fbc).toBe(existing);
  });

  it('leaves a valid same-fbclid cookie untouched with refresh: false (strict Meta conditional-write), but exposes fbc', () => {
    const existing = `fb.1.${NOW}.ABC123`;
    const later = NOW + 10 * DAY_MS;
    const { cookie, fbc } = fbcCookie('https://shware.io/', `_fbc=${existing}`, later, {
      refresh: false,
    });
    expect(cookie).toBeUndefined();
    expect(fbc).toBe(existing);
  });

  it('preserves a foreign subdomainIndex when refreshing (e.g. Pixel-set fb.2.*)', () => {
    const existing = `fb.2.${NOW}.PIXEL`;
    const { cookie } = fbcCookie('https://shware.io/', `_fbc=${existing}`, NOW + DAY_MS);
    expect(cookie?.value).toBe(existing);
  });

  it('deletes an expired (>90d) cookie instead of forwarding it', () => {
    const old = NOW - 100 * DAY_MS;
    const { cookie, fbc } = fbcCookie('https://shware.io/', `_fbc=fb.1.${old}.OLD`);
    expect(cookie).toMatchObject({ value: '', maxAge: 0 });
    expect(fbc).toBeUndefined();
  });

  it('deletes a malformed leftover cookie', () => {
    const { cookie, fbc } = fbcCookie('https://shware.io/', '_fbc=broken');
    expect(cookie).toMatchObject({ value: '', maxAge: 0 });
    expect(fbc).toBeUndefined();
  });

  it('rebuilds when a fresh fbclid accompanies a malformed cookie', () => {
    const { cookie } = fbcCookie('https://shware.io/?fbclid=NEW', '_fbc=broken');
    expect(cookie?.value).toBe(`fb.1.${NOW}.NEW`);
  });

  it('mints nothing from the placeholder fbclid', () => {
    for (const placeholder of ['fbclid', 'FBCLID']) {
      const { cookies, fbc } = resolveClickIdCookies({
        domain: null,
        url: `https://shware.io/lp?fbclid=${placeholder}`,
        now: NOW,
      });
      expect(cookies).toEqual([]);
      expect(fbc).toBeUndefined();
    }
  });

  it("keeps a real click's cookie through a later placeholder visit", () => {
    const existing = `fb.1.${NOW}.ABC123`;
    const later = NOW + 10 * DAY_MS;
    const { cookie, fbc } = fbcCookie(
      'https://shware.io/lp?fbclid=fbclid',
      `_fbc=${existing}`,
      later
    );
    expect(cookie).toMatchObject({ value: existing, maxAge: ((90 - 10) * DAY_MS) / 1000 });
    expect(fbc).toBe(existing);
  });

  it('deletes a cookie holding the placeholder fbclid instead of re-issuing it', () => {
    const placeholder = `_fbc=fb.1.${NOW}.fbclid`;
    for (const url of ['https://shware.io/', 'https://shware.io/lp?fbclid=fbclid']) {
      const { cookie, fbc } = fbcCookie(url, placeholder);
      expect(cookie).toMatchObject({ value: '', maxAge: 0 });
      expect(fbc).toBeUndefined();
    }
  });

  it('replaces a cookie holding the placeholder fbclid when a real click arrives', () => {
    const { cookie, fbc } = fbcCookie('https://shware.io/?fbclid=NEW', `_fbc=fb.1.${NOW}.fbclid`);
    expect(cookie).toMatchObject({ value: `fb.1.${NOW}.NEW`, maxAge: (90 * DAY_MS) / 1000 });
    expect(fbc).toBe(`fb.1.${NOW}.NEW`);
  });

  it('is a no-op with no fbclid and no cookie', () => {
    const { cookies } = resolveClickIdCookies({
      domain: null,
      url: 'https://shware.io/',
      now: NOW,
    });
    expect(cookies).toEqual([]);
  });

  it('applies domain and secure options and serializes correctly', () => {
    const { cookies } = resolveClickIdCookies({
      url: 'https://shware.io/?fbclid=ABC',
      now: NOW,
      domain: '.shware.io',
      secure: true,
    });
    const header = toSetCookieHeaders(cookies)[0];
    expect(header).toContain('_fbc=fb.1.');
    expect(header).toContain('Domain=.shware.io');
    expect(header).toContain('Max-Age=7776000');
    expect(header).toContain('Path=/');
    expect(header).toContain('Secure');
    expect(header).toContain('SameSite=Lax');
  });

  it('does not emit Domain=undefined when domain is omitted', () => {
    const { cookies } = fbcCookie('https://shware.io/?fbclid=ABC');
    expect(toSetCookieHeaders(cookies)[0]).not.toContain('Domain');
  });
});

describe('resolveClickIdCookies — _rdt_cid', () => {
  it('sets rdt_cid from the URL on first capture', () => {
    const { cookies, rdt_cid } = resolveClickIdCookies({
      domain: null,
      url: 'https://shware.io/?rdt_cid=RDT1',
      now: NOW,
    });
    expect(cookies.find((c) => c.name === RDT_CID_COOKIE)).toMatchObject({
      value: 'RDT1',
      maxAge: (90 * DAY_MS) / 1000,
    });
    expect(rdt_cid).toBe('RDT1');
  });

  it('re-issues an existing rdt_cid for a fresh 90 days, as pixel.js does on every page', () => {
    const { cookies, rdt_cid } = resolveClickIdCookies({
      domain: null,
      url: 'https://shware.io/',
      cookieHeader: '_rdt_cid=RDT1',
      now: NOW,
    });
    expect(cookies.find((c) => c.name === RDT_CID_COOKIE)).toMatchObject({
      value: 'RDT1',
      maxAge: (90 * DAY_MS) / 1000,
    });
    expect(rdt_cid).toBe('RDT1');
  });

  it('leaves an existing rdt_cid alone with refresh: false', () => {
    const { cookies } = resolveClickIdCookies({
      domain: null,
      url: 'https://shware.io/',
      cookieHeader: '_rdt_cid=RDT1',
      now: NOW,
      refresh: false,
    });
    expect(cookies.find((c) => c.name === RDT_CID_COOKIE)).toBeUndefined();
  });

  it('replaces the cookie when a different rdt_cid arrives in the URL', () => {
    const { cookies, rdt_cid } = resolveClickIdCookies({
      domain: null,
      url: 'https://shware.io/?rdt_cid=RDT2',
      cookieHeader: '_rdt_cid=RDT1',
      now: NOW,
    });
    expect(cookies.find((c) => c.name === RDT_CID_COOKIE)?.value).toBe('RDT2');
    expect(rdt_cid).toBe('RDT2');
  });
});

describe('resolveClickIdCookies — TikTok ttclid / _ttp', () => {
  const resolve = (url: string, cookieHeader = '', extra = {}) =>
    resolveClickIdCookies({ domain: '.shware.io', url, cookieHeader, now: NOW, ...extra });
  const THIRTEEN_MONTHS = 390 * 86400;

  it("keeps ttclid from the URL in the pixel's own cookie, for its 13 months", () => {
    const { cookies, ttclid } = resolve('https://shware.io/?ttclid=E.C.P.one');
    expect(cookies.find((c) => c.name === TTCLID_COOKIE)).toMatchObject({
      name: 'ttclid',
      value: 'E.C.P.one',
      maxAge: THIRTEEN_MONTHS,
      domain: '.shware.io',
    });
    expect(ttclid).toBe('E.C.P.one');
  });

  it('re-issues the stored click on the later pages, and not with refresh: false', () => {
    const later = resolve('https://shware.io/pricing', 'ttclid=E.C.P.one');
    expect(later.cookies.find((c) => c.name === TTCLID_COOKIE)).toMatchObject({
      value: 'E.C.P.one',
      maxAge: THIRTEEN_MONTHS,
    });
    expect(later.ttclid).toBe('E.C.P.one');

    const kept = resolve('https://shware.io/pricing', 'ttclid=E.C.P.one', { refresh: false });
    expect(kept.cookies.find((c) => c.name === TTCLID_COOKIE)).toBeUndefined();
    expect(kept.ttclid).toBe('E.C.P.one');
  });

  it('replaces the cookie when a new click arrives', () => {
    const { cookies, ttclid } = resolve('https://shware.io/?ttclid=E.C.P.two', 'ttclid=E.C.P.one');
    expect(cookies.find((c) => c.name === TTCLID_COOKIE)?.value).toBe('E.C.P.two');
    expect(ttclid).toBe('E.C.P.two');
  });

  it('takes a placeholder for no click: no cookie from it, and the real earlier click is kept', () => {
    for (const placeholder of ['__CLICKID__', '_CLICKID_', 'ttclid']) {
      expect(isTtclid(placeholder)).toBe(false);
      const fresh = resolve(`https://shware.io/?ttclid=${placeholder}`);
      expect(fresh.cookies.find((c) => c.name === TTCLID_COOKIE)).toBeUndefined();
      expect(fresh.ttclid).toBeUndefined();

      const kept = resolve(`https://shware.io/?ttclid=${placeholder}`, 'ttclid=E.C.P.one');
      expect(kept.cookies.find((c) => c.name === TTCLID_COOKIE)?.value).toBe('E.C.P.one');
      expect(kept.ttclid).toBe('E.C.P.one');
    }
  });

  it('keeps no value longer than the 1,000 characters a click id can have', () => {
    expect(isTtclid('x'.repeat(1000))).toBe(true);
    const { cookies, ttclid } = resolve(`https://shware.io/?ttclid=${'x'.repeat(1001)}`);
    expect(cookies.find((c) => c.name === TTCLID_COOKIE)).toBeUndefined();
    expect(ttclid).toBeUndefined();
  });

  it('neither passes on nor re-issues a cookie that holds no click id', () => {
    const { cookies, ttclid } = resolve('https://shware.io/', 'ttclid=__CLICKID__');
    expect(cookies.find((c) => c.name === TTCLID_COOKIE)).toBeUndefined();
    expect(ttclid).toBeUndefined();
  });

  it('re-issues _ttp as it is, and never creates it', () => {
    const withPixel = resolve('https://shware.io/', '_ttp=ttp-1').cookies;
    expect(withPixel.find((c) => c.name === '_ttp')).toMatchObject({
      value: 'ttp-1',
      maxAge: THIRTEEN_MONTHS,
    });
    const without = resolve('https://shware.io/?ttclid=E.C.P.one').cookies;
    expect(without.find((c) => c.name === '_ttp')).toBeUndefined();
  });
});

describe('resolveClickIdCookies — browser ids and OpenAI', () => {
  const resolve = (url: string, cookieHeader: string, extra = {}) =>
    resolveClickIdCookies({ domain: '.shware.io', url, cookieHeader, now: NOW, ...extra }).cookies;
  const cookie = (cookies: ReturnType<typeof resolve>, name: string) =>
    cookies.find((c) => c.name === name);

  it('re-issues _rdt_uuid and _fbp as they are, for the 90 days their pixels give them', () => {
    const cookies = resolve('https://shware.io/', '_rdt_uuid=1700000000000.u-1; _fbp=fb.1.1.42');
    expect(cookie(cookies, '_rdt_uuid')).toMatchObject({
      value: '1700000000000.u-1',
      maxAge: 90 * 86400,
    });
    expect(cookie(cookies, '_fbp')).toMatchObject({ value: 'fb.1.1.42', maxAge: 90 * 86400 });
  });

  it("never creates a browser id: that is the pixel's", () => {
    const cookies = resolve('https://shware.io/', '');
    expect(cookie(cookies, '_fbp')).toBeUndefined();
    expect(cookie(cookies, '_rdt_uuid')).toBeUndefined();
    expect(cookie(cookies, '__obref')).toBeUndefined();
  });

  it('captures oppref from the URL for 30 days, and re-issues __oppref and __obref after', () => {
    expect(cookie(resolve('https://shware.io/?oppref=OP1', ''), '__oppref')).toMatchObject({
      value: 'OP1',
      maxAge: 30 * 86400,
      domain: '.shware.io',
    });
    const later = resolve('https://shware.io/pricing', '__oppref=OP1; __obref=ob-1');
    expect(cookie(later, '__oppref')).toMatchObject({ value: 'OP1', maxAge: 30 * 86400 });
    expect(cookie(later, '__obref')).toMatchObject({ value: 'ob-1', maxAge: 365 * 86400 });
  });

  it('writes no OpenAI cookie once the visitor has opted out of oaiq', () => {
    const cookies = resolve('https://shware.io/?oppref=OP1', '__oaiq_consent=false; __obref=ob-1');
    expect(cookie(cookies, '__oppref')).toBeUndefined();
    expect(cookie(cookies, '__obref')).toBeUndefined();
  });

  it('leaves them all alone with refresh: false, but still captures a new oppref', () => {
    const cookies = resolve('https://shware.io/?oppref=OP2', '_fbp=fb.1.1.42; __obref=ob-1', {
      refresh: false,
    });
    expect(cookie(cookies, '_fbp')).toBeUndefined();
    expect(cookie(cookies, '__obref')).toBeUndefined();
    expect(cookie(cookies, '__oppref')).toMatchObject({ value: 'OP2' });
  });
});

describe('resolveClickIdCookies — URL parsing', () => {
  it('still reads the query from a relative URL (framework middlewares pass pathname+search)', () => {
    const { fbc } = resolveClickIdCookies({ domain: null, url: '/landing?fbclid=REL1', now: NOW });
    expect(fbc).toBe(`fb.1.${NOW}.REL1`);
  });

  it('a relative URL without a query resolves nothing and emits nothing', () => {
    const { cookies } = resolveClickIdCookies({ domain: null, url: '/landing', now: NOW });
    expect(cookies).toEqual([]);
  });
});

const SEC = Math.floor(NOW / 1000);

describe('parseGcl', () => {
  it('parses a well-formed value (seconds precision)', () => {
    expect(parseGcl(`GCL.${SEC}.Cj0KCQiA-abc_123`, NOW)).toEqual({
      raw: `GCL.${SEC}.Cj0KCQiA-abc_123`,
      creationTime: SEC * 1000,
      clickId: 'Cj0KCQiA-abc_123',
    });
  });

  it("accepts gtag's alternate version segment '1' and keeps a labels tail in raw", () => {
    const raw = `1.${SEC}.ABC.label1.label2`;
    expect(parseGcl(raw, NOW)).toMatchObject({ raw, clickId: 'ABC' });
  });

  it.each([
    ['empty', ''],
    ['garbage', 'not-a-gcl'],
    ['wrong version', `fb.${SEC}.ABC`],
    ['millisecond-precision timestamp', `GCL.${NOW}.ABC`],
    ['non-numeric timestamp', 'GCL.nope.ABC'],
    ['future timestamp', `GCL.${SEC + 2 * (DAY_MS / 1000)}.ABC`],
    ['click id with invalid chars', `GCL.${SEC}.ABC$DEF`],
    ['missing click id', `GCL.${SEC}.`],
  ])('rejects %s', (_label, value) => {
    expect(parseGcl(value, NOW)).toBeUndefined();
  });
});

describe('resolveClickIdCookies — _gcl_aw / _gcl_gb', () => {
  function gclCookies(url: string, cookieHeader = '', now = NOW, extra = {}) {
    const result = resolveClickIdCookies({ domain: null, url, cookieHeader, now, ...extra });
    return {
      aw: result.cookies.find((c) => c.name === GCL_AW_COOKIE),
      gb: result.cookies.find((c) => c.name === GCL_GB_COOKIE),
      result,
    };
  }

  it("builds a fresh _gcl_aw from a gclid in gtag's exact format with a 90-day window", () => {
    const { aw, result } = gclCookies('https://shware.io/?gclid=Cj0KCQiA-abc');
    expect(aw).toMatchObject({
      name: '_gcl_aw',
      value: `GCL.${SEC}.Cj0KCQiA-abc`,
      maxAge: (90 * DAY_MS) / 1000,
    });
    expect(result.gclid).toBe('Cj0KCQiA-abc');
  });

  it('routes wbraid into _gcl_gb', () => {
    const { gb, result } = gclCookies('https://shware.io/?wbraid=1kA9Xyz');
    expect(gb).toMatchObject({ name: '_gcl_gb', value: `GCL.${SEC}.1kA9Xyz` });
    expect(result.wbraid).toBe('1kA9Xyz');
  });

  it("applies gtag's gclsrc gate: aw.ds passes, ds and 3p.ds do not", () => {
    expect(gclCookies('https://shware.io/?gclid=A&gclsrc=aw.ds').aw).toBeDefined();
    expect(gclCookies('https://shware.io/?gclid=A&gclsrc=ds').aw).toBeUndefined();
    expect(gclCookies('https://shware.io/?gclid=A&gclsrc=3p.ds').aw).toBeUndefined();
  });

  it('re-issues a still-valid cookie byte-identically at its remaining lifetime', () => {
    const raw = `GCL.${SEC}.ABC.label1`;
    const later = NOW + 30 * DAY_MS;
    const { aw, result } = gclCookies('https://shware.io/', `_gcl_aw=${raw}`, later);
    expect(aw).toMatchObject({ value: raw, maxAge: (60 * DAY_MS) / 1000 });
    expect(result.gclid).toBe('ABC');
  });

  it('a new gclid in the URL replaces the cookie; the same gclid preserves the original window', () => {
    const raw = `GCL.${SEC}.OLD`;
    const later = NOW + 10 * DAY_MS;
    const replaced = gclCookies('https://shware.io/?gclid=NEW', `_gcl_aw=${raw}`, later);
    expect(replaced.aw?.value).toBe(`GCL.${Math.floor(later / 1000)}.NEW`);

    const same = gclCookies('https://shware.io/?gclid=OLD', `_gcl_aw=${raw}`, later);
    expect(same.aw?.value).toBe(raw); // creationTime preserved, window anchored
    expect(same.aw?.maxAge).toBe((80 * DAY_MS) / 1000);
  });

  it('never rewrites or deletes a value it cannot parse — gtag owns the cookie', () => {
    const { aw, result } = gclCookies('https://shware.io/', '_gcl_aw=SOMETHING.new.format');
    expect(aw).toBeUndefined();
    expect(result.gclid).toBeUndefined();
  });

  it('does not return or delete an expired value', () => {
    const raw = `GCL.${SEC}.ABC`;
    const later = NOW + 91 * DAY_MS;
    const { aw, result } = gclCookies('https://shware.io/', `_gcl_aw=${raw}`, later);
    expect(aw).toBeUndefined();
    expect(result.gclid).toBeUndefined();
  });

  it('ignores a URL click id that fails the charset validator', () => {
    const { aw } = gclCookies('https://shware.io/?gclid=bad$id');
    expect(aw).toBeUndefined();
  });

  it('refresh: false skips the re-issue but still resolves the click id', () => {
    const raw = `GCL.${SEC}.ABC`;
    const { aw, result } = gclCookies('https://shware.io/', `_gcl_aw=${raw}`, NOW + DAY_MS, {
      refresh: false,
    });
    expect(aw).toBeUndefined();
    expect(result.gclid).toBe('ABC');
  });
});

const MSCLKID = 'dd4afcccb1c94a4cad9544dd7e5006ab';

describe('parseUetMsclkid / formatUetMsclkid / formatMsclkid', () => {
  it("round-trips bat.js's `_uet<id>` format, lowercasing the id", () => {
    expect(formatUetMsclkid(MSCLKID.toUpperCase())).toBe(`_uet${MSCLKID}`);
    expect(parseUetMsclkid(`_uet${MSCLKID.toUpperCase()}`)).toBe(MSCLKID);
  });

  it.each([
    ['empty', ''],
    ['no prefix', MSCLKID],
    ['wrong prefix', `_gcl${MSCLKID}`],
    ['too short', '_uetabc'],
    ['too long', `_uet${MSCLKID}0`],
    ['non-hex', `_uet${'g'.repeat(32)}`],
  ])('rejects %s', (_label, value) => {
    expect(parseUetMsclkid(value)).toBeUndefined();
  });

  it('formats the 32-hex click id as the dashed UUID the Conversions API documents', () => {
    expect(formatMsclkid(MSCLKID.toUpperCase())).toBe('dd4afccc-b1c9-4a4c-ad95-44dd7e5006ab');
    // Already dashed, or some other shape: left for the API to judge.
    expect(formatMsclkid('dd4afccc-b1c9-4a4c-ad95-44dd7e5006ab')).toBe(
      'dd4afccc-b1c9-4a4c-ad95-44dd7e5006ab'
    );
    expect(formatMsclkid('not-a-click-id')).toBe('not-a-click-id');
  });
});

describe('resolveClickIdCookies — _uetmsclkid', () => {
  function uet(url: string, cookieHeader = '', now = NOW) {
    const result = resolveClickIdCookies({ domain: null, url, cookieHeader, now });
    return { cookie: result.cookies.find((c) => c.name === UET_MSCLKID_COOKIE), result };
  }

  it("sets the cookie from the URL in bat.js's own format with a 90-day window", () => {
    const { cookie, result } = uet(`https://x.test/?msclkid=${MSCLKID.toUpperCase()}`);
    expect(cookie).toMatchObject({ value: `_uet${MSCLKID}`, maxAge: 90 * 24 * 60 * 60 });
    expect(result.msclkid).toBe(MSCLKID);
  });

  it('re-issues an existing cookie byte-identically at a fresh 90 days, as bat.js does per page', () => {
    const { cookie, result } = uet('https://x.test/', `_uetmsclkid=_uet${MSCLKID}`);
    expect(cookie).toMatchObject({ value: `_uet${MSCLKID}`, maxAge: 90 * 24 * 60 * 60 });
    expect(result.msclkid).toBe(MSCLKID);
  });

  it('refresh: false skips the re-issue but still resolves the click id', () => {
    const result = resolveClickIdCookies({
      domain: null,
      url: 'https://x.test/',
      cookieHeader: `_uetmsclkid=_uet${MSCLKID}`,
      now: NOW,
      refresh: false,
    });
    expect(result.cookies.find((c) => c.name === UET_MSCLKID_COOKIE)).toBeUndefined();
    expect(result.msclkid).toBe(MSCLKID);
  });

  it('a new click id in the URL replaces the cookie; the same one re-issues the same value', () => {
    const other = '0'.repeat(32);
    expect(uet(`https://x.test/?msclkid=${other}`, `_uetmsclkid=_uet${MSCLKID}`)).toMatchObject({
      cookie: { value: `_uet${other}` },
      result: { msclkid: other },
    });
    expect(
      uet(`https://x.test/?msclkid=${MSCLKID.toUpperCase()}`, `_uetmsclkid=_uet${MSCLKID}`).cookie
    ).toMatchObject({ value: `_uet${MSCLKID}` });
  });

  it('ignores a URL value that is not a msclkid and never touches a cookie it cannot parse', () => {
    const { cookie, result } = uet('https://x.test/?msclkid=nope', '_uetmsclkid=garbage');
    expect(cookie).toBeUndefined();
    expect(result.msclkid).toBeUndefined();
  });
});
