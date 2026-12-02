---
'@shware/analytics': patch
---

Keep placeholder fbclids (such as `?fbclid=fbclid` or `?fbclid=test`) out of Meta's `fbc`: `resolveClickIdCookies` no longer mints an `_fbc` cookie from one, nor lets one displace a real click's cookie, and clears a cookie that holds one; the Conversions API sender drops them from the URL and the cookie alike. A fbclid now counts only when it has the shape of a real one (`isPlausibleFbclid`: 20 or more base64url characters).
