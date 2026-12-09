import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '../../types/index'
import { DatabaseFilter } from './database-filter'

// Arbitrary confidence strictly below the 0.6 threshold, with good float
// coverage across the range [0, 0.6) including values near the boundary.
const lowConfidenceArb = fc
  .double({ min: 0, max: 0.6, noNaN: true })
  .filter((c) => c < 0.6)

const segmentArb = fc.record({
  segmentId: fc.option(fc.uuid(), { nil: undefined }),
  meetingId: fc.uuid(),
  speakerLabel: fc.string({ minLength: 1, maxLength: 20 }),
  startTimestamp: fc.date(),
  endTimestamp: fc.date(),
  text: fc.string({ minLength: 0, maxLength: 200 }),
  confidence: lowConfidenceArb,
  isFinal: fc.boolean(),
}) as fc.Arbitrary<TranscriptSegment>

describe('DatabaseFilter low-confidence rejection', () => {
  it('rejects every segment with confidence < 0.6', () => {
    /** Validates: Requirement 8.2 */
    fc.assert(
      fc.asyncProperty(segmentArb, async (segment) => {
        const filter = new DatabaseFilter(segment.meetingId)
        const result = await filter.filter(segment)

        expect(result).toEqual({
          accepted: false,
          rejectionReason: 'low_confidence',
        })
        expect(result.segment).toBeUndefined()
      }),
      { numRuns: 100 }
    )
  })
})
