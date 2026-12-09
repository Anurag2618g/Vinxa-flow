/**
 * BullMQ TranscriptQueue for dual-branch transcript persistence.
 *
 * Finalized transcript segments are fanned out as two independent jobs:
 *   - `mongodb_write` → MeetingStore.saveSegment
 *   - `vector_write`  → DatabaseFilter → VectorStore.saveSegment
 *
 * Retry policy (Requirements 3.3 / 3.4): 5 attempts with exponential
 * back-off starting at 1 s, doubling per attempt, capped at 32 s.
 *
 * Dead-letter handling (Requirement 3.8): when a job exhausts all retries
 * (detected via the worker's `failed` event), it is moved to a dead-letter
 * queue and a `writer:failed` event is emitted carrying the meetingId and
 * the identity of the failing writer.
 */

import { Queue, type ConnectionOptions, type DefaultJobOptions } from 'bullmq'
import { EventEmitter } from 'node:events'
import type { Job } from 'bullmq'
import { redisConnection } from '../db/redis-connection'
import type {
  DeadLetterJobData,
  TranscriptQueueJob,
  TranscriptSegment,
  WriterFailureEvent,
  WriterIdentity,
} from '../../types/index'

/** Contract a dead-letter queue target must satisfy (mockable in tests). */
export type DeadLetterQueueTarget = Pick<
  Queue<DeadLetterJobData, 'dead_letter'>,
  'add'
>

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const TRANSCRIPT_QUEUE_NAME = 'transcript-processing'
export const DEAD_LETTER_QUEUE_NAME = 'transcript-processing-dlq'

export const MAX_ATTEMPTS = 5
export const INITIAL_BACKOFF_MS = 1000
export const MAX_BACKOFF_MS = 32000

/**
 * Name of the custom back-off strategy registered on the worker.
 * The built-in 'exponential' strategy computes delays as
 * `2^(attemptsMade-1) * delay`, which makes the first retry wait 2× the
 * configured delay; a custom strategy is needed to start at exactly 1 s
 * and to enforce the 32 s cap.
 */
export const CAPPED_EXPONENTIAL = 'capped-exponential'

// ---------------------------------------------------------------------------
// Back-off strategy
// ---------------------------------------------------------------------------

/**
 * Capped exponential back-off: 1 s, 2 s, 4 s, 8 s, ... capped at 32 s.
 *
 * BullMQ calls the strategy with `attemptsMade + 1`, where `attemptsMade`
 * is the number of attempts already made, so the first retry receives 2.
 * We therefore compute `1000 * 2^(received - 2)`, yielding 1 s on the first
 * retry and doubling thereafter.
 */
export function cappedExponentialBackoff(attemptsMade: number): number {
  const retryIndex = Math.max(attemptsMade - 2, 0)
  return Math.min(INITIAL_BACKOFF_MS * 2 ** retryIndex, MAX_BACKOFF_MS)
}

// ---------------------------------------------------------------------------
// Job options (Requirements 3.3 / 3.4)
// ---------------------------------------------------------------------------

export const transcriptJobOptions: DefaultJobOptions = {
  attempts: MAX_ATTEMPTS,
  backoff: {
    type: CAPPED_EXPONENTIAL,
    delay: INITIAL_BACKOFF_MS,
  },
  removeOnComplete: 1000, // keep the last 1000 completed jobs
  removeOnFail: 5000, // keep the last 5000 failed jobs
}

// ---------------------------------------------------------------------------
// Writer-failure events (Requirement 3.8)
// ---------------------------------------------------------------------------

/**
 * Emitter for writer failure notifications. Consumers (monitoring,
 * Dashboards, loggers) subscribe to the `writer:failed` event, whose payload
 * carries the `meetingId` and the identity of the failing writer.
 */
export const writerFailureEvents = new EventEmitter()

/** Map a job type to the short writer identity used in failure events. */
export function writerIdentityFor(type: TranscriptQueueJob['type']): WriterIdentity {
  return type === 'mongodb_write' ? 'mongodb' : 'vector'
}

/**
 * True when the job has exhausted all of its retry attempts.
 * Used on the `failed` event, which fires for every individual failure.
 */
export function isExhausted(job: Job<TranscriptQueueJob>): boolean {
  const attempts = job.opts.attempts ?? MAX_ATTEMPTS
  return job.attemptsMade >= attempts
}

