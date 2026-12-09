/**
 * GET /api/meetings/[meetingId]/transcript
 *
 * Returns the timestamped transcript for a meeting as a plain-text download.
 *
 * Response format (one line per segment, sorted by startTimestamp ascending):
 *   [HH:MM:SS] Speaker Label: text
 *
 * Requirements: 4.9
 */

import type { NextRequest } from 'next/server'
import { connectDB } from '@/server/db/connection'
import { MeetingStore } from '@/server/db/meeting-store'

const store = new MeetingStore()

/**
 * Format a Date as HH:MM:SS (wall-clock time, UTC, zero-padded).
 */
function formatTimestamp(date: Date): string {
  const h = date.getUTCHours().toString().padStart(2, '0')
  const m = date.getUTCMinutes().toString().padStart(2, '0')
  const s = date.getUTCSeconds().toString().padStart(2, '0')
  return `${h}:${m}:${s}`
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ meetingId: string }> }
) {
  const { meetingId } = await params

  await connectDB()

  // Verify the meeting exists
  const meeting = await store.getMeeting(meetingId)
  if (!meeting) {
    return new Response(
      JSON.stringify({ error: `Meeting not found: ${meetingId}` }),
      {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }
    )
  }

  // getSegments already returns segments sorted by startTimestamp ascending
  const segments = await store.getSegments(meetingId)

  const lines = segments.map(
    (seg) =>
      `[${formatTimestamp(seg.startTimestamp)}] ${seg.speakerLabel}: ${seg.text}`
  )

  const body = lines.join('\n')

  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="meeting-${meetingId}-transcript.txt"`,
    },
  })
}
