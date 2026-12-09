/**
 * Property 3: Finalized Segment Fan-Out Invariant
 *
 * For any TranscriptSegment with isFinal: true, enqueueSegment must add
 * exactly two independent jobs to the queue — one `mongodb_write` and one
 * `vector_write` — both carrying the same segment and meetingId. Because
 * enqueueSegment awaits both queue.add() calls via Promise.all before
 * resolving, both jobs are enqueued before either write can begin.
 *
 * Validates: Requirements 3.1
 */

import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { Queue } from 'bullmq'
import { enqueueSegment, type TranscriptJobName } from '../queue/transcript-queue'
import type { TranscriptQueueJob, TranscriptSegment } from '../../types/index'

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Arbitrary for finalized TranscriptSegments (isFinal: true). */
const finalSegmentArb = fc.record({
  segmentId: fc.option(fc.uuid(), { nil: undefined }),
  meetingId: fc.uuid(),
  speakerLabel: fc.string({ minLength: 1, maxLength: 20 }),
  startTimestamp: fc.date(),
  endTimestamp: fc.date(),
  text: fc.string({ minLength: 0, maxLength: 200 }),
  confidence: fc.double({ min: 0, max: 1, noNaN: true }),
  isFinal: fc.constant(true),
}) as fc.Arbitrary<TranscriptSegment>

// ---------------------------------------------------------------------------
// Mock queue — captures add() calls without touching Redis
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

describe('Property 3: Finalized Segment Fan-Out Invariant', () => {
  it(
    'enqueues exactly two independent jobs (mongodb_write + vector_write) carrying the same segment and meetingId',
    () => {
      /** Validates: Requirements 3.1 */
      return fc.assert(
        fc.asyncProperty(
          finalSegmentArb,
          fc.uuid(),
          async (segment, meetingId) => {
            const { queue, added } = makeRecordingQueue()

            // Enqueue the finalized segment — both jobs must be added before
            // this call resolves, so both are queued before any write begins.
            await enqueueSegment(segment, meetingId, queue)

            // 1. Exactly two jobs are added.
            expect(added).toHaveLength(2)

            // 2 & 3. One mongodb_write and one vector_write job.
            const names = added.map((j) => j.name).sort()
            expect(names).toEqual(['mongodb_write', 'vector_write'])

            // 4. Both jobs carry the same meetingId.
            for (const { data } of added) {
              expect(data.meetingId).toBe(meetingId)
            }

            // The job `type` field matches the job name (discriminated union).
            for (const { name, data } of added) {
              expect(data.type).toBe(name)
            }

            // The segment reference is identical in both jobs.
            for (const { data } of added) {
              expect(data.segment).toBe(segment)
            }

            // 5. The two jobs are independent (distinct types).
            const types = added.map((j) => j.data.type)
            expect(new Set(types).size).toBe(2)
          }
        ),
        { numRuns: 100 }
      )
    }
  )
})
