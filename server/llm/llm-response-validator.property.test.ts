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
import { validateLLMResponse } from './llm-extractor'

// A summary that is guaranteed non-empty after trimming.
const nonEmptySummaryArb = fc
  .string({ minLength: 1, maxLength: 50 })
  .map((s) => `s ${s}`)

const extraValueArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.string({ maxLength: 30 }),
  fc.integer(),
  fc.double(),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.string({ maxLength: 10 }), { maxLength: 5 }),
  fc.record({ key: fc.string({ maxLength: 10 }) })
)

// Random extra field names that never collide with the required fields.
const extraFieldsArb = fc
  .array(
    fc
      .string({ minLength: 1, maxLength: 15 })
      .map((s) => `x${s.replace(/[^A-Za-z0-9_]/g, 'y')}`),
    { maxLength: 5 }
  )
  .map((keys) => Array.from(new Set(keys)))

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
      })
    ),
    { maxLength: 10 }
  ),
})

const rawStringOrNumberPayloadArb = fc.oneof(
  fc.string({ maxLength: 20 }),
  fc.integer()
)

describe('Property 13: LLM Response Validator Correctly Classifies JSON', () => {
  // Validates: Requirements 4.4
  it('accepts any valid response object with required fields and arbitrary extra fields/payloads', () => {
    fc.assert(
      fc.property(
        validNotesArb,
        extraFieldsArb,
        fc.array(rawStringOrNumberPayloadArb, { maxLength: 5 }),
        (notes, keys, payloads) => {
          const body: Record<string, unknown> = { ...notes }
          keys.forEach((key, i) => {
            body[key] = payloads[i % Math.max(payloads.length, 1)] ?? i
          })
          payloads.forEach((p, i) => {
            body[`payload_${i}`] = p
          })

          const parsed = validateLLMResponse(JSON.stringify(body))

          expect(parsed.summary).toBe(notes.summary)
          expect(Array.isArray(parsed.decisions)).toBe(true)
          expect(Array.isArray(parsed.actionItems)).toBe(true)
          expect(parsed.decisions).toHaveLength(notes.decisions.length)
          expect(parsed.actionItems).toHaveLength(notes.actionItems.length)
        }
      ),
      { numRuns: 200 }
    )
  })

  // Validates: Requirements 4.4
  it('rejects malformed JSON', () => {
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
      { numRuns: 200 }
    )
  })

  // Validates: Requirements 4.4
  it('rejects responses with a missing or empty summary', () => {
    const badSummaryArb = fc.option(
      fc.oneof(
        fc.constantFrom('', '   ', '\t\n'),
        fc.integer(),
        fc.constant(null),
        fc.array(fc.string({ maxLength: 5 }))
      ),
      { nil: undefined }
    )

    fc.assert(
      fc.property(badSummaryArb, (summary) => {
        const body: Record<string, unknown> = {
          decisions: [],
          actionItems: [],
        }
        if (summary !== undefined) body.summary = summary

        expect(() => validateLLMResponse(JSON.stringify(body))).toThrow(
          'summary'
        )
      }),
      { numRuns: 200 }
    )
  })

  // Validates: Requirements 4.4
  it('rejects responses where decisions or actionItems is not an array', () => {
    const nonArrayArb = fc.oneof(
      fc.string({ minLength: 1, maxLength: 20 }),
      fc.integer(),
      fc.constant(null),
      fc.record({ a: fc.integer() })
    )

    fc.assert(
      fc.property(nonArrayArb, nonArrayArb, (decisions, actionItems) => {
        const base = { summary: 'valid summary' }
        expect(() =>
          validateLLMResponse(
            JSON.stringify({ ...base, decisions, actionItems: [] })
          )
        ).toThrow('decisions')
        expect(() =>
          validateLLMResponse(
            JSON.stringify({ ...base, decisions: [], actionItems })
          )
        ).toThrow('actionItems')
      }),
      { numRuns: 200 }
    )
  })

  // Validates: Requirements 4.4
  it('rejects non-object top-level JSON values', () => {
    const nonObjectArb = fc.oneof(
      fc.array(fc.integer(), { minLength: 1, maxLength: 5 }),
      fc.integer(),
      fc.string({ minLength: 1, maxLength: 20 }).filter((s) => {
        try {
          return typeof JSON.parse(s) === 'string'
        } catch {
          return false
        }
      }),
      fc.constant(null),
      fc.boolean()
    )

    fc.assert(
      fc.property(nonObjectArb, (value) => {
        expect(() =>
          validateLLMResponse(JSON.stringify(value))
        ).toThrow('not an object')
      }),
      { numRuns: 200 }
    )
  })

  // Validates: Requirements 4.4
  it('extra fields never cause rejection of an otherwise valid response', () => {
    fc.assert(
      fc.property(
        extraFieldsArb,
        fc.array(extraValueArb, { maxLength: 8 }),
        (keys, values) => {
          const body: Record<string, unknown> = {
            summary: 'always valid',
            decisions: [],
            actionItems: [],
          }
          keys.forEach((key, i) => {
            body[key] = values[i % Math.max(values.length, 1)] ?? i
          })

          expect(() =>
            validateLLMResponse(JSON.stringify(body))
          ).not.toThrow()
        }
      ),
      { numRuns: 200 }
    )
  })
})
