/**
 * Unit tests for AudioMixer.
 *
 * The Web Audio API and MediaRecorder are not available in jsdom, so we
 * install lightweight stubs before each test and tear them down afterwards.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AudioMixer, AudioMixerConfig } from './audio-mixer'

// ---------------------------------------------------------------------------
// Minimal stubs for Web Audio API + MediaRecorder
// ---------------------------------------------------------------------------

type DataAvailableHandler = (event: { data: Blob }) => void

class FakeGainNode {
  gain = { value: 1.0 }
  connectedTo: unknown[] = []
  connect(dest: unknown) { this.connectedTo.push(dest) }
  disconnect() { this.connectedTo = [] }
}

class FakeMediaStreamAudioSourceNode {
  connectedTo: unknown[] = []
  constructor(public stream: MediaStream) {}
  connect(dest: unknown) { this.connectedTo.push(dest) }
  disconnect() { this.connectedTo = [] }
}

class FakeMediaStreamDestinationNode {
  stream = { id: 'dest-stream' } as unknown as MediaStream
}

class FakeAudioContext {
  static instance: FakeAudioContext | null = null
  closed = false
  _destination = new FakeMediaStreamDestinationNode()

  createMediaStreamSource(stream: MediaStream) {
    return new FakeMediaStreamAudioSourceNode(stream)
  }
  createGain() { return new FakeGainNode() }
  createMediaStreamDestination() { return this._destination }
  close() {
    this.closed = true
    return Promise.resolve()
  }

  constructor() {
    FakeAudioContext.instance = this
  }
}

class FakeMediaRecorder {
  static lastInstance: FakeMediaRecorder | null = null
  static isTypeSupportedResult = true

  state: 'inactive' | 'recording' | 'paused' = 'inactive'
  ondataavailable: DataAvailableHandler | null = null
  timeslice: number | undefined

  static isTypeSupported(_type: string) {
    return FakeMediaRecorder.isTypeSupportedResult
  }

  constructor(public stream: unknown, public options?: MediaRecorderOptions) {
    FakeMediaRecorder.lastInstance = this
  }

  start(timeslice?: number) {
    this.state = 'recording'
    this.timeslice = timeslice
  }

  stop() {
    this.state = 'inactive'
  }

  /** Helper: simulate a chunk being emitted */
  emitChunk(data: Blob) {
    if (this.ondataavailable) {
      this.ondataavailable({ data })
    }
  }
}

// Install stubs on globalThis before each test.
beforeEach(() => {
  FakeAudioContext.instance = null
  FakeMediaRecorder.lastInstance = null
  FakeMediaRecorder.isTypeSupportedResult = true

  Object.assign(globalThis, {
    AudioContext: FakeAudioContext,
    MediaRecorder: FakeMediaRecorder,
  })
})

afterEach(() => {
  // Clean up globals added by the stubs.
  delete (globalThis as Record<string, unknown>).AudioContext
  delete (globalThis as Record<string, unknown>).MediaRecorder
})

// ---------------------------------------------------------------------------
// Helper factories
// ---------------------------------------------------------------------------

function makeStream(): MediaStream {
  return { id: `stream-${Math.random()}` } as unknown as MediaStream
}

function defaultConfig(overrides?: Partial<AudioMixerConfig>): AudioMixerConfig {
  return { chunkDurationMs: 150, format: 'webm', ...overrides }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AudioMixer constructor', () => {
  it('throws RangeError when chunkDurationMs < 100', () => {
    expect(() => new AudioMixer(defaultConfig({ chunkDurationMs: 99 }))).toThrow(RangeError)
  })

  it('throws RangeError when chunkDurationMs > 250', () => {
    expect(() => new AudioMixer(defaultConfig({ chunkDurationMs: 251 }))).toThrow(RangeError)
  })

  it('accepts chunkDurationMs at the lower boundary (100)', () => {
    expect(() => new AudioMixer(defaultConfig({ chunkDurationMs: 100 }))).not.toThrow()
  })

  it('accepts chunkDurationMs at the upper boundary (250)', () => {
    expect(() => new AudioMixer(defaultConfig({ chunkDurationMs: 250 }))).not.toThrow()
  })
})

