# @shware/http

## 4.5.0

### Minor Changes

- 33126d9: Add `ip_network`, the network a client address belongs to, for matching sessions across devices on one home or office connection. `@shware/http` exports `ipNetwork(ip)` (IPv4 as itself with `/32`, IPv6 by its `/64`, IPv4-mapped addresses read as IPv4, written as Postgres prints a `cidr`), and `getGeolocation()` / `geolocation()` now return `ip_network` next to `ip_address`. `@shware/analytics` types both on `TrackTags` (`NetworkInfo`); they stay server-set, and `tagsSchema` still drops them when a client sends them.

## 4.4.0

### Minor Changes

- 23be58f: `@shware/http/hono` accepts hono 5 as well as 4.13+ (peer `^4.13.14 || ^5.0.0`). Hono 5 no longer
  treats a `*` inside a path segment (`/files/*.pdf`) as a wildcard, so such a rule would silently
  match nothing: under hono 5, `authorizer` (whose routes it would leave unprotected) and `csrf`'s
  `ignores` now throw for it when the middleware is created. Use a parameter with a pattern instead
  (`/files/:name{.+\.pdf}`). Rules that end in `/*` work as before. Hono 4 behaves as it did.

## 4.3.1

### Patch Changes

- 0c437c5: `cancel()` in `@shware/http/google-one-tap` is now built on a shared `AbortController` instead of a set of in-flight prompts. Internal restructuring only: behaviour and the public API are unchanged.

## 4.3.0

### Minor Changes

- 50aa2bc: `cancel()` is exported from `@shware/http/google-one-tap`: it takes One Tap down once the visitor has signed in another way. Every `prompt()` in flight resolves with `{ authorized: false, dismissed: true, reason: 'cancel_called' }`: a prompt on screen is closed through GSI's `cancel()` (and settled even if FedCM never reports the dismissal), and one still loading the script or awaiting its `nonce` function never shows, without asking for a nonce it has not requested yet. A credential already returned is unaffected, a later `prompt()` runs normally, and with nothing in flight or outside a browser it is a no-op.

## 4.2.0

### Minor Changes

- 24f888b: `prompt()` in `@shware/http/google-one-tap` accepts `nonce` as a function. It is called only once One Tap can run (FedCM is supported and the GSI script loaded), so a nonce fetched from a server is no longer spent on browsers that will never show the prompt.

## 4.1.1

### Patch Changes

- 74cabab: Update dependencies to their latest versions (`@posthog/types` 1.425, `cookie` 2.0.2, `jose` 6.2.17, `@slack/types` 3.3, `discord-api-types` 0.38.59, the bundled `bowser` 2.15, and the dev toolchain: vitest 5.1, tsdown 0.23.7, oxlint 1.94, oxfmt 0.79, pnpm 12). `path-to-regexp` stays on 8.x in `@shware/security`: 9.0 is ESM-only and moves the greedy match in multi-parameter segments, which would change what `param()` returns.
- 74cabab: Accept the new majors of optional peers: `@react-native-firebase/analytics` 27 in `@shware/analytics` (`^26.4.1 || ^27.0.0`), `i18next` 27 in `@shware/http` (`^26.5.10 || ^27.0.0`; `getErrorMessage` keeps its signature and works with both), and `@aws/durable-execution-sdk-js` 3 in `@shware/workflow` (`^2.7.0 || ^3.0.0`). The `@shware/workflow` Postgres store and the `@shware/workflow-ui` stats source are now tested against `postgres` 4, which their `>=3.4.0` peer range already allowed.
- Updated dependencies [74cabab]
  - @shware/utils@2.0.4

## 4.1.0

### Minor Changes

- ac06779: Add the `sessionRenewal({ auth })` Hono middleware, which passes every response through `auth.renew` so the session cookie slides with the session.

## 4.0.6

### Patch Changes

