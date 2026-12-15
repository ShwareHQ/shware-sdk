import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';
import {
  createLinkSchema,
  createTrackEventSchema,
  createVisitorSchema,
  propertiesSchema,
  tagsSchema,
  updateVisitorSchema,
  userProvidedDataSchema,
} from './index';

function validationIssues(schema: z.core.$ZodType, input: unknown) {
  const result = z.safeParse(schema, input);
  expect(result.success).toBe(false);
  if (result.success) throw new Error('Expected schema validation to fail');
  expect(result.error).toBeInstanceOf(z.core.$ZodError);
  return result.error.issues;
}

/**
 * These schemas drop and truncate silently, by design — nothing downstream can tell that a value
 * was shortened or a property left behind, so nothing else would notice if the policy changed.
 */
describe('propertiesSchema', () => {
  const parse = (properties: unknown) =>
    propertiesSchema.parse(properties) as Record<string, unknown>;

  it('truncates an oversized value and leaves the rest of the event alone', () => {
    const parsed = parse({ long: 'a'.repeat(600), value: 42, ok: true });
    expect(parsed.long).toHaveLength(512);
    expect(parsed).toMatchObject({ value: 42, ok: true });
  });

  it('drops an unusable key, trims the usable ones', () => {
    expect(parse({ ['k'.repeat(129)]: 1, '   ': 2, '  padded  ': 3 })).toEqual({ padded: 3 });
  });

  it('caps a nested item list at 200 entries instead of rejecting it', () => {
    const parsed = parse({
      items: Array.from({ length: 250 }, (_, i) => ({ item_id: `sku-${i}` })),
    }) as { items: unknown[] };
    expect(parsed.items).toHaveLength(200);
  });

  it('keeps the first 64 properties in insertion order', () => {
    const parsed = parse(Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`k${i}`, i])));
    expect(Object.keys(parsed)).toHaveLength(64);
    expect(parsed.k63).toBe(63);
    expect(parsed.k64).toBeUndefined();
  });
});

