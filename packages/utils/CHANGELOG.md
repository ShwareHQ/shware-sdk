# @shware/utils

## 2.0.5

### Patch Changes

- ab790be: Refresh dependencies: `@posthog/types` 1.428, `jose` 6.3, `path-to-regexp` 9.0.1. The `@shware/utils`
  `react` peer drops to `^19.3.0`, the version Expo SDK 58 pins.

## 2.0.4

### Patch Changes

- 74cabab: Update dependencies to their latest versions (`@posthog/types` 1.425, `cookie` 2.0.2, `jose` 6.2.17, `@slack/types` 3.3, `discord-api-types` 0.38.59, the bundled `bowser` 2.15, and the dev toolchain: vitest 5.1, tsdown 0.23.7, oxlint 1.94, oxfmt 0.79, pnpm 12). `path-to-regexp` stays on 8.x in `@shware/security`: 9.0 is ESM-only and moves the greedy match in multi-parameter segments, which would change what `param()` returns.

## 2.0.3

### Patch Changes

- 8a22c93: Fix `debounce` with `maxWait`: a continuous stream of calls invoked the function only once instead of at least every `maxWait`. It now tracks the time of the last invocation like lodash and invokes once `maxWait` has elapsed since it, both when the timer fires and when a new call arrives; `flush` also clears the pending timer so it cannot invoke a second time.

## 2.0.2

### Patch Changes

- 06367f4: The `debounce` `maxWait` option is documented as applying with `leading` too, which is how it already behaves.
- 06367f4: `expiringStorage.getItem` returns `null` instead of throwing when `localStorage` is undefined (SSR) or blocked, like `setItem` and `removeItem`.
- 06367f4: `waitForRequestIdleCallback` removes its `abort` listener from the signal once it resolves, so a long-lived signal no longer accumulates listeners.
- 06367f4: `once` tracks whether it has settled, so a falsy result (`0`, `''`, `false`, `null`) is returned from the cache like any other.
- 06367f4: `TokenBucket.removeTokens` waits for the configured `interval` (`minute`, `hour`, `day`) instead of waking every second, and the refill timer is `unref()`ed so it no longer keeps a Node process alive.

## 2.0.1

### Patch Changes

- ac5cb31: Update dependencies to their latest versions within the declared ranges (react 19.3.1, @tanstack/* , posthog-js, jose, stripe, discord-api-types and the rest); `tsdown` stays pinned at 0.23.1 because 0.23.2 pulls a dts plugin that refuses TypeScript 7 without `isolatedDeclarations`.

## 2.0.0

### Major Changes

- 214e552: `fetch` now retries only the idempotent methods by default (GET, HEAD, PUT, DELETE, OPTIONS get `retries: 3`; POST and PATCH get `0`, as RFC 9110 §9.2.2 allows repeating only a request known to be idempotent), never retries a `ReadableStream` body, and no longer retries 501, 505 or 511 (only 408, 429, 500, 502, 503 and 504). Pass `retries` explicitly for a POST the server deduplicates (a client-generated id or an `Idempotency-Key` header, which stays the caller's to choose).

## 1.8.0

### Minor Changes

- 2b8ec66: Fix Stripe minor-unit conversion: three-decimal currencies (BHD, JOD, KWD, OMR, TND) now divide by 1000 instead of 100, and UGX is treated as two-decimal like ISK, matching how the Stripe API represents its amounts. `@shware/utils` exports the new `THREE_DECIMAL_CURRENCIES`; `@shware/purchase`'s `minorUnits` / `price` and `@shware/analytics`' `stripeMinorUnits` now share its single table.

## 1.7.0

### Minor Changes

- 91b6d3b: Expose usePrevious from @shware/utils with its effect-updated previous-render snapshot behavior, public type declarations, and targeted React refs exemption.

### Patch Changes

- 91b6d3b: Preserve the synchronous render-time behavior of useDebouncedCallback and useLatestRef while adding precise lint compatibility annotations and documenting their existing concurrent-render boundary.
- 91b6d3b: Document and preserve hydration-safe persisted hint eligibility and per-mount dismissal sessions.

## 1.6.3

### Patch Changes

- a9ed686: Upgrade dependencies to their latest versions.

## 1.6.2

### Patch Changes

- 0d439e3: Upgrade dependencies and peer dependencies to their latest versions.

## 1.6.1

### Patch Changes

- Dependency refresh. Only development dependencies moved — `@types/node` 26.3.0 and `vitest` 4.1.11 — so the published output is identical to 1.6.0.

## 1.6.0

### Minor Changes

- `fetch` now runs `retryCondition` for every response, successful ones included, and awaits it, so APIs that report failures in the body of a 200 can be retried. The callback receives a clone, leaving the body of the returned response unread. Errors thrown by the callback now propagate instead of being retried as if they were network failures.

## 1.5.2

### Patch Changes

- Type-aware lint fixes (void-consistent debounce timer callbacks, `??=` in `once`); no behavior change.

## 1.5.1

### Patch Changes

- update visitor schema

## 1.5.0

### Minor Changes

- update deps, ts 7, tsdown

## 1.4.5

### Patch Changes

- update deps, fix oxlint, add page_referrer

## 1.4.4

### Patch Changes

- update deps

## 1.4.3

### Patch Changes

- update deps

## 1.4.2

### Patch Changes

- add waitForRequestIdleCallback

## 1.4.1

### Patch Changes

- update deps

## 1.4.0

### Minor Changes

- add react hooks

## 1.3.0

### Minor Changes

- update deps

## 1.2.1

### Patch Changes

- update deps

## 1.2.0

### Minor Changes

- update deps

## 1.1.5

### Patch Changes

- add useExponentialHint

## 1.1.4

### Patch Changes

- replace prettier and eslint with oxfmt and oxlint

## 1.1.3

### Patch Changes

- update deps

## 1.1.2

### Patch Changes

- add tests

## 1.1.1

### Patch Changes

- update deps

## 1.1.0

### Minor Changes

- add chunk & debounce, add throttle options

## 1.0.1

### Patch Changes

- add tests

## 1.0.0

### Major Changes

- add deps

## 0.1.3

### Patch Changes

- update deps

## 0.1.2

### Patch Changes

- update deps

## 0.1.1

### Patch Changes

- global -> globalThis

## 0.1.0

### Minor Changes

- add utils

## 0.0.2

### Patch Changes

- add fetch utils
