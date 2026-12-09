/**
 * StreamingTranscriber — browser-side WebSocket client for real-time transcription.
 *
 * Responsibilities:
 * - Open and maintain a WebSocket connection to the backend /api/ws path
 * - Transmit audio chunks to the backend within 2 seconds of receipt
 * - Automatically reconnect after 3 seconds on disconnect; buffer chunks meanwhile
 * - Parse transcript_interim and transcript_final messages and invoke onSegment
 * - Call onError if the connection remains down for more than 10 seconds
 * - Implement flush(): send a flush signal and await the final segment (10 s timeout)
 */

import type { TranscriptSegment } from '@/types/index'

// ─── Error type ──────────────────────────────────────────────────────────────

export interface TranscriberError {
  type: 'connection_failed' | 'send_timeout' | 'flush_timeout'
  message: string
  disconnectedMs?: number
}

// ─── Config ───────────────────────────────────────────────────────────────────

export interface StreamingTranscriberConfig {
  wsUrl: string
  meetingId: string
  onSegment: (segment: TranscriptSegment) => void
  onError: (error: TranscriberError) => void
}

// ─── Internal state ───────────────────────────────────────────────────────────

type ConnectionState = 'disconnected' | 'connecting' | 'connected'

/** Maximum time (ms) to deliver a sent audio chunk over the socket. */
const SEND_TIMEOUT_MS = 2_000

/** Delay (ms) before each automatic reconnection attempt. */
const RECONNECT_DELAY_MS = 3_000

/** Maximum disconnection duration (ms) before calling onError. */
const MAX_DISCONNECT_MS = 10_000

/** Timeout (ms) that flush() waits for the final segment. */
const FLUSH_TIMEOUT_MS = 10_000

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Derive the backend WebSocket URL for the `/api/ws` path.
 *
 * Priority: NEXT_PUBLIC_APP_URL env var, then the current browser origin,
 * falling back to localhost in non-browser contexts.
 */
export function defaultWsUrl(): string {
  const envUrl = typeof process !== 'undefined' ? process.env.NEXT_PUBLIC_APP_URL : undefined
  let origin: string
  if (envUrl) {
    origin = envUrl.replace(/\/$/, '')
  } else if (typeof window !== 'undefined' && window.location) {
    origin = window.location.origin
  } else {
    origin = 'http://localhost:3000'
  }
  return `${origin.replace(/^http/, 'ws')}/api/ws`
}

// ─── Class ────────────────────────────────────────────────────────────────────

export class StreamingTranscriber {
  private readonly config: StreamingTranscriberConfig

  private ws: WebSocket | null = null
  private state: ConnectionState = 'disconnected'

  /** Pending promise for an in-flight connect() attempt. */
  private connectPromise: Promise<void> | null = null
  /** Reject function for the in-flight connect() attempt, if any. */
  private connectReject: ((e: Error) => void) | null = null

  /** Outbound chunks queued while the socket is not connected. */
  private buffer: Array<{ chunk: Blob; resolve: () => void; reject: (e: Error) => void }> = []

  /** Timestamp of the last disconnection event (ms since epoch). */
  private disconnectedAt: number | null = null

  /** Timer handle for the scheduled reconnection. */
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null

  /** Timer that fires onError when disconnection exceeds MAX_DISCONNECT_MS. */
  private disconnectErrorTimer: ReturnType<typeof setTimeout> | null = null

  /**
   * Pending flush resolution — set by flush(), resolved when a transcript_final
   * message arrives or the timeout fires.
   */
  private flushResolve: (() => void) | null = null
  private flushTimer: ReturnType<typeof setTimeout> | null = null

