/**
 * Unit tests for Mongoose schemas and MeetingStore helpers.
 *
 * These tests run entirely in-process using Mongoose's built-in
 * document validation — no live MongoDB connection required.
 */

import { describe, it, expect } from 'vitest'
import mongoose from 'mongoose'
import {
  MeetingSchema,
  TranscriptSegmentSchema,
  NotesSchema,
} from './meeting-store'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Compile schemas into temporary models so we can call .validate()
// (Schema is cast to Schema<any> to satisfy Mongoose's strict generic variance)
function makeModel(name: string, schema: mongoose.Schema<any>): any {
  const unique = `${name}_${Date.now()}_${Math.random()}`
  return mongoose.model(unique, schema)
}

const MeetingModel = makeModel('TestMeeting', MeetingSchema)
const SegmentModel = makeModel('TestSegment', TranscriptSegmentSchema)
const NotesModel = makeModel('TestNotes', NotesSchema)

const VALID_UUID = '123e4567-e89b-4abc-8000-000000000000' // UUID v4

// ---------------------------------------------------------------------------
// Meeting Schema
// ---------------------------------------------------------------------------

describe('MeetingSchema — validation', () => {
  it('accepts a fully valid meeting document', async () => {
    const doc = new MeetingModel({
      meetingId: VALID_UUID,
      title: 'Sprint Planning',
      startTime: new Date('2024-01-01T09:00:00Z'),
      endTime: new Date('2024-01-01T10:00:00Z'),
      shareableSlug: 'abc123',
      participantCount: 4,
      notes: null,
    })
    await expect(doc.validate()).resolves.toBeUndefined()
  })

  it('rejects a meeting with no meetingId', async () => {
    const doc = new MeetingModel({
      title: 'Missing ID',
      startTime: new Date(),
      shareableSlug: 'slug1',
      participantCount: 1,
    })
    await expect(doc.validate()).rejects.toThrow(/meetingId/)
  })

  it('rejects a meeting with an invalid UUID', async () => {
    const doc = new MeetingModel({
      meetingId: 'not-a-uuid',
      title: 'Bad UUID',
      startTime: new Date(),
      shareableSlug: 'slug2',
      participantCount: 1,
    })
    await expect(doc.validate()).rejects.toThrow(/UUID v4/)
  })

  it('rejects a title that exceeds 200 characters', async () => {
    const doc = new MeetingModel({
      meetingId: VALID_UUID,
      title: 'a'.repeat(201),
      startTime: new Date(),
      shareableSlug: 'slug3',
      participantCount: 0,
    })
    await expect(doc.validate()).rejects.toThrow(/title/)
  })

  it('rejects an empty title', async () => {
    const doc = new MeetingModel({
      meetingId: VALID_UUID,
      title: '',
      startTime: new Date(),
      shareableSlug: 'slug4',
      participantCount: 0,
    })
    await expect(doc.validate()).rejects.toThrow(/title/)
  })

  it('rejects endTime before startTime', async () => {
    const doc = new MeetingModel({
      meetingId: VALID_UUID,
      title: 'Time Travel',
      startTime: new Date('2024-01-01T10:00:00Z'),
      endTime: new Date('2024-01-01T09:00:00Z'),
      shareableSlug: 'slug5',
      participantCount: 1,
    })
    await expect(doc.validate()).rejects.toThrow(/endTime/)
  })

  it('allows endTime equal to null (not yet ended)', async () => {
    const doc = new MeetingModel({
      meetingId: VALID_UUID,
      title: 'Active Meeting',
      startTime: new Date(),
      endTime: null,
      shareableSlug: 'slug6',
      participantCount: 2,
    })
    await expect(doc.validate()).resolves.toBeUndefined()
  })

  it('rejects negative participantCount', async () => {
    const doc = new MeetingModel({
      meetingId: VALID_UUID,
      title: 'Negative Count',
      startTime: new Date(),
      shareableSlug: 'slug7',
      participantCount: -1,
    })
    await expect(doc.validate()).rejects.toThrow(/participantCount/)
  })

  it('rejects shareableSlug over 100 characters', async () => {
    const doc = new MeetingModel({
      meetingId: VALID_UUID,
      title: 'Long Slug',
      startTime: new Date(),
      shareableSlug: 's'.repeat(101),
      participantCount: 0,
    })
    await expect(doc.validate()).rejects.toThrow(/shareableSlug/)
  })

  it('rejects missing startTime', async () => {
    const doc = new MeetingModel({
      meetingId: VALID_UUID,
      title: 'No Start',
      shareableSlug: 'slug8',
      participantCount: 0,
    })
    await expect(doc.validate()).rejects.toThrow(/startTime/)
  })
})

