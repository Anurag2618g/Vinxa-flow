import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { DatabaseFilter } from './database-filter'
import type { FilteredTranscriptSegment } from '../../types/index'

const segmentArb: fc.Arbitrary<FilteredTranscriptSegment> = fc.record({
  segmentId: fc.uuid(),
  meetingId: fc.uuid(),
  speakerLabel: fc
    .string({ minLength: 1, maxLength: 20 })
    .filter((s) => s.trim().length > 0),
  startTimestamp: fc.date(),
  text: fc.string({ minLength: 0, maxLength: 200 }),
  confidence: fc.integer({ min: 0, max: 1000 }).map((n) => n / 1000),
})

describe('Property 8: Serialization Produces Deterministic, Alphabetically-Sorted JSON', () => {
  // **Validates: Requirement 8.3**
  it('produces compact, alphabetically-sorted, byte-for-byte deterministic JSON', () => {
    const filter = new DatabaseFilter('test-meeting')

    fc.assert(
      fc.property(segmentArb, (segment) => {
        const out1 = filter.serialize(segment)
        const out2 = filter.serialize(segment)

        // Determinism: identical input, byte-for-byte identical output
        expect(out1).toBe(out2)

        // Compact: no whitespace between JSON tokens
        const parsed: Record<string, unknown> = JSON.parse(out1)
        const canonical = JSON.stringify(parsed)
        expect(out1).toBe(canonical)

        // Keys are alphabetically sorted
        const keys = Object.keys(parsed)
        expect(keys).toEqual([...keys].sort())
        expect(keys).toEqual(['confidence', 'meetingId', 'segmentId', 'text'])

        // Round-trip: serialized values match the source segment
        expect(parsed.meetingId).toBe(segment.meetingId)
        expect(parsed.segmentId).toBe(segment.segmentId)
        expect(parsed.text).toBe(segment.text)
        expect(parsed.confidence).toBe(segment.confidence)

        // Serialization is order-of-construction invariant: a manually
        // sorted object canonicalized must equal serialize's output.
        const manuallySorted: Record<string, unknown> = {
          confidence: segment.confidence,
          meetingId: segment.meetingId,
          segmentId: segment.segmentId,
          text: segment.text,
        }
        expect(out1).toBe(JSON.stringify(manuallySorted))
      }),
      { numRuns: 200 }
    )
  })
})
