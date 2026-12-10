---
'@shware/analytics': minor
---

`@shware/analytics/native/posthog` accepts `posthog-react-native` 5.x as well as 4.87+ (peer
`^4.87.0 || ^5.0.0`); the integration's calls (`capture`, `identify` with an id, `reset`,
`captureException`, `before_send`) are unchanged in 5.x. The `react` / `react-dom` peers drop to
`^19.3.0`, the version Expo SDK 58 pins.
