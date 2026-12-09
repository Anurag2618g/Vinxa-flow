/**
 * Unit tests for checkBrowserCompatibility()
 * Requirements: 6.8
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { checkBrowserCompatibility } from './browser-compat'

// Helpers to simulate presence/absence of browser APIs
function setNavigatorMediaDevices(overrides: Partial<MediaDevices> | null) {
  Object.defineProperty(globalThis, 'navigator', {
    value:
      overrides === null
        ? undefined
        : { mediaDevices: overrides },
    configurable: true,
    writable: true,
  })
}

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  })
}

describe('checkBrowserCompatibility', () => {
  beforeEach(() => {
    // Reset all four APIs to fully present before each test
    setNavigatorMediaDevices({
      getUserMedia: vi.fn(),
      getDisplayMedia: vi.fn(),
    } as unknown as MediaDevices)
    setGlobal('MediaRecorder', class MediaRecorder {})
    setGlobal('AudioContext', class AudioContext {})
    delete (window as unknown as Record<string, unknown>).webkitAudioContext
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns compatible=true with empty missingFeatures when all APIs are present', () => {
    const result = checkBrowserCompatibility()
    expect(result.compatible).toBe(true)
    expect(result.missingFeatures).toEqual([])
  })

  it('reports getUserMedia missing when navigator.mediaDevices.getUserMedia is absent', () => {
    setNavigatorMediaDevices({
      getDisplayMedia: vi.fn(),
    } as unknown as MediaDevices)

    const result = checkBrowserCompatibility()
    expect(result.compatible).toBe(false)
    expect(result.missingFeatures).toContain('getUserMedia')
    expect(result.missingFeatures).not.toContain('getDisplayMedia')
  })

  it('reports getDisplayMedia missing when navigator.mediaDevices.getDisplayMedia is absent', () => {
    setNavigatorMediaDevices({
      getUserMedia: vi.fn(),
    } as unknown as MediaDevices)

    const result = checkBrowserCompatibility()
    expect(result.compatible).toBe(false)
    expect(result.missingFeatures).toContain('getDisplayMedia')
    expect(result.missingFeatures).not.toContain('getUserMedia')
  })

  it('reports MediaRecorder missing when MediaRecorder is undefined', () => {
    setGlobal('MediaRecorder', undefined)

    const result = checkBrowserCompatibility()
    expect(result.compatible).toBe(false)
    expect(result.missingFeatures).toContain('MediaRecorder')
  })

  it('reports AudioContext missing when both AudioContext and webkitAudioContext are undefined', () => {
    setGlobal('AudioContext', undefined)

    const result = checkBrowserCompatibility()
    expect(result.compatible).toBe(false)
    expect(result.missingFeatures).toContain('AudioContext')
  })

  it('treats webkitAudioContext as a valid substitute for AudioContext', () => {
    setGlobal('AudioContext', undefined)
    setGlobal('webkitAudioContext', class WebkitAudioContext {})

    const result = checkBrowserCompatibility()
    expect(result.compatible).toBe(true)
    expect(result.missingFeatures).toEqual([])
  })

  it('returns all features missing when window is undefined (SSR)', () => {
    const originalWindow = window
    setGlobal('window', undefined)

    const result = checkBrowserCompatibility()
    expect(result.compatible).toBe(false)
    expect(result.missingFeatures).toEqual([
      'getUserMedia',
      'getDisplayMedia',
      'MediaRecorder',
      'AudioContext',
    ])

    setGlobal('window', originalWindow)
  })

  it('reports all four features missing when navigator and globals are absent', () => {
    setNavigatorMediaDevices(null)
    setGlobal('MediaRecorder', undefined)
    setGlobal('AudioContext', undefined)

    const result = checkBrowserCompatibility()
    expect(result.compatible).toBe(false)
    expect(result.missingFeatures).toEqual([
      'getUserMedia',
      'getDisplayMedia',
      'MediaRecorder',
      'AudioContext',
    ])
  })

  it('reports exactly the missing features and no others', () => {
    setGlobal('MediaRecorder', undefined)
    setGlobal('AudioContext', undefined)

    const result = checkBrowserCompatibility()
    expect(result.compatible).toBe(false)
    expect(result.missingFeatures).toEqual(['MediaRecorder', 'AudioContext'])
  })
})
