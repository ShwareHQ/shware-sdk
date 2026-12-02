---
'@shware/analytics': patch
---

Keep the placeholder `?fbclid=fbclid` out of Meta's `fbc`: `resolveClickIdCookies` no longer mints an `_fbc` cookie from it, nor lets it displace a real click's cookie, and clears a cookie that holds it; the Conversions API sender drops it from the URL and the cookie alike. Meta documents no length or character set for fbclid, so only this known hand-typed value is excluded (`isPlaceholderFbclid`).
