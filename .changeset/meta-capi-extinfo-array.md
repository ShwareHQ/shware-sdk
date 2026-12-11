---
'@shware/analytics': patch
---

Send an app event's Meta Conversions API `app_data.extinfo` as the documented 16-element array of strings (unknown values as empty strings) instead of a sparse object keyed by index, which Meta rejects with error subcode 2804043 and which failed every batch carrying an app event.
