/**
 * POST /api/meetings/[meetingId]/stop
 *
 * Stops an active recording session and generates AI meeting notes.
 *
 * Flow (Requirements 4.1–4.8):
 *  1. Mark the meeting as ended by setting `endTime` in MeetingStore.
 *  2. Flush the STT connection — wait up to 10 s for in-flight final
 *     segments to arrive (Req 4.1).
 *  3. Retrieve all persisted transcript segments for the meeting.
 *  4. Call LLMExtractor.extractNotes — retries up to 2 times on failure
 *     (Req 4.3, 4.7).
 *  5. Persist the generated notes and return the shareable slug (Req 4.5).
 *  6. If note generation is exhausted, return a descriptive error so the
 *     client can still offer a transcript download (Req 4.8).
 *
 * Returns:
 *   200  { shareableSlug: string, notesReady: true }
 *   200  { notesReady: false, error: string }   — LLM failure
 *   404  { error: string }                       — meeting not found
 *   500  { error: string }                       — unexpected server error
 */

import { MeetingStore } from '@/server/db/meeting-store'
import { connectDB } from '@/server/db/connection'
import { LLMExtractor } from '@/server/llm/llm-extractor'
import { wsServerInstance } from '@/server/websocket'

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ meetingId: string }> }
) {
  const { meetingId } = await params

  try {
    // -----------------------------------------------------------------------
    // 1. Establish DB connection and verify the meeting exists.
    // -----------------------------------------------------------------------
    await connectDB()
    const store = new MeetingStore()

    const meeting = await store.getMeeting(meetingId)
    if (!meeting) {
      return Response.json(
        { error: `Meeting not found: ${meetingId}` },
        { status: 404 }
      )
    }

    // -----------------------------------------------------------------------
    // 2. Mark the meeting as ended.
    // -----------------------------------------------------------------------
    await store.updateMeeting(meetingId, { endTime: new Date() })

    // -----------------------------------------------------------------------
    // 3. Flush the STT WebSocket connection (Req 4.1).
    //    This waits up to 10 s for the last in-flight final segments to land
    //    before we read the transcript, so nothing is lost.
    // -----------------------------------------------------------------------
    await wsServerInstance.flushMeeting(meetingId)

    // -----------------------------------------------------------------------
    // 4. Retrieve all persisted transcript segments.
    // -----------------------------------------------------------------------
    const segments = await store.getSegments(meetingId)

    // -----------------------------------------------------------------------
    // 5. Generate structured meeting notes via LLM (Req 4.2–4.4, 4.7).
    //    LLMExtractor reads LLM_API_KEY / LLM_API_URL / LLM_MODEL from env.
    //    It retries up to 2 additional times on invalid responses or
    //    non-200 HTTP status before throwing.
    // -----------------------------------------------------------------------
    let extractor: LLMExtractor
    try {
      extractor = LLMExtractor.fromEnv()
    } catch (envErr) {
      // Required LLM env vars are missing — degrade gracefully (Req 4.8).
      return Response.json(
        {
          notesReady: false,
          error:
            `Note generation is unavailable: ${envErr instanceof Error ? envErr.message : String(envErr)}. ` +
            'You can still download the raw transcript.',
        },
        { status: 200 }
      )
    }

    let shareableSlug: string
    try {
      const notes = await extractor.extractNotes(segments, meetingId)

      // -----------------------------------------------------------------------
      // 6. Persist notes and obtain the shareable slug (Req 4.5).
      // -----------------------------------------------------------------------
      shareableSlug = await store.saveNotes(meetingId, notes)
    } catch (llmErr) {
      // LLM retries exhausted — return a descriptive error (Req 4.8).
      const message =
        llmErr instanceof Error ? llmErr.message : String(llmErr)
      return Response.json(
        {
          notesReady: false,
          error:
            `Note generation failed after all retries: ${message}. ` +
            'You can still download the raw transcript.',
        },
        { status: 200 }
      )
    }

    // -----------------------------------------------------------------------
    // 7. Success — return the slug so the client can navigate to the notes
    //    page (Req 4.6).
    // -----------------------------------------------------------------------
    return Response.json({ shareableSlug, notesReady: true })
  } catch (err) {
    console.error(`[POST /api/meetings/${meetingId}/stop] Unexpected error:`, err)
    return Response.json(
      {
        error:
          `An unexpected error occurred while stopping the meeting: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      },
      { status: 500 }
    )
  }
}
