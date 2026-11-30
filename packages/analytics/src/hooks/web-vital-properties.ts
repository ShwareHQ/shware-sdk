import type { INPAttribution } from 'web-vitals';

/** The fields of a web-vitals `Metric` an event carries; Next's own metric type fits it too. */
export interface WebVitalMetric {
  id: string;
  name: string;
  value: number;
  delta: number;
  rating: string;
  navigationType: string;
  /** Present on INP when the metric comes from web-vitals' attribution build. */
  attribution?: unknown;
}

// A selector can run long on a deeply nested element; event stores cap string values.
const MAX_TEXT = 100;

function text(value: string | undefined): string | undefined {
  return value ? value.slice(0, MAX_TEXT) : undefined;
}

function milliseconds(value: number | undefined): number | undefined {
  return value === undefined ? undefined : Math.round(value);
}

/**
 * What made an interaction slow: the element, the three phases of the delay, and the script
 * that ran longest. Enough to find the handler without a session replay. Keys whose value is
 * unknown (no Long Animation Frames API, element removed before the callback) are left out.
 */
function inpAttributionProperties(attribution: INPAttribution) {
  const script = attribution.longestScript;
  const properties = {
    metric_interaction_target: text(attribution.interactionTarget),
    metric_interaction_type: attribution.interactionType,
    metric_load_state: attribution.loadState,
    metric_input_delay: milliseconds(attribution.inputDelay),
    metric_processing_duration: milliseconds(attribution.processingDuration),
    metric_presentation_delay: milliseconds(attribution.presentationDelay),
    metric_longest_script_subpart: script?.subpart,
    metric_longest_script_duration: milliseconds(script?.intersectingDuration),
    metric_longest_script_invoker: text(script?.entry.invoker),
    metric_longest_script_source: text(script?.entry.sourceURL),
  };
  return Object.fromEntries(
    Object.entries(properties).filter(([, value]) => value !== undefined)
  ) as Partial<{ [K in keyof typeof properties]: NonNullable<(typeof properties)[K]> }>;
}

/** The event properties for a web vital; an INP that is not rated good adds its cause. */
export function webVitalProperties(metric: WebVitalMetric) {
  return {
    value: metric.delta,
    metric_id: metric.id,
    metric_value: metric.value,
    metric_delta: metric.delta,
    metric_rating: metric.rating,
    metric_navigation_type: metric.navigationType,
    non_interaction: true, // avoids affecting bounce rate.
    // A good interaction needs no diagnosis, and most are good: the cause is sent only with the
    // ones worth looking into, so the event stays small for everyone else.
    ...(metric.name === 'INP' && metric.rating !== 'good' && metric.attribution
      ? inpAttributionProperties(metric.attribution as INPAttribution)
      : {}),
  };
}
