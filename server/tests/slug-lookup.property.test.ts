/**
 * Property 15: Slug Lookup Returns the Matching Meeting
 *
 * For any meeting saved with a given `shareableSlug`, assert that:
 *   1. `getMeetingBySlug` returns a meeting whose `shareableSlug` exactly equals
 *      the slug used for the lookup.
 *   2. `getNotesBySlug` returns a `MeetingNotes` object that contains all required
 *      fields: a non-empty `summary`, a `decisions` array, and an `actionItems`
 *      array with every item carrying an `owner` and `context`.
 *
 * **Validates: Requirements 5.1, 5.6**
 *
 * Mongoose model statics are mocked with an in-memory backing store so no live
 * MongoDB connection is needed.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fc from 'fast-check'
import mongoose from 'mongoose'
import { MeetingStore, MeetingModel, NotesModel } from '../db/meeting-store'
import type { MeetingNotes } from '@/types/index'

// ---------------------------------------------------------------------------
// In-memory backing stores
// ---------------------------------------------------------------------------

/** slug → meeting document */
let meetingsBySlug: Map<string, any>
/** meetingId → meeting document */
let meetingsById: Map<string, any>
/** meetingId → notes document */
let notesById: Map<string, any>

// ---------------------------------------------------------------------------
// Mock: MeetingModel.exists — always returns null (no collisions during tests)
// ---------------------------------------------------------------------------

vi.spyOn(MeetingModel, 'exists').mockImplementation(
  (async (_filter: any) => null) as any
)

// ---------------------------------------------------------------------------
// Mock: MeetingModel.create — persist to in-memory maps
// ---------------------------------------------------------------------------

vi.spyOn(MeetingModel, 'create').mockImplementation(async (docs: any) => {
  const d = Array.isArray(docs) ? docs[0] : docs
  const doc = { ...d, notes: null }
  meetingsBySlug.set(d.shareableSlug, doc)
  meetingsById.set(d.meetingId, doc)
  return doc as any
})

// ---------------------------------------------------------------------------
// Mock: NotesModel.create — persist notes to in-memory map
// ---------------------------------------------------------------------------

vi.spyOn(NotesModel, 'create').mockImplementation(async (d: any) => {
  const notesDoc = { ...d, _id: new mongoose.Types.ObjectId() }
  notesById.set(d.meetingId, notesDoc)
  return notesDoc as any
})

// ---------------------------------------------------------------------------
// Mock: MeetingModel.findOneAndUpdate — update slug & notes ref in maps
// ---------------------------------------------------------------------------

vi.spyOn(MeetingModel, 'findOneAndUpdate').mockImplementation(
  (async (filter: any, update: any, _opts: any) => {
    const existing = meetingsById.get(filter.meetingId)
    if (!existing) return null
    const updated = { ...existing, ...update.$set }
    // Re-index by new slug when it changes
    meetingsBySlug.delete(existing.shareableSlug)
    meetingsBySlug.set(updated.shareableSlug, updated)
    meetingsById.set(filter.meetingId, updated)
    return updated as any
  }) as any
)

// ---------------------------------------------------------------------------
// Mock: MeetingModel.findOne — look up by either meetingId or shareableSlug
// ---------------------------------------------------------------------------