/**
 * Emit the `writer:failed` notification for an exhausted job
 * (Requirement 3.8: carries meetingId and the failing writer identity).
 */
export function emitWriterFailure(
  job: Job<TranscriptQueueJob>,
  error: Error,
  emitter: EventEmitter = writerFailureEvents
): WriterFailureEvent {
  const failure: WriterFailureEvent = {
    meetingId: job.data.meetingId,
    writer: writerIdentityFor(job.data.type),
    jobId: job.id,
    segmentId: job.data.segment?.segmentId,
    error: error.message,
  }

  emitter.emit('writer:failed', failure)
  console.error(
    `[Queue] Writer '${failure.writer}' failed after ${MAX_ATTEMPTS} attempts ` +
      `for meeting ${failure.meetingId} (job ${failure.jobId ?? 'unknown'}): ${failure.error}`
  )

  return failure
}

/**
 * Move an exhausted job to the dead-letter queue (Requirement 3.8).
 */
export async function moveToDeadLetterQueue(
  job: Job<TranscriptQueueJob>,
  error: Error,
  deadLetterQueue: DeadLetterQueueTarget
): Promise<void> {
  const payload: DeadLetterJobData = {
    ...job.data,
    originalJobId: job.id,
    attemptsMade: job.attemptsMade,
    error: error.message,
    failedAt: new Date().toISOString(),
  }

  await deadLetterQueue.add('dead_letter', payload, {
    attempts: 1, // no retries once dead-lettered
    removeOnComplete: 1000,
    removeOnFail: 5000,
  })
}

// ---------------------------------------------------------------------------
// Queue factories (dependency-injectable for testing)
// ---------------------------------------------------------------------------

export type TranscriptJobName = 'mongodb_write' | 'vector_write'

/** Create the main transcript processing queue. */
export function createTranscriptQueue(
  connection: ConnectionOptions = redisConnection
): Queue<TranscriptQueueJob, TranscriptJobName> {
  return new Queue<TranscriptQueueJob, TranscriptJobName>(TRANSCRIPT_QUEUE_NAME, {
    connection,
    defaultJobOptions: transcriptJobOptions,
  })
}

/** Create the dead-letter queue that receives exhausted jobs. */
export function createDeadLetterQueue(
  connection: ConnectionOptions = redisConnection
): Queue<DeadLetterJobData, 'dead_letter'> {
  return new Queue<DeadLetterJobData, 'dead_letter'>(DEAD_LETTER_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: 1000,
      removeOnFail: 5000,
    },
  })
}

// ---------------------------------------------------------------------------
// Production singletons (lazily created so imports stay side-effect free)
// ---------------------------------------------------------------------------

let queueSingleton: Queue<TranscriptQueueJob, TranscriptJobName> | null = null
let dlqSingleton: Queue<DeadLetterJobData, 'dead_letter'> | null = null

export function getTranscriptQueue(): Queue<TranscriptQueueJob, TranscriptJobName> {
  if (!queueSingleton) {
    queueSingleton = createTranscriptQueue()
  }
  return queueSingleton
}

export function getDeadLetterQueue(): Queue<DeadLetterJobData, 'dead_letter'> {
  if (!dlqSingleton) {
    dlqSingleton = createDeadLetterQueue()
  }
  return dlqSingleton
}

// ---------------------------------------------------------------------------
// Enqueueing (Requirement 3.1: fan-out to both writers)
// ---------------------------------------------------------------------------

/**
 * Enqueue a finalized transcript segment for dual-branch persistence.
 *
 * Adds two independent jobs — one `mongodb_write`, one `vector_write` —
 * so each writer retries, fails, and dead-letters independently
 * (Requirements 3.1, 3.3, 3.4, 3.8).
 */
export async function enqueueSegment(
  segment: TranscriptSegment,
  meetingId: string,
  queue: Queue<TranscriptQueueJob, TranscriptJobName> = getTranscriptQueue()
): Promise<void> {
  await Promise.all([
    queue.add('mongodb_write', {
      type: 'mongodb_write',
      segment,
      meetingId,
    }),
    queue.add('vector_write', {
      type: 'vector_write',
      segment,
      meetingId,
    }),
  ])
}
