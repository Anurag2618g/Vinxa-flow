/**
 * BullMQ transcript worker.
 *
 * Consumes jobs from the 'transcript-processing' queue:
 *   - `mongodb_write` → MeetingStore.saveSegment          (Requirement 3.2)
 *   - `vector_write`   → DatabaseFilter → VectorStore.saveSegment (Requirement 3.5/3.6)
 *
 * On the `failed` event, once a job has exhausted all retry attempts, the
 * worker moves the job to the dead-letter queue and emits a `writer:failed`
 * event carrying the meetingId and the identity of the failing writer
 * (Requirement 3.8).
 *
 * All storage dependencies are injected, so the worker can be tested with
 * mocks without Redis, MongoDB, or the embeddings API.
 */

import { Worker, type ConnectionOptions, type Job } from 'bullmq'
import { EventEmitter } from 'node:events'
import { DatabaseFilter } from '../filters/database-filter'
import { redisConnection } from '../db/redis-connection'
import {
  TRANSCRIPT_QUEUE_NAME,
  cappedExponentialBackoff,
  emitWriterFailure,
  getDeadLetterQueue,
  isExhausted,
  moveToDeadLetterQueue,
  transcriptJobOptions,
  type DeadLetterQueueTarget,
  writerFailureEvents,
  type TranscriptJobName,
} from './transcript-queue'
import type {
  FilterResult,
  FilteredTranscriptSegment,
  TranscriptQueueJob,
  TranscriptSegment,
} from '../../types/index'

// ---------------------------------------------------------------------------
// Injected dependency contracts (structural typing for easy mocking)
// ---------------------------------------------------------------------------

/** Subset of MeetingStore the worker depends on. */
export interface MeetingStoreLike {
  saveSegment(segment: TranscriptSegment): Promise<void>
}

/** Subset of VectorStore the worker depends on. */
export interface VectorStoreLike {
  getEmbedding(text: string): Promise<number[]>
  saveSegment(segment: FilteredTranscriptSegment, embedding: number[]): Promise<void>
}

/** Subset of DatabaseFilter the worker depends on. */
export interface SegmentFilterLike {
  filter(segment: TranscriptSegment): Promise<FilterResult>
}

export interface TranscriptWorkerDependencies {
  meetingStore: MeetingStoreLike
  vectorStore: VectorStoreLike
  /** Factory for per-meeting filters (duplicate detection is meeting-scoped). */
  createFilter?: (meetingId: string) => SegmentFilterLike
  /** Dead-letter queue; defaults to the shared singleton. */
  deadLetterQueue?: DeadLetterQueueTarget
  /** Failure-event emitter; defaults to the shared `writerFailureEvents`. */
  failureEvents?: EventEmitter
}

// ---------------------------------------------------------------------------
// Job processor (exported for direct unit testing)
// ---------------------------------------------------------------------------

/**
 * Build the job-processing function from injected dependencies.
 *
 * Filters are cached per meetingId so duplicate detection state survives
 * across segments of the same meeting.
 */
export function createTranscriptProcessor(deps: TranscriptWorkerDependencies) {
  const filters = new Map<string, SegmentFilterLike>()
  const createFilter =
    deps.createFilter ?? ((meetingId: string) => new DatabaseFilter(meetingId))

  return async function processTranscriptJob(
    job: Job<TranscriptQueueJob>
  ): Promise<void> {
    const { type, segment, meetingId } = job.data

    if (type === 'mongodb_write') {
      // Direct write to MongoDB (Requirement 3.2)
      await deps.meetingStore.saveSegment(segment)
      return
    }

    if (type === 'vector_write') {
      // Filter, then embed, then write to the vector DB (Requirements 3.5, 3.6)
      let filter = filters.get(meetingId)
      if (!filter) {
        filter = createFilter(meetingId)
        filters.set(meetingId, filter)
      }

      const result = await filter.filter(segment)
      if (!result.accepted || !result.segment) {
        // Rejected by the filter (low confidence / duplicate / empty text).
        // This is a successful no-op, not a job failure.
        return
      }

      const embedding = await deps.vectorStore.getEmbedding(result.segment.text)
      await deps.vectorStore.saveSegment(result.segment, embedding)
      return
    }

    throw new Error(
      `Unknown transcript queue job type: ${String((job.data as { type?: string }).type)}`
    )
  }
}

// ---------------------------------------------------------------------------
// Worker factory (dependency-injectable for testing)
// ---------------------------------------------------------------------------

/**
 * Create the transcript worker. `connection` defaults to the shared Redis
 * connection; pass a mock/stub connection in tests.
 */
export function createTranscriptWorker(
  deps: TranscriptWorkerDependencies,
  connection: ConnectionOptions = redisConnection
): Worker<TranscriptQueueJob, void, TranscriptJobName> {
  const worker = new Worker<TranscriptQueueJob, void, TranscriptJobName>(
    TRANSCRIPT_QUEUE_NAME,
    createTranscriptProcessor(deps),
    {
      connection,
      concurrency: 10,
      settings: {
        // Register the capped-exponential strategy referenced by the jobs'
        // backoff type (1 s initial, doubling, capped at 32 s).
        backoffStrategy: cappedExponentialBackoff,
      },
    }
  )

  const deadLetterQueue = deps.deadLetterQueue ?? getDeadLetterQueue()
  const failureEvents = deps.failureEvents ?? writerFailureEvents

  /**
   * Dead-letter handling (Requirement 3.8): the `failed` event fires on
   * every individual failure; only when all retries are exhausted do we
   * move the job to the dead-letter queue and emit the failure event.
   */
  worker.on('failed', async (job, err) => {
    if (!job) return

    if (isExhausted(job)) {
      try {
        await moveToDeadLetterQueue(job, err, deadLetterQueue)
      } catch (dlqError) {
        console.error('[Worker] Failed to move job to dead-letter queue:', dlqError)
      }
      emitWriterFailure(job, err, failureEvents)
    } else {
      console.warn(
        `[Worker] Job ${job.id ?? 'unknown'} failed (attempt ` +
          `${job.attemptsMade}/${transcriptJobOptions.attempts}), retrying: ${err.message}`
      )
    }
  })

  worker.on('error', (err) => {
    console.error('[Worker] Worker error:', err)
  })

  return worker
}

// ---------------------------------------------------------------------------
// Production bootstrap
// ---------------------------------------------------------------------------

let workerSingleton: Worker<TranscriptQueueJob, void, TranscriptJobName> | null =
  null

/**
 * Start the production transcript pipeline: real MeetingStore, real
 * DatabaseFilter, and real VectorStore, all sharing the Redis connection.
 * Idempotent — subsequent calls return the existing worker.
 */
export async function startTranscriptWorker(): Promise<
  Worker<TranscriptQueueJob, void, TranscriptJobName>
> {
  if (workerSingleton) return workerSingleton

  const [{ MeetingStore }, { VectorStore }] = await Promise.all([
    import('../db/meeting-store'),
    import('../db/vector-store'),
  ])

  workerSingleton = createTranscriptWorker({
    meetingStore: new MeetingStore(),
    vectorStore: new VectorStore(),
  })

  console.log('[Worker] Transcript worker started')
  return workerSingleton
}
