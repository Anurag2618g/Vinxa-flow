/**
 * Core TypeScript interfaces for Vinxa Web
 * Shared types for meeting recording, transcription, and notes generation
 */

/**
 * Meeting metadata and state
 */
export interface Meeting {
  meetingId: string  // UUID v4
  title: string
  startTime: Date
  endTime: Date | null
  shareableSlug: string
  participantCount: number
  notesId?: string
}

/**
 * Transcript segment from STT service
 * Represents a single utterance with speaker identification and timing
 */
export interface TranscriptSegment {
  segmentId?: string  // Only for final segments
  meetingId: string
  speakerLabel: string
  startTimestamp: Date
  endTimestamp: Date
  text: string
  confidence: number
  isFinal: boolean
}

/**
 * Filtered and normalized transcript segment
 * Post-processing result after filler removal and duplicate detection
 */
export interface FilteredTranscriptSegment {
  segmentId: string
  meetingId: string
  speakerLabel: string
  startTimestamp: Date
  text: string  // Filtered and normalized
  confidence: number
}

/**
 * LLM-generated meeting notes structure
 */
export interface MeetingNotes {
  meetingId: string
  summary: string
  decisions: string[]
  actionItems: ActionItem[]
}

/**
 * Action item extracted from meeting transcript
 */
export interface ActionItem {
  owner: string
  context: string
}

/**
 * Client-side recorder error types
 */
export interface RecorderError {
  type: 'permission_denied' | 'stream_dropped' | 'connection_failed'
  details: {
    deniedPermissions?: ('microphone' | 'tab_audio')[]
    streamType?: 'microphone' | 'tab_audio'
    reconnectAttempt?: number
  }
}

/**
 * Result of DatabaseFilter processing
 */
export interface FilterResult {
  accepted: boolean
  segment?: FilteredTranscriptSegment
  rejectionReason?: 'low_confidence' | 'duplicate' | 'empty_text'
}

/**
 * WebSocket message types (discriminated union)
 */
export type WebSocketMessage =
  | {
      type: 'audio_chunk'
      data: ArrayBuffer
      meetingId: string
      timestamp: number
    }
  | {
      type: 'transcript_interim'
      text: string
      speakerLabel: string
      startTimestamp: string  // ISO 8601
      endTimestamp: string
      confidence: number
    }
  | {
      type: 'transcript_final'
      text: string
      speakerLabel: string
      startTimestamp: string  // ISO 8601
      endTimestamp: string
      confidence: number
      segmentId: string
    }
  | {
      type: 'error'
      message: string
      code?: string
    }

/**
 * BullMQ transcript queue job types
 */
export type TranscriptQueueJob =
  | {
      type: 'mongodb_write'
      segment: TranscriptSegment
      meetingId: string
    }
  | {
      type: 'vector_write'
      segment: TranscriptSegment
      meetingId: string
    }

/**
 * Identity of the persistence branch a transcript queue job targets.
 * Used when reporting writer failures (Requirement 3.8).
 */
export type WriterIdentity = 'mongodb' | 'vector'

/**
 * Emitted when a transcript persistence job exhausts all retry attempts
 * for either writer (Requirement 3.8).
 */
export interface WriterFailureEvent {
  meetingId: string
  writer: WriterIdentity
  jobId?: string
  segmentId?: string
  error: string
}

/**
 * Payload stored in the dead-letter queue when a transcript job
 * exhausts all retry attempts (Requirement 3.8).
 */
export type DeadLetterJobData = TranscriptQueueJob & {
  originalJobId?: string
  attemptsMade: number
  error: string
  failedAt: string
}
