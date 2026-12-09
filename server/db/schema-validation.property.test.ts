/**
 * Property 4: Schema Validation Rejects Invalid Documents
 *
 * For every invalid Meeting, TranscriptSegment, and Notes document
 * (missing, out-of-range, or wrong-type fields), Mongoose validation
 * must reject the document with an error naming the failing field, and
 * the document must not be persistable.
 *
 * **Validates: Requirements 3.2, 3.7, 7.1, 7.2, 7.3**
 *
 * Runs fully in-process via document.validate()/validateSync() —
 * no live MongoDB connection required. Because Mongoose's save()
 * pipeline runs the exact same validation before issuing any write,
 * a failing validateSync()/validate() proves the persistence path is
 * blocked (the validation guard).
 */

import fc from 'fast-check'
import { describe, it, expect } from 'vitest'
import mongoose from 'mongoose'
import {
  MeetingSchema,
  TranscriptSegmentSchema,
  NotesSchema,
} from './meeting-store'

// ---------------------------------------------------------------------------
// Test models (unique names so schemas can be recompiled)
// ---------------------------------------------------------------------------

function makeModel(name: string, schema: mongoose.Schema<any>): any {
  const unique = `${name}_prop_${Date.now()}_${Math.random()}`
  return mongoose.model(unique, schema)
}

const MeetingModel = makeModel('PropMeeting', MeetingSchema)
const SegmentModel = makeModel('PropSegment', TranscriptSegmentSchema)
const NotesModel = makeModel('PropNotes', NotesSchema)

const VALID_UUID = '123e4567-e89b-4abc-8000-000000000000' // UUID v4

// Sentinel meaning "remove the field entirely"
const DELETE = '__DELETE_FIELD__'

interface Mutation {
  field: string
  value: unknown
}

function applyMutation(base: Record<string, unknown>, m: Mutation) {
  const data: Record<string, unknown> = { ...base }
  if (m.value === DELETE) delete data[m.field]
  else data[m.field] = m.value
  return data
}

/**
 * Asserts that an invalid document fails validation, the error names the
 * failing field, and the document can never reach the persistence layer.
 */
async function assertRejectedAndUnpersistable(
  Model: any,
  data: Record<string, unknown>,
  field: string
) {
  const doc = new Model(data)

  // Synchronous validation guard: save() runs this same validation
  // before any database write, so an error here blocks persistence.
  const syncErr = doc.validateSync()
  expect(syncErr).toBeInstanceOf(mongoose.Error.ValidationError)
  expect(syncErr.message).toContain(field)

  // Asynchronous validation must also reject with the field named.
  const asyncErr: mongoose.Error.ValidationError = await doc
    .validate()
    .then(
      () => {
        throw new Error('expected validate() to reject')
      },
      (e: unknown) => e
    )
  expect(asyncErr).toBeInstanceOf(mongoose.Error.ValidationError)
  expect(asyncErr.message).toContain(field)

  // The document is still new — nothing was flushed to a store.
  expect(doc.isNew).toBe(true)
}

// ---------------------------------------------------------------------------
// Valid base documents
// ---------------------------------------------------------------------------

const meetingBase = () => ({
  meetingId: VALID_UUID,
  title: 'Quarterly Review',
  startTime: new Date('2024-05-01T09:00:00Z'),
  endTime: new Date('2024-05-01T10:00:00Z'),
  shareableSlug: 'slug-meeting-1',
  participantCount: 3,
  notes: null,
})

const segmentBase = () => ({
  meetingId: VALID_UUID,
  speakerLabel: 'Speaker 1',
  startTimestamp: new Date('2024-05-01T09:00:00Z'),
  endTimestamp: new Date('2024-05-01T09:00:05Z'),
  text: 'We agreed on the roadmap.',
  confidence: 0.92,
})

const notesBase = () => ({
  meetingId: VALID_UUID,
  summary: 'We decided to ship in Q2.',
  decisions: ['Ship in Q2', 'Hire two engineers'],
  actionItems: [
    { owner: 'Alice', context: 'Write the spec' },
    { owner: 'Bob', context: 'Set up infra' },
  ],
})

// ---------------------------------------------------------------------------
// Invalid-mutation arbitraries
// ---------------------------------------------------------------------------

const meetingMutation: fc.Arbitrary<Mutation> = fc.oneof(
  // missing fields
  fc.constant({ field: 'meetingId', value: DELETE }),
  fc.constant({ field: 'title', value: DELETE }),
  fc.constant({ field: 'startTime', value: DELETE }),
  fc.constant({ field: 'shareableSlug', value: DELETE }),
  fc.constant({ field: 'participantCount', value: DELETE }),
  // wrong-type / format values
  fc.constant({ field: 'meetingId', value: 'not-a-uuid' }),
  fc.nat(999).map((n) => ({ field: 'meetingId', value: n })),
  fc.constant({ field: 'title', value: { complex: 'object' } }),
  fc.constant({ field: 'startTime', value: 'not-a-date' }),
  fc.constant({ field: 'participantCount', value: 'abc' }),
  fc.constant({ field: 'participantCount', value: ['not-a-number'] }),
  // out-of-range values
  fc.constant({ field: 'title', value: '' }),
  fc.integer({ min: 201, max: 500 }).map((n) => ({
    field: 'title',
    value: 'a'.repeat(n),
  })),
  fc.integer({ min: 101, max: 300 }).map((n) => ({
    field: 'shareableSlug',
    value: 's'.repeat(n),
  })),
  fc.integer({ min: -1000, max: -1 }).map((n) => ({
    field: 'participantCount',
    value: n,
  })),
  // endTime before startTime
  fc.constant({
    field: 'endTime',
    value: new Date('2024-05-01T08:00:00Z'),
  })
)