describe('createTrackEventSchema', () => {
  const event = (properties: Record<string, unknown>) => ({
    name: 'click',
    visitor_id: '019485d9-8b41-7000-8000-000000000001',
    session_id: '019485d9-8b41-7000-8000-000000000002',
    platform: 'web' as const,
    environment: 'production' as const,
    timestamp: '2026-01-01T00:00:00.000Z',
    tags: {},
    properties,
  });

  it('does not lose the batch to one oversized value', () => {
    const parsed = createTrackEventSchema.parse([
      event({ link_text: 'a'.repeat(5000) }),
      event({ kept: 'second event' }),
    ]);

    expect(parsed).toHaveLength(2);
    expect(parsed[0].properties?.link_text).toHaveLength(512);
    expect(parsed[1].properties?.kept).toBe('second event');
  });

  describe('a wrong client clock', () => {
    const now = Date.parse('2026-09-29T12:00:00.000Z');
    const at = (timestamp: string) => ({ ...event({}), timestamp });
    const times = (events: ReturnType<typeof at>[]) =>
      createTrackEventSchema.parse(events).map((e) => e.timestamp);

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(now);
    });
    afterEach(() => vi.useRealTimers());

    it('moves a batch stamped in another year onto the server clock, keeping its spacing', () => {
      expect(times([at('2019-12-02T08:00:00.000Z'), at('2019-12-02T08:00:05.000Z')])).toEqual([
        '2026-09-29T11:59:55.000Z',
        '2026-09-29T12:00:00.000Z',
      ]);
      expect(times([at('1970-01-01T00:00:00.000Z')])).toEqual(['2026-09-29T12:00:00.000Z']);
      expect(times([at('2031-01-01T00:00:00.000Z')])).toEqual(['2026-09-29T12:00:00.000Z']);
    });

    it('moves a batch from a clock a few minutes fast back by its lead, keeping its spacing', () => {
      // Ahead by any amount is wrong: the conversions APIs refuse an event from the future.
      expect(times([at('2026-09-29T12:02:50.000Z'), at('2026-09-29T12:03:00.000Z')])).toEqual([
        '2026-09-29T11:59:50.000Z',
        '2026-09-29T12:00:00.000Z',
      ]);
      // Only the events ahead move; the one already in the past keeps its time.
      expect(times([at('2026-09-29T11:59:00.000Z'), at('2026-09-29T12:00:30.000Z')])).toEqual([
        '2026-09-29T11:59:00.000Z',
        '2026-09-29T12:00:00.000Z',
      ]);
    });

    it('leaves a batch that is late by hours, not wrong, as it was', () => {
      const late = ['2026-09-29T03:00:00.000Z', '2026-09-29T11:59:00.000Z'];
      expect(times(late.map(at))).toEqual(late);
    });

    it('moves only the wrong events of a batch, never the right ones', () => {
      // One event from a clock set years ahead cannot drag the rest back with it.
      expect(times([at('2026-09-29T11:59:00.000Z'), at('2030-01-01T00:00:00.000Z')])).toEqual([
        '2026-09-29T11:59:00.000Z',
        '2026-09-29T12:00:00.000Z',
      ]);
      // Old events stamped before the clock was fixed move together, the right one stays.
      expect(
        times([
          at('2019-12-02T08:00:00.000Z'),
          at('2019-12-02T08:00:30.000Z'),
          at('2026-09-29T11:59:50.000Z'),
        ])
      ).toEqual([
        '2026-09-29T11:59:30.000Z',
        '2026-09-29T12:00:00.000Z',
        '2026-09-29T11:59:50.000Z',
      ]);
    });

    it('gives the server time to an event that is still out after the move', () => {
      // Two wrong clocks in one batch: 1970 moved by 2030's offset is still years off.
      expect(times([at('1970-01-01T00:00:00.000Z'), at('2030-01-01T00:00:00.000Z')])).toEqual([
        '2026-09-29T12:00:00.000Z',
        '2026-09-29T12:00:00.000Z',
      ]);
    });
  });

  it('rejects an empty batch and non-uuid identity', () => {
    expect(validationIssues(createTrackEventSchema, [])).toContainEqual(
      expect.objectContaining({ code: 'too_small', origin: 'array', minimum: 1, path: [] })
    );
    expect(
      validationIssues(createTrackEventSchema, [{ ...event({}), visitor_id: 'not-a-uuid' }])
    ).toContainEqual(
      expect.objectContaining({ code: 'invalid_format', format: 'uuid', path: [0, 'visitor_id'] })
    );
  });

  it('keeps a client-generated v7 event id, and accepts a batch from a client that sends none', () => {
    const id = '019485d9-8b41-7000-8000-000000000003';
    const [withId, withoutId] = createTrackEventSchema.parse([{ ...event({}), id }, event({})]);
    expect(withId.id).toBe(id);
    expect(withoutId.id).toBeUndefined();
  });

  it('rejects an id, visitor_id or session_id that is not a uuidv7', () => {
    const v4 = '3b241101-e2bb-4255-8caf-4136c566a962';
    for (const field of ['id', 'visitor_id', 'session_id'] as const) {
      for (const value of [v4, 'event-1', '']) {
        expect(
          validationIssues(createTrackEventSchema, [{ ...event({}), [field]: value }])
        ).toContainEqual(
          expect.objectContaining({ code: 'invalid_format', format: 'uuid', path: [0, field] })
        );
      }
    }
    // The SDK's own ids pass: a batch as `track()` sends it.
    const v7 = '019485d9-8b41-7000-8000-000000000003';
    expect(
      createTrackEventSchema.parse([{ ...event({}), id: v7, visitor_id: v7, session_id: v7 }])
    ).toHaveLength(1);
  });
});

describe('tagsSchema', () => {
  it("drops the server's network keys a client sends", () => {
    const tags = tagsSchema.parse({
      language: 'en',
      ip_address: '198.51.100.1',
      ip_network: '198.51.100.1/32',
    }) as Record<string, unknown>;
    expect(tags).toEqual({ language: 'en' });
  });

  it('truncates an oversized tag to 1024 characters and keeps the batch', () => {
    const parsed = createTrackEventSchema.parse([
      {
        name: 'page_view',
        visitor_id: '019485d9-8b41-7000-8000-000000000001',
        session_id: '019485d9-8b41-7000-8000-000000000002',
        platform: 'web',
        environment: 'production',
        timestamp: new Date().toISOString(),
        tags: { page_location: `https://example.com/?q=${'a'.repeat(5000)}`, utm_source: 'kept' },
      },
    ]);

    expect(parsed).toHaveLength(1);
    expect(parsed[0].tags.page_location).toHaveLength(1024);
    expect(parsed[0].tags.page_location?.startsWith('https://example.com/?q=')).toBe(true);
    expect(parsed[0].tags.utm_source).toBe('kept');
  });

  it('leaves a tag of exactly 1024 characters unchanged', () => {
    const value = 'a'.repeat(1024);
    expect(tagsSchema.parse({ page_referrer: value }).page_referrer).toBe(value);
  });

  it('truncates the deprecated legacy fields too', () => {
    const long = 'a'.repeat(2000);
    // oxlint-disable-next-line typescript/no-deprecated -- Exercising the legacy input fields.
    const { source_url, fbc, fbp, rdt_uuid } = tagsSchema.parse({
      source_url: long,
      fbc: long,
      fbp: long,
      rdt_uuid: long,
    });
    for (const value of [source_url, fbc, fbp, rdt_uuid]) expect(value).toHaveLength(1024);
  });

  it('still rejects a device_id over 36 characters instead of truncating it', () => {
    expect(validationIssues(tagsSchema, { device_id: 'd'.repeat(37) })).toContainEqual(
      expect.objectContaining({ code: 'too_big', maximum: 36, path: ['device_id'] })
    );
  });

  it('accepts the WxH screen resolution shape and rejects anything else', () => {
    expect(tagsSchema.parse({ screen_resolution: '390x844' }).screen_resolution).toBe('390x844');
    expect(validationIssues(tagsSchema, { screen_resolution: '390' })).toContainEqual(
      expect.objectContaining({
        code: 'invalid_format',
        format: 'regex',
        path: ['screen_resolution'],
      })
    );
  });
});

