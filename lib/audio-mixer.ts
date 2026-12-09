/**
 * AudioMixer — browser-side module that merges microphone and tab audio
 * streams into a single WebM audio output using the Web Audio API.
 *
 * Graph per stream:
 *   MediaStreamSource → GainNode ─┐
 *                                  ▼
 *                           AudioDestination (MediaStreamDestinationNode)
 *                                  │
 *                             MediaRecorder
 *
 * Chunks are emitted at the configured interval (100–250 ms) via
 * MediaRecorder's `ondataavailable` event.
 */

export interface AudioMixerConfig {
  /** Target chunk duration in milliseconds. Must be between 100 and 250. */
  chunkDurationMs: number
  format: 'webm'
}

interface StreamNode {
  source: MediaStreamAudioSourceNode
  gain: GainNode
}

export class AudioMixer {
  private readonly config: AudioMixerConfig
  private context: AudioContext | null = null
  private destination: MediaStreamAudioDestinationNode | null = null
  private recorder: MediaRecorder | null = null
  private chunkCallback: ((chunk: Blob) => void) | null = null
  private readonly streamNodes = new Map<
    'microphone' | 'tab_audio',
    StreamNode
  >()

  constructor(config: AudioMixerConfig) {
    if (config.chunkDurationMs < 100 || config.chunkDurationMs > 250) {
      throw new RangeError(
        `chunkDurationMs must be between 100 and 250 ms, got ${config.chunkDurationMs}`
      )
    }
    this.config = config
  }

  /**
   * Attach a MediaStream to the audio graph under the given label.
   * If a stream with that label is already attached it will be replaced.
   */
  addStream(stream: MediaStream, label: 'microphone' | 'tab_audio'): void {
    this.ensureContext()

    // Tear down any existing node for this label before replacing it.
    this.disconnectLabel(label)

    const source = this.context!.createMediaStreamSource(stream)
    const gain = this.context!.createGain()
    gain.gain.value = 1.0

    source.connect(gain)
    gain.connect(this.destination!)

    this.streamNodes.set(label, { source, gain })
  }

  /**
   * Detach a stream from the audio graph. No-op if the label is not present.
   */
  removeStream(label: 'microphone' | 'tab_audio'): void {
    this.disconnectLabel(label)
  }

  /**
   * Begin recording. Creates the AudioContext and MediaRecorder on first
   * call. Calling start() while already recording is a no-op.
   */
  start(): void {
    this.ensureContext()

    if (this.recorder && this.recorder.state === 'recording') return

    const mimeType = this.resolveMimeType()
    const recorderOptions: MediaRecorderOptions = mimeType
      ? { mimeType }
      : {}

    this.recorder = new MediaRecorder(
      this.destination!.stream,
      recorderOptions
    )

    this.recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0 && this.chunkCallback) {
        this.chunkCallback(event.data)
      }
    }

    this.recorder.start(this.config.chunkDurationMs)
  }

  /**
   * Stop recording and release all resources. After stop() this instance
   * should not be reused.
   */
  stop(): void {
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.stop()
    }
    if (this.recorder) {
      // Detach the chunk handler so stale dataavailable events emitted
      // after stop() are ignored.
      this.recorder.ondataavailable = null
    }
    this.recorder = null
    this.chunkCallback = null

    // Disconnect all stream nodes.
    for (const label of ['microphone', 'tab_audio'] as const) {
      this.disconnectLabel(label)
    }

    if (this.context) {
      // Best-effort close — allowed to fail silently.
      this.context.close().catch(() => undefined)
      this.context = null
      this.destination = null
    }
  }

  /**
   * Register a callback that is invoked for every audio chunk produced by
   * the MediaRecorder. Only one callback is supported at a time; subsequent
   * calls replace the previous registration.
   */
  onChunk(callback: (chunk: Blob) => void): void {
    this.chunkCallback = callback
  }

  /**
   * Expose the GainNode for a stream label so callers (e.g. the Recorder's
   * mute toggles) can adjust its volume without touching the graph.
   */
  getGainNode(label: 'microphone' | 'tab_audio'): GainNode | null {
    return this.streamNodes.get(label)?.gain ?? null
  }

  /**
   * Mute or unmute one stream by driving its GainNode to 0 / 1. The stream
   * stays attached to the graph, so unmuting is instant and no track is
   * stopped. No-op when the label is not attached.
   */
  setStreamEnabled(label: 'microphone' | 'tab_audio', enabled: boolean): void {
    const gain = this.getGainNode(label)
    if (gain) gain.gain.value = enabled ? 1 : 0
  }

  /**
   * Re-attach a recovered stream after a Recorder reconnection. Safe to
   * hand directly to `RecorderConfig.onStreamReconnected` — e.g.:
   *
   *   const mixer = new AudioMixer(config)
   *   const recorder = new Recorder({
   *     ...,
   *     onStreamReconnected: (type, stream) => mixer.reattachStream(stream, type),
   *   })
   */
  reattachStream(stream: MediaStream, label: 'microphone' | 'tab_audio'): void {
    this.addStream(stream, label)
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * Lazily initialise AudioContext and its MediaStreamDestinationNode.
   */
  private ensureContext(): void {
    if (this.context) return

    this.context = new AudioContext()
    this.destination = this.context.createMediaStreamDestination()
  }

  /**
   * Disconnect and remove the stream node for the given label.
   */
  private disconnectLabel(label: 'microphone' | 'tab_audio'): void {
    const existing = this.streamNodes.get(label)
    if (!existing) return

    try {
      existing.gain.disconnect()
      existing.source.disconnect()
    } catch {
      // Web Audio API throws if nodes are already disconnected; ignore.
    }

    this.streamNodes.delete(label)
  }

  /**
   * Return the most appropriate WebM audio MIME type supported by this
   * browser, or an empty string to let the browser pick.
   */
  private resolveMimeType(): string {
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
    ]
    for (const type of candidates) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) {
        return type
      }
    }
    return ''
  }
}
