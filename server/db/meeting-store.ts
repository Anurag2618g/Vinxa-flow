/**
 * MeetingStore — Mongoose schemas and data-access layer for Vinxa Web.
 *
 * Schemas:
 *   - MeetingSchema       → Meeting collection
 *   - TranscriptSegmentSchema → TranscriptSegment collection
 *   - NotesSchema         → Notes collection
 *
 * Class:
 *   - MeetingStore        → CRUD helpers used by Route Handlers and workers
 */

import crypto from 'crypto'
import mongoose, { Schema, Document, Model, Types } from 'mongoose'
import type { Meeting, TranscriptSegment, MeetingNotes, ActionItem } from '@/types/index'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function generateSlug(): string {
  return crypto.randomBytes(16).toString('base64url')
}

// ---------------------------------------------------------------------------
// Meeting Schema & Model
// ---------------------------------------------------------------------------

export interface MeetingDocument extends Document {
  meetingId: string
  title: string
  startTime: Date
  endTime: Date | null
  shareableSlug: string
  participantCount: number
  notes: Types.ObjectId | null
}

const MeetingSchema = new Schema(
  {
    meetingId: {
      type: String,
      required: [true, 'meetingId is required'],
      unique: true,
      validate: {
        validator: (v: string) => UUID_V4_RE.test(v),
        message: 'meetingId must be a valid UUID v4',
      },
    },
    title: {
      type: String,
      required: [true, 'title is required'],
      minlength: [1, 'title must be at least 1 character'],
      maxlength: [200, 'title must not exceed 200 characters'],
    },
    startTime: {
      type: Date,
      required: [true, 'startTime is required'],
    },
    endTime: {
      type: Date,
      default: null,
      validate: {
        validator: function (this: { startTime: Date }, v: Date | null) {
          return !v || v > this.startTime
        },
        message: 'endTime must be after startTime',
      },
    },
    shareableSlug: {
      type: String,
      required: [true, 'shareableSlug is required'],
      unique: true,
      minlength: [1, 'shareableSlug must be at least 1 character'],
      maxlength: [100, 'shareableSlug must not exceed 100 characters'],
    },
    participantCount: {
      type: Number,
      required: [true, 'participantCount is required'],
      min: [0, 'participantCount must be non-negative'],
    },
    notes: {
      type: Schema.Types.ObjectId,
      ref: 'Notes',
      default: null,
    },
  },
  { timestamps: true }
)

// ---------------------------------------------------------------------------
// TranscriptSegment Schema & Model
// ---------------------------------------------------------------------------

export interface TranscriptSegmentDocument extends Document {
  meetingId: string
  speakerLabel: string
  startTimestamp: Date
  endTimestamp: Date
  text: string
  confidence: number
}

const TranscriptSegmentSchema = new Schema(
  {
    meetingId: {
      type: String,
      required: [true, 'meetingId is required'],
      index: true,
    },
    speakerLabel: {
      type: String,
      required: [true, 'speakerLabel is required'],
      minlength: [1, 'speakerLabel must be at least 1 character'],
      maxlength: [100, 'speakerLabel must not exceed 100 characters'],
    },
    startTimestamp: {
      type: Date,
      required: [true, 'startTimestamp is required'],
    },
    endTimestamp: {
      type: Date,
      required: [true, 'endTimestamp is required'],
      validate: {
        validator: function (this: { startTimestamp: Date }, v: Date) {
          return v > this.startTimestamp
        },
        message: 'endTimestamp must be strictly after startTimestamp',
      },
    },
    text: {
      type: String,
      required: [true, 'text is required'],
      minlength: [1, 'text must be at least 1 character'],
      maxlength: [10000, 'text must not exceed 10,000 characters'],
    },
    confidence: {
      type: Number,
      required: [true, 'confidence is required'],
      min: [0, 'confidence must be at least 0'],
      max: [1, 'confidence must be at most 1'],
    },
  },
  { timestamps: true }
)

// ---------------------------------------------------------------------------
// Notes Schema & Model
// ---------------------------------------------------------------------------

export interface NotesDocument extends Document {
  meetingId: string
  summary: string
  decisions: string[]
  actionItems: { owner: string; context: string }[]
}

const NotesSchema = new Schema(
  {
    meetingId: {
      type: String,
      required: [true, 'meetingId is required'],
      unique: true,
    },
    summary: {
      type: String,
      required: [true, 'summary is required'],
      minlength: [1, 'summary must be at least 1 character'],
      maxlength: [5000, 'summary must not exceed 5,000 characters'],
    },
    decisions: {
      type: [String],
      required: [true, 'decisions is required'],
      validate: {
        validator: (v: string[]) => v.length <= 100,
        message: 'decisions array cannot exceed 100 entries',
      },
    },
    actionItems: {
      type: [
        {
          owner: { type: String, required: [true, 'owner is required'] },
          context: { type: String, required: [true, 'context is required'] },
        },
      ],
      required: [true, 'actionItems is required'],
      validate: {
        validator: (v: { owner: string; context: string }[]) => v.length <= 100,
        message: 'actionItems array cannot exceed 100 entries',
      },
    },
  },
  { timestamps: true }
)

// ---------------------------------------------------------------------------
// Compile models (guard against re-compilation in hot-reload environments)
// ---------------------------------------------------------------------------

function getModel<T extends Document>(
  name: string,
  schema: Schema
): Model<T> {
  return (
    (mongoose.models[name] as Model<T>) ??
    (mongoose.model(name, schema as Schema<any>) as unknown as Model<T>)
  )
}

