/**
 * Unit tests for the LLMExtractor class.
 * Uses an injectable fetch function — no real network calls.
 */

import { describe, it, expect } from 'vitest'
import {
  LLMExtractor,
  validateLLMResponse,
} from './llm-extractor'
import type { TranscriptSegment } from '@/types/index'

function makeSegment(
  startTimestamp: Date,
  speakerLabel: string,
  text: string
): TranscriptSegment {
  return {
    meetingId: 'm-1',
    speakerLabel,
    startTimestamp,
    endTimestamp: new Date(startTimestamp.getTime() + 5000),
    text,
    confidence: 0.9,
    isFinal: true,
  }
}

function okResponse(content: unknown): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(content) } }],
    }),
    { status: 200 }
  )
}

const validNotes = {
  summary: 'Discussed the launch',
  decisions: ['Ship on Friday'],
  actionItems: [{ owner: 'Anurag', context: 'Send the report' }],
}

describe('assembleTranscript', () => {
  it('sorts segments chronologically and formats each line', () => {
    const extractor = new LLMExtractor('key', 'model', 'https://example.test')
    const later = makeSegment(
      new Date('2026-01-01T10:05:30'),
      'Speaker 2',
      'Later line'
    )
    const earlier = makeSegment(
      new Date('2026-01-01T09:00:05'),
      'Speaker 1',
      'Earlier line'
    )

    const result = extractor.assembleTranscript([later, earlier])

    const lines = result.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe('[09:00:05] Speaker 1: Earlier line')
    expect(lines[1]).toBe('[10:05:30] Speaker 2: Later line')
  })

  it('returns an empty string for no segments', () => {
    const extractor = new LLMExtractor('key', 'model', 'https://example.test')
    expect(extractor.assembleTranscript([])).toBe('')
  })
})

describe('buildPrompt', () => {
  it('includes the transcript and structured JSON instructions', () => {
    const extractor = new LLMExtractor('key', 'model', 'https://example.test')
    const prompt = extractor.buildPrompt('transcript-body')

    expect(prompt).toContain('transcript-body')
    expect(prompt).toContain('summary')
    expect(prompt).toContain('decisions')
    expect(prompt).toContain('actionItems')
    expect(prompt).toContain('Unassigned')
    expect(prompt).toContain('Output only valid JSON')
  })
})

describe('validateLLMResponse', () => {
  it('accepts a valid response with extra fields', () => {
    const parsed = validateLLMResponse(
      JSON.stringify({ ...validNotes, extraField: 'ignored' })
    )
    expect(parsed.summary).toBe('Discussed the launch')
    expect(parsed.decisions).toEqual(['Ship on Friday'])
    expect(parsed.actionItems).toEqual([
      { owner: 'Anurag', context: 'Send the report' },
    ])
  })

  it('rejects invalid JSON', () => {
    expect(() => validateLLMResponse('not json')).toThrow()
  })

  it('rejects an empty summary', () => {
    expect(() =>
      validateLLMResponse(
        JSON.stringify({ summary: '', decisions: [], actionItems: [] })
      )
    ).toThrow('summary')
  })

  it('rejects missing decisions or actionItems arrays', () => {
    expect(() =>
      validateLLMResponse(
        JSON.stringify({ summary: 's', actionItems: [] })
      )
    ).toThrow('decisions')
    expect(() =>
      validateLLMResponse(JSON.stringify({ summary: 's', decisions: [] }))
    ).toThrow('actionItems')
  })

  it('defaults owner to Unassigned when missing', () => {
    const parsed = validateLLMResponse(
      JSON.stringify({
        summary: 's',
        decisions: [],
        actionItems: [{ context: 'do the thing' }],
      })
    )
    expect(parsed.actionItems).toEqual([
      { owner: 'Unassigned', context: 'do the thing' },
    ])
  })
})

describe('extractNotes', () => {
  const segments = [
    makeSegment(new Date('2026-01-01T09:00:05'), 'Speaker 1', 'Hello'),
  ]

  it('returns MeetingNotes on a valid response', async () => {
    const fetchFn = (async () => okResponse(validNotes)) as unknown as typeof fetch
    const extractor = new LLMExtractor(
      'key',
      'model',
      'https://example.test',
      fetchFn as never
    )

    const notes = await extractor.extractNotes(segments, 'meeting-1')

    expect(notes.meetingId).toBe('meeting-1')
    expect(notes.summary).toBe('Discussed the launch')
    expect(notes.actionItems[0].owner).toBe('Anurag')
  })

  it('retries twice on invalid responses then succeeds', async () => {
    let calls = 0
    const fetchFn = (async () => {
      calls++
      if (calls < 3) {
        return okResponse({ summary: '' }) // invalid
      }
      return okResponse(validNotes)
    }) as unknown as typeof fetch

    const extractor = new LLMExtractor(
      'key',
      'model',
      'https://example.test',
      fetchFn as never
    )

    const notes = await extractor.extractNotes(segments, 'meeting-1')
    expect(calls).toBe(3)
    expect(notes.summary).toBe('Discussed the launch')
  })

  it('throws after exhausting retries on non-200', async () => {
    let calls = 0
    const fetchFn = (async () => {
      calls++
      return new Response('err', { status: 500 })
    }) as unknown as typeof fetch

    const extractor = new LLMExtractor(
      'key',
      'model',
      'https://example.test',
      fetchFn as never
    )

    await expect(
      extractor.extractNotes(segments, 'meeting-1')
    ).rejects.toThrow('HTTP 500')
    expect(calls).toBe(3) // 1 initial + 2 retries
  })

  it('reads config from environment variables', () => {
    process.env.LLM_API_KEY = 'env-key'
    process.env.LLM_MODEL = 'env-model'
    process.env.LLM_API_URL = 'https://env.test'

    const extractor = LLMExtractor.fromEnv()
    expect(extractor).toBeInstanceOf(LLMExtractor)

    delete process.env.LLM_API_KEY
    delete process.env.LLM_MODEL
    delete process.env.LLM_API_URL
  })
})
