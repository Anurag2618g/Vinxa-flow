/**
 * Unit tests for TranscriptionWebSocketServer (task 8.1)
 *
 * All external collaborators (STT WebSocket, queue) are injected as mocks —
 * no real network, Redis, or MongoDB connections are used.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  TranscriptionWebSocketServer,
  parseSTTResponse,
  MAX_CHUNK_BYTES,
  WS_OPEN,
  type WebSocketLike,
  type TranscriptionServerOptions,
} from './websocket'
import type { TranscriptSegment } from '../types/index'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a fake WebSocket that records calls. */
function makeMockWS(initialReadyState = WS_OPEN): WebSocketLike & {
  _sent: unknown[]
  _closed: Array<{ code?: number; reason?: string }>
} {
  const ws: any = {
    readyState: initialReadyState,
    _sent: [] as unknown[],
    _closed: [] as Array<{ code?: number; reason?: string }>,
    onopen: null as (() => void) | null,
    onmessage: null as ((e: { data: unknown }) => void) | null,
    onclose: null as (() => void) | null,
    onerror: null as ((e?: unknown) => void) | null,
    send(data: unknown) {
      this._sent.push(data)
    },
    close(code?: number, reason?: string) {
      this._closed.push({ code, reason })
      this.readyState = 3 // CLOSED
      if (this.onclose) this.onclose()
    },
  }
  return ws
}

/** Build server options wired to injectable mocks. */
function makeServer(opts: Partial<TranscriptionServerOptions> = {}) {
  const mockEnqueue = vi.fn().mockResolvedValue(undefined)
  let createdSTT: ReturnType<typeof makeMockWS> | null = null

  const createSTTConnection = vi.fn(() => {
    createdSTT = makeMockWS()
    return createdSTT
  })

  const server = new TranscriptionWebSocketServer({
    sttUrl: 'ws://stt.test',
    sttApiKey: 'test-key',
    createSTTConnection,
    enqueue: mockEnqueue,
    inactivityTimeoutMs: 100, // very short for tests
    flushTimeoutMs: 500,
    ...opts,
  })

  const getSTT = () => createdSTT
  return { server, mockEnqueue, createSTTConnection, getSTT }
}

/** Parse the last sent message on a mock WS. */
function lastMessage(ws: ReturnType<typeof makeMockWS>): any {
  const last = ws._sent.at(-1)
  return typeof last === 'string' ? JSON.parse(last) : last
}

// ---------------------------------------------------------------------------
// parseSTTResponse
// ---------------------------------------------------------------------------

describe('parseSTTResponse', () => {
  it('returns null for empty / non-object input', () => {
    expect(parseSTTResponse(null)).toBeNull()
    expect(parseSTTResponse(undefined)).toBeNull()
    expect(parseSTTResponse(42)).toBeNull()
    expect(parseSTTResponse('{}')).toBeNull() // no text field
  })

  it('returns null for text with no content', () => {
    expect(parseSTTResponse(JSON.stringify({ text: '' }))).toBeNull()
  })

  it('parses a basic interim message', () => {
    const raw = JSON.stringify({
      text: 'Hello',
      isFinal: false,
      speakerLabel: 'Speaker 1',
      startTimestamp: '2025-01-01T00:00:00.000Z',
      endTimestamp: '2025-01-01T00:00:01.000Z',
      confidence: 0.8,
    })
    const r = parseSTTResponse(raw)
    expect(r).not.toBeNull()
    expect(r!.isFinal).toBe(false)
    expect(r!.text).toBe('Hello')
    expect(r!.confidence).toBe(0.8)
  })

  it('parses a final message with is_final snake_case', () => {
    const raw = { text: 'Done', is_final: true, speaker_label: 'Bob' }
    const r = parseSTTResponse(raw)
    expect(r).not.toBeNull()
    expect(r!.isFinal).toBe(true)
    expect(r!.speakerLabel).toBe('Bob')
  })

  it('handles nested result object', () => {
    const raw = { result: { text: 'Nested', isFinal: true } }
    const r = parseSTTResponse(raw)
    expect(r!.text).toBe('Nested')
    expect(r!.isFinal).toBe(true)
  })

  it('defaults speaker to "Speaker 1" when absent', () => {
    const r = parseSTTResponse({ text: 'hi', isFinal: false })
    expect(r!.speakerLabel).toBe('Speaker 1')
  })

  it('defaults confidence to 1 when absent', () => {
    const r = parseSTTResponse({ text: 'hi', isFinal: true })
    expect(r!.confidence).toBe(1)
  })

  it('parses a Buffer payload', () => {
    const buf = Buffer.from(JSON.stringify({ text: 'buf', isFinal: false }), 'utf8')
    const r = parseSTTResponse(buf)
    expect(r!.text).toBe('buf')
  })
})

