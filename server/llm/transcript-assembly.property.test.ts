/**
 * Property 12: Assembled Transcript Respects Chronological Order
 *
 * For arbitrary TranscriptSegment arrays (in any startTimestamp order),
 * assembleTranscript must produce lines that:
 *   - are in non-decreasing startTimestamp order
 *   - match the format [HH:MM:SS] SpeakerLabel: text
 *
 * **Validates: Requirements 4.2**
 */

import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { LLMExtractor } from './llm-extractor'
import type { TranscriptSegment } from '@/types/index'

const LINE_RE = /^\[\d{2}:\d{2}:\d{2}\] .+: .+$/

// Offsets in seconds within a single day, so ordering of [HH:MM:SS]
// values (which use local wall-clock hours/minutes/seconds) faithfully
// mirrors chronological order.  We anchor to local midnight so the
// HH:MM:SS display stays within [00:00:00, 23:59:59].
const labelArb = fc
  .string({ minLength: 1, maxLength: 20 })
  .filter((s) => !s.includes(':'))

const textArb = fc
  .string({ minLength: 1, maxLength: 60 })
  .filter((s) => !s.includes('\n'))

// Wall-clock components on a fixed, non-DST-transition date.  The
// formatter renders local hours/minutes/seconds, so building segments
// from (hh, mm, ss) keeps the rendered [HH:MM:SS] faithful to
// chronological order.
const clockArb = fc.record({
  hh: fc.integer({ min: 0, max: 23 }),
  mm: fc.integer({ min: 0, max: 59 }),
  ss: fc.integer({ min: 0, max: 59 }),
})

const segmentsArb = fc
  .array(
    fc.record({
      clock: clockArb,
      speakerLabel: labelArb,
      text: textArb,
    }),
    { minLength: 0, maxLength: 40 }
  )
  .map((recs) =>
    recs.map((r) => {
      const start = new Date(2026, 0, 15)
      start.setHours(r.clock.hh, r.clock.mm, r.clock.ss, 0)
      const end = new Date(start.getTime() + 1000)
      return {
        meetingId: 'm-1',
        speakerLabel: r.speakerLabel,
        startTimestamp: start,
        endTimestamp: end,
        text: r.text,
        confidence: 0.9,
        isFinal: true,
      } as TranscriptSegment
    })
  )

const secondsOfDay = (line: string) => {
  const m = line.match(/^\[(\d{2}):(\d{2}):(\d{2})\]/)!
  return (
    Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
  )
}

describe('Property 12: Assembled Transcript Respects Chronological Order', () => {
  it('produces chronologically ordered, correctly formatted lines', () => {
    const extractor = new LLMExtractor('key', 'model', 'https://example.test')

    fc.assert(
      fc.property(segmentsArb, (segments) => {
        const assembled = extractor.assembleTranscript(segments)

        if (segments.length === 0) {
          expect(assembled).toBe('')
          return true
        }

        const lines = assembled.split('\n')
        expect(lines).toHaveLength(segments.length)

        const times = lines.map(secondsOfDay)
        for (let i = 1; i < times.length; i++) {
          expect(times[i]).toBeGreaterThanOrEqual(times[i - 1])
        }

        for (const line of lines) {
          expect(LINE_RE.test(line)).toBe(true)
        }

        return true
      }),
      { numRuns: 200 }
    )
  })
})
