/**
 * POST /api/meetings
 *
 * Creates a new meeting record and returns the meetingId, shareableSlug,
 * and startTime.
 *
 * Request body:
 *   { title: string, participantCount: number }
 *
 * Response (200):
 *   { meetingId: string, shareableSlug: string, startTime: string }
 *
 * Response (400):
 *   { error: string }
 *
 * Requirements: 7.1, 7.4
 */

import { v4 as uuidv4 } from 'uuid'
import { connectDB } from '@/server/db/connection'
import { MeetingStore } from '@/server/db/meeting-store'

const meetingStore = new MeetingStore()

export async function POST(request: Request) {
  // Parse request body
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'Request body must be valid JSON' }, { status: 400 })
  }

  if (typeof body !== 'object' || body === null) {
    return Response.json({ error: 'Request body must be a JSON object' }, { status: 400 })
  }

  const { title, participantCount } = body as Record<string, unknown>

  // Validate title: required, string, 1–200 chars
  if (typeof title !== 'string' || title.length === 0) {
    return Response.json(
      { error: 'title is required and must be a non-empty string' },
      { status: 400 }
    )
  }
  if (title.length > 200) {
    return Response.json(
      { error: 'title must not exceed 200 characters' },
      { status: 400 }
    )
  }

  // Validate participantCount: required, non-negative integer
  if (participantCount === undefined || participantCount === null) {
    return Response.json(
      { error: 'participantCount is required' },
      { status: 400 }
    )
  }
  if (typeof participantCount !== 'number' || !Number.isInteger(participantCount)) {
    return Response.json(
      { error: 'participantCount must be an integer' },
      { status: 400 }
    )
  }
  if (participantCount < 0) {
    return Response.json(
      { error: 'participantCount must be a non-negative integer' },
      { status: 400 }
    )
  }

  // Connect to MongoDB and create the meeting
  try {
    await connectDB()
    const meeting = await meetingStore.createMeeting({
      meetingId: uuidv4(),
      title,
      startTime: new Date(),
      participantCount,
    })

    return Response.json(
      {
        meetingId: meeting.meetingId,
        shareableSlug: meeting.shareableSlug,
        startTime: meeting.startTime.toISOString(),
      },
      { status: 200 }
    )
  } catch (err) {
    console.error('[POST /api/meetings] Failed to create meeting:', err)
    return Response.json(
      { error: 'Failed to create meeting. Please try again.' },
      { status: 500 }
    )
  }
}