// ---------------------------------------------------------------------------
// handleConnection + handleClientMessage
// ---------------------------------------------------------------------------

describe('TranscriptionWebSocketServer.handleConnection', () => {
  it('registers onmessage / onclose / onerror handlers', () => {
    const { server } = makeServer()
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)
    expect(clientWS.onmessage).toBeTypeOf('function')
    expect(clientWS.onclose).toBeTypeOf('function')
    expect(clientWS.onerror).toBeTypeOf('function')
  })
})

// ---------------------------------------------------------------------------
// handleAudioChunk — chunk size enforcement (Requirement 7.5 / 7.6)
// ---------------------------------------------------------------------------

describe('handleAudioChunk — chunk size', () => {
  it('sends error (not close) when chunk exceeds 64 KB', async () => {
    const { server } = makeServer()
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    // Trigger the audio_chunk path with a bound meetingId first.
    clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        meetingId: 'meet-1',
        data: 'AA==', // placeholder; we call handleAudioChunk directly below
        timestamp: 1,
      }),
    })

    // Now send an oversized chunk directly.
    const bigChunk = Buffer.alloc(MAX_CHUNK_BYTES + 1)
    // Find the connection; simulate via message event with a 65537-byte body.
    // For directness, call the method under test via the message path.
    const oversizedB64 = bigChunk.toString('base64')
    await clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        meetingId: 'meet-1',
        data: oversizedB64,
        timestamp: 2,
      }),
    })

    // Client should have received an error message, not been closed.
    const msgs = clientWS._sent
      .map((m) => (typeof m === 'string' ? JSON.parse(m) : m))
      .filter((m: any) => m.type === 'error')

    expect(msgs.length).toBeGreaterThan(0)
    expect(msgs.at(-1).code).toBe('chunk_too_large')
    expect(clientWS._closed).toHaveLength(0)
  })

  it('forwards a valid chunk to the STT WebSocket', async () => {
    const { server, getSTT } = makeServer()
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    const validChunk = Buffer.alloc(1024, 0x01)
    const b64 = validChunk.toString('base64')

    await clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        meetingId: 'meet-2',
        data: b64,
        timestamp: 1,
      }),
    })

    const stt = getSTT()
    expect(stt).not.toBeNull()
    // The first (and only) sent item on the STT WS should be a Buffer.
    expect(stt!._sent).toHaveLength(1)
    const sentBuf = stt!._sent[0] as Buffer
    expect(Buffer.isBuffer(sentBuf)).toBe(true)
    expect(sentBuf.byteLength).toBe(1024)
  })

  it('sends error (not close) when STT is unavailable', async () => {
    const createSTTConnection = vi.fn(() => {
      const stt = makeMockWS(0 /* CONNECTING */)
      return stt
    })
    const { server } = makeServer({ createSTTConnection })
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    await clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        meetingId: 'meet-3',
        data: Buffer.alloc(100).toString('base64'),
        timestamp: 1,
      }),
    })

    const errors = clientWS._sent
      .map((m) => (typeof m === 'string' ? JSON.parse(m) : m))
      .filter((m: any) => m.type === 'error')

    expect(errors.length).toBeGreaterThan(0)
    expect(errors.at(-1).code).toBe('stt_unavailable')
    expect(clientWS._closed).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// handleSTTResponse — relay to client (Requirement 2.4–2.6)
