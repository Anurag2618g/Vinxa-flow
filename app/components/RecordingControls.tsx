'use client'

import { useState } from 'react'
import { checkBrowserCompatibility } from '@/lib/browser-compat'

export interface RecordingControlsProps {
  isRecording: boolean
  onStart: () => void
  onStop: () => void
  onMicToggle: (enabled: boolean) => void
  onTabAudioToggle: (enabled: boolean) => void
  permissionError?: string | null
}

/**
 * RecordingControls — Start/stop recording and audio stream toggles.
 *
 * Before starting, runs a browser compatibility check and surfaces an inline
 * error if the browser is missing required APIs.  During recording the start
 * button is replaced with "Stop & Generate Notes" and two mute toggles appear.
 *
 * Requirements: 1.1, 1.4, 6.1, 6.3, 6.4, 6.7
 */
export default function RecordingControls({
  isRecording,
  onStart,
  onStop,
  onMicToggle,
  onTabAudioToggle,
  permissionError,
}: RecordingControlsProps) {
  const [compatError, setCompatError] = useState<string | null>(null)
  const [micEnabled, setMicEnabled] = useState(true)
  const [tabAudioEnabled, setTabAudioEnabled] = useState(true)

  function handleStartClick() {
    // Reset any previous compatibility error.
    setCompatError(null)

    const { compatible, missingFeatures } = checkBrowserCompatibility()
    if (!compatible) {
      setCompatError(
        `Your browser is missing required features: ${missingFeatures.join(', ')}. ` +
          'Please use Chrome 111+ or Edge 111+.',
      )
      return
    }

    onStart()
  }

  function handleMicToggle() {
    const next = !micEnabled
    setMicEnabled(next)
    onMicToggle(next)
  }

  function handleTabAudioToggle() {
    const next = !tabAudioEnabled
    setTabAudioEnabled(next)
    onTabAudioToggle(next)
  }

  // The displayed error is whichever of the two error sources is non-empty,
  // preferring the permission error (passed from the parent) over the local
  // compat error.
  const errorMessage = permissionError ?? compatError

  return (
    <div className="flex flex-col gap-4">
      {/* Inline error banner */}
      {errorMessage && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-700 dark:bg-red-950 dark:text-red-300"
        >
          {errorMessage}
        </div>
      )}

      {isRecording ? (
        /* ── Active recording state ─────────────────────────────────────── */
        <div className="flex flex-col gap-4">
          {/* Stop button */}
          <button
            type="button"
            onClick={onStop}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 px-6 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 active:bg-red-800"
          >
            {/* Stop icon */}
            <span
              aria-hidden="true"
              className="inline-block h-3 w-3 rounded-sm bg-white"
            />
            Stop &amp; Generate Notes
          </button>

          {/* Audio stream toggles */}
          <div className="flex flex-wrap gap-3">
            <ToggleButton
              label="Microphone"
              enabled={micEnabled}
              onToggle={handleMicToggle}
              enabledIcon="🎙️"
              disabledIcon="🔇"
            />
            <ToggleButton
              label="Tab Audio"
              enabled={tabAudioEnabled}
              onToggle={handleTabAudioToggle}
              enabledIcon="🔊"
              disabledIcon="🔕"
            />
          </div>
        </div>
      ) : (
        /* ── Idle state ──────────────────────────────────────────────────── */
        <button
          type="button"
          onClick={handleStartClick}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-6 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 active:bg-indigo-800"
        >
          {/* Record indicator dot */}
          <span
            aria-hidden="true"
            className="inline-block h-2.5 w-2.5 rounded-full bg-red-400"
          />
          Start Recording
        </button>
      )}
    </div>
  )
}

// ─── Internal sub-component ───────────────────────────────────────────────────

interface ToggleButtonProps {
  label: string
  enabled: boolean
  onToggle: () => void
  enabledIcon: string
  disabledIcon: string
}

function ToggleButton({
  label,
  enabled,
  onToggle,
  enabledIcon,
  disabledIcon,
}: ToggleButtonProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={enabled}
      className={[
        'inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors',
        'focus-visible:outline-2 focus-visible:outline-offset-2',
        enabled
          ? 'bg-zinc-100 text-zinc-800 hover:bg-zinc-200 focus-visible:outline-zinc-500 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700'
          : 'bg-zinc-200 text-zinc-500 hover:bg-zinc-300 focus-visible:outline-zinc-400 dark:bg-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-600',
      ].join(' ')}
    >
      <span aria-hidden="true">{enabled ? enabledIcon : disabledIcon}</span>
      {label}
      <span className="ml-1 text-xs font-normal opacity-70">
        {enabled ? 'on' : 'muted'}
      </span>
    </button>
  )
}
