/**
 * Unit tests for the TranscriptQueue configuration and the transcript
 * worker's job processor. Storage dependencies are injected as mocks, so
 * no Redis / MongoDB / embeddings API is required.
 */

import { describe, it, expect, vi } from 'vitest'
import type { Job } from 'bullmq'
import { EventEmitter } from 'node:events'
import {
  cappedExponentialBackoff,
  emitWriterFailure,
  isExhausted,
  moveToDeadLetterQueue,
  transcriptJobOptions,
  writerIdentityFor,
  enqueueSegment,
  type DeadLetterQueueTarget,
  type TranscriptJobName,
} from './transcript-queue'
import { createTranscriptProcessor } from './transcript-worker'
import type {
  TranscriptQueueJob,
  TranscriptSegment,
  WriterFailureEvent,
} from '../../types/index'
import type { Queue } from 'bullmq'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSegment(overrides: Partial<TranscriptSegment> = {}): TranscriptSegment {
  return {
    segmentId: 'seg-1',
    meetingId: 'meet-1',
    speakerLabel: 'Speaker 1',
    startTimestamp: new Date('2025-01-01T00:00:00Z'),
    endTimestamp: new Date('2025-01-01T00:00:05Z'),
    text: 'Hello so basically this is a test',
    confidence: 0.9,
    isFinal: true,
    ...overrides,
  }
}

