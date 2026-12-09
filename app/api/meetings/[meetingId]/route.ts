/**
 * GET /api/meetings/[meetingId]
 *
 * Retrieves meeting metadata for a given meetingId.
 *
 * Response (200):
 *   {
 *     meetingId: string
 *     title: string
 *     startTime: string        // ISO 8601
 *     endTime: string | null   // ISO 8601
 *     participantCount: number
 *     shareableSlug: string
 *     hasNotes: boolean
 *   }
 *
 * Response (404): { error: string }
 */

import { MeetingStore } from '@/server/db/meeting-store'

const meetingStore = new MeetingStore()

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ meetingId: string }> }
) {
  const { meetingId } = await params

  const meeting = await meetingStore.getMeeting(meetingId)

  if (!meeting) {
    return Response.json(
      { error: `Meeting not found: ${meetingId}` },
      { status: 404 }
    )
  }

  return Response.json({
    meetingId: meeting.meetingId,
    title: meeting.title,
    startTime: meeting.startTime.toISOString(),
    endTime: meeting.endTime ? meeting.endTime.toISOString() : null,
    participantCount: meeting.participantCount,
    shareableSlug: meeting.shareableSlug,
    hasNotes: Boolean(meeting.notesId),
  })
}
