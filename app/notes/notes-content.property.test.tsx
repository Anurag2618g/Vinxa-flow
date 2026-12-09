/**
 * Property 16: Notes Page Renders All Required Content
 *
 * For any valid MeetingNotes object rendered through NotesContent, the DOM
 * must contain the meeting title, start time, end time, full summary text,
 * all decision strings, all action items (each with owner and context), and
 * all transcript lines.
 *
 * **Validates: Requirements 5.2, 5.6**
 */

import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import fc from 'fast-check'
import { NotesContent, formatDate, formatTimestamp } from './[slug]/NotesContent'
import type { Meeting, MeetingNotes, TranscriptSegment } from '@/types'

// ─── Arbitraries ──────────────────────────────────────────────────────────────

/**
 * Non-empty printable ASCII string.
 * We use fc.string and filter to ensure the value is non-empty after trimming,
 * which guarantees it won't be confused with whitespace-only strings.
 */
const printableStringArb = (minLength = 1, maxLength = 60) =>
  fc
    .string({ minLength: minLength + 2, maxLength: maxLength + 4 })
    .map((s) => `v${s.replace(/[\x00-\x1f\x7f]/g, 'x')}v`) // ensure printable, non-empty
    .filter((s) => s.trim().length >= minLength)
    .map((s) => s.trim().slice(0, maxLength))

/** Date within a reasonable range (2020–2030). */
const dateArb = fc
  .integer({ min: 1577836800000, max: 1893456000000 })
  .map((ms) => new Date(ms))

/** A valid Meeting. endTime is always after startTime when present. */
const meetingArb: fc.Arbitrary<Meeting> = fc
  .tuple(
    printableStringArb(1, 60),            // title
    dateArb,                              // startTime
    fc.integer({ min: 1, max: 7200000 }), // duration ms (1ms – 2h)
    fc.boolean(),                         // whether endTime is set
    fc.integer({ min: 0, max: 20 })       // participantCount
  )
  .map(([title, startTime, durationMs, hasEnd, participantCount]) => ({
    meetingId: '123e4567-e89b-4abc-8000-000000000001',
    title,
    startTime,
    endTime: hasEnd ? new Date(startTime.getTime() + durationMs) : null,
    shareableSlug: 'test-slug',
    participantCount,
  }))

/** A valid ActionItem with non-empty owner and context. */
const actionItemArb = fc.record({
  owner: printableStringArb(1, 40),
  context: printableStringArb(1, 60),
})

/** A valid MeetingNotes object (1–5 decisions, 0–5 action items). */
const meetingNotesArb: fc.Arbitrary<MeetingNotes> = fc.record({
  meetingId: fc.constant('123e4567-e89b-4abc-8000-000000000001'),
  summary: printableStringArb(1, 150),
  decisions: fc.array(printableStringArb(1, 60), { minLength: 1, maxLength: 5 }),
  actionItems: fc.array(actionItemArb, { minLength: 0, maxLength: 5 }),
})

/** A single valid TranscriptSegment for a given meeting start ms. */
const transcriptSegmentArb = (
  meetingStartMs: number,
  index: number
): fc.Arbitrary<TranscriptSegment> =>
  fc
    .tuple(
      fc.integer({ min: 0, max: 3600000 }), // offset from meeting start
      fc.integer({ min: 1000, max: 30000 }), // duration ms
      printableStringArb(1, 40),             // speakerLabel
      printableStringArb(1, 80),             // text
    )
    .map(([offsetMs, durationMs, speakerLabel, text]) => ({
      segmentId: `seg-${index}-${offsetMs}`,
      meetingId: '123e4567-e89b-4abc-8000-000000000001',
      speakerLabel,
      startTimestamp: new Date(meetingStartMs + offsetMs),
      endTimestamp: new Date(meetingStartMs + offsetMs + durationMs),
      text,
      confidence: 0.9,
      isFinal: true,
    }))

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Returns the vertical position of an element within the document via
 * its DOM index in a depth-first traversal of container.querySelectorAll('*').
 * A lower index means higher up (earlier) in document order.
 */
