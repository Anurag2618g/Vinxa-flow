/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * TranscriptionWebSocketServer (Requirements 7.5, 7.6, 2.2, 4.1)
 *
 * Sits between the browser client and the external STT service:
 *
 *   Client WS  ──audio_chunk──▶  this server  ──binary──▶  STT WS
 *   Client WS  ◀─interim/final── this server  ◀──JSON ───  STT WS
 *
 * - Forwards audio chunks (max 64 KB) to a per-connection outbound
 *   WebSocket to the STT service.
 * - On oversized chunks or STT unavailability, sends an `error` message
 *   to the client WITHOUT closing the client connection (Req 7.6).
 * - Relays interim (`transcript_interim`) and final (`transcript_final`)
 *   segments back to the client using the protocol from design.md.
 * - Enqueues finalized segments to the TranscriptQueue via the
 *   two-job fan-out in `enqueueSegment` (Req 3.1).
 * - Enforces a per-connection 5-minute inactivity timeout.
 * - Exposes `flushMeeting(meetingId)` so the stop route can ask the
 *   STT connection to flush and wait up to 10 s for final segments
 *   (Req 4.1).
 *
 * All external collaborators (STT WebSocket factory, queue enqueue
 * function, timers) are injectable so the server can be unit-tested
 * with mock WebSockets.
 */

import { randomUUID } from 'node:crypto'
import { enqueueSegment as defaultEnqueueSegment } from './queue/transcript-queue'
import type { TranscriptSegment } from '../types/index'

// ---------------------------------------------------------------------------
// WebSocket contract (subset of the `ws` library's WebSocket)
// ---------------------------------------------------------------------------

/** Minimal client-side WebSocket shape the server needs. */
export interface WebSocketLike {
  readyState: number
  send(data: unknown): void
  close(code?: number, reason?: string): void
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: ((err?: unknown) => void) | null
}

/** Open readyState in the `ws` library. */
export const WS_OPEN = 1

/** Factory that creates the outbound STT WebSocket for a meeting. */
export type STTWebSocketFactory = (url: string, apiKey: string) => WebSocketLike

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export const MAX_CHUNK_BYTES = 64 * 1024 // 64 KB (Requirement 7.5)
export const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000 // 5 minutes
export const FLUSH_TIMEOUT_MS = 10_000 // Requirement 4.1
/** Quiet period on the STT connection after a flush with no new segments. */
export const FLUSH_QUIET_PERIOD_MS = 1_000

export interface TranscriptionServerOptions {
  /** STT service WebSocket endpoint (default: env STT_WEBSOCKET_URL). */
  sttUrl?: string
  /** STT service API key (default: env STT_API_KEY). */
  sttApiKey?: string
  /** Injectable STT WebSocket factory (tests pass a mock here). */
  createSTTConnection?: STTWebSocketFactory
  /** Injectable queue fan-out (tests pass a mock here). */
  enqueue?: (segment: TranscriptSegment, meetingId: string) => Promise<void>
  /** Inactivity timeout override (tests). */
  inactivityTimeoutMs?: number
  /** Flush timeout override (tests). */
  flushTimeoutMs?: number
  /** Now() / timer hooks (tests). */
  now?: () => number
}

// ---------------------------------------------------------------------------
// Parsed STT response
// ---------------------------------------------------------------------------

/**
 * Normalized form of a transcript segment returned by the STT service.
 * Tolerant of the field-naming differences between common STT APIs.
 */
export interface ParsedSTTResponse {
  isFinal: boolean
  text: string
  speakerLabel: string
  startTimestamp: Date
  endTimestamp: Date
  confidence: number
  segmentId?: string
}

/**
 * Parse a raw STT service message into a normalized segment.
 * Returns `null` for non-transcript frames (acks, keepalives, errors).
 */
