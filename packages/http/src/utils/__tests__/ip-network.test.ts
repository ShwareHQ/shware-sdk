import { describe, expect, test } from 'vitest';
import { ipNetwork } from '../ip-network';

describe('ipNetwork', () => {
  test('keeps an IPv4 address as its own /32', () => {
    expect(ipNetwork('203.0.113.7')).toBe('203.0.113.7/32');
    expect(ipNetwork(' 203.0.113.7 ')).toBe('203.0.113.7/32');
  });

  test('keys IPv6 by its /64, in the form Postgres prints a cidr', () => {
    expect(ipNetwork('2001:db8:85a3:1234:5678:9abc:def0:1')).toBe('2001:db8:85a3:1234::/64');
    expect(ipNetwork('2001:0DB8:85A3:0000:1234:5678:9abc:def0')).toBe('2001:db8:85a3::/64');
    expect(ipNetwork('2001:db8:0:1::1')).toBe('2001:db8:0:1::/64');
    expect(ipNetwork('2001:db8::1')).toBe('2001:db8::/64');
    expect(ipNetwork('::1')).toBe('::/64');
    expect(ipNetwork('::')).toBe('::/64');
  });

  test('gives two temporary addresses of one network the same key', () => {
    const a = ipNetwork('2607:fea8:1d40:6b00:9c3e:21ff:fe4a:7b10');
    const b = ipNetwork('2607:fea8:1d40:6b00:4d1:b2c3:a9e8:f00d');
    expect(a).toBe('2607:fea8:1d40:6b00::/64');
    expect(b).toBe(a);
    expect(ipNetwork('2001:db8:0:0::1')).toBe(ipNetwork('2001:db8::2'));
  });

  test('reads an IPv4-mapped address as the IPv4 client it is', () => {
    expect(ipNetwork('::ffff:203.0.113.7')).toBe('203.0.113.7/32');
    expect(ipNetwork('::ffff:cb00:7107')).toBe('203.0.113.7/32');
  });

  test('drops a zone id', () => {
    expect(ipNetwork('fe80::1%eth0')).toBe('fe80::/64');
  });

  test('returns undefined for anything that is not an address', () => {
    for (const value of [
      undefined,
      null,
      '',
      'unknown',
      '203.0.113',
      '203.0.113.256',
      '203.0.113.07',
      '1.2.3.4.5',
      '2001:db8:::1',
      '2001::db8::1',
      '2001:db8:1:2:3:4:5:6:7',
      '2001:db8:1:2:3:4:5',
      '2001:db8:1:2:3:4:5::6:7',
      '2001:db8::g',
      '12345::',
      '::ffff:203.0.113.256',
      '1.2.3.4::',
      '2001:db8:1.2.3.4::',
      '2001:db8:1.2.3.4::1',
    ]) {
      expect(ipNetwork(value)).toBeUndefined();
    }
  });
});
