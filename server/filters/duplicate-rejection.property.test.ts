import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { DatabaseFilter } from './database-filter'
import type { TranscriptSegment } from '../../types/index'

// Clean, filler-free words so post-filter text equals the raw content
// modulo whitespace/filler noise we deliberately inject.
const CLEAN_WORDS = [
  'hello',
  'world',
  'meeting',
  'notes',
  'quarterly',
  'review',
  'action',
  'items',
  'the',
  'team',
  'shipped',
  'feature',
] as const

const FILLER_NOISE = ['um', 'uh', 'like', 'you know', 'so', 'basically'] as const

const cleanWordArb = fc.constantFrom(...CLEAN_WORDS)

// Base text guaranteed to survive filtering unchanged (modulo whitespace).
const baseTextArb = fc
  .array(cleanWordArb, { minLength: 1, maxLength: 12 })
  .map((words) => words.join(' '))

// A variant of the base text that differs in raw form (filler noise,
// casing, extra whitespace) but yields the SAME post-filter text.
const noisyVariant = (base: string) => {
  const noise = FILLER_NOISE[Math.floor(Math.random() * FILLER_NOISE.length)]
  const padded = `  ${base}   ${noise}  `
  return padded.replace(/\s+/g, ' ')
}

const meetingIdArb = fc.uuid()

const makeSegment = (
  meetingId: string,
  text: string,
  index: number
): TranscriptSegment => ({
  segmentId: `seg-${index}`,
  meetingId,
  speakerLabel: 'Speaker 1',
  startTimestamp: new Date(0),
  endTimestamp: new Date(1000),
  text,
  confidence: 0.95,
  isFinal: true,
})

describe('Property 10: Duplicate Segments Are Rejected Within the Same Meeting', () => {
  // Validates: Requirement 8.5
  it('identical post-filter text in the same meeting is rejected as duplicate', async () => {
    await fc.assert(
      fc.asyncProperty(meetingIdArb, baseTextArb, async (meetingId, base) => {
        const filter = new DatabaseFilter(meetingId)

        const first = makeSegment(meetingId, base, 0)
        const second = makeSegment(
          meetingId,
          noisyVariant(base),
          1
        )

        const r1 = await filter.filter(first)
        const r2 = await filter.filter(second)

        expect(r1.accepted).toBe(true)
        expect(r2.accepted).toBe(false)
        expect(r2.rejectionReason).toBe('duplicate')
      }),
      { numRuns: 100 }
    )
  })

  // Validates: Requirement 8.5
  it('identical post-filter text across different meetings is accepted in both', async () => {
    await fc.assert(
      fc.asyncProperty(
        meetingIdArb,
        meetingIdArb,
        baseTextArb,
        async (meetingA, meetingB, base) => {
          fc.pre(meetingA !== meetingB)

          const filterA = new DatabaseFilter(meetingA)
          const filterB = new DatabaseFilter(meetingB)

          const segA = makeSegment(meetingA, base, 0)
          const segB = makeSegment(meetingB, base, 1)

          const rA = await filterA.filter(segA)
          const rB = await filterB.filter(segB)

          expect(rA.accepted).toBe(true)
          expect(rB.accepted).toBe(true)
          expect(rA.accepted && rA.segment?.text).toBe(base)
          expect(rB.accepted && rB.segment?.text).toBe(base)
        }
      ),
      { numRuns: 100 }
    )
  })
})
