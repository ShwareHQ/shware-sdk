---
'@shware/http': minor
'@shware/analytics': minor
---

Add `ip_network`, the network a client address belongs to, for matching sessions across devices on one home or office connection. `@shware/http` exports `ipNetwork(ip)` (IPv4 as itself with `/32`, IPv6 by its `/64`, IPv4-mapped addresses read as IPv4, written as Postgres prints a `cidr`), and `getGeolocation()` / `geolocation()` now return `ip_network` next to `ip_address`. `@shware/analytics` types both on `TrackTags` (`NetworkInfo`); they stay server-set, and `tagsSchema` still drops them when a client sends them.
