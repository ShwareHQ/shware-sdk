---
'@shware/analytics': minor
---

Report what made an interaction slow with an `INP` event that is not rated good: `metric_interaction_target`, `metric_interaction_type`, `metric_load_state`, the three phases (`metric_input_delay`, `metric_processing_duration`, `metric_presentation_delay`) and the longest script (`metric_longest_script_*`). Applies to `@shware/analytics/react`; the Next.js entry reports through `next/web-vitals`, which has no attribution.
