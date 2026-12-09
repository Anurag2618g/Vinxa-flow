/**
 * Property 5: VectorStore Write Preserves Required Metadata
 *
 * For any filtered segment written to the VectorStore, the JSON.SET payload
 * stored in Redis must carry meetingId, speakerLabel, startTimestamp, text,
 * segmentId, and a non-empty 1536-dimensional vector.
 *
 * **Validates: Requirements 3.6**
 */
import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { VectorStore } from '@/server/db/vector-store'
import type { FilteredTranscriptSegment } from '@/types/index'

const EMBEDDING_DIM = 1536

// ---------------------------------------------------------------------------
// Test doubles
// ---------------------------------------------------------------------------

/** Fake embeddings client returning a deterministic 1536-dim vector. */
function makeEmbeddingsClient() {
  const vector = Array.from({ length: EMBEDDING_DIM }, (_, i) => (i % 97) / 97)
  return { createEmbedding: async (_text: string) => vector.slice() }
}

/**
 * Minimal Redis mock that:
 *  - Returns 'OK' for every call (satisfies FT.CREATE + JSON.SET)
 *  - Records all call arguments for inspection
 */
function makeRedisMock() {
  const calls: unknown[][] = []
  const client = {
    call: async (...args: unknown[]) => {
      calls.push(args)
      return 'OK'
    },
  }
  return { calls, client }
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Generates valid FilteredTranscriptSegment values. */
const segmentArb: fc.Arbitrary<FilteredTranscriptSegment> = fc.record({
  segmentId: fc
    .string({ minLength: 1, maxLength: 36 })
    .map((s) => s.replace(/[:\s]/g, '_')),
  meetingId: fc
    .string({ minLength: 1, maxLength: 36 })
    .map((s) => s.replace(/[:\s]/g, '_')),
  speakerLabel: fc.string({ minLength: 1, maxLength: 50 }),
  startTimestamp: fc
    .integer({ min: 0, max: 4_000_000_000_000 })
    .map((ms) => new Date(ms)),
  text: fc.string({ minLength: 1, maxLength: 500 }),
  confidence: fc
    .integer({ min: 0, max: 1000 })
    .map((n) => n / 1000),
})

/**
 * Generates a non-empty number array of exactly EMBEDDING_DIM entries
 * in the range [-1, 1], mirroring a realistic embedding.
 */
const embeddingArb: fc.Arbitrary<number[]> = fc
  .array(fc.float({ min: -1, max: 1, noNaN: true }), {
    minLength: EMBEDDING_DIM,
    maxLength: EMBEDDING_DIM,
  })

// ---------------------------------------------------------------------------
// Property test
// ---------------------------------------------------------------------------

describe('Property 5: VectorStore write preserves required metadata', () => {
  it(
    'JSON.SET payload contains meetingId, speakerLabel, startTimestamp, and a non-empty vector',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          segmentArb,
          embeddingArb,
          async (segment, embedding) => {
            const { calls, client } = makeRedisMock()

            const store = new VectorStore({
              redis: client as never,
              embeddingsClient: makeEmbeddingsClient(),
            })

            await store.saveSegment(segment, embedding)

            // Locate the JSON.SET call (there should be exactly one)
            const setCall = calls.find((c) => c[0] === 'JSON.SET')
            expect(setCall).toBeDefined()

            // 1. Key must be transcript:{segmentId}
            expect(setCall![1]).toBe(`transcript:${segment.segmentId}`)

            // 2. Parse the stored document
            const doc = JSON.parse(setCall![3] as string) as Record<
              string,
              unknown
            >

            // 3. meetingId is preserved
            expect(doc.meetingId).toBe(segment.meetingId)

            // 4. speakerLabel is preserved
            expect(doc.speakerLabel).toBe(segment.speakerLabel)

            // 5. startTimestamp is preserved (stored as Unix ms number)
            const expectedMs =
              segment.startTimestamp instanceof Date
                ? segment.startTimestamp.getTime()
                : Number(segment.startTimestamp)
            expect(doc.startTimestamp).toBe(expectedMs)

            // 6. vector is present, non-empty, and matches the passed embedding.
            // JSON serialization normalises -0 → 0, so compare with == (not
            // Object.is) to avoid spurious -0 vs 0 mismatches.
            expect(Array.isArray(doc.vector)).toBe(true)
            const storedVector = doc.vector as number[]
            expect(storedVector.length).toBeGreaterThan(0)
            expect(storedVector).toHaveLength(embedding.length)
            for (let i = 0; i < embedding.length; i++) {
              // eslint-disable-next-line eqeqeq
              expect(storedVector[i] == embedding[i]).toBe(true)
            }
          }
        ),
        { numRuns: 100 }
      )
    },
    120_000
  )
})