- 8332831: The README no longer claims a `react` peer dependency the package does not declare; the empty `cache()`, `getI18nErrorMessage()` and `enUS` stubs, which no entry point exported, are removed; `UidGenerator`'s constructor parameter is spelled `machineId`, and the shared `uid` documents that its machine id is drawn at random per isolate, so a multi-instance deployment should construct its own generator with an assigned id. No behaviour change.

## 4.0.5

### Patch Changes

- 0f4c395: Document that `rateLimit` reads and writes its bucket with no atomic operation on the store: a soft cap for a fast, consistent store such as Redis, not a fit for Cloudflare Workers KV, where the Workers Rate Limiting binding is the tool.

## 4.0.4

### Patch Changes

- 132631e: The Cloudflare geolocation reader no longer reads `true-client-ip` and takes the client IP from `cf-connecting-ip` only: `true-client-ip` is set by the edge only on Enterprise zones with that feature enabled and otherwise passes through from the client, so preferring it let a client spoof the IP used by `getGeolocation`, the hono `geolocation` helper and the `rateLimit` middleware's default identifier.
- Updated dependencies [8a22c93]
  - @shware/utils@2.0.3

## 4.0.3

### Patch Changes

- 578e6a5: `authorizer` matches a `HEAD` request against the `GET` rules: Hono serves `HEAD` with the `GET` handler, so a rule like `{ path, methods: ['GET'] }` let `HEAD` through unauthenticated.
- 578e6a5: `verifyStandardWebhook` refuses a `v1` signature that is missing or of another length as an invalid signature (`INVALID_ARGUMENT`), instead of failing with a `RangeError` from `timingSafeEqual` (a 500).

## 4.0.2

### Patch Changes

