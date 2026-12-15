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
 */
export function ipNetwork(ip: string | null | undefined): string | undefined {
  if (!ip) return undefined;
  const address = ip.trim();
  if (!address.includes(':')) {
    const ipv4 = parseIPv4(address);
    return ipv4 ? `${ipv4.join('.')}/32` : undefined;
  }
  const groups = parseIPv6(address.split('%')[0] ?? '');
  if (!groups) return undefined;
  // IPv4-mapped (::ffff:a.b.c.d): an IPv4 client seen through a dual-stack socket.
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const [hi = 0, lo = 0] = groups.slice(6);
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}/32`;
  }
  return `${formatIPv6Prefix(groups.slice(0, 4))}/64`;
}

/** Dotted-quad only: four decimal octets, no leading zeros (which some parsers read as octal). */
function parseIPv4(address: string): number[] | undefined {
  const parts = address.split('.');
  if (parts.length !== 4) return undefined;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return undefined;
    const octet = Number(part);
    if (octet > 255) return undefined;
    octets.push(octet);
  }
  return octets;
}

/** The eight 16-bit groups of an IPv6 address, `::` expanded and a dotted IPv4 tail folded in. */
function parseIPv6(address: string): number[] | undefined {
  const halves = address.split('::');
  if (halves.length > 2) return undefined;
  // A dotted IPv4 tail is the address's last 32 bits, so only the last half may end in one.
  const toGroups = (part: string | undefined, last: boolean): number[] | undefined => {
    if (!part) return [];
    const groups: number[] = [];
    const pieces = part.split(':');
    for (const [i, piece] of pieces.entries()) {
      if (last && i === pieces.length - 1 && piece.includes('.')) {
        const ipv4 = parseIPv4(piece);
        if (!ipv4) return undefined;
        const [a = 0, b = 0, c = 0, d = 0] = ipv4;
        groups.push((a << 8) | b, (c << 8) | d);
      } else if (/^[0-9a-f]{1,4}$/i.test(piece)) {
        groups.push(Number.parseInt(piece, 16));
      } else {
        return undefined;
      }
    }
    return groups;
  };
  const head = toGroups(halves[0], halves.length === 1);
  const tail = toGroups(halves[1], true);
  if (!head || !tail) return undefined;
  if (halves.length === 1) return head.length === 8 ? head : undefined;
  // `::` stands for at least one group of zeros.
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return undefined;
  return [...head, ...Array.from({ length: missing }, () => 0), ...tail];
}

/**
 * A `/64` prefix followed by its 64 zero bits, as RFC 5952 writes it. The zero host half is
 * always the longest run of zeros (it is four groups, and any zero groups at the end of the
 * prefix join it), so the `::` always ends the address: the prefix's groups without its trailing
 * zeros, then `::`.
 */
function formatIPv6Prefix(prefix: number[]): string {
  let end = prefix.length;
  while (end > 0 && prefix[end - 1] === 0) end--;
  return `${prefix
    .slice(0, end)
    .map((g) => g.toString(16))
    .join(':')}::`;
}