function domIndex(container: HTMLElement, el: Element): number {
  const all = Array.from(container.querySelectorAll('*'))
  return all.indexOf(el)
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('Property 16: Notes Page Renders All Required Content', () => {
  // Validates: Requirements 5.2, 5.6
  it('renders meeting title, start time, and end time', () => {
    fc.assert(
      fc.property(meetingArb, meetingNotesArb, (meeting, notes) => {
        const { container, unmount } = render(
          <NotesContent
            meeting={meeting}
            notes={notes}
            segments={[]}
            slug={meeting.shareableSlug}
          />
        )

        // 1. Meeting title appears in an <h1>
        const h1 = container.querySelector('h1')
        expect(h1).not.toBeNull()
        expect(h1!.textContent).toBe(meeting.title)

        // 2. Start time appears as formatted text inside a <time> element
        const startText = formatDate(meeting.startTime)
        const timeTags = Array.from(container.querySelectorAll('time'))
        const startTimeEl = timeTags.find((el) =>
          el.textContent?.includes(startText)
        )
        expect(startTimeEl).toBeTruthy()

        // 3. End time appears when present
        if (meeting.endTime) {
          const endText = formatDate(meeting.endTime)
          const endTimeEl = timeTags.find((el) =>
            el.textContent?.includes(endText)
          )
          expect(endTimeEl).toBeTruthy()
        }

        unmount()
      }),
      { numRuns: 100 }
    )
  })

  // Validates: Requirements 5.2, 5.6
  it('renders the full summary text', () => {
    fc.assert(
      fc.property(meetingArb, meetingNotesArb, (meeting, notes) => {
        const { container, unmount } = render(
          <NotesContent
            meeting={meeting}
            notes={notes}
            segments={[]}
            slug={meeting.shareableSlug}
          />
        )

        // The summary section must contain the exact summary string
        const summarySection = container.querySelector(
          '[aria-labelledby="summary-heading"]'
        )
        expect(summarySection).not.toBeNull()
        expect(summarySection!.textContent).toContain(notes.summary)

        unmount()
      }),
      { numRuns: 100 }
    )
  })

  // Validates: Requirements 5.2, 5.6
  it('renders all decision strings', () => {
    fc.assert(
      fc.property(meetingArb, meetingNotesArb, (meeting, notes) => {
        const { container, unmount } = render(
          <NotesContent
            meeting={meeting}
            notes={notes}
            segments={[]}
            slug={meeting.shareableSlug}
          />
        )

        const decisionsSection = container.querySelector(
          '[aria-labelledby="decisions-heading"]'
        )
        expect(decisionsSection).not.toBeNull()

        for (const decision of notes.decisions) {
          expect(decisionsSection!.textContent).toContain(decision)
        }

        unmount()
      }),
      { numRuns: 100 }
    )
  })

  // Validates: Requirements 5.2, 5.6
  it('renders all action items with owner and context', () => {
    fc.assert(
      fc.property(
        meetingArb,
        // Force at least one action item
        fc.record({
          meetingId: fc.constant('123e4567-e89b-4abc-8000-000000000001'),
          summary: printableStringArb(1, 150),
          decisions: fc.array(printableStringArb(1, 60), {
            minLength: 1,
            maxLength: 5,
          }),
          actionItems: fc.array(actionItemArb, { minLength: 1, maxLength: 5 }),
        }),
        (meeting, notes) => {
          const { container, unmount } = render(
            <NotesContent
              meeting={meeting}
              notes={notes}
              segments={[]}
              slug={meeting.shareableSlug}
            />
          )

          const actionSection = container.querySelector(
            '[aria-labelledby="action-items-heading"]'
          )
          expect(actionSection).not.toBeNull()

          for (const item of notes.actionItems) {
            expect(actionSection!.textContent).toContain(item.owner)
            expect(actionSection!.textContent).toContain(item.context)
          }

          unmount()
        }
      ),
      { numRuns: 100 }
    )
  })

  // Validates: Requirements 5.2, 5.6
  it('renders all transcript lines with speaker label, text, and timestamp', () => {
    fc.assert(
      fc.property(
        meetingArb,
        meetingNotesArb,
        // Generate segments independently; align them to a fixed start time
        fc.array(
          fc.tuple(
            fc.integer({ min: 0, max: 3600000 }), // offset ms
            printableStringArb(1, 40),             // speakerLabel
            printableStringArb(1, 80),             // text
          ),
          { minLength: 1, maxLength: 5 }
        ),
        (meeting, notes, rawSegments) => {
          const meetingStartMs = meeting.startTime.getTime()
          const segments: TranscriptSegment[] = rawSegments.map(
            ([offsetMs, speakerLabel, text], i) => ({
              segmentId: `seg-${i}`,
              meetingId: '123e4567-e89b-4abc-8000-000000000001',
              speakerLabel,
              startTimestamp: new Date(meetingStartMs + offsetMs),
              endTimestamp: new Date(meetingStartMs + offsetMs + 5000),
              text,
              confidence: 0.9,
              isFinal: true,
            })
          )

          const { container, unmount } = render(
            <NotesContent
              meeting={meeting}
              notes={notes}
              segments={segments}
              slug={meeting.shareableSlug}
            />
          )

          const transcriptSection = container.querySelector(
            '[aria-labelledby="transcript-heading"]'
          )
          expect(transcriptSection).not.toBeNull()

          for (const seg of segments) {
            // Speaker label must appear
            expect(transcriptSection!.textContent).toContain(seg.speakerLabel)
            // Segment text must appear
            expect(transcriptSection!.textContent).toContain(seg.text)
            // Formatted timestamp must appear
            const tsFormatted = formatTimestamp(
              seg.startTimestamp,
              meeting.startTime
            )
            expect(transcriptSection!.textContent).toContain(tsFormatted)
          }

          unmount()
        }
      ),
      { numRuns: 100 }
    )
  })

  // Validates: Requirements 5.6 — header fields (title/times) precede notes sections
  it('renders title and start time in document order before summary', () => {
    fc.assert(
      fc.property(meetingArb, meetingNotesArb, (meeting, notes) => {
        const { container, unmount } = render(
          <NotesContent
            meeting={meeting}
            notes={notes}
            segments={[]}
            slug={meeting.shareableSlug}
          />
        )

        // h1 must appear in the DOM before the summary section
        const h1 = container.querySelector('h1')
        const summarySection = container.querySelector(
          '[aria-labelledby="summary-heading"]'
        )
        expect(h1).not.toBeNull()
        expect(summarySection).not.toBeNull()

        expect(domIndex(container, h1!)).toBeLessThan(
          domIndex(container, summarySection!)
        )

        // Start time <time> element must appear before the summary section
        const timeTags = Array.from(container.querySelectorAll('time'))
        const startTimeEl = timeTags.find((el) =>
          el.textContent?.includes(formatDate(meeting.startTime))
        )
        expect(startTimeEl).toBeTruthy()
        expect(domIndex(container, startTimeEl!)).toBeLessThan(
          domIndex(container, summarySection!)
        )

        unmount()
      }),
      { numRuns: 100 }
    )
  })
})
