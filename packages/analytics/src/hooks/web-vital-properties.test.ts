import { describe, expect, it } from 'vitest';
import type { INPAttribution } from 'web-vitals';
import { type WebVitalMetric, webVitalProperties } from './web-vital-properties';

const base = {
  value: 320,
  delta: 320,
  rating: 'needs-improvement',
  id: 'v5-1',
  navigationType: 'navigate',
} satisfies Partial<WebVitalMetric>;

const common = {
  value: 320,
  metric_id: 'v5-1',
  metric_value: 320,
  metric_delta: 320,
  metric_rating: 'needs-improvement',
  metric_navigation_type: 'navigate',
  non_interaction: true,
};

function attribution(overrides: Partial<INPAttribution> = {}): INPAttribution {
  return {
    interactionTarget: 'main>div.editor>button.render',
    interactionType: 'pointer',
    processedEventEntries: [],
    inputDelay: 12.4,
    processingDuration: 250.6,
    presentationDelay: 57,
    loadState: 'complete',
    longAnimationFrameEntries: [],
    ...overrides,
  };
}

describe('webVitalProperties', () => {
  it('reports the metric itself for a metric without attribution', () => {
    expect(webVitalProperties({ ...base, name: 'LCP' })).toEqual(common);
    expect(webVitalProperties({ ...base, name: 'INP' })).toEqual(common);
  });

  it('adds the element and the three phases for INP, in whole milliseconds', () => {
    expect(webVitalProperties({ ...base, name: 'INP', attribution: attribution() })).toEqual({
      ...common,
      metric_interaction_target: 'main>div.editor>button.render',
      metric_interaction_type: 'pointer',
      metric_load_state: 'complete',
      metric_input_delay: 12,
      metric_processing_duration: 251,
      metric_presentation_delay: 57,
    });
  });

  it('adds the longest script when the browser reports long animation frames', () => {
    const longestScript = {
      subpart: 'processing-duration',
      intersectingDuration: 201.7,
      entry: {
        invoker: 'BUTTON.render.onclick',
        sourceURL: 'https://example.com/assets/editor-abc123.js',
      },
    } as INPAttribution['longestScript'];
    expect(
      webVitalProperties({ ...base, name: 'INP', attribution: attribution({ longestScript }) })
    ).toMatchObject({
      metric_longest_script_subpart: 'processing-duration',
      metric_longest_script_duration: 202,
      metric_longest_script_invoker: 'BUTTON.render.onclick',
      metric_longest_script_source: 'https://example.com/assets/editor-abc123.js',
    });
  });

  it('leaves out what the browser could not tell and caps long text', () => {
    const properties = webVitalProperties({
      ...base,
      name: 'INP',
      attribution: attribution({
        interactionTarget: `${'div>'.repeat(60)}button`,
        interactionType: undefined,
      }),
    });
    expect(properties).not.toHaveProperty('metric_interaction_type');
    expect(properties).not.toHaveProperty('metric_longest_script_source');
    expect(properties.metric_interaction_target).toHaveLength(100);
  });

  it('sends no cause with an interaction rated good', () => {
    const good = { ...base, value: 80, delta: 80, rating: 'good' };
    expect(webVitalProperties({ ...good, name: 'INP', attribution: attribution() })).toEqual({
      ...common,
      value: 80,
      metric_value: 80,
      metric_delta: 80,
      metric_rating: 'good',
    });
  });

  it('ignores attribution on other metrics', () => {
    expect(webVitalProperties({ ...base, name: 'LCP', attribution: attribution() })).toEqual(
      common
    );
  });
});