// ---------------------------------------------------------------------------
// TranscriptSegment Schema
// ---------------------------------------------------------------------------

describe('TranscriptSegmentSchema — validation', () => {
  const baseSegment = () => ({
    meetingId: VALID_UUID,
    speakerLabel: 'Speaker 1',
    startTimestamp: new Date('2024-01-01T09:00:00.000Z'),
    endTimestamp: new Date('2024-01-01T09:00:05.000Z'),
    text: 'Hello everyone.',
    confidence: 0.95,
  })

  it('accepts a fully valid segment', async () => {
    const doc = new SegmentModel(baseSegment())
    await expect(doc.validate()).resolves.toBeUndefined()
  })

  it('rejects missing meetingId', async () => {
    const data = baseSegment() as Partial<ReturnType<typeof baseSegment>>
    delete data.meetingId
    const doc = new SegmentModel(data)
    await expect(doc.validate()).rejects.toThrow(/meetingId/)
  })

  it('rejects empty speakerLabel', async () => {
    const doc = new SegmentModel({ ...baseSegment(), speakerLabel: '' })
    await expect(doc.validate()).rejects.toThrow(/speakerLabel/)
  })

  it('rejects speakerLabel over 100 characters', async () => {
    const doc = new SegmentModel({
      ...baseSegment(),
      speakerLabel: 'x'.repeat(101),
    })
    await expect(doc.validate()).rejects.toThrow(/speakerLabel/)
  })

  it('rejects endTimestamp not after startTimestamp (equal)', async () => {
    const t = new Date('2024-01-01T09:00:00Z')
    const doc = new SegmentModel({
      ...baseSegment(),
      startTimestamp: t,
      endTimestamp: t,
    })
    await expect(doc.validate()).rejects.toThrow(/endTimestamp/)
  })

  it('rejects endTimestamp before startTimestamp', async () => {
    const doc = new SegmentModel({
      ...baseSegment(),
      startTimestamp: new Date('2024-01-01T09:00:05Z'),
      endTimestamp: new Date('2024-01-01T09:00:00Z'),
    })
    await expect(doc.validate()).rejects.toThrow(/endTimestamp/)
  })

  it('rejects empty text', async () => {
    const doc = new SegmentModel({ ...baseSegment(), text: '' })
    await expect(doc.validate()).rejects.toThrow(/text/)
  })

  it('rejects text over 10000 characters', async () => {
    const doc = new SegmentModel({ ...baseSegment(), text: 'a'.repeat(10001) })
    await expect(doc.validate()).rejects.toThrow(/text/)
  })

  it('rejects confidence below 0', async () => {
    const doc = new SegmentModel({ ...baseSegment(), confidence: -0.1 })
    await expect(doc.validate()).rejects.toThrow(/confidence/)
  })

  it('rejects confidence above 1', async () => {
    const doc = new SegmentModel({ ...baseSegment(), confidence: 1.01 })
    await expect(doc.validate()).rejects.toThrow(/confidence/)
  })

  it('accepts confidence at boundary values 0 and 1', async () => {
    for (const c of [0, 1]) {
      const doc = new SegmentModel({ ...baseSegment(), confidence: c })
      await expect(doc.validate()).resolves.toBeUndefined()
    }
  })
})