vi.spyOn(MeetingModel, 'findOne').mockImplementation(((filter: any) => {
  let doc: any

  if (filter?.meetingId !== undefined) {
    doc = meetingsById.get(filter.meetingId) ?? null
  } else if (filter?.shareableSlug !== undefined) {
    doc = meetingsBySlug.get(filter.shareableSlug) ?? null
  } else {
    doc = null
  }

  if (!doc) {
    // Return a thenable that also has .populate() chained off it
    const nullChain = {
      populate: () => Promise.resolve(null),
      then: (resolve: any) => Promise.resolve(null).then(resolve),
      catch: (reject: any) => Promise.resolve(null).catch(reject),
    }
    return nullChain as any
  }

  // Build a resolved notes sub-document when populate('notes') is called
  const chain = {
    populate: (_field: string) => {
      const notesDoc = notesById.get(doc.meetingId) ?? null
      return Promise.resolve({ ...doc, notes: notesDoc })
    },
    then: (resolve: any) => Promise.resolve(doc).then(resolve),
    catch: (reject: any) => Promise.resolve(doc).catch(reject),
  }
  return chain as any
}) as any)

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Generates a valid UUID v4 string. */
const uuidArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.stringMatching(/^[0-9a-f]{8}$/),
    fc.stringMatching(/^[0-9a-f]{4}$/),
    fc.stringMatching(/^[0-9a-f]{3}$/),
    fc.stringMatching(/^[0-9a-f]{3}$/),
    fc.stringMatching(/^[0-9a-f]{12}$/)
  )
  .map(([a, b, c, d, e]) => `${a}-${b}-4${c}-8${d}-${e}`)

/** Non-empty string up to 200 chars (valid title). */
const titleArb: fc.Arbitrary<string> = fc
  .string({ minLength: 1, maxLength: 200 })
  .filter((s) => s.trim().length > 0)

/** Non-empty string up to 5000 chars (valid summary). */
const summaryArb: fc.Arbitrary<string> = fc.string({ minLength: 1, maxLength: 500 })

/** Array of 0–10 non-empty decision strings. */
const decisionsArb: fc.Arbitrary<string[]> = fc.array(
  fc.string({ minLength: 1, maxLength: 100 }),
  { minLength: 0, maxLength: 10 }
)

/** Array of 0–10 valid action items. */
const actionItemsArb: fc.Arbitrary<{ owner: string; context: string }[]> =
  fc.array(
    fc.record({
      owner: fc.string({ minLength: 1, maxLength: 100 }),
      context: fc.string({ minLength: 1, maxLength: 100 }),
    }),
    { minLength: 0, maxLength: 10 }
  )

/** Full input for one meeting + notes save. */
const meetingInputArb = fc.record({
  meetingId: uuidArb,
  title: titleArb,
  startTime: fc.date({ min: new Date('2000-01-01'), max: new Date('2030-12-31') }),
  participantCount: fc.integer({ min: 0, max: 50 }),
  summary: summaryArb,
  decisions: decisionsArb,
  actionItems: actionItemsArb,
})

// ---------------------------------------------------------------------------
// Property
// ---------------------------------------------------------------------------