// ---------------------------------------------------------------------------

describe('handleSTTResponse — relay', () => {  it('sends transcript_interim to the client for interim segment', async () => {
    const { server, mockEnqueue, getSTT } = makeServer()
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    // Bind meeting by sending an audio_chunk.
    await clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        meetingId: 'meet-interim',
        data: Buffer.alloc(10).toString('base64'),
        timestamp: 1,
      }),
    })

    const stt = getSTT()!
    stt.onmessage!({
      data: JSON.stringify({
        text: 'Hello there',
        isFinal: false,
        speakerLabel: 'Speaker 1',
        startTimestamp: '2025-01-01T00:00:00.000Z',
        endTimestamp: '2025-01-01T00:00:02.000Z',
        confidence: 0.9,
      }),
    })

    const clientMsgs = clientWS._sent.map((m) => JSON.parse(m as string))
    const interim = clientMsgs.find((m: any) => m.type === 'transcript_interim')
    expect(interim).toBeDefined()
    expect(interim.text).toBe('Hello there')
    expect(interim.speakerLabel).toBe('Speaker 1')
    expect(mockEnqueue).not.toHaveBeenCalled()
  })

  it('sends transcript_final to the client and enqueues for final segment', async () => {
    const { server, mockEnqueue, getSTT } = makeServer()
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    await clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        meetingId: 'meet-final',
        data: Buffer.alloc(10).toString('base64'),
        timestamp: 1,
      }),
    })

    const stt = getSTT()!
    stt.onmessage!({
      data: JSON.stringify({
        text: 'This is finalized.',
        isFinal: true,
        speakerLabel: 'Bob',
        startTimestamp: '2025-01-01T00:00:00.000Z',
        endTimestamp: '2025-01-01T00:00:03.000Z',
        confidence: 0.95,
        segmentId: 'seg-abc',
      }),
    })

    // Allow any microtask queue to flush.
    await new Promise((r) => setTimeout(r, 10))

    const clientMsgs = clientWS._sent.map((m) => JSON.parse(m as string))
    const final = clientMsgs.find((m: any) => m.type === 'transcript_final')
    expect(final).toBeDefined()
    expect(final.text).toBe('This is finalized.')
    expect(final.segmentId).toBe('seg-abc')

    expect(mockEnqueue).toHaveBeenCalledOnce()
    const [enqueuedSeg, enqueuedMeetingId] = mockEnqueue.mock.calls[0] as [TranscriptSegment, string]
    expect(enqueuedMeetingId).toBe('meet-final')
    expect(enqueuedSeg.isFinal).toBe(true)
    expect(enqueuedSeg.text).toBe('This is finalized.')
  })

  it('assigns a segmentId when the STT service omits one', async () => {
    const { server, mockEnqueue, getSTT } = makeServer()
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    await clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        meetingId: 'meet-noid',
        data: Buffer.alloc(10).toString('base64'),
        timestamp: 1,
      }),
    })

    getSTT()!.onmessage!({
      data: JSON.stringify({ text: 'No id here', isFinal: true }),
    })

    await new Promise((r) => setTimeout(r, 10))

    const clientMsgs = clientWS._sent.map((m) => JSON.parse(m as string))
    const final = clientMsgs.find((m: any) => m.type === 'transcript_final')
    expect(final).toBeDefined()
    // segmentId must be a non-empty UUID-like string.
    expect(typeof final.segmentId).toBe('string')
    expect(final.segmentId.length).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// STT unavailability handling (Requirement 7.6)
// ---------------------------------------------------------------------------

describe('STT disconnection during session', () => {
  it('sends error to client when STT closes mid-session', async () => {
    const { server, getSTT } = makeServer()
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    await clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        meetingId: 'meet-disc',
        data: Buffer.alloc(10).toString('base64'),
        timestamp: 1,
      }),
    })

    // Close the STT connection.
    getSTT()!.close()

    const clientMsgs = clientWS._sent.map((m) => JSON.parse(m as string))
    const errors = clientMsgs.filter((m: any) => m.type === 'error')
    expect(errors.length).toBeGreaterThan(0)
    // The client's own WS must NOT have been closed.
    expect(clientWS._closed).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Flush mechanism (Requirement 4.1)
