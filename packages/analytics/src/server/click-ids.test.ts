import { describe, expect, it } from 'vitest';
import {
  googleClickIds,
  linkedinFatId,
  metaFbc,
  microsoftMsclkid,
  redditClickId,
  redditUuid,
} from './click-ids';

// Realistic fbclids, 97 and 180 characters.
const FBCLID =
  'IwAR3kQm8ZtPx1LdVw5nYc0HbRj7Go2UeSa-FiK4oNrTlM6_pXyDqBvW9zCuEhJA_aem_AbCdEf0GhIjKlMnOpQrStUvWxYz1';
const FBCLID_LONG =
  'IwY2xjawD49gR_YMSPJlNJ85gzDZ8e1LsYnonEZDo4axiGXso5f4pZEI1ioRchB61YQJB8J4SiiTLcRm45YQvB83NIZ9rKcnbrxo89vWWA5FIJ9DxUV5kG1z1pDGXfcFTHy-kYgdjrQIaq8eVArgtIx2-k0cgwYN4HeXfxkLDMPN0nH987x5';
const EVENT_MS = Date.parse('2026-11-01T00:00:00Z');

describe('metaFbc', () => {
  it.each([
    ['97-char', FBCLID],
    ['180-char', FBCLID_LONG],
  ])('passes a real %s fbclid on as before', (_label, fbclid) => {
    const cookie = `fb.1.1789523046215.${fbclid}`;
    const earlier = `fb.1.1789523046215.${fbclid === FBCLID ? FBCLID_LONG : FBCLID}`;
    expect(metaFbc({ fbclid }, EVENT_MS)).toBe(`fb.1.${EVENT_MS}.${fbclid}`);
    expect(metaFbc({ _fbc: cookie, fbclid }, EVENT_MS)).toBe(cookie);
    expect(metaFbc({ _fbc: earlier, fbclid }, EVENT_MS)).toBe(`fb.1.${EVENT_MS}.${fbclid}`);
    expect(metaFbc({ _fbc: cookie }, EVENT_MS)).toBe(cookie);
  });

  it('sends nothing for a placeholder fbclid without a cookie', () => {
    expect(metaFbc({ fbclid: 'fbclid' }, EVENT_MS)).toBeUndefined();
    expect(metaFbc({ fbclid: 'FBCLID' }, EVENT_MS)).toBeUndefined();
  });

  it("sends a real click's cookie unchanged past a placeholder fbclid", () => {
    const cookie = `fb.1.1789523046215.${FBCLID}`;
    expect(metaFbc({ _fbc: cookie, fbclid: 'fbclid' }, EVENT_MS)).toBe(cookie);
  });

  it('never sends a cookie holding a placeholder fbclid', () => {
    const cookie = 'fb.1.1789523046215.fbclid';
    expect(metaFbc({ _fbc: cookie }, EVENT_MS)).toBeUndefined();
    expect(metaFbc({ _fbc: cookie, fbclid: 'fbclid' }, EVENT_MS)).toBeUndefined();
    // oxlint-disable-next-line typescript/no-deprecated -- Exercise the pre-9.0 client compatibility fallback.
    expect(metaFbc({ fbc: cookie }, EVENT_MS)).toBeUndefined();
    // A real click on the page still gets its own fbc.
    expect(metaFbc({ _fbc: cookie, fbclid: FBCLID }, EVENT_MS)).toBe(`fb.1.${EVENT_MS}.${FBCLID}`);
  });

  it('still forwards a cookie it cannot parse, as before', () => {
    expect(metaFbc({ _fbc: 'broken' }, EVENT_MS)).toBe('broken');
    expect(metaFbc({ _fbc: 'broken', fbclid: 'fbclid' }, EVENT_MS)).toBe('broken');
  });

  it('does not judge a fbclid by its length or characters', () => {
    expect(metaFbc({ fbclid: 'CLK1' }, EVENT_MS)).toBe(`fb.1.${EVENT_MS}.CLK1`);
    expect(metaFbc({ _fbc: 'fb.1.1789523046215.CLK1' }, EVENT_MS)).toBe('fb.1.1789523046215.CLK1');
  });
});

