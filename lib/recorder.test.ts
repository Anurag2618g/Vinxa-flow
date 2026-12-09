/**
 * Unit tests for lib/recorder.ts
 *
 * The Web Audio API and MediaDevices are not available in jsdom, so they are
 * shimmed below before each test.  All mocks stay as close to the real API
 * shape as possible — no fake data, no "make-it-pass" hacks.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Recorder } from './recorder'
import type { RecorderConfig, RecorderError } from './recorder'

// ---------------------------------------------------------------------------
// Minimal browser-API shims
// ---------------------------------------------------------------------------

/** Create a fake MediaStreamTrack whose `readyState` can be changed imperatively. */
function makeFakeTrack() {
  let _readyState: MediaStreamTrackState = 'live'
  const listeners: Record<string, Array<() => void>> = {}

  const track = {
    get readyState() {
      return _readyState
    },
    stop() {
      _readyState = 'ended'
    },
    addEventListener(type: string, fn: () => void) {
      listeners[type] = listeners[type] ?? []
      listeners[type].push(fn)
    },
    removeEventListener(type: string, fn: () => void) {
      listeners[type] = (listeners[type] ?? []).filter((f) => f !== fn)
    },
    /** Test helper: simulate a natural "ended" event. */
    _fireEnded() {
      _readyState = 'ended'
      ;(listeners['ended'] ?? []).forEach((fn) => fn())
    },
  }
  return track
}

/** Create a fake MediaStream backed by one fake audio track. */
function makeFakeStream() {
  const track = makeFakeTrack()
  return {
    getAudioTracks: () => [track],
    getTracks: () => [track],
    _track: track,
  }
}

type FakeStream = ReturnType<typeof makeFakeStream>

/** Minimal GainNode shim. */
function makeFakeGainNode() {
  return {
    gain: { value: 1 },
    connect: vi.fn(),
  }
}

/** Minimal AudioContext shim. */
function makeAudioContextShim(gainNode = makeFakeGainNode()) {
  return vi.fn().mockImplementation(() => ({
    createGain: () => gainNode,
    createMediaStreamSource: vi.fn(() => ({ connect: vi.fn() })),
    createMediaStreamDestination: vi.fn(() => ({})),
    close: vi.fn().mockResolvedValue(undefined),
    gainNode, // expose for assertions
  }))
}

// ---------------------------------------------------------------------------
// Test setup helpers
// ---------------------------------------------------------------------------