export function parseSTTResponse(raw: unknown): ParsedSTTResponse | null {
  let msg: any
  if (typeof raw === 'string') {
    try {
      msg = JSON.parse(raw)
    } catch {
      return null
    }
  } else if (raw instanceof Buffer || raw instanceof ArrayBuffer) {
    try {
      msg = JSON.parse(Buffer.from(raw as any).toString('utf8'))
    } catch {
      return null
    }
  } else if (raw && typeof raw === 'object') {
    msg = raw
  } else {
    return null
  }

  // Some providers nest the payload under `result`.
  const source = msg?.result ?? msg
  if (!source || typeof source !== 'object') return null

  const text = source.text ?? source.transcript
  if (typeof text !== 'string' || text.length === 0) return null

  const isFinal =
    typeof source.isFinal === 'boolean'
      ? source.isFinal
      : typeof source.is_final === 'boolean'
        ? source.is_final
        : source.type === 'final' || source.type === 'transcript_final'

  const speakerLabel =
    source.speakerLabel ?? source.speaker_label ?? source.speaker ?? 'Speaker 1'

  const startRaw = source.startTimestamp ?? source.start_timestamp ?? Date.now()
  const endRaw = source.endTimestamp ?? source.end_timestamp
  const startTimestamp = new Date(startRaw)
  const endTimestamp = new Date(
    endRaw !== undefined ? endRaw : new Date(startRaw).getTime() + 1000
  )

  return {
    isFinal,
    text,
    speakerLabel: String(speakerLabel),
    startTimestamp,
    endTimestamp,
    confidence: typeof source.confidence === 'number' ? source.confidence : 1,
    segmentId: typeof source.segmentId === 'string' ? source.segmentId : undefined,
  }
}

// ---------------------------------------------------------------------------
// Per-connection state
// ---------------------------------------------------------------------------

