---
'@shware/analytics': minor
---

Add `tiktokConversions`, a conversion destination for TikTok's Events API 2.0, with `sendTikTokEvents` and `getTikTokEvent` beside it in `@shware/analytics/server`. It reports a website's events under a pixel: the events TikTok has a standard event for (`purchase`, `sign_up`, `add_to_cart`, …) and the `customEvents` it is given, with the click id, the hashed email, phone number and user id, the IP address and the user agent. `resolveClickIdCookies`, and so the click-id middleware, now keeps `ttclid` from the landing URL in TikTok's own `ttclid` cookie and re-issues the pixel's `_ttp`, and the web tags carry both cookies as `_ttclid` and `_ttp`.
