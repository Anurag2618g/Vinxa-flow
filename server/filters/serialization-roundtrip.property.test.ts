import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { DatabaseFilter } from './database-filter'
import type { TranscriptSegment } from '../../types/index'

// Safe words that never match the filler-word regex, so generated text
// always survives cleaning and is accepted by the filter.
const SAFE_WORDS = [
  'hello',
  'world',
  'project',
  'meeting',
  'deadline',
  'tomorrow',
  'agenda',
  'review',
  'quarterly',
  'report',
]

// Whitespace variants interleaved with safe words exercise normalization.
const textArb = fc
  .array(
    fc.tuple(
      fc.constantFrom(...SAFE_WORDS),
      fc.constantFrom(' ', '  ', '\t', '\n', ' \t ')
    ),
    { minLength: 1, maxLength: 12 }
  )
  .map((pairs) =>
    pairs.map(([word]) => word).join(pairs.map(([, sep]) => sep).join(''))
  )

// Post-cleaning text is known: filler-free words with whitespace collapsed.
const expectedCleanedText = (raw: string): string =>
  raw.replace(/\s+/g, ' ').trim()

const transcriptSegmentArb: fc.Arbitrary<TranscriptSegment> = fc.record({
  segmentId: fc.uuid(),
  meetingId: fc.uuid(),
  speakerLabel: fc
    .string({ minLength: 1, maxLength: 20 })
    .filter((s) => s.trim().length > 0),
  startTimestamp: fc.date(),
  endTimestamp: fc.date(),
  text: textArb,
  // confidence >= 0.6 so segments always pass the confidence threshold
  confidence: fc.integer({ min: 600, max: 1000 }).map((n) => n / 1000),
  isFinal: fc.constant(true),
})

describe('Property 9: Serialization Round-Trip Preserves Segment Data', () => {
  // **Validates: Requirements 8.4**
  it('parsing serialize output yields strictly equal text, confidence, meetingId, and segmentId', async () => {
    await fc.assert(
      fc.asyncProperty(transcriptSegmentArb, async (segment) => {
        // Fresh filter scoped to this segment's (unique) meeting so the
        // duplicate check can never reject.
        const filter = new DatabaseFilter(segment.meetingId)

        const result = await filter.filter(segment)
        expect(result.accepted).toBe(true)
        if (!result.accepted || !result.segment) return

        const cleaned = result.segment
        const serialized = filter.serialize(cleaned)
        const parsed: Record<string, unknown> = JSON.parse(serialized)

        expect(parsed.text).toBe(cleaned.text)
        expect(parsed.confidence).toBe(cleaned.confidence)
        expect(parsed.meetingId).toBe(cleaned.meetingId)
        expect(parsed.segmentId).toBe(cleaned.segmentId)

        // The cleaned fields also match the original segment's semantics:
        // text is the normalized version of the raw text; ids and
        // confidence pass through unchanged.
        expect(cleaned.text).toBe(expectedCleanedText(segment.text))
        expect(cleaned.confidence).toBe(segment.confidence)
        expect(cleaned.meetingId).toBe(segment.meetingId)
        expect(cleaned.segmentId).toBe(segment.segmentId)
      }),
      { numRuns: 200 }
    )
  })
})
