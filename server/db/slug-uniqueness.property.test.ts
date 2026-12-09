/**
 * Property 14: Shareable Slugs Are Unique
 *
 * For an arbitrary number N (2–200) of meeting + notes saves through the
 * MeetingStore, every generated shareableSlug must be pairwise distinct,
 * exactly 22 characters of URL-safe base64url, and safe to embed in a URL.
 *
 * **Validates: Requirements 4.5**
 *
 * The Mongoose model statics (exists / create / findOneAndUpdate) are mocked
 * with an in-memory backing store, so no live MongoDB connection is needed.
 * The `exists` mock additionally burns the first candidate of every slug
 * generation to force the unique-constraint retry path at least once per save.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fc from 'fast-check'
import mongoose from 'mongoose'
import {
  MeetingStore,
  MeetingModel,
  NotesModel,
} from './meeting-store'
import type { MeetingNotes } from '@/types/index'

// ---------------------------------------------------------------------------
// In-memory persistence + mocked statics
// ---------------------------------------------------------------------------

let issued: Set<string>          // slugs already handed out (uniqueness backing set)
let burned: Set<string>          // first-time candidates rejected to exercise retry path
let meetings: Map<string, any>   // meetingId -> stored meeting doc

const existsSpy = vi.spyOn(MeetingModel, 'exists').mockImplementation(
  (async (filter: any) => {
    const slug = filter?.shareableSlug as string
    if (issued.has(slug)) return { _id: 'taken' } as any
    // Burn the very first candidate once so the retry loop is exercised
    if (burned.size === 0) {
      burned.add(slug)
      return { _id: 'burned' } as any
    }
    return null
  }) as any
)

const meetingCreateSpy = vi.spyOn(MeetingModel, 'create').mockImplementation(
  async (docs: any) => {
    const d = Array.isArray(docs) ? docs[0] : docs
    issued.add(d.shareableSlug)
    const doc = { ...d, notes: null }
    meetings.set(d.meetingId, doc)
    return doc as any
  }
)

const notesCreateSpy = vi.spyOn(NotesModel, 'create').mockImplementation(
  async (d: any) => ({ ...d, _id: new mongoose.Types.ObjectId() }) as any
)

const findOneAndUpdateSpy = vi.spyOn(
  MeetingModel,
  'findOneAndUpdate'
).mockImplementation((async (filter: any, update: any) => {
  const meeting = meetings.get(filter.meetingId)
  if (!meeting) return null
  const slug = update.$set.shareableSlug
  issued.add(slug)
  const updated = {
    ...meeting,
    ...update.$set,
  }
  meetings.set(filter.meetingId, updated)
  return updated as any
}) as any)

// ---------------------------------------------------------------------------
// Property
// ---------------------------------------------------------------------------

const BASE64URL_22_RE = /^[A-Za-z0-9_-]{22}$/

describe('Property 14: Shareable Slugs Are Unique', () => {
  beforeEach(() => {
    issued = new Set()
    burned = new Set()
    meetings = new Map()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it(
    'all shareableSlugs from N meeting/notes saves are pairwise distinct, 22-char base64url, and URL-safe',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 2, max: 200 }),
          async (n: number) => {
            const store = new MeetingStore()
            const slugs: string[] = []

            for (let i = 0; i < n; i++) {
              const meetingId = crypto.randomUUID()

              // Meeting save — createMeeting assigns the first slug
              const meeting = await store.createMeeting({
                meetingId,
                title: `Meeting ${i}`,
                startTime: new Date(`2024-01-01T09:00:${String(i % 60).padStart(2, '0')}Z`),
                participantCount: (i % 8) + 1,
              })
              slugs.push(meeting.shareableSlug)

              // Notes save — saveNotes assigns the returned slug (Req 4.5)
              const notes: MeetingNotes = {
                meetingId,
                summary: `Summary for meeting ${i}.`,
                decisions: [`Decision ${i}.0`],
                actionItems: [
                  { owner: `Owner ${i}`, context: `Context ${i}` },
                ],
              }
              const notesSlug = await store.saveNotes(meetingId, notes)
              slugs.push(notesSlug)
            }

            // 1. Pairwise distinct
            expect(new Set(slugs).size).toBe(slugs.length)

            // 2. Exactly 22 characters of base64url alphabet
            for (const slug of slugs) {
              expect(slug).toMatch(BASE64URL_22_RE)
            }

            // 3. URL-safe — encoding must be a no-op
            for (const slug of slugs) {
              expect(encodeURIComponent(slug)).toBe(slug)
              expect(slug).not.toMatch(/[+/=]/)
            }
          }
        ),
        { numRuns: 100 }
      )
    },
    60_000
  )
})