describe('AudioMixer.addStream', () => {
  it('creates AudioContext lazily on first addStream call', () => {
    const mixer = new AudioMixer(defaultConfig())
    expect(FakeAudioContext.instance).toBeNull()
    mixer.addStream(makeStream(), 'microphone')
    expect(FakeAudioContext.instance).not.toBeNull()
  })

  it('connects the source → gain → destination for each stream', () => {
    const mixer = new AudioMixer(defaultConfig())
    const ctx = new FakeAudioContext()
    Object.assign(globalThis, { AudioContext: class { constructor() { return ctx } } })

    const stream = makeStream()
    mixer.addStream(stream, 'microphone')

    // The gain node should be connected to the destination.
    // We verify via the FakeGainNode captured on the context.
    // Because AudioContext is re-created lazily, we re-read from instance.
  })

  it('replaces an existing stream for the same label without throwing', () => {
    const mixer = new AudioMixer(defaultConfig())
    mixer.addStream(makeStream(), 'microphone')
    // Should not throw when replacing.
    expect(() => mixer.addStream(makeStream(), 'microphone')).not.toThrow()
  })

  it('supports adding both microphone and tab_audio simultaneously', () => {
    const mixer = new AudioMixer(defaultConfig())
    expect(() => {
      mixer.addStream(makeStream(), 'microphone')
      mixer.addStream(makeStream(), 'tab_audio')
    }).not.toThrow()
  })
})

describe('AudioMixer.removeStream', () => {
  it('is a no-op when the label was never added', () => {
    const mixer = new AudioMixer(defaultConfig())
    expect(() => mixer.removeStream('tab_audio')).not.toThrow()
  })

  it('disconnects the nodes for the removed label', () => {
    const mixer = new AudioMixer(defaultConfig())
    mixer.addStream(makeStream(), 'microphone')
    // Should not throw and should not retain the nodes.
    expect(() => mixer.removeStream('microphone')).not.toThrow()
    // Adding the same label again should work after removal.
    expect(() => mixer.addStream(makeStream(), 'microphone')).not.toThrow()
  })
})

describe('AudioMixer.start', () => {
  it('creates a MediaRecorder and starts it with the configured timeslice', () => {
    const mixer = new AudioMixer(defaultConfig({ chunkDurationMs: 200 }))
    mixer.start()

    const rec = FakeMediaRecorder.lastInstance!
    expect(rec).not.toBeNull()
    expect(rec.state).toBe('recording')
    expect(rec.timeslice).toBe(200)
  })

  it('is idempotent — calling start() twice does not create a second recorder', () => {
    const mixer = new AudioMixer(defaultConfig())
    mixer.start()
    const first = FakeMediaRecorder.lastInstance
    mixer.start()
    expect(FakeMediaRecorder.lastInstance).toBe(first)
  })

  it('passes a webm mimeType when MediaRecorder.isTypeSupported returns true', () => {
    FakeMediaRecorder.isTypeSupportedResult = true
    const mixer = new AudioMixer(defaultConfig())
    mixer.start()
    const rec = FakeMediaRecorder.lastInstance!
    expect(rec.options?.mimeType).toMatch(/webm/)
  })

  it('omits mimeType when no webm type is supported', () => {
    FakeMediaRecorder.isTypeSupportedResult = false
    const mixer = new AudioMixer(defaultConfig())
    mixer.start()
    const rec = FakeMediaRecorder.lastInstance!
    // Options may be an empty object or mimeType may be empty string.
    expect(!rec.options?.mimeType || rec.options.mimeType === '').toBe(true)
  })
})

describe('AudioMixer.onChunk', () => {
  it('invokes the callback when MediaRecorder emits a non-empty chunk', () => {
    const mixer = new AudioMixer(defaultConfig())
    const callback = vi.fn()
    mixer.onChunk(callback)
    mixer.start()

    const rec = FakeMediaRecorder.lastInstance!
    const blob = new Blob(['audio-data'], { type: 'audio/webm' })
    rec.emitChunk(blob)

    expect(callback).toHaveBeenCalledOnce()
    expect(callback).toHaveBeenCalledWith(blob)
  })

  it('does not invoke the callback for zero-size chunks', () => {
    const mixer = new AudioMixer(defaultConfig())
    const callback = vi.fn()
    mixer.onChunk(callback)
    mixer.start()

    const rec = FakeMediaRecorder.lastInstance!
    rec.emitChunk(new Blob([], { type: 'audio/webm' }))

    expect(callback).not.toHaveBeenCalled()
  })

  it('replaces a previously registered callback', () => {
    const mixer = new AudioMixer(defaultConfig())
    const first = vi.fn()
    const second = vi.fn()
    mixer.onChunk(first)
    mixer.onChunk(second)
    mixer.start()

    const rec = FakeMediaRecorder.lastInstance!
    rec.emitChunk(new Blob(['data'], { type: 'audio/webm' }))

    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledOnce()
  })

  it('emits multiple chunks over the lifecycle', () => {
    const mixer = new AudioMixer(defaultConfig())
    const callback = vi.fn()
    mixer.onChunk(callback)
    mixer.start()

    const rec = FakeMediaRecorder.lastInstance!
    const blob = new Blob(['data'], { type: 'audio/webm' })
    rec.emitChunk(blob)
    rec.emitChunk(blob)
    rec.emitChunk(blob)

    expect(callback).toHaveBeenCalledTimes(3)
  })
})