interface ClientConnection {
  ws: WebSocketLike
  meetingId: string | null
  stt: WebSocketLike | null
  lastActivity: number
  inactivityTimer: ReturnType<typeof setTimeout> | null
  /** STT messages received since the current flush began. */
  flushWaiters: Array<() => void> | null
  lastSTTMessageAt: number
  pendingInterim: boolean
  closed: boolean
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export class TranscriptionWebSocketServer {
  private readonly sttUrl: string
  private readonly sttApiKey: string
  private readonly createSTTConnection: STTWebSocketFactory
  private readonly enqueue: (segment: TranscriptSegment, meetingId: string) => Promise<void>
  private readonly inactivityTimeoutMs: number
  private readonly flushTimeoutMs: number
  private readonly now: () => number

  /** meetingId → active connection (for flushMeeting lookups). */
  private readonly connections = new Map<string, ClientConnection>()

  constructor(options: TranscriptionServerOptions = {}) {
    this.sttUrl = options.sttUrl ?? process.env.STT_WEBSOCKET_URL ?? ''
    this.sttApiKey = options.sttApiKey ?? process.env.STT_API_KEY ?? ''
    this.createSTTConnection = options.createSTTConnection ?? defaultSTTFactory
    this.enqueue = options.enqueue ?? defaultEnqueueSegment
    this.inactivityTimeoutMs = options.inactivityTimeoutMs ?? INACTIVITY_TIMEOUT_MS
    this.flushTimeoutMs = options.flushTimeoutMs ?? FLUSH_TIMEOUT_MS
    this.now = options.now ?? Date.now
  }

  /**
   * Entry point for a new client WebSocket. Wire this to the
   * `WebSocketServer`'s `connection` event (task 16.2).
   */
  handleConnection(ws: WebSocketLike): void {
    const conn: ClientConnection = {
      ws,
      meetingId: null,
      stt: null,
      lastActivity: this.now(),
      inactivityTimer: null,
      flushWaiters: null,
      lastSTTMessageAt: 0,
      pendingInterim: false,
      closed: false,
    }

    this.scheduleInactivityCheck(conn)

    ws.onmessage = (event) => {
      this.touch(conn)
      this.handleClientMessage(conn, event.data).catch((err) => {
        this.sendError(conn, 'Failed to process message', 'internal_error', String(err))
      })
    }

    ws.onclose = () => this.cleanup(conn)
    ws.onerror = () => {
      // Client transport error: keep handling until `close` arrives.
    }
  }

  // -------------------------------------------------------------------------
  // Client → server message handling
  // -------------------------------------------------------------------------

  private async handleClientMessage(conn: ClientConnection, data: unknown): Promise<void> {
    if (conn.closed) return

    // Binary frames are raw audio once the connection is bound to a meeting.
    const isBinary =
      data instanceof Buffer ||
      data instanceof ArrayBuffer ||
      (typeof Blob !== 'undefined' && data instanceof Blob)

    if (isBinary) {
      if (!conn.meetingId) {
        this.sendError(
          conn,
          'Binary audio received before the session was bound to a meeting',
          'session_not_bound'
        )
        return
      }
      const bytes = data instanceof Buffer
        ? data
        : data instanceof ArrayBuffer
          ? Buffer.from(data)
          : Buffer.from(await (data as Blob).arrayBuffer())
      await this.handleAudioChunk(conn, bytes)
      return
    }

    if (typeof data !== 'string') return

    let msg: any
    try {
      msg = JSON.parse(data)
    } catch {
      this.sendError(conn, 'Malformed JSON message', 'malformed_message')
      return
    }

    if (msg?.type === 'audio_chunk') {
      // Bind the connection to the meeting on first use.
      if (typeof msg.meetingId !== 'string' || msg.meetingId.length === 0) {
        this.sendError(conn, 'audio_chunk is missing meetingId', 'missing_meeting_id')
        return
      }
      if (conn.meetingId === null) {
        this.bindMeeting(conn, msg.meetingId)
      } else if (conn.meetingId !== msg.meetingId) {
        this.sendError(
          conn,
          'This connection is already bound to a different meeting',
          'meeting_mismatch'
        )
        return
      }

      const bytes = decodeChunkPayload(msg.data)
      if (!bytes) {
        this.sendError(conn, 'audio_chunk is missing audio data', 'missing_audio_data')
        return
      }
      await this.handleAudioChunk(conn, bytes)
      return
    }

    if (msg?.type === 'end_session' || msg?.type === 'stop') {
      // Client signalled the end of the session: flush and close.
      if (conn.meetingId) {
        await this.flushMeeting(conn.meetingId)
      }
      conn.ws.close(1000, 'session ended')
      this.cleanup(conn)
      return
    }

    // Unknown message types are ignored (forward compatibility).
  }

  /** Bind a connection to a meeting and register it for flush lookups. */
  private bindMeeting(conn: ClientConnection, meetingId: string): void {
    conn.meetingId = meetingId
    this.connections.set(meetingId, conn)
  }

  // -------------------------------------------------------------------------
  // Audio forwarding (Requirement 7.5)
  // -------------------------------------------------------------------------

  async handleAudioChunk(conn: ClientConnection, bytes: Buffer): Promise<void> {
    if (conn.closed) return

    if (bytes.byteLength > MAX_CHUNK_BYTES) {
      // Requirement 7.6: report the failed chunk, keep the socket open.
      this.sendError(
        conn,
        `Audio chunk of ${bytes.byteLength} bytes exceeds the ${MAX_CHUNK_BYTES}-byte limit`,
        'chunk_too_large'
      )
      return
    }

    const stt = this.ensureSTTConnection(conn)

    if (!stt || stt.readyState !== WS_OPEN) {
      // Requirement 7.6: STT unavailable → error, no disconnect.
      this.sendError(
        conn,
        'Transcription service is unavailable; audio chunk dropped',
        'stt_unavailable'
      )
      return
    }

    try {
      stt.send(bytes)
    } catch (err) {
      this.sendError(
        conn,
        'Failed to forward audio chunk to the transcription service',
        'stt_send_failed',
        String(err)
      )
    }
  }

  // -------------------------------------------------------------------------
  // STT connection lifecycle
  // -------------------------------------------------------------------------

  /** Lazily create the outbound STT WebSocket for this connection. */
  private ensureSTTConnection(conn: ClientConnection): WebSocketLike | null {
    if (conn.stt) return conn.stt

    if (!this.sttUrl) {
      console.error('[ws] STT_WEBSOCKET_URL is not configured')
      return null
    }

    let stt: WebSocketLike
    try {
      stt = this.createSTTConnection(this.sttUrl, this.sttApiKey)
    } catch (err) {
      console.error('[ws] Failed to create STT connection:', err)
      return null
    }

    stt.onopen = () => {
      // Connection opened; nothing else to do — audio is sent per chunk.
    }

    stt.onmessage = (event) => {
      this.touch(conn)
      conn.lastSTTMessageAt = this.now()
      const parsed = parseSTTResponse(event.data)
      if (!parsed) return
      this.handleSTTResponse(conn, parsed)
      this.notifyFlushWaiters(conn, parsed.isFinal)
    }

    stt.onclose = () => {
      if (conn.stt === stt) conn.stt = null
      // A pending flush can never receive more segments now.
      this.resolveFlushWaiters(conn)
      if (!conn.closed) {
        this.sendError(
          conn,
          'Transcription service connection lost',
          'stt_disconnected'
        )
      }
    }

    stt.onerror = (err) => {
      console.error('[ws] STT connection error:', err)
    }

    conn.stt = stt
    return stt
  }

  // -------------------------------------------------------------------------
  // STT response handling (Requirement 2.x relay)
  // -------------------------------------------------------------------------

  handleSTTResponse(conn: ClientConnection, segment: ParsedSTTResponse): void {
    if (conn.closed || !conn.meetingId) return

    if (segment.isFinal) {
      const segmentId = segment.segmentId ?? randomUUID()

      // Relay to the client with the design.md protocol format.
      this.safeSend(conn.ws, {
        type: 'transcript_final',
        text: segment.text,
        speakerLabel: segment.speakerLabel,
        startTimestamp: segment.startTimestamp.toISOString(),
        endTimestamp: segment.endTimestamp.toISOString(),
        confidence: segment.confidence,
        segmentId,
      })

      conn.pendingInterim = false

      // Fan out to both persistence branches (Requirement 3.1).
      const queueSegment: TranscriptSegment = {
        segmentId,
        meetingId: conn.meetingId,
        speakerLabel: segment.speakerLabel,
        startTimestamp: segment.startTimestamp,
        endTimestamp: segment.endTimestamp,
        text: segment.text,
        confidence: segment.confidence,
        isFinal: true,
      }

      this.enqueue(queueSegment, conn.meetingId).catch((err) => {
        console.error(
          `[ws] Failed to enqueue final segment for meeting ${conn.meetingId}:`,
          err
        )
        this.sendError(
          conn,
          'Failed to persist transcript segment',
          'enqueue_failed',
          String(err)
        )
      })
    } else {
      conn.pendingInterim = true

      this.safeSend(conn.ws, {
        type: 'transcript_interim',
        text: segment.text,
        speakerLabel: segment.speakerLabel,
        startTimestamp: segment.startTimestamp.toISOString(),
        endTimestamp: segment.endTimestamp.toISOString(),
        confidence: segment.confidence,
      })
    }
  }

  // -------------------------------------------------------------------------
  // Flush (Requirement 4.1)
  // -------------------------------------------------------------------------

  /**
   * Ask the STT connection for `meetingId` to flush any pending audio and
   * wait up to 10 s for the final segments to arrive. Resolves as soon as
   * a final segment lands after the flush request, or after a 1 s quiet
   * period, or at the 10 s cap — whichever comes first.
   */
  async flushMeeting(meetingId: string): Promise<void> {
    const conn = this.connections.get(meetingId)
    if (!conn) return

    const stt = conn.stt
    if (stt && stt.readyState === WS_OPEN) {
      try {
        stt.send(JSON.stringify({ type: 'flush' }))
      } catch {
        // Ignore: the wait below will time out or resolve on close.
      }
    }

    // Already flushed / no final expected: resolve on quiet period.
    if (!stt || stt.readyState !== WS_OPEN || !conn.pendingInterim) {
      // Still give the STT service a moment in case a final is in flight.
      await this.waitForFlush(conn, this.flushTimeoutMs)
      return
    }

    await this.waitForFlush(conn, this.flushTimeoutMs)
  }

  /** Park the current flush's waiter set and race it against the timeout. */
  private async waitForFlush(conn: ClientConnection, timeoutMs: number): Promise<void> {
    const waiters = conn.flushWaiters ?? []
    conn.flushWaiters = waiters

    await new Promise<void>((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearTimeout(quietTimer)
        resolve()
      }

      const timer = setTimeout(finish, timeoutMs)
      // Quiet period: no STT traffic for 1 s after the flush request.
      const quietTimer = setInterval(() => {
        if (this.now() - conn.lastSTTMessageAt >= FLUSH_QUIET_PERIOD_MS && !conn.pendingInterim) {
          finish()
        }
      }, 100)

      waiters.push(finish)
    })
  }

