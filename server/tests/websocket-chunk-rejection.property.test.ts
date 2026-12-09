/**
 * Property 17: Oversized Audio Chunks Are Rejected
 *
 * For any audio chunk larger than 65,536 bytes, the server:
 *   1. Does NOT forward the chunk to the STT service (stt.send is not called)
 *   2. Sends an error message to the client containing code 'chunk_too_large'
 *   3. Does NOT close either WebSocket
 *
 * Conversely, chunks with byteLength <= 65,536 ARE forwarded to the STT service.
 *
 * Validates: Requirements 7.5
 */

import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import {
  TranscriptionWebSocketServer,
  MAX_CHUNK_BYTES,
  WS_OPEN,
  type WebSocketLike,
  type TranscriptionServerOptions,
} from '../websocket'

// ---------------------------------------------------------------------------
// Helpers (mirrors the pattern in server/websocket.test.ts)
// ---------------------------------------------------------------------------

type MockWS = WebSocketLike & {
  _sent: unknown[]
  _closed: Array<{ code?: number; reason?: string }>
}

function makeMockWS(initialReadyState = WS_OPEN): MockWS {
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
  return ws as MockWS
}

/**
 * Build a server with injectable mocks. Returns the client WS, the STT WS,
 * and the server instance. The STT mock is created lazily on first
 * `createSTTConnection` call and exposed via `getSTT()`.
 */
function makeServerAndClient(opts: Partial<TranscriptionServerOptions> = {}) {
  const mockEnqueue = vi.fn().mockResolvedValue(undefined)
  let createdSTT: MockWS | null = null

  const createSTTConnection = vi.fn(() => {
    createdSTT = makeMockWS(WS_OPEN)
    return createdSTT
  })

  const server = new TranscriptionWebSocketServer({
    sttUrl: 'ws://stt.test',
    sttApiKey: 'test-key',
    createSTTConnection,
    enqueue: mockEnqueue,
    inactivityTimeoutMs: 60_000, // prevent firing during test
    flushTimeoutMs: 500,
    ...opts,
  })

  const clientWS = makeMockWS()
  server.handleConnection(clientWS)

  return {
    server,
    clientWS,
    getSTT: () => createdSTT,
    createSTTConnection,
    mockEnqueue,
  }
}

/**
 * Bind the connection to a meeting by sending a small valid audio_chunk.
 * This also causes the STT connection to be created.
 */
async function bindMeeting(
  clientWS: MockWS,
  meetingId = 'meeting-prop-test'
): Promise<void> {
  const tinyChunk = Buffer.alloc(16, 0x01).toString('base64')
  await clientWS.onmessage!({
    data: JSON.stringify({
      type: 'audio_chunk',
      meetingId,
      data: tinyChunk,
      timestamp: Date.now(),
    }),
  })
}