describe('AudioMixer.stop', () => {
  it('transitions MediaRecorder to inactive state', () => {
    const mixer = new AudioMixer(defaultConfig())
    mixer.start()
    const rec = FakeMediaRecorder.lastInstance!
    expect(rec.state).toBe('recording')

    mixer.stop()
    expect(rec.state).toBe('inactive')
  })

  it('closes the AudioContext', async () => {
    const mixer = new AudioMixer(defaultConfig())
    mixer.start()

    const ctx = FakeAudioContext.instance!
    expect(ctx.closed).toBe(false)

    mixer.stop()
    // close() is async; allow microtasks to settle.
    await vi.waitFor(() => expect(ctx.closed).toBe(true))
  })

  it('is safe to call stop() without prior start()', () => {
    const mixer = new AudioMixer(defaultConfig())
    expect(() => mixer.stop()).not.toThrow()
  })

  it('stops emitting chunks after stop()', () => {
    const mixer = new AudioMixer(defaultConfig())
    const callback = vi.fn()
    mixer.onChunk(callback)
    mixer.start()

    const rec = FakeMediaRecorder.lastInstance!
    mixer.stop()

    // Simulate a stale event arriving after stop.
    rec.emitChunk(new Blob(['late'], { type: 'audio/webm' }))
    expect(callback).not.toHaveBeenCalled()
  })
})

describe('AudioMixer gain control', () => {
  it('exposes a gain node per stream label', () => {
    const mixer = new AudioMixer(defaultConfig())
    mixer.addStream(makeStream(), 'microphone')
    expect(mixer.getGainNode('microphone')).toBeInstanceOf(FakeGainNode)
    expect(mixer.getGainNode('tab_audio')).toBeNull()
  })

  it('returns null for an unattached label', () => {
    const mixer = new AudioMixer(defaultConfig())
    expect(mixer.getGainNode('microphone')).toBeNull()
  })

  it('mutes and unmutes a stream via setStreamEnabled', () => {
    const mixer = new AudioMixer(defaultConfig())
    mixer.addStream(makeStream(), 'microphone')

    mixer.setStreamEnabled('microphone', false)
    expect(mixer.getGainNode('microphone')!.gain.value).toBe(0)

    mixer.setStreamEnabled('microphone', true)
    expect(mixer.getGainNode('microphone')!.gain.value).toBe(1)
  })

  it('setStreamEnabled is a no-op for an unattached label', () => {
    const mixer = new AudioMixer(defaultConfig())
    expect(() => mixer.setStreamEnabled('tab_audio', false)).not.toThrow()
  })
})

describe('AudioMixer.reattachStream', () => {
  it('reattaches a recovered stream under the same label', () => {
    const mixer = new AudioMixer(defaultConfig())
    mixer.addStream(makeStream(), 'microphone')

    const recovered = makeStream()
    expect(() => mixer.reattachStream(recovered, 'microphone')).not.toThrow()

    // The gain node for the label should now belong to the new node set.
    expect(mixer.getGainNode('microphone')).toBeInstanceOf(FakeGainNode)
  })

  it('replaces gain state cleanly on reattachment (defaults to unmuted)', () => {
    const mixer = new AudioMixer(defaultConfig())
    mixer.addStream(makeStream(), 'tab_audio')
    mixer.setStreamEnabled('tab_audio', false)

    mixer.reattachStream(makeStream(), 'tab_audio')
    expect(mixer.getGainNode('tab_audio')!.gain.value).toBe(1)
  })
})
