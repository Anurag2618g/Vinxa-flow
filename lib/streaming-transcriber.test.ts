/**
 * Unit tests for lib/streaming-transcriber.ts
 *
 * The WebSocket transport is not real here — a controllable MockWebSocket is
 * installed on the global scope so every state transition (open, close,
 * message, error) is driven explicitly by the test.  No fake data is invented:
 * every assertion checks real serialized payloads produced by the module.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { StreamingTranscriber, defaultWsUrl } from './streaming-transcriber'
import type { StreamingTranscriberConfig, TranscriberError } from './streaming-transcriber'
import type { TranscriptSegment } from '@/types/index'

// ---------------------------------------------------------------------------
// Mock WebSocket
// ---------------------------------------------------------------------------

// Node's Blob provides arrayBuffer(), which jsdom's Blob does not.
import { Blob as NodeBlob } from 'node:buffer'

class MockWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3

  static instances: MockWebSocket[] = []

  url: string
  readyState = 0
  sent: string[] = []
  onopen: ((e: Event) => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  onclose: ((e: Event) => void) | null = null

  constructor(url: string) {
    this.url = url
    MockWebSocket.instances.push(this)
  }

  send(data: string): void {
    if (this.readyState === MockWebSocket.OPEN) {
      this.sent.push(data)
    }
  }

  close(): void {
    if (this.readyState === MockWebSocket.CLOSED) return
    this.readyState = MockWebSocket.CLOSED
  }

  // ── Test-side simulators ────────────────────────────────────────────────

  /** Server accepts the connection. */
  simulateOpen(): void {
    this.readyState = MockWebSocket.OPEN
    this.onopen?.({ target: this } as unknown as Event)
  }

  /** Server pushes a JSON message. */
  simulateMessage(obj: unknown): void {
    this.onmessage?.({ data: JSON.stringify(obj) })
  }

  /** Connection drops (network or server side). */
  simulateClose(): void {
    if (this.readyState === MockWebSocket.CLOSED) return
    this.readyState = MockWebSocket.CLOSED
    this.onclose?.({ target: this } as unknown as Event)
  }

  simulateError(): void {
    this.onerror?.({ target: this } as unknown as Event)
  }

  /** Parsed JSON payloads the server received. */
  receivedMessages(): Array<Record<string, unknown>> {
    return this.sent.map((s) => JSON.parse(s) as Record<string, unknown>)
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeConfig(
  overrides: Partial<StreamingTranscriberConfig> = {},
): StreamingTranscriberConfig & { segments: TranscriptSegment[]; errors: TranscriberError[] } {
  const segments: TranscriptSegment[] = []
  const errors: TranscriberError[] = []
  return {
    wsUrl: 'ws://localhost:3000/api/ws',
    meetingId: 'meeting-123',
    onSegment: (s) => segments.push(s),
    onError: (e) => errors.push(e),
    ...overrides,
    segments,
    errors,
  }
}

function lastSocket(): MockWebSocket {
  const ws = MockWebSocket.instances[MockWebSocket.instances.length - 1]
  expect(ws).toBeDefined()
  return ws
}

/** Fully drive connect(): create socket, open it, and settle the promise. */
async function connect(t: StreamingTranscriber): Promise<MockWebSocket> {
  const p = t.connect()
  await Promise.resolve()
  const ws = lastSocket()
  ws.simulateOpen()
  await p
  return ws
}

const AUDIO_BYTES = new Uint8Array([1, 2, 3, 4, 5])

function audioBlob(): Blob {
  return new NodeBlob([AUDIO_BYTES], { type: 'audio/webm' }) as unknown as Blob
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

let realWebSocket: unknown

beforeEach(() => {
  vi.useFakeTimers()
  MockWebSocket.instances = []
  realWebSocket = globalThis.WebSocket
  ;(globalThis as Record<string, unknown>).WebSocket = MockWebSocket
})

afterEach(() => {
  vi.useRealTimers()
  ;(globalThis as Record<string, unknown>).WebSocket = realWebSocket
})

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('StreamingTranscriber', () => {
  it('connect() opens a WebSocket to the configured wsUrl', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)

    const p = t.connect()
    await Promise.resolve()
    const ws = lastSocket()
    expect(ws.url).toBe('ws://localhost:3000/api/ws')

    ws.simulateOpen()
    await p

    t.disconnect()
  })

  it('sendAudio() serializes the chunk as an audio_chunk message', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)
    const ws = await connect(t)

    const before = Date.now()
    await t.sendAudio(audioBlob())

    const msgs = ws.receivedMessages()
    expect(msgs).toHaveLength(1)
    expect(msgs[0].type).toBe('audio_chunk')
    expect(msgs[0].meetingId).toBe('meeting-123')
    expect(Array.from(msgs[0].data as number[])).toEqual(Array.from(AUDIO_BYTES))
    expect(msgs[0].timestamp as number).toBeGreaterThanOrEqual(before)

    t.disconnect()
  })

  it('sendAudio() while disconnected buffers the chunk and sends it after reconnection', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)
    const ws = await connect(t)

    ws.simulateClose()

    // sendAudio during the outage must not throw or resolve early
    const sendPromise = t.sendAudio(audioBlob())

    // Reconnection fires after 3 seconds
    await vi.advanceTimersByTimeAsync(3_000)
    const ws2 = lastSocket()
    expect(ws2).not.toBe(ws)
    ws2.simulateOpen()
    await Promise.resolve()
    await sendPromise

    const msgs = ws2.receivedMessages()
    expect(msgs).toHaveLength(1)
    expect(msgs[0].type).toBe('audio_chunk')
    expect(msgs[0].meetingId).toBe('meeting-123')

    t.disconnect()
  })

  it('schedules reconnection 3 seconds after a drop', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)
    const ws = await connect(t)
    ws.simulateClose()

    const socketsBefore = MockWebSocket.instances.length
    await vi.advanceTimersByTimeAsync(2_999)
    expect(MockWebSocket.instances.length).toBe(socketsBefore)

    await vi.advanceTimersByTimeAsync(1)
    expect(MockWebSocket.instances.length).toBe(socketsBefore + 1)

    t.disconnect()
  })

  it('parses transcript_interim and transcript_final messages and calls onSegment', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)
    const ws = await connect(t)

    const base = {
      text: 'hello there',
      speakerLabel: 'Speaker 1',
      startTimestamp: '2026-01-01T10:00:00.000Z',
      endTimestamp: '2026-01-01T10:00:02.000Z',
      confidence: 0.92,
    }

    ws.simulateMessage({ type: 'transcript_interim', ...base })
    ws.simulateMessage({
      type: 'transcript_final',
      ...base,
      segmentId: 'seg-1',
    })

    expect(cfg.segments).toHaveLength(2)

    const interim = cfg.segments[0]
    expect(interim.isFinal).toBe(false)
    expect(interim.segmentId).toBeUndefined()
    expect(interim.text).toBe('hello there')
    expect(interim.speakerLabel).toBe('Speaker 1')
    expect(interim.startTimestamp).toEqual(new Date('2026-01-01T10:00:00.000Z'))
    expect(interim.endTimestamp).toEqual(new Date('2026-01-01T10:00:02.000Z'))
    expect(interim.confidence).toBe(0.92)
    expect(interim.meetingId).toBe('meeting-123')

    const final = cfg.segments[1]
    expect(final.isFinal).toBe(true)
    expect(final.segmentId).toBe('seg-1')

    t.disconnect()
  })

  it('ignores non-JSON and unknown message types', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)
    const ws = await connect(t)

    ws.onmessage?.({ data: 'not json' })
    ws.simulateMessage({ type: 'something_else' })
    expect(cfg.segments).toHaveLength(0)

    t.disconnect()
  })

  it('calls onError when disconnected for more than 10 seconds', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)
    const ws = await connect(t)

    ws.simulateClose()

    await vi.advanceTimersByTimeAsync(9_999)
    expect(cfg.errors).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(2)
    expect(cfg.errors).toHaveLength(1)
    expect(cfg.errors[0].type).toBe('connection_failed')
    expect(cfg.errors[0].disconnectedMs).toBeGreaterThanOrEqual(10_000)

    t.disconnect()
  })

  it('does not call onError when the connection is restored within 10 seconds', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)
    const ws = await connect(t)

    ws.simulateClose()
    await vi.advanceTimersByTimeAsync(3_000)
    const ws2 = lastSocket()
    ws2.simulateOpen()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(cfg.errors).toHaveLength(0)

    t.disconnect()
  })

  it('flush() sends a flush signal and resolves when a final segment arrives', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)
    const ws = await connect(t)

    let settled = false
    const flushPromise = t.flush().then(() => {
      settled = true
    })
    await Promise.resolve()

    const msgs = ws.receivedMessages()
    expect(msgs.some((m) => m.type === 'flush' && m.meetingId === 'meeting-123')).toBe(true)

    // Final segment resolves the flush
    ws.simulateMessage({
      type: 'transcript_final',
      text: 'done',
      speakerLabel: 'Speaker 1',
      startTimestamp: '2026-01-01T10:00:00.000Z',
      endTimestamp: '2026-01-01T10:00:01.000Z',
      confidence: 0.9,
      segmentId: 'seg-final',
    })

    await flushPromise
    expect(settled).toBe(true)
    expect(cfg.errors).toHaveLength(0)

    t.disconnect()
  })

  it('flush() times out after 10 seconds and reports a flush_timeout error', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)
    await connect(t)

    const flushPromise = t.flush()
    await Promise.resolve()

    await vi.advanceTimersByTimeAsync(10_001)

    await flushPromise // must resolve (not hang) even on timeout
    expect(cfg.errors).toHaveLength(1)
    expect(cfg.errors[0].type).toBe('flush_timeout')

    t.disconnect()
  })

  it('concurrent connect() calls share a single socket', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)

    const p1 = t.connect()
    const p2 = t.connect()
    await Promise.resolve()

    expect(MockWebSocket.instances).toHaveLength(1)
    lastSocket().simulateOpen()
    await Promise.all([p1, p2])

    t.disconnect()
  })

  it('initial connect() rejects when the socket closes before opening, and retries in background', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)

    const p = t.connect()
    await Promise.resolve()
    lastSocket().simulateClose()

    await expect(p).rejects.toThrow()

    // Background reconnection continues after 3 seconds
    await vi.advanceTimersByTimeAsync(3_000)
    expect(MockWebSocket.instances).toHaveLength(2)
    lastSocket().simulateOpen()

    // Once reconnected, audio can be sent
    await t.sendAudio(audioBlob())
    expect(lastSocket().receivedMessages()[0].type).toBe('audio_chunk')

    t.disconnect()
  })

  it('disconnect() cancels reconnection and rejects buffered sends', async () => {
    const cfg = makeConfig()
    const t = new StreamingTranscriber(cfg)
    const ws = await connect(t)

    ws.simulateClose()
    const sendPromise = t.sendAudio(audioBlob())

    t.disconnect()

    await expect(sendPromise).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(MockWebSocket.instances).toHaveLength(1) // no reconnection
  })
})

describe('defaultWsUrl()', () => {
  it('derives a ws URL from NEXT_PUBLIC_APP_URL', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com/'
    expect(defaultWsUrl()).toBe('wss://app.example.com/api/ws')
    delete process.env.NEXT_PUBLIC_APP_URL
  })

  it('falls back to localhost when no origin is available', () => {
    const savedWindow = globalThis.window
    const savedEnv = process.env.NEXT_PUBLIC_APP_URL
    delete process.env.NEXT_PUBLIC_APP_URL
    // Simulate absence of a usable window.location
    // @ts-expect-error test-only deletion
    delete globalThis.window
    expect(defaultWsUrl()).toBe('ws://localhost:3000/api/ws')
    process.env.NEXT_PUBLIC_APP_URL = savedEnv
    globalThis.window = savedWindow
  })
})
