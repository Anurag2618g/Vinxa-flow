/**
 * Property 13: LLM Response Validator Correctly Classifies JSON
 *
 * Validates: Requirements 4.4
 *
 * The validator must accept any well-formed JSON object containing a
 * non-empty summary string, a decisions array, and an actionItems array,
 * regardless of extra fields or payload contents. It must reject responses
 * that are malformed JSON, have a missing/empty summary, non-array
 * decisions/actionItems, or a non-object top-level value. Extra fields
 * never cause rejection.
 */

import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { validateLLMResponse } from '@/server/llm/llm-extractor'

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Non-empty summary string guaranteed non-empty after trimming. */
const nonEmptySummaryArb = fc
  .string({ minLength: 1, maxLength: 50 })
  .map((s) => `s ${s}`)

/** Arbitrary JSON-serialisable value for use as extra field values. */
const extraValueArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.string({ maxLength: 30 }),
  fc.integer(),
  fc.double(),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.string({ maxLength: 10 }), { maxLength: 5 }),
  fc.record({ key: fc.string({ maxLength: 10 }) }),
)

/** Unique extra field names that never collide with the three required fields. */
const extraFieldsArb = fc
  .array(
    fc
      .string({ minLength: 1, maxLength: 15 })
      .map((s) => `x${s.replace(/[^A-Za-z0-9_]/g, 'y')}`),
    { maxLength: 5 },
  )
  .map((keys) => Array.from(new Set(keys)))

/** A valid notes object with the three required fields and varied content. */
const validNotesArb = fc.record({
  summary: nonEmptySummaryArb,
  decisions: fc.array(fc.oneof(fc.string({ maxLength: 40 }), fc.integer()), {
    maxLength: 10,
  }),
  actionItems: fc.array(
    fc.oneof(
      fc.string({ maxLength: 40 }),
      fc.record({
        owner: fc.string({ maxLength: 20 }),
        context: fc.oneof(fc.string({ maxLength: 40 }), fc.integer()),
      }),
    ),
    { maxLength: 10 },
  ),
})

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Property 13: LLM Response Validator Correctly Classifies JSON', () => {
  /**
   * 1. Valid JSON objects with non-empty summary, decisions array, and
   *    actionItems array — validator must accept.
   *
   * Validates: Requirements 4.4
   */
  it('accepts valid response objects with all required fields', () => {
    fc.assert(
      fc.property(validNotesArb, (notes) => {
        const parsed = validateLLMResponse(JSON.stringify(notes))

        expect(parsed.summary).toBe(notes.summary)
        expect(Array.isArray(parsed.decisions)).toBe(true)
        expect(Array.isArray(parsed.actionItems)).toBe(true)
        expect(parsed.decisions).toHaveLength(notes.decisions.length)
        expect(parsed.actionItems).toHaveLength(notes.actionItems.length)
      }),
      { numRuns: 100 },
    )
  })

  /**
   * 2. Valid JSON objects missing one or more required fields — validator
   *    must reject.
   *
   * Validates: Requirements 4.4
   */
  it('rejects objects with one or more required fields absent', () => {
    // Enumerate all 7 strict subsets of {summary, decisions, actionItems}
    // that omit at least one field.
    const subsets: Array<Partial<{ summary: unknown; decisions: unknown; actionItems: unknown }>> = [
      {},
      { summary: 'ok' },
      { decisions: [] },
      { actionItems: [] },
      { summary: 'ok', decisions: [] },
      { summary: 'ok', actionItems: [] },
      { decisions: [], actionItems: [] },
    ]

    for (const partial of subsets) {
      expect(
        () => validateLLMResponse(JSON.stringify(partial)),
        `should reject: ${JSON.stringify(partial)}`,
      ).toThrow()
    }
  })

  /**
   * 3. JSON with an empty summary string — validator must reject.
   *
   * Validates: Requirements 4.4
   */
  it('rejects responses with an empty or whitespace-only summary', () => {
    const emptySummaryArb = fc.oneof(
      fc.constant(''),
      fc.constant('   '),
      fc.constant('\t\n'),
    )

    fc.assert(
      fc.property(emptySummaryArb, (emptySummary) => {
        const body = {
          summary: emptySummary,
          decisions: [],
          actionItems: [],
        }
        expect(() => validateLLMResponse(JSON.stringify(body))).toThrow(
          'summary',
        )
      }),
      { numRuns: 100 },
    )
  })

  /**
   * 4. Valid JSON objects with extra fields beyond the required ones — validator
   *    must accept; extra fields never cause rejection.
   *
   * Validates: Requirements 4.4
   */
  it('accepts valid responses that carry extra fields', () => {
    fc.assert(
      fc.property(extraFieldsArb, fc.array(extraValueArb, { maxLength: 8 }), (keys, values) => {
        const body: Record<string, unknown> = {
          summary: 'always valid',
          decisions: [],
          actionItems: [],
        }
        keys.forEach((key, i) => {
          body[key] = values[i % Math.max(values.length, 1)] ?? i
        })

        expect(() => validateLLMResponse(JSON.stringify(body))).not.toThrow()
      }),
      { numRuns: 100 },
    )
  })

  /**
   * 5. Invalid (non-parseable) JSON strings — validator must reject.
   *
   * Validates: Requirements 4.4
   */
  it('rejects non-parseable JSON strings', () => {
    const malformedArb = fc
      .string({ minLength: 1, maxLength: 60 })
      .filter((s) => {
        try {
          JSON.parse(s)
          return false
        } catch {
          return true
        }
      })

    fc.assert(
      fc.property(malformedArb, (raw) => {
        expect(() => validateLLMResponse(raw)).toThrow('not valid JSON')
      }),
      { numRuns: 100 },
    )
  })

  /**
   * Bonus: Non-object top-level JSON values (arrays, primitives, null) —
   * validator must reject.
   *
   * Validates: Requirements 4.4
   */
  it('rejects non-object top-level JSON values', () => {
    const nonObjectArb = fc.oneof(
      fc.array(fc.integer(), { minLength: 1, maxLength: 5 }),
      fc.integer(),
      fc.constant(null),
      fc.boolean(),
    )

    fc.assert(
      fc.property(nonObjectArb, (value) => {
        expect(() =>
          validateLLMResponse(JSON.stringify(value)),
        ).toThrow('not an object')
      }),
      { numRuns: 100 },
    )
  })

  /**
   * Bonus: decisions or actionItems not an array — validator must reject.
   *
   * Validates: Requirements 4.4
   */
  it('rejects responses where decisions or actionItems is not an array', () => {
    const nonArrayArb = fc.oneof(
      fc.string({ minLength: 1, maxLength: 20 }),
      fc.integer(),
      fc.constant(null),
      fc.record({ a: fc.integer() }),
    )

    fc.assert(
      fc.property(nonArrayArb, nonArrayArb, (decisions, actionItems) => {
        const base = { summary: 'valid summary' }
        expect(() =>
          validateLLMResponse(
            JSON.stringify({ ...base, decisions, actionItems: [] }),
          ),
        ).toThrow('decisions')
        expect(() =>
          validateLLMResponse(
            JSON.stringify({ ...base, decisions: [], actionItems }),
          ),
        ).toThrow('actionItems')
      }),
      { numRuns: 100 },
    )
  })
})