  /** Wake flush waiters when an STT message arrives. */
  private notifyFlushWaiters(conn: ClientConnection, isFinal: boolean): void {
    if (!conn.flushWaiters || conn.flushWaiters.length === 0) return
    if (isFinal) {
      this.resolveFlushWaiters(conn)
    }
  }

  private resolveFlushWaiters(conn: ClientConnection): void {
    const waiters = conn.flushWaiters
    conn.flushWaiters = null
    if (waiters) {
      for (const w of waiters) w()
    }
  }

  // -------------------------------------------------------------------------
  // Inactivity timeout (5 minutes)
  // -------------------------------------------------------------------------

  private scheduleInactivityCheck(conn: ClientConnection): void {
    if (conn.inactivityTimer) clearTimeout(conn.inactivityTimer)

    conn.inactivityTimer = setTimeout(() => {
      if (this.now() - conn.lastActivity >= this.inactivityTimeoutMs) {
        if (!conn.closed) {
          conn.ws.close(1000, 'inactivity timeout')
        }
        this.cleanup(conn)
      } else {
        // Activity happened since the timer was armed: re-check later.
        this.scheduleInactivityCheck(conn)
      }
    }, this.inactivityTimeoutMs)
  }

  private touch(conn: ClientConnection): void {
    conn.lastActivity = this.now()
  }

