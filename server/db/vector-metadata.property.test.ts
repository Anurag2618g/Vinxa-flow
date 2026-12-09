/**
 * Property 5: VectorStore Write Preserves Required Metadata.
 *
 * For any filtered segment written via saveSegment with a 1536-dim
 * embedding, the JSON.SET payload written to Redis must contain the
 * meetingId, speakerLabel, startTimestamp, text, and a full 1536-length
 * vector, keyed at `transcript:{segmentId}`.
 *
 * **Validates: Requirements 3.6**
 */
import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { VectorStore } from './vector-store'
import type { FilteredTranscriptSegment } from '@/types/index'

const EMBEDDING_DIM = 1536

/** Deterministic 1536-dim fake embeddings client. */
function fakeEmbeddings() {
  const vector = Array.from({ length: EMBEDDING_DIM }, (_, i) => (i % 97) / 97)
  return { createEmbedding: async (_text: string) => vector.slice() }
}

/** Mocked Redis client capturing every `call` invocation. */
function mockRedis() {
  const calls: any[][] = []
  return {
    calls,
    client: {
      call: async (...args: any[]) => {
        calls.push(args)
        return 'OK'
      },
    },
  }
}

const segmentArb = fc.record({
  segmentId: fc
    .string({ minLength: 1, maxLength: 20 })
    .map((s) => s.replace(/[:\s]/g, '_')),
  meetingId: fc.string({ minLength: 1, maxLength: 20 }),
  speakerLabel: fc.string({ minLength: 1, maxLength: 20 }),
  startTimestamp: fc.integer({ min: 0, max: 4_000_000_000_000 }).map((ms) => new Date(ms)),
  text: fc.string({ minLength: 1, maxLength: 200 }),
  confidence: fc.integer({ min: 0, max: 1000 }).map((n) => n / 1000),
}) as fc.Arbitrary<FilteredTranscriptSegment>

describe('Property 5: VectorStore write preserves required metadata', () => {
  it(
    'JSON.SET payload contains all required metadata under transcript:{segmentId}',
    async () => {
      await fc.assert(
        fc.asyncProperty(segmentArb, async (segment) => {
          const redis = mockRedis()
          const vs = new VectorStore({
            redis: redis.client as any,
            embeddingsClient: fakeEmbeddings(),
          })

          const embedding = await vs.getEmbedding(segment.text)
          await vs.saveSegment(segment, embedding)

          const set = redis.calls.find((c) => c[0] === 'JSON.SET')
          expect(set).toBeDefined()

          // Key is transcript:{segmentId}
          expect(set![1]).toBe(`transcript:${segment.segmentId}`)

          const doc = JSON.parse(set![3])
          expect(doc.meetingId).toBe(segment.meetingId)
          expect(doc.speakerLabel).toBe(segment.speakerLabel)
          expect(doc.startTimestamp).toBe(segment.startTimestamp.getTime())
          expect(doc.text).toBe(segment.text)
          expect(doc.segmentId).toBe(segment.segmentId)
          expect(doc.confidence).toBeCloseTo(segment.confidence, 10)

          // Vector is present, non-empty, and 1536-length
          expect(Array.isArray(doc.vector)).toBe(true)
          expect(doc.vector).toHaveLength(EMBEDDING_DIM)
          for (const v of doc.vector) {
            expect(typeof v).toBe('number')
          }
        }),
        { numRuns: 100 }
      )
    },
    60_000
  )
})