// ---------------------------------------------------------------------------

describe('flushMeeting', () => {
  it('resolves within flushTimeoutMs when no final segment arrives', async () => {
    const { server, getSTT } = makeServer({ flushTimeoutMs: 300 })
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    await clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        meetingId: 'meet-flush',
        data: Buffer.alloc(10).toString('base64'),
        timestamp: 1,
      }),
    })

    const start = Date.now()
    await server.flushMeeting('meet-flush')
    const elapsed = Date.now() - start

    // Should resolve — the quiet-period path fires before 300 ms.
    expect(elapsed).toBeLessThan(600)
  })

  it('resolves early when a final segment arrives', async () => {
    const { server, getSTT } = makeServer({ flushTimeoutMs: 5000 })
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    await clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        meetingId: 'meet-earlyflush',
        data: Buffer.alloc(10).toString('base64'),
        timestamp: 1,
      }),
    })

    // Send an interim first so pendingInterim is set.
    getSTT()!.onmessage!({
      data: JSON.stringify({ text: 'pending', isFinal: false }),
    })

    // Start the flush and then immediately emit a final from the STT mock.
    const flushPromise = server.flushMeeting('meet-earlyflush')

    setTimeout(() => {
      getSTT()!.onmessage!({
        data: JSON.stringify({ text: 'The final one.', isFinal: true }),
      })
    }, 50)

    const start = Date.now()
    await flushPromise
    const elapsed = Date.now() - start

    expect(elapsed).toBeLessThan(500)
  })

  it('resolves immediately for an unknown meetingId', async () => {
    const { server } = makeServer()
    await expect(server.flushMeeting('nonexistent')).resolves.toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Inactivity timeout
// ---------------------------------------------------------------------------

describe('inactivity timeout', () => {
  it('closes the client WebSocket after inactivity', async () => {
    // Use a very short inactivity window.
    const { server } = makeServer({ inactivityTimeoutMs: 50 })
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    await new Promise((r) => setTimeout(r, 200))

    // The timer should have fired and closed the client.
    expect(clientWS._closed.length).toBeGreaterThan(0)
  })

  it('resets the inactivity timer on message activity', async () => {
    const { server } = makeServer({ inactivityTimeoutMs: 100 })
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    // Send activity at 50 ms to reset the timer.
    await new Promise((r) => setTimeout(r, 50))
    clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        meetingId: 'meet-keep',
        data: Buffer.alloc(10).toString('base64'),
        timestamp: 1,
      }),
    })

    // At 80 ms after that activity (130 ms total) the timer hasn't fired yet.
    await new Promise((r) => setTimeout(r, 60))
    expect(clientWS._closed).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Malformed client messages
// ---------------------------------------------------------------------------

describe('malformed client messages', () => {
  it('sends error on bad JSON (no close)', async () => {
    const { server } = makeServer()
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    await clientWS.onmessage!({ data: '{not valid json' })

    const msgs = clientWS._sent.map((m) => JSON.parse(m as string))
    const err = msgs.find((m: any) => m.type === 'error')
    expect(err).toBeDefined()
    expect(clientWS._closed).toHaveLength(0)
  })

  it('sends error when audio_chunk is missing meetingId', async () => {
    const { server } = makeServer()
    const clientWS = makeMockWS()
    server.handleConnection(clientWS)

    await clientWS.onmessage!({
      data: JSON.stringify({
        type: 'audio_chunk',
        // meetingId intentionally omitted
        data: Buffer.alloc(10).toString('base64'),
        timestamp: 1,
      }),
    })

    const msgs = clientWS._sent.map((m) => JSON.parse(m as string))
    const err = msgs.find((m: any) => m.type === 'error')
    expect(err).toBeDefined()
    expect(err.code).toBe('missing_meeting_id')
    expect(clientWS._closed).toHaveLength(0)
  })
})
