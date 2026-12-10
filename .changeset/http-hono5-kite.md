---
'@shware/http': minor
---

`@shware/http/hono` accepts hono 5 as well as 4.13+ (peer `^4.13.14 || ^5.0.0`). Hono 5 no longer
treats a `*` inside a path segment (`/files/*.pdf`) as a wildcard, so such a rule would silently
match nothing: under hono 5, `authorizer` (whose routes it would leave unprotected) and `csrf`'s
`ignores` now throw for it when the middleware is created. Use a parameter with a pattern instead
(`/files/:name{.+\.pdf}`). Rules that end in `/*` work as before. Hono 4 behaves as it did.