const segmentMutation: fc.Arbitrary<Mutation> = fc.oneof(
  // missing fields
  fc.constant({ field: 'meetingId', value: DELETE }),
  fc.constant({ field: 'speakerLabel', value: DELETE }),
  fc.constant({ field: 'startTimestamp', value: DELETE }),
  fc.constant({ field: 'endTimestamp', value: DELETE }),
  fc.constant({ field: 'text', value: DELETE }),
  fc.constant({ field: 'confidence', value: DELETE }),
  // wrong-type values
  fc.constant({ field: 'speakerLabel', value: { oops: true } }),
  fc.constant({ field: 'startTimestamp', value: 'not-a-date' }),
  fc.constant({ field: 'endTimestamp', value: 'not-a-date' }),
  fc.constant({ field: 'text', value: { bad: 'type' } }),
  fc.constant({ field: 'confidence', value: 'abc' }),
  // out-of-range / empty values
  fc.constant({ field: 'speakerLabel', value: '' }),
  fc.integer({ min: 101, max: 300 }).map((n) => ({
    field: 'speakerLabel',
    value: 'x'.repeat(n),
  })),
  fc.constant({ field: 'text', value: '' }),
  fc.integer({ min: 10001, max: 12000 }).map((n) => ({
    field: 'text',
    value: 'a'.repeat(n),
  })),
  fc.double({ min: -5, max: -0.01 }).map((v) => ({
    field: 'confidence',
    value: v,
  })),
  fc.double({ min: 1.01, max: 5 }).map((v) => ({
    field: 'confidence',
    value: v,
  })),
  // endTimestamp not strictly after startTimestamp (equal or earlier)
  fc.constant({
    field: 'endTimestamp',
    value: new Date('2024-05-01T09:00:00Z'),
  }),
  fc.constant({
    field: 'endTimestamp',
    value: new Date('2024-05-01T08:59:59Z'),
  })
)

const notesMutation: fc.Arbitrary<Mutation> = fc.oneof(
  // missing fields (arrays: null fails required — deletion alone would
  // let Mongoose default the path to an empty array)
  fc.constant({ field: 'meetingId', value: DELETE }),
  fc.constant({ field: 'summary', value: DELETE }),
  fc.constant({ field: 'decisions', value: null }),
  fc.constant({ field: 'actionItems', value: null }),
  // wrong-type values
  fc.constant({ field: 'meetingId', value: { wrong: 'type' } }),
  fc.constant({ field: 'summary', value: { wrong: 'type' } }),
  fc.constant({ field: 'decisions', value: [{ not: 'a string' }] }),
  // out-of-range / empty values
  fc.constant({ field: 'summary', value: '' }),
  fc.integer({ min: 5001, max: 6000 }).map((n) => ({
    field: 'summary',
    value: 'x'.repeat(n),
  })),
  fc.integer({ min: 101, max: 150 }).map((n) => ({
    field: 'decisions',
    value: Array.from({ length: n }, (_, i) => `Decision ${i}`),
  })),
  fc.integer({ min: 101, max: 150 }).map((n) => ({
    field: 'actionItems',
    value: Array.from({ length: n }, (_, i) => ({
      owner: `Owner ${i}`,
      context: `Context ${i}`,
    })),
  })),
  // sub-document missing required fields
  fc.constant({
    field: 'actionItems',
    value: [{ context: 'no owner given' }],
  }),
  fc.constant({
    field: 'actionItems',
    value: [{ owner: 'Alice' }],
  })
)

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

describe('Property 4: Schema Validation Rejects Invalid Documents', () => {
  // Validates: Requirements 3.2, 7.1
  it('rejects every invalid Meeting document, naming the failing field, without persisting', async () => {
    await fc.assert(
      fc.asyncProperty(meetingMutation, async (m) => {
        await assertRejectedAndUnpersistable(
          MeetingModel,
          applyMutation(meetingBase(), m),
          m.field
        )
      }),
      { numRuns: 150 }
    )
  })

  // Validates: Requirements 3.2, 7.2
  it('rejects every invalid TranscriptSegment document, naming the failing field, without persisting', async () => {
    await fc.assert(
      fc.asyncProperty(segmentMutation, async (m) => {
        await assertRejectedAndUnpersistable(
          SegmentModel,
          applyMutation(segmentBase(), m),
          m.field
        )
      }),
      { numRuns: 150 }
    )
  })

  // Validates: Requirements 3.7, 7.3
  it('rejects every invalid Notes document, naming the failing field, without persisting', async () => {
    await fc.assert(
      fc.asyncProperty(notesMutation, async (m) => {
        await assertRejectedAndUnpersistable(
          NotesModel,
          applyMutation(notesBase(), m),
          m.field
        )
      }),
      { numRuns: 150 }
    )
  })

  // Validates: Requirements 7.1, 7.2, 7.3 — valid documents must still pass,
  // proving the guard only blocks genuinely invalid input.
  it('accepts valid base documents for all three schemas (guard sanity)', async () => {
    for (const [Model, base] of [
      [MeetingModel, meetingBase()],
      [SegmentModel, segmentBase()],
      [NotesModel, notesBase()],
    ] as const) {
      const doc = new Model(base)
      expect(doc.validateSync()).toBeUndefined()
      await expect(doc.validate()).resolves.toBeUndefined()
    }
  })
})
