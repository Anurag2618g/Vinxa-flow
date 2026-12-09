/**
 * Recorder module — browser-side dual-stream audio capture.
 *
 * Acquires microphone and tab audio streams concurrently, monitors them for
 * unexpected drops, and surfaces errors through the `onError` callback.
 * Volume control (mute/unmute) is handled via GainNodes so tracks are never
 * stopped mid-recording.
 *
 * Requirements: 1.1, 1.4, 1.5, 1.6
 */

import type { RecorderError } from '../types'

export type { RecorderError }

export interface RecorderConfig {
  microphoneEnabled: boolean
  tabAudioEnabled: boolean
  onError: (error: RecorderError) => void
  /**
   * Optional callback fired when a dropped stream is successfully
   * reconnected. The AudioMixer should re-attach the new stream.
   */
  onStreamReconnected?: (
    streamType: 'microphone' | 'tab_audio',
    stream: MediaStream,
  ) => void
}

/** How long (ms) to wait between reconnection attempts. */
const RECONNECT_INTERVAL_MS = 2_000

/** Maximum number of reconnection attempts per stream drop. */
const MAX_RECONNECT_ATTEMPTS = 3

export class Recorder {
  private config: RecorderConfig

  // Raw MediaStream handles
  private micStream: MediaStream | null = null
  private tabStream: MediaStream | null = null

  // Web Audio API
  private audioContext: AudioContext | null = null
  private micGain: GainNode | null = null
  private tabGain: GainNode | null = null

  // Track-ended listeners — stored so they can be removed on stop()
  private micEndedHandler: (() => void) | null = null
  private tabEndedHandler: (() => void) | null = null

  // Whether start() has been called and not yet stopped
  private recording = false

  // Single shared Web Audio destination for the whole graph
  private destination: MediaStreamAudioDestinationNode | null = null