const MeetingModel = getModel<MeetingDocument>('Meeting', MeetingSchema)
const TranscriptSegmentModel = getModel<TranscriptSegmentDocument>(
  'TranscriptSegment',
  TranscriptSegmentSchema
)
const NotesModel = getModel<NotesDocument>('Notes', NotesSchema)

// ---------------------------------------------------------------------------
// CreateMeetingData input type
// ---------------------------------------------------------------------------

export interface CreateMeetingData {
  meetingId: string
  title: string
  startTime: Date
  participantCount: number
}

// ---------------------------------------------------------------------------
// MeetingStore
// ---------------------------------------------------------------------------

export class MeetingStore {
  // -------------------------------------------------------------------------
  // Meeting operations
  // -------------------------------------------------------------------------

  async createMeeting(data: CreateMeetingData): Promise<Meeting> {
    const slug = await this._generateUniqueSlug()
    const doc = await MeetingModel.create({
      meetingId: data.meetingId,
      title: data.title,
      startTime: data.startTime,
      endTime: null,
      shareableSlug: slug,
      participantCount: data.participantCount,
      notes: null,
    })
    return this._toMeeting(doc)
  }

  async updateMeeting(
    meetingId: string,
    updates: Partial<Omit<Meeting, 'meetingId'>>
  ): Promise<Meeting> {
    const doc = await MeetingModel.findOneAndUpdate(
      { meetingId },
      { $set: updates },
      { new: true, runValidators: true }
    )
    if (!doc) throw new Error(`Meeting not found: ${meetingId}`)
    return this._toMeeting(doc)
  }

  async getMeeting(meetingId: string): Promise<Meeting | null> {
    const doc = await MeetingModel.findOne({ meetingId })
    return doc ? this._toMeeting(doc) : null
  }

  async getMeetingBySlug(slug: string): Promise<Meeting | null> {
    const doc = await MeetingModel.findOne({ shareableSlug: slug })
    return doc ? this._toMeeting(doc) : null
  }

  // -------------------------------------------------------------------------
  // Transcript segment operations
  // -------------------------------------------------------------------------

  async saveSegment(segment: TranscriptSegment): Promise<void> {
    await TranscriptSegmentModel.create({
      meetingId: segment.meetingId,
      speakerLabel: segment.speakerLabel,
      startTimestamp: segment.startTimestamp,
      endTimestamp: segment.endTimestamp,
      text: segment.text,
      confidence: segment.confidence,
    })
  }

  async getSegments(meetingId: string): Promise<TranscriptSegment[]> {
    const docs = await TranscriptSegmentModel.find({ meetingId }).sort({
      startTimestamp: 1,
    })
    return docs.map((d) => this._toSegment(d))
  }

  // -------------------------------------------------------------------------
  // Notes operations
  // -------------------------------------------------------------------------

  /**
   * Persists meeting notes, generates a shareable slug for the meeting,
   * links the Notes document to the Meeting, and returns the slug.
   */
  async saveNotes(meetingId: string, notes: MeetingNotes): Promise<string> {
    const slug = await this._generateUniqueSlug()

    // Create the Notes document
    const notesDoc = await NotesModel.create({
      meetingId,
      summary: notes.summary,
      decisions: notes.decisions,
      actionItems: notes.actionItems,
    })

    // Update the Meeting: set notes reference and shareableSlug
    const updated = await MeetingModel.findOneAndUpdate(
      { meetingId },
      { $set: { notes: notesDoc._id, shareableSlug: slug } },
      { new: true, runValidators: true }
    )
    if (!updated) throw new Error(`Meeting not found when saving notes: ${meetingId}`)

    return slug
  }

  async getNotesBySlug(slug: string): Promise<MeetingNotes | null> {
    // Look up the meeting to get the meetingId
    const meeting = await MeetingModel.findOne({ shareableSlug: slug }).populate<{
      notes: NotesDocument | null
    }>('notes')
    if (!meeting || !meeting.notes) return null

    const n = meeting.notes as NotesDocument
    return {
      meetingId: n.meetingId,
      summary: n.summary,
      decisions: n.decisions,
      actionItems: n.actionItems as ActionItem[],
    }
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  /**
   * Generates a 22-character URL-safe Base64 slug and retries up to 5 times
   * if a MongoDB unique-constraint violation (code 11000) occurs.
   */
  private async _generateUniqueSlug(): Promise<string> {
    const MAX_RETRIES = 5
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const slug = generateSlug()
      const exists = await MeetingModel.exists({ shareableSlug: slug })
      if (!exists) return slug
    }
    throw new Error('Failed to generate a unique shareable slug after 5 attempts')
  }

  private _toMeeting(doc: MeetingDocument): Meeting {
    return {
      meetingId: doc.meetingId,
      title: doc.title,
      startTime: doc.startTime,
      endTime: doc.endTime,
      shareableSlug: doc.shareableSlug,
      participantCount: doc.participantCount,
      notesId: doc.notes ? doc.notes.toString() : undefined,
    }
  }

  private _toSegment(doc: TranscriptSegmentDocument): TranscriptSegment {
    return {
      segmentId: (doc._id as Types.ObjectId).toString(),
      meetingId: doc.meetingId,
      speakerLabel: doc.speakerLabel,
      startTimestamp: doc.startTimestamp,
      endTimestamp: doc.endTimestamp,
      text: doc.text,
      confidence: doc.confidence,
      isFinal: true, // All persisted segments are final
    }
  }
}

// Export schemas for use in property-based tests
export { MeetingSchema, TranscriptSegmentSchema, NotesSchema }
export { MeetingModel, TranscriptSegmentModel, NotesModel }
