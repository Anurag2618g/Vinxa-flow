import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { DatabaseFilter } from './database-filter'
import type { TranscriptSegment } from '../../types/index'

// Whitespace characters that must collapse: spaces, tabs, newlines, CR, etc.
const WHITESPACE_RUNS = [
  ' ',
  '  ',
  '   ',
  '\t',
  '\t\t',
  '\n',
  '\r\n',
  ' \t\n ',
  '\u00a0',
  ' \u00a0\t',
] as const

const WORDS = [
  'hello',
  'world',
  'meeting',
  'notes',
  'quarterly',
  'review',
  'action',
  'items',
] as const

// Strings mixing words with arbitrary whitespace runs, including leading/trailing.
const messyTextArb = fc
  .array(
    fc.oneof(
      fc.constantFrom(...WORDS),
      fc.constantFrom(...WHITESPACE_RUNS)
    ),
    { maxLength: 40 }
  )
  .map((tokens) => tokens.join(''))

const segmentArb = fc.record({
  text: messyTextArb,
  confidence: fc.double({ min: 0.9, max: 1, noNaN: true }),
  meetingId: fc.uuid(),
  speakerLabel: fc.constantFrom('Speaker 1', 'Speaker 2'),
  startTimestamp: fc.date(),
  endTimestamp: fc.date(),
  isFinal: fc.constant(true),
})

const makeSegment = (p: {
  text: string
  confidence: number
  meetingId: string
  speakerLabel: string
  startTimestamp: Date
  endTimestamp: Date
  isFinal: boolean
}): TranscriptSegment => ({
  segmentId: 'seg-ws-1',
  ...p,
})

describe('Property 11: Whitespace Normalization Produces Canonical Text', () => {
  // Validates: Requirement 8.6
  it('normalizeWhitespace output has no consecutive, leading, or trailing whitespace and is idempotent', () => {
    const filter = new DatabaseFilter('meeting-prop-11')

    fc.assert(
      fc.property(messyTextArb, (input) => {
        const once = filter.normalizeWhitespace(input)

        // No consecutive whitespace in the output.
        expect(/\s{2,}/.test(once)).toBe(false)

        // No leading or trailing whitespace.
        expect(once).toBe(once.trim())

        // Idempotence: a second normalization pass is a no-op.
        expect(filter.normalizeWhitespace(once)).toBe(once)
      }),
      { numRuns: 200 }
    )
  })

  // Validates: Requirement 8.6
  it('filter() output text is canonical (normalized) for accepted segments', async () => {
    fc.assert(
      await fc.asyncProperty(segmentArb, async (seg) => {
        const filter = new DatabaseFilter(seg.meetingId)
        const result = await filter.filter(makeSegment(seg))

        if (result.accepted && result.segment) {
          const text = result.segment.text
          // Filler-free input: normalization is the last text transformation.
          expect(text).toBe(filter.normalizeWhitespace(text))
          expect(/\s{2,}/.test(text)).toBe(false)
          expect(text).toBe(text.trim())
        }
      }),
      { numRuns: 100 }
    )
  })
})
