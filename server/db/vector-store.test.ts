/**
 * Unit tests for the VectorStore class (task 7.1).
 * Redis and the embeddings API are mocked via constructor injection;
 * integration/property tests are covered by task 7.2.
 *
 * Validates: Requirements 3.6 (metadata preserved on VectorStore write).
 */
import { describe, it, expect } from 'vitest'
import { VectorStore } from './vector-store'

function makeRedis() {
  const calls: any[][] = []
  return {
    calls,
    client: { call: async (...args: any[]) => {
      calls.push(args)
      if (args[0] === 'FT.SEARCH') return [
        1,
        'transcript:seg1',
        ['$', JSON.stringify({ segmentId: 'seg1', meetingId: 'm1', speakerLabel: 'Speaker 1', startTimestamp: 1000, text: 'hello', confidence: 0.9, vector: [] })]
      ]
      return 'OK'
    } }
  }
}

describe('VectorStore smoke', () => {
  it('saves, searches, preserves metadata', async () => {
    const redis = makeRedis()
    const fakeEmb = Array.from({ length: 1536 }, (_, i) => i / 1536)
    const vs = new VectorStore({
      redis: redis.client as any,
      embeddingsClient: { createEmbedding: async () => fakeEmb.slice() },
    })
    await vs.saveSegment({
      segmentId: 'seg1', meetingId: 'm1', speakerLabel: 'Speaker 1',
      startTimestamp: new Date(1000), text: 'hello world', confidence: 0.9,
    }, fakeEmb)
    const set = redis.calls.find(c => c[0] === 'JSON.SET')!
    expect(set[1]).toBe('transcript:seg1')
    const doc = JSON.parse(set[3])
    expect(doc).toMatchObject({ meetingId: 'm1', speakerLabel: 'Speaker 1', startTimestamp: 1000, text: 'hello world', confidence: 0.9 })
    expect(doc.vector).toHaveLength(1536)

    const results = await vs.searchSemantic('hello', 'm1', 5)
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ segmentId: 'seg1', meetingId: 'm1', speakerLabel: 'Speaker 1', text: 'hello', confidence: 0.9 })
    expect(results[0].startTimestamp).toBeInstanceOf(Date)
    const search = redis.calls.find(c => c[0] === 'FT.SEARCH')!
    expect(String(search[1])).toBe('idx:transcripts')
    expect(String(search[2])).toContain('@meetingId:{m1}')
    expect(String(search[2])).toContain('KNN 5 @vector $vec')
    // wrong-dim embedding rejected
    await expect(vs.saveSegment({ segmentId: 's2', meetingId: 'm1', speakerLabel: 'S', startTimestamp: new Date(0), text: 'x', confidence: 1 }, [0, 1])).rejects.toThrow(/1536/)
  })
})