  constructor(config: RecorderConfig) {
    this.config = config
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Request microphone and tab audio concurrently.
   *
   * - If both succeed: wire GainNodes and begin monitoring.
   * - If one or both permissions are denied: call onError with all denied
   *   permissions and do NOT start streaming.
   */
  async start(): Promise<void> {
    // Acquire both streams concurrently and collect any errors.
    const [micResult, tabResult] = await Promise.allSettled([
      navigator.mediaDevices.getUserMedia({ audio: true, video: false }),
      navigator.mediaDevices.getDisplayMedia({ audio: true }),
    ])

    // Identify which permissions were denied.
    const deniedPermissions: Array<'microphone' | 'tab_audio'> = []
    if (micResult.status === 'rejected') deniedPermissions.push('microphone')
    if (tabResult.status === 'rejected') deniedPermissions.push('tab_audio')

    if (deniedPermissions.length > 0) {
      // Clean up any stream that did succeed before surfacing the error.
      if (micResult.status === 'fulfilled') {
        stopAllTracks(micResult.value)
      }
      if (tabResult.status === 'fulfilled') {
        stopAllTracks(tabResult.value)
      }

      this.config.onError({
        type: 'permission_denied',
        details: { deniedPermissions },
      })
      return
    }

    // Both succeeded — safe to cast.
    this.micStream = (micResult as PromiseFulfilledResult<MediaStream>).value
    this.tabStream = (tabResult as PromiseFulfilledResult<MediaStream>).value

    // Set up Web Audio API context and GainNodes for mute/unmute.
    this.audioContext = new AudioContext()
    this.micGain = this.audioContext.createGain()
    this.tabGain = this.audioContext.createGain()

    this.destination = this.audioContext.createMediaStreamDestination()

    connectStreamToGain(this.audioContext, this.micStream, this.micGain, this.destination)
    connectStreamToGain(this.audioContext, this.tabStream, this.tabGain, this.destination)

    // Apply initial mute states from config.
    this.micGain.gain.value = this.config.microphoneEnabled ? 1 : 0
    this.tabGain.gain.value = this.config.tabAudioEnabled ? 1 : 0

    this.recording = true

    // Monitor both streams for unexpected drops.
    this.attachDropDetection('microphone', this.micStream)
    this.attachDropDetection('tab_audio', this.tabStream)
  }

  /**
   * Stop all tracks and release resources.
   */
  async stop(): Promise<void> {
    this.recording = false

    // Remove drop-detection listeners before stopping tracks so we don't
    // trigger reconnection logic during intentional shutdown.
    this.removeDropDetection('microphone', this.micStream)
    this.removeDropDetection('tab_audio', this.tabStream)

    if (this.micStream) {
      stopAllTracks(this.micStream)
      this.micStream = null
    }
    if (this.tabStream) {
      stopAllTracks(this.tabStream)
      this.tabStream = null
    }

    if (this.audioContext) {
      await this.audioContext.close()
      this.audioContext = null
    }

    this.destination = null
    this.micGain = null
    this.tabGain = null
    this.micEndedHandler = null
    this.tabEndedHandler = null
  }

  /**
   * Mute or unmute the microphone stream via its GainNode.
   * Does not stop any tracks.
   */
  toggleMicrophone(enabled: boolean): void {
    this.config.microphoneEnabled = enabled
    if (this.micGain) {
      this.micGain.gain.value = enabled ? 1 : 0
    }
  }

  /**
   * Mute or unmute the tab audio stream via its GainNode.
   * Does not stop any tracks.
   */
  toggleTabAudio(enabled: boolean): void {
    this.config.tabAudioEnabled = enabled
    if (this.tabGain) {
      this.tabGain.gain.value = enabled ? 1 : 0
    }
  }

  // ---------------------------------------------------------------------------
  // Stream exposure (for AudioMixer consumption)
  // ---------------------------------------------------------------------------

  /** The acquired microphone MediaStream, or null when not recording. */
  getMicrophoneStream(): MediaStream | null {
    return this.micStream
  }

  /** The acquired tab audio MediaStream, or null when not recording. */
  getTabAudioStream(): MediaStream | null {
    return this.tabStream
  }

  /** Whether a recording session is currently active. */
  isRecording(): boolean {
    return this.recording
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * Attach a "track ended" listener to the first audio track in `stream`.
   * When the track's `readyState` transitions to `"ended"` while recording
   * is still active, attempt reconnection.
   */
  private attachDropDetection(
    streamType: 'microphone' | 'tab_audio',
    stream: MediaStream | null,
  ): void {
    if (!stream) return

    const track = stream.getAudioTracks()[0]
    if (!track) return

    const handler = () => {
      if (!this.recording) return
      void this.reconnectStream(streamType)
    }

    track.addEventListener('ended', handler)

    if (streamType === 'microphone') {
      this.micEndedHandler = handler
    } else {
      this.tabEndedHandler = handler
    }
  }

  /**
   * Remove the "track ended" listener that was registered by
   * `attachDropDetection`.
   */
  private removeDropDetection(
    streamType: 'microphone' | 'tab_audio',
    stream: MediaStream | null,
  ): void {
    if (!stream) return

    const track = stream.getAudioTracks()[0]
    const handler =
      streamType === 'microphone' ? this.micEndedHandler : this.tabEndedHandler

    if (track && handler) {
      track.removeEventListener('ended', handler)
    }
  }

  /**
   * Attempt to reconnect a dropped stream up to MAX_RECONNECT_ATTEMPTS times
   * at RECONNECT_INTERVAL_MS intervals.
   *
   * On success: replace the internal stream reference and re-attach
   * drop-detection.
   * On total failure: call onError with type `'stream_dropped'`.
   */
  private async reconnectStream(
    streamType: 'microphone' | 'tab_audio',
  ): Promise<void> {
    for (let attempt = 1; attempt <= MAX_RECONNECT_ATTEMPTS; attempt++) {
      // Wait between attempts (also before the first to let the browser
      // settle after the drop).
      await delay(RECONNECT_INTERVAL_MS)

      // If stop() was called during the wait, abort silently.
      if (!this.recording) return

      try {
        const newStream =
          streamType === 'microphone'
            ? await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
            : await navigator.mediaDevices.getDisplayMedia({ audio: true })

        if (!this.recording) {
          // stop() arrived during the async call — discard new stream.
          stopAllTracks(newStream)
          return
        }

        // Wire new stream into the existing audio graph (same shared
        // destination, same gain node — so the previous mute state and the
        // mixed output are preserved).
        if (this.audioContext && this.destination) {
          const gain = streamType === 'microphone' ? this.micGain : this.tabGain
          if (gain) {
            connectStreamToGain(this.audioContext, newStream, gain, this.destination)
          }
        }

        // Store new stream, drop the stale ended-listener, re-attach detection.
        if (streamType === 'microphone') {
          this.removeDropDetection('microphone', this.micStream)
          this.micStream = newStream
        } else {
          this.removeDropDetection('tab_audio', this.tabStream)
          this.tabStream = newStream
        }
        this.attachDropDetection(streamType, newStream)

        // Let the AudioMixer pick up the replacement stream.
        this.config.onStreamReconnected?.(streamType, newStream)

        return // Success — stop retrying.
      } catch {
        // This attempt failed; loop continues to next attempt.
      }
    }

    // All attempts exhausted.
    this.config.onError({
      type: 'stream_dropped',
      details: {
        streamType,
        reconnectAttempt: MAX_RECONNECT_ATTEMPTS,
      },
    })
  }
}

// ---------------------------------------------------------------------------
// Module-level utilities
// ---------------------------------------------------------------------------

/** Stop every track in a MediaStream. */
function stopAllTracks(stream: MediaStream): void {
  stream.getTracks().forEach((track) => track.stop())
}

/**
 * Wire a MediaStream into an AudioContext graph:
 *   MediaStreamSource → gainNode → destination
 */
function connectStreamToGain(
  ctx: AudioContext,
  stream: MediaStream,
  gainNode: GainNode,
  dest: MediaStreamAudioDestinationNode,
): void {
  const source = ctx.createMediaStreamSource(stream)
  source.connect(gainNode)
  gainNode.connect(dest)
}

/** Promisified setTimeout. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