  // -------------------------------------------------------------------------
  // Cleanup
  // -------------------------------------------------------------------------

  private cleanup(conn: ClientConnection): void {
    conn.closed = true
    if (conn.inactivityTimer) {
      clearTimeout(conn.inactivityTimer)
      conn.inactivityTimer = null
    }
    if (conn.stt) {
      try {
        if (conn.stt.readyState === WS_OPEN) conn.stt.close(1000, 'client disconnected')
      } catch {
        // Ignore STT close failures.
      }
      conn.stt = null
    }
    this.resolveFlushWaiters(conn)
    if (conn.meetingId && this.connections.get(conn.meetingId) === conn) {
      this.connections.delete(conn.meetingId)
    }
  }

  // -------------------------------------------------------------------------
  // Outbound helpers
  // -------------------------------------------------------------------------

  private sendError(
    conn: ClientConnection,
    message: string,
    code?: string,
    details?: string
  ): void {
    this.safeSend(conn.ws, {
      type: 'error',
      message,
      code,
      ...(details !== undefined ? { details } : {}),
    })
  }

  private safeSend(ws: WebSocketLike, payload: unknown): void {
    try {
      if (ws.readyState === WS_OPEN) {
        ws.send(JSON.stringify(payload))
      }
    } catch (err) {
      console.error('[ws] Failed to send message to client:', err)
    }
  }
}

// ---------------------------------------------------------------------------
// Module-level singleton — shared between server.ts and Route Handlers
// ---------------------------------------------------------------------------

/**
 * Single shared instance used by the custom server and the stop Route Handler.
 * The stop handler calls `wsServerInstance.flushMeeting(meetingId)` to wait
 * for final STT segments before note generation (Requirement 4.1).
 */
export const wsServerInstance = new TranscriptionWebSocketServer()

// ---------------------------------------------------------------------------
// Default STT WebSocket factory (uses the `ws` library)
// ---------------------------------------------------------------------------

function defaultSTTFactory(url: string, apiKey: string): WebSocketLike {
  // Lazy import keeps `ws` out of unit-test module graphs when mocked.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { WebSocket } = require('ws') as typeof import('ws')
  const stt = new WebSocket(url, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  })
  return stt as unknown as WebSocketLike
}

// ---------------------------------------------------------------------------
// Chunk payload decoding
// ---------------------------------------------------------------------------

/**
 * Decode the `data` field of an `audio_chunk` message. Accepts a base64
 * string (JSON-transportable) or an already-binary payload.
 */
function decodeChunkPayload(data: unknown): Buffer | null {
  if (typeof data === 'string') {
    try {
      return Buffer.from(data, 'base64')
    } catch {
      return null
    }
  }
  if (data instanceof Buffer) return data
  if (data instanceof ArrayBuffer) return Buffer.from(data)
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    // Synchronous context cannot await a Blob; reject here (binary frames
    // are handled separately before reaching this function).
    return null
  }
  return null
}