/** Pull all error messages sent on a mock WS. */
function errorMessages(ws: MockWS): Array<{ type: string; code?: string }> {
  return ws._sent
    .map((m) => (typeof m === 'string' ? JSON.parse(m) : m))
    .filter((m: any) => m?.type === 'error')
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Any byte length strictly greater than MAX_CHUNK_BYTES (65,536). */
const oversizedLengthArb = fc.integer({
  min: MAX_CHUNK_BYTES + 1,
  max: MAX_CHUNK_BYTES * 2, // cap at 128 KB to keep tests fast
})

/** Any byte length from 1 up to and including MAX_CHUNK_BYTES (65,536). */
const validLengthArb = fc.integer({ min: 1, max: MAX_CHUNK_BYTES })

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

describe('Property 17: Oversized Audio Chunks Are Rejected (Validates: Requirements 7.5)', () => {
  it('never forwards an oversized chunk to the STT service', async () => {
    /**
     * Validates: Requirements 7.5
     *
     * For any chunk with byteLength > MAX_CHUNK_BYTES:
     *   - stt.send is NOT called for that chunk
     *   - an error message with code 'chunk_too_large' is sent to the client
     *   - neither WebSocket is closed
     */
    await fc.assert(
      fc.asyncProperty(oversizedLengthArb, async (byteLength) => {
        const meetingId = 'prop17-oversized'
        const { clientWS, getSTT } = makeServerAndClient()

        // Bind the meeting first so the STT connection is established.
        await bindMeeting(clientWS, meetingId)
        const stt = getSTT()!
        expect(stt).not.toBeNull()

        // Snapshot the number of STT sends from the bind step.
        const sttSendsBefore = stt._sent.length

        // Send the oversized chunk via the JSON audio_chunk message path.
        const oversizedB64 = Buffer.alloc(byteLength, 0xaa).toString('base64')
        await clientWS.onmessage!({
          data: JSON.stringify({
            type: 'audio_chunk',
            meetingId,
            data: oversizedB64,
            timestamp: Date.now(),
          }),
        })

        // 1. STT send must NOT have been called for this oversized chunk.
        expect(stt._sent.length).toBe(sttSendsBefore)

        // 2. Client must have received an error message with code 'chunk_too_large'.
        const errors = errorMessages(clientWS)
        const tooLargeErrors = errors.filter((e) => e.code === 'chunk_too_large')
        expect(tooLargeErrors.length).toBeGreaterThan(0)

        // 3. Neither WebSocket is closed.
        expect(clientWS._closed).toHaveLength(0)
        expect(stt._closed).toHaveLength(0)
      }),
      { numRuns: 100 }
    )
  })

  it('forwards every valid-sized chunk to the STT service', async () => {
    /**
     * Validates: Requirements 7.5
     *
     * For any chunk with byteLength <= MAX_CHUNK_BYTES and an open STT
     * connection, the chunk reaches the STT service (stt.send is called).
     */
    await fc.assert(
      fc.asyncProperty(validLengthArb, async (byteLength) => {
        const meetingId = 'prop17-valid'
        const { clientWS, getSTT } = makeServerAndClient()

        await bindMeeting(clientWS, meetingId)
        const stt = getSTT()!

        const sttSendsBefore = stt._sent.length

        const validB64 = Buffer.alloc(byteLength, 0xbb).toString('base64')
        await clientWS.onmessage!({
          data: JSON.stringify({
            type: 'audio_chunk',
            meetingId,
            data: validB64,
            timestamp: Date.now(),
          }),
        })

        // STT must have received exactly one additional send.
        expect(stt._sent.length).toBe(sttSendsBefore + 1)

        // Client must NOT have received a chunk_too_large error.
        const errors = errorMessages(clientWS)
        const tooLargeErrors = errors.filter((e) => e.code === 'chunk_too_large')
        expect(tooLargeErrors).toHaveLength(0)

        // No WebSocket closed.
        expect(clientWS._closed).toHaveLength(0)
        expect(stt._closed).toHaveLength(0)
      }),
      { numRuns: 100 }
    )
  })

  it('handles the exact boundary: MAX_CHUNK_BYTES is accepted, MAX_CHUNK_BYTES + 1 is rejected', async () => {
    /**
     * Validates: Requirements 7.5
     *
     * Exercises the two values adjacent to the boundary — the exact maximum
     * accepted size and the minimum rejected size — to confirm the threshold
     * is [0, MAX_CHUNK_BYTES] (inclusive).
     */
    // --- Exact boundary (accepted) ---
    {
      const { clientWS, getSTT } = makeServerAndClient()
      await bindMeeting(clientWS, 'boundary-exact')
      const stt = getSTT()!
      const before = stt._sent.length

      const exactB64 = Buffer.alloc(MAX_CHUNK_BYTES, 0xcc).toString('base64')
      await clientWS.onmessage!({
        data: JSON.stringify({
          type: 'audio_chunk',
          meetingId: 'boundary-exact',
          data: exactB64,
          timestamp: Date.now(),
        }),
      })

      expect(stt._sent.length).toBe(before + 1) // forwarded
      expect(errorMessages(clientWS).filter((e) => e.code === 'chunk_too_large')).toHaveLength(0)
      expect(clientWS._closed).toHaveLength(0)
    }

    // --- One byte over boundary (rejected) ---
    {
      const { clientWS, getSTT } = makeServerAndClient()
      await bindMeeting(clientWS, 'boundary-over')
      const stt = getSTT()!
      const before = stt._sent.length

      const overB64 = Buffer.alloc(MAX_CHUNK_BYTES + 1, 0xdd).toString('base64')
      await clientWS.onmessage!({
        data: JSON.stringify({
          type: 'audio_chunk',
          meetingId: 'boundary-over',
          data: overB64,
          timestamp: Date.now(),
        }),
      })

      expect(stt._sent.length).toBe(before) // NOT forwarded
      expect(errorMessages(clientWS).filter((e) => e.code === 'chunk_too_large').length).toBeGreaterThan(0)
      expect(clientWS._closed).toHaveLength(0)
    }
  })
})