- ac5cb31: Update dependencies to their latest versions within the declared ranges (react 19.3.1, @tanstack/* , posthog-js, jose, stripe, discord-api-types and the rest); `tsdown` stays pinned at 0.23.1 because 0.23.2 pulls a dts plugin that refuses TypeScript 7 without `isolatedDeclarations`.
- Updated dependencies [ac5cb31]
  - @shware/utils@2.0.1

## 4.0.1

### Patch Changes

- Updated dependencies [214e552]
  - @shware/utils@2.0.0

## 4.0.0

### Major Changes

- fa36a93: Google One Tap `prompt()` now reports why no credential was returned as flat, narrowable results: `{ authorized: false, skipped: true, reason?: SkippedReason }` (the reason is often absent under FedCM) and `{ authorized: false, dismissed: true, reason: DismissedReason }` (`cancel_called` | `flow_restarted`), next to the unchanged `unsupported` result. Breaking: `result.moment` and the `PromptMoment` type are removed. Callers that read `result.moment` should narrow with `'skipped' in result` / `'dismissed' in result` and read `result.reason`; callers that only read `authorized` / `credential` need no change.

## 3.6.0

### Minor Changes

- a9ed686: Move `zod` from `dependencies` to `peerDependencies` (`^4.6.5`). These packages export zod schemas and accept your own schemas (`zValidator`, `valid`, workflow props), so they must share the app's zod instance instead of bundling a second copy. Install `zod` alongside the package if your app does not already depend on it; pnpm and npm install it automatically as a peer.

### Patch Changes

- a9ed686: Upgrade dependencies to their latest versions.
- a9ed686: Stop installing `vitest` for consumers (it was listed under `dependencies` but only the tests use it) and drop the unused optional `react` peer.
- Updated dependencies [a9ed686]
  - @shware/utils@1.6.3

## 3.5.0

### Minor Changes

- c0b5cd6: Add `zBeaconJson(schema)`, a `json` validator that also accepts a `text/plain` body and parses it as JSON. `navigator.sendBeacon` has to send `text/plain` to stay a CORS simple request: as `application/json` a cross-origin beacon needs a preflight that a closing page often cannot complete, so the beacon is dropped. Hono's `json` target reads any non-JSON content type as `{}`, which `zValidator` then rejects. Malformed text is an `INVALID_ARGUMENT`, and schema violations are reported exactly as `zValidator` reports them. Use it only on routes that receive beacons and take no credentials.

## 3.4.1

### Patch Changes

- 0d439e3: Upgrade dependencies and peer dependencies to their latest versions.
- Updated dependencies [0d439e3]
  - @shware/utils@1.6.2

## 3.4.0

### Minor Changes

- 17d8b4b: Add `isErrorReason(data, ...reasons)` to check whether an error body carries `ErrorInfo` with one of the given reasons, so components can claim specific errors (inline field errors) and a global handler can skip them.

## 3.3.0

### Minor Changes

- dc7ae95: Add `isErrorReason(data, ...reasons)` to check whether an error body carries `ErrorInfo` with one of the given reasons, so components can claim specific errors (inline field errors) and a global handler can skip them.

## 3.2.1

### Patch Changes

- Dependency upgrades: `vitest` 4.1.11, and the `hono` 4.13.5 and `i18next` 26.4.0 peer floors. Same majors throughout.
- Updated dependencies
  - @shware/utils@1.6.1

## 3.2.0

### Minor Changes

- b72741b: Align `forwardToGoogleTagGateway` with the official Google Tag Gateway reference architectures, and export `getGeolocation`.

  - Pass gateway redirects (e.g. the 302 from `g/measurement/conversion`) through to the browser instead of following them server-side, so the browser makes the hop with its own google.com cookies (Google Signals / cross-domain conversion linking). This also restores streaming of the request body — no more buffering workaround.
  - Forward `user-agent`, `sec-ch-*` client hints, `accept-language` and `referer` so GA does not classify hits as bot traffic.
  - Forward the visitor IP via `x-forwarded-for`, falling back to the platform-specific client-IP header.
  - Send city-level geolocation via `x-forwarded-geolocation` (`latlong=<lat>,<lng>;city=<city>`).
  - Opt out of Next.js fetch caching with `cache: 'no-store'`.
  - Export `getGeolocation` from the package entry point.

## 3.1.1

### Patch Changes

- `hono` peer range moves to `^4.12.33`. No source change.

## 3.1.0

### Minor Changes

- 1b2df79: `errorHandler` classifies hono's `HTTPException` and client disconnects instead of reporting both as unknown 500s.

  - An `HTTPException` (malformed JSON body, `bearerAuth` rejection, …) maps its HTTP status onto the canonical `Code`, so callers get the standard error body with the real status instead of a 500. One that carries its own `res` is returned untouched, preserving headers such as `WWW-Authenticate`.
  - A request the client abandoned mid-flight — tab closed, navigation, aborted fetch — answers 499 `CANCELLED` and logs a single line. A body truncated by a disconnect is not a server fault, and the response is discarded anyway.
  - Status errors are recognized by shape as well as by `instanceof`, so a duplicated copy of the package or a custom `Status.adapter` no longer degrades every business error to "Unknown error".
  - Expected 4xx logs at `warn` and only 5xx at `error`; error bodies log on one line rather than pretty-printed across many, and the axios and unknown branches carry the request id.

## 3.0.1

### Patch Changes

- Type-aware lint fixes. Error-body parsing (`getErrorMessage`, `getErrorInfo`, `getFieldViolations`) now types wire bodies honestly and no longer throws on malformed payloads like `{ error: null }`; Google One Tap fails gracefully instead of throwing when the GSI script did not load.

## 3.0.0

### Major Changes

- Replace TypeScript enums with erasable const objects.

  BREAKING CHANGES:

  - `DetailType` and `PurchaseError` are const objects with derived union types; value dot access (`DetailType.ERROR_INFO`) is unchanged, but member-as-type positions must switch to `typeof DetailType.ERROR_INFO`, and `z.nativeEnum(...)`-style consumers should move to the derived union

## 2.12.0

### Minor Changes

- update deps, ts 7, tsdown

### Patch Changes

- Updated dependencies
  - @shware/utils@1.5.0

## 2.11.4

### Patch Changes

- update deps, fix oxlint, add page_referrer
- Updated dependencies
  - @shware/utils@1.4.5

## 2.11.3

### Patch Changes

- update deps
- Updated dependencies
  - @shware/utils@1.4.4

## 2.11.2

### Patch Changes

- update deps
- Updated dependencies
  - @shware/utils@1.4.3

## 2.11.1

### Patch Changes

- update onetap props

## 2.11.0

### Minor Changes

- update google one tap error handling

## 2.10.5

### Patch Changes

- try to fix redirect

## 2.10.4

### Patch Changes

- add nonce support

## 2.10.3

### Patch Changes

- update deps
- Updated dependencies
  - @shware/utils@1.4.1

## 2.10.2

### Patch Changes

- remove net deps

## 2.10.1

### Patch Changes

- remove getGeolocation export

## 2.10.0

### Minor Changes

- update deps

### Patch Changes

- Updated dependencies
  - @shware/utils@1.3.0

## 2.9.3

### Patch Changes

- update deps
- Updated dependencies
  - @shware/utils@1.2.1

## 2.9.2

### Patch Changes

- forwardToGoogleTagGateway

## 2.9.1

### Patch Changes

- update deps

## 2.9.0

### Minor Changes

- update google one tap prompt

## 2.8.0

### Minor Changes

- update deps

### Patch Changes

- Updated dependencies
  - @shware/utils@1.2.0

## 2.7.1

### Patch Changes

- stringify error

## 2.7.0

### Minor Changes

- getErrorReason -> getErrorInfo

## 2.6.1

### Patch Changes

- remove reason types

## 2.6.0

### Minor Changes

- declaration merging for ErrorReason

## 2.5.1

### Patch Changes

- add rate-limiter

## 2.5.0

### Minor Changes

- rename to Pages, Items

## 2.4.4

### Patch Changes

- add items util

## 2.4.3

### Patch Changes

- add pages util

## 2.4.2

### Patch Changes

- update initialPageParam

## 2.4.1

### Patch Changes

- feat support undefined response for cursor.of

## 2.4.0

### Minor Changes

- feat support undefined cursor

## 2.3.0

### Minor Changes

- fix append script more than once

## 2.2.5

### Patch Changes

- update deps

## 2.2.4

### Patch Changes

- replace prettier and eslint with oxfmt and oxlint
- Updated dependencies
  - @shware/utils@1.1.4

## 2.2.3

### Patch Changes

- update deps
- Updated dependencies
  - @shware/utils@1.1.3

## 2.2.2

### Patch Changes

- update deps
- Updated dependencies
  - @shware/utils@1.1.1

## 2.2.1

### Patch Changes

- fix package error

## 2.2.0

### Minor Changes

- use @shware/utils

## 2.1.0

### Minor Changes

- remove null value

## 2.0.1

### Patch Changes

- update deps

## 2.0.0

### Major Changes

- update error types and add more error details

## 1.2.13

### Patch Changes

- update deps

## 1.2.12

### Patch Changes

- update deps

## 1.2.11

### Patch Changes

- fix zero, empty string, false cache value

## 1.2.10

### Patch Changes

- remove axios dependency

## 1.2.9

### Patch Changes

- global -> globalThis

## 1.2.8

### Patch Changes

- add fetch utils

## 1.2.7

### Patch Changes

- update deps

## 1.2.6

### Patch Changes

- update deps

## 1.2.5

### Patch Changes

- add base62 support

## 1.2.4

### Patch Changes

- update deps

## 1.2.3

### Patch Changes

- add origin and sec-fetch-site header support

## 1.2.2

### Patch Changes

- chore: eslint

## 1.2.1

### Patch Changes

- fix build

## 1.2.0

### Minor Changes

- support string config

## 1.1.13

### Patch Changes

- update deps

## 1.1.12

### Patch Changes

- add once util

## 1.1.11

### Patch Changes

- add authorizer function

## 1.1.10

### Patch Changes

- add csrf middleware

## 1.1.9

### Patch Changes

- update deps