describe('userProvidedDataSchema', () => {
  it('normalizes email casing and enforces E.164 phone numbers', () => {
    const parsed = userProvidedDataSchema.parse({
      email: '  Ada@Example.COM ',
      phone_number: '+14155551234',
    });
    expect(parsed.email).toBe('ada@example.com');
    expect(
      validationIssues(userProvidedDataSchema, { phone_number: '(415) 555-1234' })
    ).toContainEqual(
      expect.objectContaining({ code: 'invalid_format', format: 'e164', path: ['phone_number'] })
    );
  });

  it('uppercases the two-letter country code and rejects longer forms', () => {
    const parsed = userProvidedDataSchema.parse({ address: { country: 'us' } });
    expect(parsed.address).toMatchObject({ country: 'US' });
    expect(
      validationIssues(userProvidedDataSchema, { address: { country: 'USA' } })
    ).toContainEqual(
      expect.objectContaining({
        code: 'invalid_format',
        format: 'regex',
        path: ['address', 'country'],
      })
    );
  });

  it('caps the multi-value lists (3 emails, 2 addresses)', () => {
    const emails = ['a@x.co', 'b@x.co', 'c@x.co', 'd@x.co'];
    const issues = validationIssues(userProvidedDataSchema, { email: emails });
    expect(issues).toContainEqual(
      expect.objectContaining({ code: 'invalid_union', path: ['email'] })
    );
    const union = issues.find((issue) => issue.code === 'invalid_union');
    expect(union?.errors.flat()).toContainEqual(
      expect.objectContaining({ code: 'too_big', origin: 'array', maximum: 3, path: [] })
    );
    expect(userProvidedDataSchema.parse({ email: emails.slice(0, 3) }).email).toHaveLength(3);
  });
});

describe('createLinkSchema', () => {
  const base = {
    url: 'https://x.test/promo',
    utm_source: 'newsletter',
    utm_medium: 'email',
    utm_campaign: 'spring',
  };

  it('turns an empty optional utm into undefined instead of storing ""', () => {
    const parsed = createLinkSchema.parse({ ...base, utm_term: '', utm_content: 'cta-a' });
    expect(parsed.utm_term).toBeUndefined();
    expect(parsed.utm_content).toBe('cta-a');
  });

  it('requires source, medium and campaign', () => {
    expect(validationIssues(createLinkSchema, { url: 'https://x.test', utm_source: 'a' })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'invalid_type', expected: 'string', path: ['utm_medium'] }),
        expect.objectContaining({
          code: 'invalid_type',
          expected: 'string',
          path: ['utm_campaign'],
        }),
      ])
    );
  });
});

describe('updateVisitorSchema', () => {
  it('takes a sign-in without tags, and an older client that still sends them', () => {
    const user_id = '0199e7a0-0000-7000-8000-000000000001';
    expect(updateVisitorSchema.parse({ user_id })).toEqual({ user_id });
    expect(updateVisitorSchema.parse({ tags: { language: 'en' } })).toMatchObject({
      tags: { language: 'en' },
    });
  });
});

describe('createVisitorSchema', () => {
  it('drops the properties older clients still send, a copy of their tags', () => {
    const parsed = createVisitorSchema.parse({
      device_id: 'd',
      platform: 'web',
      environment: 'production',
      tags: { language: 'en' },
      properties: { language: 'en' },
    });
    expect(parsed).not.toHaveProperty('properties');
    expect(parsed.tags).toEqual({ language: 'en' });
  });
});