function makeJob(
  data: TranscriptQueueJob,
  attemptsMade: number,
  attempts = 5
): Job<TranscriptQueueJob> {
  return {
    id: 'job-1',
    data,
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<TranscriptQueueJob>
}

// ---------------------------------------------------------------------------
// Queue configuration (Requirements 3.3, 3.4, 3.8)
// ---------------------------------------------------------------------------

describe('transcriptJobOptions', () => {
  it('configures 5 attempts with exponential backoff starting at 1s', () => {
    expect(transcriptJobOptions.attempts).toBe(5)
    expect(transcriptJobOptions.backoff).toEqual({
      type: 'capped-exponential',
      delay: 1000,
    })
  })

  it('keeps the last 1000 completed and 5000 failed jobs', () => {
    expect(transcriptJobOptions.removeOnComplete).toBe(1000)
    expect(transcriptJobOptions.removeOnFail).toBe(5000)
  })
})

describe('cappedExponentialBackoff', () => {
  it('starts at 1s and doubles per retry', () => {
    // BullMQ passes attemptsMade + 1 to the strategy
    expect(cappedExponentialBackoff(2)).toBe(1000)
    expect(cappedExponentialBackoff(3)).toBe(2000)
    expect(cappedExponentialBackoff(4)).toBe(4000)
    expect(cappedExponentialBackoff(5)).toBe(8000)
  })

  it('caps the delay at 32s', () => {
    expect(cappedExponentialBackoff(7)).toBe(32000)
    expect(cappedExponentialBackoff(10)).toBe(32000)
  })
})

// ---------------------------------------------------------------------------
// Fan-out enqueueing (Requirement 3.1)
// ---------------------------------------------------------------------------

describe('enqueueSegment', () => {
  it('adds one mongodb_write and one vector_write job', async () => {
    const add = vi.fn().mockResolvedValue(undefined)
    const queue = { add } as unknown as Queue<
      TranscriptQueueJob,
      TranscriptJobName
    >

    const segment = makeSegment()
    await enqueueSegment(segment, 'meet-1', queue)

    expect(add).toHaveBeenCalledTimes(2)
    const calls = add.mock.calls.map((c) => c[1] as TranscriptQueueJob)
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'mongodb_write', meetingId: 'meet-1' }),
        expect.objectContaining({ type: 'vector_write', meetingId: 'meet-1' }),
      ])
    )
    // Both jobs carry the same segment payload
    expect(calls.every((c) => c.segment === segment)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Writer identity / exhaustion / failure events (Requirement 3.8)
// ---------------------------------------------------------------------------

describe('writerIdentityFor', () => {
  it('maps job types to writer identities', () => {
    expect(writerIdentityFor('mongodb_write')).toBe('mongodb')
    expect(writerIdentityFor('vector_write')).toBe('vector')
  })
})

describe('isExhausted', () => {
  it('is true only when all attempts have been made', () => {
    const data = {
      type: 'mongodb_write',
      segment: makeSegment(),
      meetingId: 'meet-1',
    } as TranscriptQueueJob

    expect(isExhausted(makeJob(data, 4))).toBe(false)
    expect(isExhausted(makeJob(data, 5))).toBe(true)
  })
})

describe('emitWriterFailure', () => {
  it('emits writer:failed with meetingId and writer identity', () => {
    const events = new EventEmitter()
    const handler = vi.fn()
    events.on('writer:failed', handler)

    const job = makeJob(
      {
        type: 'vector_write',
        segment: makeSegment(),
        meetingId: 'meet-1',
      },
      5
    )

    const failure = emitWriterFailure(job, new Error('redis down'), events)

    expect(handler).toHaveBeenCalledTimes(1)
    const emitted = handler.mock.calls[0][0] as WriterFailureEvent
    expect(emitted.meetingId).toBe('meet-1')
    expect(emitted.writer).toBe('vector')
    expect(emitted.error).toBe('redis down')

    expect(failure).toEqual(emitted)
  })
})

describe('moveToDeadLetterQueue', () => {
  it('adds the failed payload to the dead-letter queue', async () => {
    const add = vi.fn().mockResolvedValue(undefined)
    const dlq = { add } as unknown as DeadLetterQueueTarget

    const job = makeJob(
      {
        type: 'mongodb_write',
        segment: makeSegment(),
        meetingId: 'meet-1',
      },
      5
    )

    await moveToDeadLetterQueue(job, new Error('mongo timeout'), dlq)

    expect(add).toHaveBeenCalledTimes(1)
    const [name, payload, opts] = add.mock.calls[0] as [
      string,
      Record<string, unknown>,
      { attempts: number }
    ]
    expect(name).toBe('dead_letter')
    expect(payload.meetingId).toBe('meet-1')
    expect(payload.attemptsMade).toBe(5)
    expect(payload.error).toBe('mongo timeout')
    expect(payload.originalJobId).toBe('job-1')
    expect(opts.attempts).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Worker processor dispatch (Requirements 3.1, 3.2, 3.5, 3.6)
// ---------------------------------------------------------------------------

describe('createTranscriptProcessor', () => {
  function makeDeps() {
    return {
      meetingStore: { saveSegment: vi.fn().mockResolvedValue(undefined) },
      vectorStore: {
        getEmbedding: vi.fn().mockResolvedValue(new Array(1536).fill(0.1)),
        saveSegment: vi.fn().mockResolvedValue(undefined),
      },
      filter: {
        filter: vi.fn().mockResolvedValue({
          accepted: true,
          segment: {
            segmentId: 'seg-1',
            meetingId: 'meet-1',
            speakerLabel: 'Speaker 1',
            startTimestamp: new Date(),
            text: 'Hello this is a test',
            confidence: 0.9,
          },
        }),
      },
    }
  }

  it('dispatches mongodb_write to MeetingStore.saveSegment', async () => {
    const deps = makeDeps()
    const processor = createTranscriptProcessor({
      meetingStore: deps.meetingStore,
      vectorStore: deps.vectorStore,
      createFilter: () => deps.filter,
    })

    const segment = makeSegment()
    await processor(
      makeJob({ type: 'mongodb_write', segment, meetingId: 'meet-1' }, 1)
    )

    expect(deps.meetingStore.saveSegment).toHaveBeenCalledTimes(1)
    expect(deps.meetingStore.saveSegment).toHaveBeenCalledWith(segment)
    expect(deps.vectorStore.saveSegment).not.toHaveBeenCalled()
  })

  it('runs vector_write through the filter, then the VectorStore', async () => {
    const deps = makeDeps()
    const processor = createTranscriptProcessor({
      meetingStore: deps.meetingStore,
      vectorStore: deps.vectorStore,
      createFilter: () => deps.filter,
    })

    const segment = makeSegment({ text: 'Hello so basically this is a test' })
    await processor(
      makeJob({ type: 'vector_write', segment, meetingId: 'meet-1' }, 1)
    )

    expect(deps.filter.filter).toHaveBeenCalledWith(segment)
    expect(deps.vectorStore.getEmbedding).toHaveBeenCalledWith(
      'Hello this is a test'
    )
    expect(deps.vectorStore.saveSegment).toHaveBeenCalledTimes(1)
    expect(deps.vectorStore.saveSegment.mock.calls[0][1]).toHaveLength(1536)
    expect(deps.meetingStore.saveSegment).not.toHaveBeenCalled()
  })

  it('treats a filter rejection as a completed no-op', async () => {
    const deps = makeDeps()
    deps.filter.filter.mockResolvedValue({
      accepted: false,
      rejectionReason: 'low_confidence',
    })
    const processor = createTranscriptProcessor({
      meetingStore: deps.meetingStore,
      vectorStore: deps.vectorStore,
      createFilter: () => deps.filter,
    })

    await processor(
      makeJob(
        { type: 'vector_write', segment: makeSegment(), meetingId: 'meet-1' },
        1
      )
    )

    expect(deps.vectorStore.getEmbedding).not.toHaveBeenCalled()
    expect(deps.vectorStore.saveSegment).not.toHaveBeenCalled()
  })

  it('reuses the same filter for segments of one meeting', async () => {
    const deps = makeDeps()
    const createFilter = vi.fn(() => deps.filter)
    const processor = createTranscriptProcessor({
      meetingStore: deps.meetingStore,
      vectorStore: deps.vectorStore,
      createFilter,
    })

    for (let i = 0; i < 3; i++) {
      await processor(
        makeJob(
          {
            type: 'vector_write',
            segment: makeSegment({ segmentId: `seg-${i}` }),
            meetingId: 'meet-1',
          },
          1
        )
      )
    }

    expect(createFilter).toHaveBeenCalledTimes(1)
  })

  it('throws for unknown job types', async () => {
    const deps = makeDeps()
    const processor = createTranscriptProcessor({
      meetingStore: deps.meetingStore,
      vectorStore: deps.vectorStore,
    })

    const badJob = {
      id: 'job-9',
      attemptsMade: 1,
      opts: {},
      data: {
        type: 'nonsense_write',
        segment: makeSegment(),
        meetingId: 'meet-1',
      },
    } as unknown as Job<TranscriptQueueJob>

    await expect(processor(badJob)).rejects.toThrow(/Unknown transcript queue job type/)
  })
})