  constructor(config: StreamingTranscriberConfig) {
    this.config = config
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  /**
   * Open the WebSocket connection.  Resolves once the connection is open.
   * Calling connect() while a connection attempt is already in flight returns
   * the same pending promise rather than opening a second socket.
   */
  connect(): Promise<void> {
    if (this.state === 'connected') return Promise.resolve()
    if (this.connectPromise) return this.connectPromise

    this.state = 'connecting'
    this.connectPromise = new Promise<void>((resolve, reject) => {
      this.connectReject = reject
      this._openSocket(resolve)
    })
    return this.connectPromise
  }

  /**
   * Close the WebSocket and cancel any pending reconnection.
   */
  disconnect(): void {
    this._cancelReconnect()
    this._cancelDisconnectErrorTimer()
    this.state = 'disconnected'
    this.disconnectedAt = null
    if (this.ws) {
      // Prevent the onclose handler from triggering a reconnection.
      this.ws.onclose = null
      this.ws.close()
      this.ws = null
    }
    // Settle any pending flush immediately
    if (this.flushResolve) {
      const resolve = this.flushResolve
      this._clearFlush()
      resolve()
    }
    // Reject any buffered sends
    for (const item of this.buffer) {
      item.reject(new Error('StreamingTranscriber was disconnected'))
    }
    this.buffer = []
  }

  /**
   * Serialize `chunk` as an audio_chunk message and transmit it within 2 seconds.
   * If the socket is not currently open the chunk is buffered and sent once
   * the connection is restored.
   */
  async sendAudio(chunk: Blob): Promise<void> {
    if (this.state === 'connected' && this.ws?.readyState === WebSocket.OPEN) {
      return this._sendChunk(chunk)
    }

    // Buffer the chunk and wait for reconnection.
    return new Promise<void>((resolve, reject) => {
      this.buffer.push({ chunk, resolve, reject })
    })
  }

  /**
   * Send a flush signal to the server and wait up to 10 seconds for the final
   * transcript segment.  Resolves early when transcript_final arrives.
   */
  flush(): Promise<void> {
    return new Promise<void>((resolve) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        resolve()
        return
      }

      // Store the resolver so the message handler can trigger it.
      this.flushResolve = resolve

      // Safety timeout
      this.flushTimer = setTimeout(() => {
        this._clearFlush()
        this.config.onError({
          type: 'flush_timeout',
          message: `flush() did not receive a final segment within ${FLUSH_TIMEOUT_MS} ms`,
        })
        resolve()
      }, FLUSH_TIMEOUT_MS)

      try {
        this.ws.send(JSON.stringify({ type: 'flush', meetingId: this.config.meetingId }))
      } catch {
        this._clearFlush()
        resolve()
      }
    })
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  private _openSocket(onOpen?: () => void): void {
    const ws = new WebSocket(this.config.wsUrl)
    this.ws = ws

    ws.onopen = () => {
      this.state = 'connected'
      this.connectPromise = null
      this.connectReject = null
      this.disconnectedAt = null
      this._cancelDisconnectErrorTimer()
      onOpen?.()
      this._flushBuffer()
    }

    ws.onmessage = (event: MessageEvent) => {
      this._handleMessage(event)
    }

    ws.onerror = () => {
      // onerror is always followed by onclose; handle the state transition there.
    }

    ws.onclose = () => {
      const wasConnecting = this.state === 'connecting'
      this.ws = null
      this.state = 'disconnected'
      if (wasConnecting && this.connectReject) {
        // The initial connect() attempt failed; settle its promise. The
        // reconnection loop below will keep retrying in the background.
        this.connectReject(new Error('WebSocket connection closed before opening'))
        this.connectReject = null
        this.connectPromise = null
      }
      this.disconnectedAt = Date.now()
      this._scheduleReconnect()
      this._scheduleDisconnectErrorTimer()
    }
  }

  private _handleMessage(event: MessageEvent): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(event.data as string) as Record<string, unknown>
    } catch {
      return // Ignore non-JSON frames
    }

    const type = msg.type as string | undefined

    if (type === 'transcript_interim') {
      const segment = this._parseSegment(msg, false)
      if (segment) this.config.onSegment(segment)
    } else if (type === 'transcript_final') {
      const segment = this._parseSegment(msg, true)
      if (segment) {
        this.config.onSegment(segment)
        // Resolve any pending flush
        if (this.flushResolve) {
          const resolve = this.flushResolve
          this._clearFlush()
          resolve()
        }
      }
    }
  }

  private _parseSegment(msg: Record<string, unknown>, isFinal: boolean): TranscriptSegment | null {
    try {
      return {
        segmentId: isFinal ? (msg.segmentId as string) : undefined,
        meetingId: this.config.meetingId,
        speakerLabel: msg.speakerLabel as string,
        startTimestamp: new Date(msg.startTimestamp as string),
        endTimestamp: new Date(msg.endTimestamp as string),
        text: msg.text as string,
        confidence: msg.confidence as number,
        isFinal,
      }
    } catch {
      return null
    }
  }

  /**
   * Serialize a Blob as an audio_chunk message and send it via the open socket.
   * Rejects if the send cannot complete within SEND_TIMEOUT_MS.
   */
  private _sendChunk(chunk: Blob): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`sendAudio timed out after ${SEND_TIMEOUT_MS} ms`))
        this.config.onError({
          type: 'send_timeout',
          message: `Audio chunk could not be sent within ${SEND_TIMEOUT_MS} ms`,
        })
      }, SEND_TIMEOUT_MS)

      chunk.arrayBuffer().then((buffer) => {
        clearTimeout(timer)
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
          reject(new Error('WebSocket closed before send could complete'))
          return
        }
        const payload = JSON.stringify({
          type: 'audio_chunk',
          data: Array.from(new Uint8Array(buffer)),
          meetingId: this.config.meetingId,
          timestamp: Date.now(),
        })
        this.ws.send(payload)
        resolve()
      }).catch((err: unknown) => {
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      })
    })
  }

  /** Send all buffered chunks in FIFO order now that the socket is open. */
  private _flushBuffer(): void {
    const pending = this.buffer.splice(0)
    for (const item of pending) {
      this._sendChunk(item.chunk).then(item.resolve).catch(item.reject)
    }
  }

  private _scheduleReconnect(): void {
    this._cancelReconnect()
    this.reconnectTimer = setTimeout(() => {
      if (this.state === 'disconnected') {
        this.state = 'connecting'
        this._openSocket()
      }
    }, RECONNECT_DELAY_MS)
  }

  private _cancelReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private _scheduleDisconnectErrorTimer(): void {
    this._cancelDisconnectErrorTimer()
    this.disconnectErrorTimer = setTimeout(() => {
      if (this.state !== 'connected') {
        const disconnectedMs = this.disconnectedAt ? Date.now() - this.disconnectedAt : MAX_DISCONNECT_MS
        this.config.onError({
          type: 'connection_failed',
          message: `WebSocket has been disconnected for more than ${MAX_DISCONNECT_MS} ms`,
          disconnectedMs,
        })
      }
    }, MAX_DISCONNECT_MS)
  }

  private _cancelDisconnectErrorTimer(): void {
    if (this.disconnectErrorTimer !== null) {
      clearTimeout(this.disconnectErrorTimer)
      this.disconnectErrorTimer = null
    }
  }

  private _clearFlush(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    this.flushResolve = null
  }
}
