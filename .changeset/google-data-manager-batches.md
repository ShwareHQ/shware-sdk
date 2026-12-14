---
'@shware/analytics': major
---

Replace the Google Ads TrackEvent adapter in `@shware/analytics/server` with `createGoogleDataManager({ clientId, clientSecret, refreshToken })`. Remove `googleAdsConversions` from `setupConversions` and call `gdm.sendGoogleAdsEvents` or `gdm.sendGA4Events` with web events. Each call targets one destination and accepts up to 2,000 events. Pass raw identifiers per event for normalization and hashing.

The standalone `sendGoogleAdsEvents`, `getDataManagerEvent`, `normalizeEmail` and adapter-specific types are removed. The client refreshes OAuth tokens and returns a receipt, submitted and skipped transaction IDs, and field warnings.

Callers now own retries for network failures, HTTP 429 and 5xx responses. The client retries once after a 401. Use an UPLOAD_CLICKS action for Ads. Use `skippedEvents` alongside `skippedTransactionIds` for reasons and retry timing. The SDK tolerates up to two minutes of forward clock skew for GA4. Google HTTP error bodies are always sanitized JSON strings.
