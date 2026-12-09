/**
 * Browser compatibility detection for Vinxa Web.
 *
 * Checks for the four Web APIs required for dual-stream recording and
 * transcription. Safe in SSR contexts: when `window` is not defined
 * (server-side rendering / Node), every feature is reported missing.
 *
 * Requirements: 6.8
 */

export interface BrowserCompatibilityResult {
  compatible: boolean
  missingFeatures: string[]
}

/**
 * Tests whether the current browser environment supports all APIs required
 * by Vinxa Web:
 *   - `navigator.mediaDevices.getUserMedia`    (microphone capture)
 *   - `navigator.mediaDevices.getDisplayMedia` (tab / screen audio capture)
 *   - `MediaRecorder`                          (WebM chunk encoding)
 *   - `AudioContext` (or `webkitAudioContext`)  (Web Audio mixing)
 *
 * Returns `{ compatible: true, missingFeatures: [] }` only when all four
 * APIs are present. Any absent API is listed by name in `missingFeatures`
 * and `compatible` is set to `false`.
 */
export function checkBrowserCompatibility(): BrowserCompatibilityResult {
  // SSR / non-browser environment: nothing is available.
  if (typeof window === 'undefined') {
    return {
      compatible: false,
      missingFeatures: [
        'getUserMedia',
        'getDisplayMedia',
        'MediaRecorder',
        'AudioContext',
      ],
    }
  }

  const missingFeatures: string[] = []

  const mediaDevices = window.navigator?.mediaDevices

  if (typeof mediaDevices?.getUserMedia !== 'function') {
    missingFeatures.push('getUserMedia')
  }

  if (typeof mediaDevices?.getDisplayMedia !== 'function') {
    missingFeatures.push('getDisplayMedia')
  }

  if (typeof window.MediaRecorder === 'undefined') {
    missingFeatures.push('MediaRecorder')
  }

  // Some engines (notably older Safari) expose the prefixed variant only.
  const w = window as unknown as Record<string, unknown>
  if (
    typeof window.AudioContext === 'undefined' &&
    typeof w.webkitAudioContext === 'undefined'
  ) {
    missingFeatures.push('AudioContext')
  }

  return {
    compatible: missingFeatures.length === 0,
    missingFeatures,
  }
}
