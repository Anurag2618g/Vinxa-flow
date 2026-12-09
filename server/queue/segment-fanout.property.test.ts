/**
 * Property 3: Finalized Segment Fan-Out Invariant
 *
 * For any TranscriptSegment with isFinal: true, enqueueSegment must add
 * exactly two jobs to the queue: one `mongodb_write` and one `vector_write`,
 * both carrying the same segment and meetingId. Because both jobs are
 * enqueued before enqueueSegment resolves, both are queued before either
 * write begins.
 *
 * Validates: Requirements 3.1
 */

import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { Queue } from 'bullmq'
import { enqueueSegment, type TranscriptJobName } from './transcript-queue'
import type { TranscriptQueueJob, TranscriptSegment } from '../../types/index'

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Finalized segments only — the fan-out contract applies to isFinal: true. */
const finalSegmentArb = fc.record({
  segmentId: fc.option(fc.uuid(), { nil: undefined }),
  meetingId: fc.uuid(),
  speakerLabel: fc.string({ minLength: 1, maxLength: 20 }),
  startTimestamp: fc.date(),
  endTimestamp: fc.date(),
  text: fc.string({ minLength: 0, maxLength: 200 }),
  confidence: fc.double({ min: 0.6, max: 1, noNaN: true }),
  isFinal: fc.constant(true),
}) as fc.Arbitrary<TranscriptSegment>

// ---------------------------------------------------------------------------
// Mock queue capturing add() calls (no Redis needed)
// ---------------------------------------------------------------------------

interface CapturedJob {
  name: string
  data: TranscriptQueueJob
}

function makeRecordingQueue(): {
  queue: Queue<TranscriptQueueJob, TranscriptJobName>
  added: CapturedJob[]
} {
  const added: CapturedJob[] = []
  const queue = {
    add: (name: string, data: TranscriptQueueJob) => {
      added.push({ name, data })
      return Promise.resolve(undefined)
    },
  } as unknown as Queue<TranscriptQueueJob, TranscriptJobName>
  return { queue, added }
}

// ---------------------------------------------------------------------------
// Property 3
// ---------------------------------------------------------------------------

describe('TranscriptQueue finalized segment fan-out', () => {
  it('enqueues exactly one mongodb_write and one vector_write job, both carrying the segment and meetingId', () => {
    /** Validates: Requirement 3.1 */
    fc.assert(
      fc.asyncProperty(finalSegmentArb, fc.uuid(), async (segment, meetingId) => {
        const { queue, added } = makeRecordingQueue()

        // enqueueSegment must fully enqueue both jobs before resolving,
        // so both writes are queued before either write begins.
        await enqueueSegment(segment, meetingId, queue)

        // Exactly two jobs are enqueued
        expect(added).toHaveLength(2)

        // Job names (BullMQ job name equals the branch type)
        const names = added.map((j) => j.name).sort()
        expect(names).toEqual(['mongodb_write', 'vector_write'])

        // Both jobs carry the segment and the meetingId, with the correct type
        for (const { name, data } of added) {
          expect(data.type).toBe(name)
          expect(data.segment).toBe(segment)
          expect(data.meetingId).toBe(meetingId)
        }

        // The two jobs are independent (distinct branches)
        expect(added[0].data.type).not.toBe(added[1].data.type)
      }),
      { numRuns: 100 }
    )
  })
})