describe('Property 15: Slug Lookup Returns the Matching Meeting', () => {
  beforeEach(() => {
    meetingsBySlug = new Map()
    meetingsById = new Map()
    notesById = new Map()
    vi.clearAllMocks()

    // Re-apply mocks after clearAllMocks restores spy call history
    // (the implementations remain because we used mockImplementation, not
    //  mockReturnValue — but we re-attach to be safe after clearAllMocks).
    vi.spyOn(MeetingModel, 'exists').mockImplementation(
      (async (_filter: any) => null) as any
    )
    vi.spyOn(MeetingModel, 'create').mockImplementation(async (docs: any) => {
      const d = Array.isArray(docs) ? docs[0] : docs
      const doc = { ...d, notes: null }
      meetingsBySlug.set(d.shareableSlug, doc)
      meetingsById.set(d.meetingId, doc)
      return doc as any
    })
    vi.spyOn(NotesModel, 'create').mockImplementation(async (d: any) => {
      const notesDoc = { ...d, _id: new mongoose.Types.ObjectId() }
      notesById.set(d.meetingId, notesDoc)
      return notesDoc as any
    })
    vi.spyOn(MeetingModel, 'findOneAndUpdate').mockImplementation(
      (async (filter: any, update: any) => {
        const existing = meetingsById.get(filter.meetingId)
        if (!existing) return null
        const updated = { ...existing, ...update.$set }
        meetingsBySlug.delete(existing.shareableSlug)
        meetingsBySlug.set(updated.shareableSlug, updated)
        meetingsById.set(filter.meetingId, updated)
        return updated as any
      }) as any
    )
    vi.spyOn(MeetingModel, 'findOne').mockImplementation(((filter: any) => {
      let doc: any
      if (filter?.meetingId !== undefined) {
        doc = meetingsById.get(filter.meetingId) ?? null
      } else if (filter?.shareableSlug !== undefined) {
        doc = meetingsBySlug.get(filter.shareableSlug) ?? null
      } else {
        doc = null
      }
      if (!doc) {
        return {
          populate: () => Promise.resolve(null),
          then: (resolve: any) => Promise.resolve(null).then(resolve),
          catch: (reject: any) => Promise.resolve(null).catch(reject),
        } as any
      }
      return {
        populate: (_field: string) => {
          const notesDoc = notesById.get(doc.meetingId) ?? null
          return Promise.resolve({ ...doc, notes: notesDoc })
        },
        then: (resolve: any) => Promise.resolve(doc).then(resolve),
        catch: (reject: any) => Promise.resolve(doc).catch(reject),
      } as any
    }) as any)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it(
    'getMeetingBySlug returns the meeting with the matching shareableSlug',
    async () => {
      await fc.assert(
        fc.asyncProperty(meetingInputArb, async (input) => {
          const store = new MeetingStore()

          // Create the meeting — MeetingStore generates & assigns the slug
          const created = await store.createMeeting({
            meetingId: input.meetingId,
            title: input.title,
            startTime: input.startTime,
            participantCount: input.participantCount,
          })

          const slug = created.shareableSlug

          // Look up by that exact slug
          const found = await store.getMeetingBySlug(slug)

          // 1. getMeetingBySlug must not return null
          expect(found).not.toBeNull()
          // 2. The returned meeting's slug must equal the lookup slug
          expect(found!.shareableSlug).toBe(slug)
          // 3. Identity fields are preserved
          expect(found!.meetingId).toBe(input.meetingId)
        }),
        { numRuns: 100 }
      )
    },
    30_000
  )

  it(
    'getNotesBySlug returns MeetingNotes with all required fields for any saved meeting',
    async () => {
      await fc.assert(
        fc.asyncProperty(meetingInputArb, async (input) => {
          const store = new MeetingStore()

          // Create meeting first
          await store.createMeeting({
            meetingId: input.meetingId,
            title: input.title,
            startTime: input.startTime,
            participantCount: input.participantCount,
          })

          // Save notes — returns a new shareableSlug assigned to the meeting
          const notes: MeetingNotes = {
            meetingId: input.meetingId,
            summary: input.summary,
            decisions: input.decisions,
            actionItems: input.actionItems,
          }
          const notesSlug = await store.saveNotes(input.meetingId, notes)

          // Look up by the notes slug
          const retrieved = await store.getNotesBySlug(notesSlug)

          // Required fields must all be present (Requirements 5.1, 5.6)
          expect(retrieved).not.toBeNull()
          expect(typeof retrieved!.summary).toBe('string')
          expect(retrieved!.summary.length).toBeGreaterThan(0)
          expect(Array.isArray(retrieved!.decisions)).toBe(true)
          expect(Array.isArray(retrieved!.actionItems)).toBe(true)

          // Values must round-trip correctly
          expect(retrieved!.summary).toBe(input.summary)
          expect(retrieved!.decisions).toEqual(input.decisions)
          expect(retrieved!.actionItems).toEqual(input.actionItems)

          // Every action item must carry owner and context
          for (const item of retrieved!.actionItems) {
            expect(typeof item.owner).toBe('string')
            expect(typeof item.context).toBe('string')
          }
        }),
        { numRuns: 100 }
      )
    },
    30_000
  )

  it(
    'getMeetingBySlug returns null for an unknown slug',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.string({ minLength: 1, maxLength: 50 }),
          async (unknownSlug) => {
            const store = new MeetingStore()
            const result = await store.getMeetingBySlug(unknownSlug)
            expect(result).toBeNull()
          }
        ),
        { numRuns: 100 }
      )
    },
    30_000
  )
})
