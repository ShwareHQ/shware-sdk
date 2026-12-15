/**
 * The network a client address belongs to, in CIDR notation: an IPv4 address as itself (`/32`),
 * an IPv6 address by its `/64`. Two devices behind one home or small-office connection share it,
 * which is what makes it a key for matching a visitor's sessions across devices (or for counting
 * requests per subscriber in a rate limit):
 *
 * - IPv4: the router NATs every device of the network to one public address, so the address is
 *   the network.
 * - IPv6: there is no NAT; the ISP delegates the subscriber a prefix and each device picks its own
 *   low 64 bits inside one `/64`, and rotates them (RFC 8981 temporary addresses, typically every
 *   day). The full address therefore says little; the `/64` is what stays. On a cellular network
 *   each phone gets a `/64` of its own (3GPP), so a phone on mobile data never shares one with a
 *   computer, which is the right answer.
 *
 * The text is the one Postgres prints for the same value, `network(set_masklen(ip::inet, 32 or
 * 64))::text`: lowercase, no leading zeros, the longest run of zero groups written `::` (RFC 5952).
 * So a column filled here and rows backfilled in SQL compare equal, and the value casts to `cidr`.
 * The one difference: Postgres keeps an IPv4-mapped address IPv6 (`::/64`), so a SQL backfill has
 * to unmap those first.
 *
 * - `203.0.113.7` → `203.0.113.7/32`
 * - `2001:0DB8:85a3:0000:1234:5678:9abc:def0` → `2001:db8:85a3::/64`
 * - `2001:db8:85a3:1234::1` → `2001:db8:85a3:1234::/64`
 * - `::ffff:203.0.113.7` (IPv4-mapped) → `203.0.113.7/32`: the client is an IPv4 one.
 *
 * Returns undefined for anything that is not an IP address, so a malformed header costs the tag,
 * never the request. A zone id (`fe80::1%eth0`) is dropped.
 *
 * Parsing and printing are the WHATWG URL host parser's (`new URL('http://[…]')`), which every
 * runtime this package runs on has (Node, workerd, browsers), rather than `node:net`, which the
 * browser builds of this package cannot import and which has no way to print an address anyway.
 * Its IPv6 serializer is RFC 5952's, the same text Postgres prints for these prefixes.
 */
export function ipNetwork(ip: string | null | undefined): string | undefined {
  const address = ip?.trim().split('%')[0];
  if (!address) return undefined;
  if (!address.includes(':')) {
    // The URL parser also takes `1.2.3`, `0x7f.1` or `010.0.0.1` as IPv4 and rewrites them, and a
    // name as a name: only an address it prints back unchanged is a dotted quad.
    return /^[\d.]+$/.test(address) && host(address) === address ? `${address}/32` : undefined;
  }
  const canonical = host(`[${address}]`)?.slice(1, -1);
  if (!canonical) return undefined;
  const groups = expand(canonical);
  // IPv4-mapped (::ffff:a.b.c.d): an IPv4 client seen through a dual-stack socket.
  if (groups.slice(0, 5).every((g) => g === '0') && groups[5] === 'ffff') {
    const [hi = 0, lo = 0] = groups.slice(6).map((g) => Number.parseInt(g, 16));
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}/32`;
  }
  return `${host(`[${groups.slice(0, 4).join(':')}::]`)?.slice(1, -1)}/64`;
}

/** The host the URL parser makes of `value`, undefined when it is not a valid one. */
function host(value: string): string | undefined {
  try {
    return new URL(`http://${value}`).hostname;
  } catch {
    return undefined;
  }
}

/** The eight groups of a canonical IPv6 address (no dotted tail, at most one `::`). */
function expand(canonical: string): string[] {
  const [head = '', tail = ''] = canonical.split('::');
  const first = head ? head.split(':') : [];
  const last = tail ? tail.split(':') : [];
  if (!canonical.includes('::')) return first;
  return [...first, ...Array.from({ length: 8 - first.length - last.length }, () => '0'), ...last];
}