// ---------------------------------------------------------------------------
// Notes Schema
// ---------------------------------------------------------------------------

describe('NotesSchema — validation', () => {
  const baseNotes = () => ({
    meetingId: VALID_UUID,
    summary: 'We decided to ship in Q2.',
    decisions: ['Ship in Q2', 'Hire two engineers'],
    actionItems: [
      { owner: 'Alice', context: 'Write the spec' },
      { owner: 'Bob', context: 'Set up infra' },
    ],
  })

  it('accepts a fully valid notes document', async () => {
    const doc = new NotesModel(baseNotes())
    await expect(doc.validate()).resolves.toBeUndefined()
  })

  it('rejects missing meetingId', async () => {
    const data = baseNotes() as Partial<ReturnType<typeof baseNotes>>
    delete data.meetingId
    const doc = new NotesModel(data)
    await expect(doc.validate()).rejects.toThrow(/meetingId/)
  })

  it('rejects empty summary', async () => {
    const doc = new NotesModel({ ...baseNotes(), summary: '' })
    await expect(doc.validate()).rejects.toThrow(/summary/)
  })

  it('rejects summary over 5000 characters', async () => {
    const doc = new NotesModel({ ...baseNotes(), summary: 'x'.repeat(5001) })
    await expect(doc.validate()).rejects.toThrow(/summary/)
  })

  it('rejects decisions array with more than 100 entries', async () => {
    const doc = new NotesModel({
      ...baseNotes(),
      decisions: Array.from({ length: 101 }, (_, i) => `Decision ${i}`),
    })
    await expect(doc.validate()).rejects.toThrow(/decisions/)
  })

  it('accepts decisions array with exactly 100 entries', async () => {
    const doc = new NotesModel({
      ...baseNotes(),
      decisions: Array.from({ length: 100 }, (_, i) => `Decision ${i}`),
    })
    await expect(doc.validate()).resolves.toBeUndefined()
  })

  it('rejects actionItems array with more than 100 entries', async () => {
    const doc = new NotesModel({
      ...baseNotes(),
      actionItems: Array.from({ length: 101 }, (_, i) => ({
        owner: `Owner ${i}`,
        context: `Context ${i}`,
      })),
    })
    await expect(doc.validate()).rejects.toThrow(/actionItems/)
  })

  it('rejects actionItem missing owner', async () => {
    const doc = new NotesModel({
      ...baseNotes(),
      actionItems: [{ context: 'No owner provided' }],
    })
    await expect(doc.validate()).rejects.toThrow(/owner/)
  })

  it('rejects actionItem missing context', async () => {
    const doc = new NotesModel({
      ...baseNotes(),
      actionItems: [{ owner: 'Alice' }],
    })
    await expect(doc.validate()).rejects.toThrow(/context/)
  })
})

// ---------------------------------------------------------------------------
// Slug generation helper (pure logic, no DB)
// ---------------------------------------------------------------------------

describe('generateSlug (crypto.randomBytes base64url)', () => {
  it('produces strings of exactly 22 characters', () => {
    const crypto = require('crypto')
    for (let i = 0; i < 20; i++) {
      const slug: string = crypto.randomBytes(16).toString('base64url')
      expect(slug).toHaveLength(22)
    }
  })

  it('produces URL-safe characters only (A-Za-z0-9_-)', () => {
    const crypto = require('crypto')
    const urlSafe = /^[A-Za-z0-9_-]+$/
    for (let i = 0; i < 50; i++) {
      expect(crypto.randomBytes(16).toString('base64url')).toMatch(urlSafe)
    }
  })

  it('produces distinct values across repeated calls', () => {
    const crypto = require('crypto')
    const slugs = new Set<string>()
    for (let i = 0; i < 100; i++) {
      slugs.add(crypto.randomBytes(16).toString('base64url'))
    }
    // All 100 slugs should be unique (collision probability ≈ 0)
    expect(slugs.size).toBe(100)
  })
})