describe('click ids for the conversion senders', () => {
  it('takes the URL click id first and the cookie on a page without one', () => {
    const cookies = {
      _gcl_aw: 'GCL.1700000000.G_COOKIE',
      _gcl_gb: 'GCL.1700000000.W_COOKIE',
      _uetmsclkid: '_uetdd4afcccb1c94a4cad9544dd7e5006ab',
      _rdt_cid: 'R_COOKIE',
      _li_fat_id: 'LI_COOKIE',
    };
    const url = {
      gclid: 'G_URL',
      wbraid: 'W_URL',
      msclkid: '0123456789abcdef0123456789abcdef',
      rdt_cid: 'R_URL',
    };

    expect(googleClickIds({ ...cookies, ...url, gbraid: 'B' })).toEqual({
      gclid: 'G_URL',
      gbraid: 'B',
      wbraid: 'W_URL',
    });
    expect(microsoftMsclkid({ ...cookies, ...url })).toBe('0123456789abcdef0123456789abcdef');
    expect(redditClickId({ ...cookies, ...url })).toBe('R_URL');
    expect(linkedinFatId({ ...cookies, li_fat_id: 'LI_URL' })).toBe('LI_URL');

    expect(googleClickIds(cookies)).toEqual({
      gclid: 'G_COOKIE',
      gbraid: undefined,
      wbraid: 'W_COOKIE',
    });
    expect(microsoftMsclkid(cookies)).toBe('dd4afcccb1c94a4cad9544dd7e5006ab');
    expect(redditClickId(cookies)).toBe('R_COOKIE');
    expect(linkedinFatId(cookies)).toBe('LI_COOKIE');
  });

  it("never mixes Google's URL click ids with an earlier click's cookie", () => {
    const tags = { gbraid: 'B_URL', _gcl_aw: 'GCL.1700000000.G_COOKIE' };
    expect(googleClickIds(tags)).toEqual({ gclid: undefined, gbraid: 'B_URL', wbraid: undefined });
  });

  it("leaves out a Search Ads 360 gclid, and its cookie's stands", () => {
    const cookie = { _gcl_aw: 'GCL.1700000000.G_COOKIE' };
    expect(googleClickIds({ ...cookie, gclid: 'SA360', gclsrc: 'ds' }).gclid).toBe('G_COOKIE');
    expect(googleClickIds({ gclid: 'SA360', gclsrc: '3p.ds' }).gclid).toBeUndefined();
    expect(googleClickIds({ ...cookie, gclid: 'G_URL', gclsrc: 'aw.ds' }).gclid).toBe('G_URL');
  });

  it('takes a URL msclkid only in the shape of one', () => {
    const cookie = { _uetmsclkid: '_uetdd4afcccb1c94a4cad9544dd7e5006ab' };
    expect(microsoftMsclkid({ ...cookie, msclkid: 'not-a-click-id' })).toBe(
      'dd4afcccb1c94a4cad9544dd7e5006ab'
    );
    expect(microsoftMsclkid({ msclkid: ' 0123456789ABCDEF0123456789abcdef ' })).toBe(
      '0123456789ABCDEF0123456789abcdef'
    );
  });

  it('ignores a cookie in a shape its tag would not read back', () => {
    expect(googleClickIds({ _gcl_aw: 'garbage' }).gclid).toBeUndefined();
    expect(microsoftMsclkid({ _uetmsclkid: 'garbage' })).toBeUndefined();
  });

  it('still reads the Reddit browser id from clients older than 9.0.0', () => {
    // oxlint-disable-next-line typescript/no-deprecated -- Exercise canonical precedence over the pre-9.0 input.
    expect(redditUuid({ _rdt_uuid: 'new', rdt_uuid: 'old' })).toBe('new');
    // oxlint-disable-next-line typescript/no-deprecated -- Exercise the pre-9.0 client compatibility fallback.
    expect(redditUuid({ rdt_uuid: 'old' })).toBe('old');
  });
});