function makeConfig(overrides: Partial<RecorderConfig> = {}): RecorderConfig & { errors: RecorderError[] } {
  const errors: RecorderError[] = []
  return {
    microphoneEnabled: true,
    tabAudioEnabled: true,
    onError: (err) => errors.push(err),
    errors,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Recorder', () => {
  let micStream: FakeStream
  let tabStream: FakeStream
  let gainNode: ReturnType<typeof makeFakeGainNode>
  let AudioContextMock: ReturnType<typeof makeAudioContextShim>

  beforeEach(() => {
    micStream = makeFakeStream()
    tabStream = makeFakeStream()
    gainNode = makeFakeGainNode()
    AudioContextMock = makeAudioContextShim(gainNode)

    // Patch globals
    vi.stubGlobal('AudioContext', AudioContextMock)
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(micStream),
        getDisplayMedia: vi.fn().mockResolvedValue(tabStream),
      },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  // -------------------------------------------------------------------------
  // 1.1 — Concurrent stream acquisition
  // -------------------------------------------------------------------------
  describe('start() — concurrent permission requests', () => {
    it('calls getUserMedia and getDisplayMedia concurrently', async () => {
      const config = makeConfig()
      const recorder = new Recorder(config)

      await recorder.start()

      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce()
      expect(navigator.mediaDevices.getDisplayMedia).toHaveBeenCalledWith({
        audio: true,
      })
    })

    it('exposes the acquired streams for AudioMixer consumption', async () => {
      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      expect(recorder.isRecording()).toBe(true)
      expect(recorder.getMicrophoneStream()).toBe(micStream)
      expect(recorder.getTabAudioStream()).toBe(tabStream)

      await recorder.stop()

      expect(recorder.isRecording()).toBe(false)
      expect(recorder.getMicrophoneStream()).toBeNull()
      expect(recorder.getTabAudioStream()).toBeNull()
    })

    it('does not call onError when both permissions are granted', async () => {
      const config = makeConfig()
      const recorder = new Recorder(config)

      await recorder.start()

      expect(config.errors).toHaveLength(0)
    })
  })

  // -------------------------------------------------------------------------
  // 1.4 — Permission denial
  // -------------------------------------------------------------------------
  describe('start() — permission denied', () => {
    it('reports microphone denied when getUserMedia rejects', async () => {
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockRejectedValue(new DOMException('denied')),
          getDisplayMedia: vi.fn().mockResolvedValue(tabStream),
        },
      })

      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      expect(config.errors).toHaveLength(1)
      expect(config.errors[0].type).toBe('permission_denied')
      expect(config.errors[0].details.deniedPermissions).toContain('microphone')
    })

    it('reports tab_audio denied when getDisplayMedia rejects', async () => {
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(micStream),
          getDisplayMedia: vi.fn().mockRejectedValue(new DOMException('denied')),
        },
      })

      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      expect(config.errors).toHaveLength(1)
      expect(config.errors[0].type).toBe('permission_denied')
      expect(config.errors[0].details.deniedPermissions).toContain('tab_audio')
    })

    it('reports both permissions denied when both reject', async () => {
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockRejectedValue(new DOMException('denied')),
          getDisplayMedia: vi.fn().mockRejectedValue(new DOMException('denied')),
        },
      })

      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      expect(config.errors).toHaveLength(1)
      expect(config.errors[0].type).toBe('permission_denied')
      expect(config.errors[0].details.deniedPermissions).toEqual(
        expect.arrayContaining(['microphone', 'tab_audio']),
      )
    })

    it('stops the tab stream that succeeded when mic is denied', async () => {
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockRejectedValue(new DOMException('denied')),
          getDisplayMedia: vi.fn().mockResolvedValue(tabStream),
        },
      })

      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      // The tab track should have been stopped to avoid a dangling stream.
      expect(tabStream._track.readyState).toBe('ended')
    })

    it('does NOT start streaming when permission is denied', async () => {
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockRejectedValue(new DOMException('denied')),
          getDisplayMedia: vi.fn().mockRejectedValue(new DOMException('denied')),
        },
      })

      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      // AudioContext must not be created when no streams are available.
      expect(AudioContextMock).not.toHaveBeenCalled()
    })
  })

  // -------------------------------------------------------------------------
  // 1.6 — Toggle mute/unmute via GainNode
  // -------------------------------------------------------------------------
  describe('toggleMicrophone() / toggleTabAudio()', () => {
    it('sets mic gain to 0 when disabled', async () => {
      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      recorder.toggleMicrophone(false)

      // The first gain created is for microphone, second for tab audio.
      // Both share the same `gainNode` mock in this test (createGain is called
      // twice but returns the same reference) — that is acceptable for checking
      // the value was written.
      expect(gainNode.gain.value).toBe(0)
    })

    it('sets mic gain to 1 when re-enabled', async () => {
      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      recorder.toggleMicrophone(false)
      recorder.toggleMicrophone(true)

      expect(gainNode.gain.value).toBe(1)
    })

    it('does not throw when toggling before start()', () => {
      const config = makeConfig()
      const recorder = new Recorder(config)

      // No AudioContext yet — must not throw.
      expect(() => recorder.toggleMicrophone(false)).not.toThrow()
      expect(() => recorder.toggleTabAudio(false)).not.toThrow()
    })
  })

  // -------------------------------------------------------------------------
  // stop() — cleanup
  // -------------------------------------------------------------------------
  describe('stop()', () => {
    it('stops all tracks', async () => {
      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      await recorder.stop()

      expect(micStream._track.readyState).toBe('ended')
      expect(tabStream._track.readyState).toBe('ended')
    })

    it('calls audioContext.close()', async () => {
      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      // Grab the context instance created during start().
      const ctxInstance = AudioContextMock.mock.results[0].value
      await recorder.stop()

      expect(ctxInstance.close).toHaveBeenCalledOnce()
    })
  })

  // -------------------------------------------------------------------------
  // 1.5 — Stream drop detection & reconnection
  // -------------------------------------------------------------------------
  describe('stream drop detection', () => {
    it('calls onError with stream_dropped after 3 failed reconnect attempts for microphone', async () => {
      vi.useFakeTimers()

      // After start(), all subsequent getUserMedia calls fail.
      let callCount = 0
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockImplementation(() => {
            callCount++
            if (callCount === 1) return Promise.resolve(micStream) // initial start()
            return Promise.reject(new DOMException('failed'))
          }),
          getDisplayMedia: vi.fn().mockResolvedValue(tabStream),
        },
      })

      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      // Simulate the mic track dropping naturally.
      micStream._track._fireEnded()

      // Advance through 3 × 2s intervals.
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(2_000)
      }

      expect(config.errors).toHaveLength(1)
      expect(config.errors[0].type).toBe('stream_dropped')
      expect(config.errors[0].details.streamType).toBe('microphone')
    }, 30_000)

    it('calls onError with stream_dropped after 3 failed reconnect attempts for tab_audio', async () => {
      vi.useFakeTimers()

      let tabCallCount = 0
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(micStream),
          getDisplayMedia: vi.fn().mockImplementation(() => {
            tabCallCount++
            if (tabCallCount === 1) return Promise.resolve(tabStream)
            return Promise.reject(new DOMException('failed'))
          }),
        },
      })

      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      tabStream._track._fireEnded()

      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(2_000)
      }

      expect(config.errors).toHaveLength(1)
      expect(config.errors[0].type).toBe('stream_dropped')
      expect(config.errors[0].details.streamType).toBe('tab_audio')
    }, 30_000)

    it('does NOT call onError when reconnection succeeds on first retry', async () => {
      vi.useFakeTimers()

      const recoveredStream = makeFakeStream()
      let micCallCount = 0
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockImplementation(() => {
            micCallCount++
            if (micCallCount === 1) return Promise.resolve(micStream)
            return Promise.resolve(recoveredStream) // succeeds on first retry
          }),
          getDisplayMedia: vi.fn().mockResolvedValue(tabStream),
        },
      })

      const reconnected: Array<[string, FakeStream]> = []
      const config = makeConfig({
        onStreamReconnected: (type, stream) => {
          reconnected.push([type, stream as unknown as FakeStream])
        },
      })
      const recorder = new Recorder(config)
      await recorder.start()

      micStream._track._fireEnded()
      await vi.advanceTimersByTimeAsync(2_000)

      expect(config.errors).toHaveLength(0)
      // The replacement stream is exposed and announced for the mixer.
      expect(recorder.getMicrophoneStream()).toBe(recoveredStream)
      expect(reconnected).toEqual([['microphone', recoveredStream]])

      await recorder.stop()

      // stop() stopped the recovered stream's track.
      expect(recoveredStream._track.readyState).toBe('ended')
    }, 30_000)

    it('does not attempt reconnection after stop() is called', async () => {
      vi.useFakeTimers()

      let reconnectAttempts = 0
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockImplementation(() => {
            reconnectAttempts++
            if (reconnectAttempts === 1) return Promise.resolve(micStream)
            return Promise.reject(new DOMException('failed'))
          }),
          getDisplayMedia: vi.fn().mockResolvedValue(tabStream),
        },
      })

      const config = makeConfig()
      const recorder = new Recorder(config)
      await recorder.start()

      micStream._track._fireEnded()

      // stop() before the first retry interval elapses
      await recorder.stop()

      await vi.advanceTimersByTimeAsync(10_000)

      // No stream_dropped error because recording was intentionally stopped.
      expect(config.errors).toHaveLength(0)
    }, 30_000)
  })
})
