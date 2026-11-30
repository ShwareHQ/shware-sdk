import { useEffect, useEffectEvent } from 'react';
// The attribution build: each metric also says what caused it (for INP: the element, the phases
// of the delay, the longest script). It is the package's only other entry with a CommonJS build,
// so the per-metric modules, which would keep attribution to INP alone, are not an option.
import {
  type MetricWithAttribution,
  onCLS,
  onFCP,
  onINP,
  onLCP,
  onTTFB,
} from 'web-vitals/attribution';

export function useReportWebVitals(reportWebVitalsFn: (metric: MetricWithAttribution) => void) {
  // Callers (e.g. `Analytics`) pass an inline callback and re-render on every
  // navigation, and the published build is not React Compiler output, so the
  // reference changes each render. web-vitals offers no way to unsubscribe, so
  // subscribe once per mount and always forward to the latest callback.
  const report = useEffectEvent((metric: MetricWithAttribution) => reportWebVitalsFn(metric));

  useEffect(() => {
    onCLS(report);
    onLCP(report);
    onINP(report);
    onFCP(report);
    onTTFB(report);
  }, []);
}
