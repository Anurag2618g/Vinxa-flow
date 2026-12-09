import { describe, expect, it } from 'vitest'
import { DatabaseFilter } from './database-filter'
import type { TranscriptSegment } from '../../types/index'

const baseSegment = (overrides: Partial<TranscriptSegment> = {}): TranscriptSegment => ({
  segmentId: 'seg-1',
  meetingId: 'meeting-1',
  speakerLabel: 'Speaker 1',
  startTimestamp: new Date('2025-01-01T00:00:00Z'),
  endTimestamp: new Date('2025-01-01T00:00:05Z'),
  text: 'hello world',
  confidence: 0.9,
  isFinal: true,
  ...overrides,
})

describe('DatabaseFilter (sanity)', () => {
  it('rejects low confidence segments', async () => {
    const filter = new DatabaseFilter('meeting-1')
    const result = await filter.filter(baseSegment({ confidence: 0.59 }))
    expect(result).toEqual({ accepted: false, rejectionReason: 'low_confidence' })
  })

  it('removes filler words as whole words, case-insensitively', () => {
    const filter = new DatabaseFilter('meeting-1')
    expect(filter.removeFillerWords('Um, so, I actually like this')).toBe(
      ', , I   this'
    )
    // "so" in "also" must not be removed
    expect(filter.removeFillerWords('also the upside of right now')).toBe(
      'also the upside of  now'
    )
  })

  it('collapses whitespace and trims', () => {
    const filter = new DatabaseFilter('meeting-1')
    expect(filter.normalizeWhitespace('  a \n\t b   c  ')).toBe('a b c')
  })

  it('rejects segments that become empty after filtering', async () => {
    const filter = new DatabaseFilter('meeting-1')
    const result = await filter.filter(baseSegment({ text: '  um uh  so ' }))
    expect(result).toEqual({ accepted: false, rejectionReason: 'empty_text' })
  })

  it('rejects duplicates within the same meeting', async () => {
    const filter = new DatabaseFilter('meeting-1')
    const first = await filter.filter(baseSegment({ segmentId: 'a' }))
    expect(first.accepted).toBe(true)
    const second = await filter.filter(
      baseSegment({ segmentId: 'b', text: 'hello world' })
    )
    expect(second).toEqual({ accepted: false, rejectionReason: 'duplicate' })
  })

  it('does not flag duplicates across different meetings', async () => {
    const filterA = new DatabaseFilter('meeting-1')
    const filterB = new DatabaseFilter('meeting-2')
    await filterA.filter(baseSegment())
    const result = await filterB.filter(baseSegment())
    expect(result.accepted).toBe(true)
  })

  it('serializes with sorted keys and no whitespace', async () => {
    const filter = new DatabaseFilter('meeting-1')
    const { segment } = (await filter.filter(baseSegment()))!
    const json = filter.serialize(segment!)
    expect(json).toBe(
      '{"confidence":0.9,"meetingId":"meeting-1","segmentId":"seg-1","text":"hello world"}'
    )
    // No structural whitespace between tokens (outside string values)
    expect(json.replace(/"[^"]*"/g, '""')).not.toMatch(/\s/)
  })
})
