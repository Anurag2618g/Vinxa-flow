'use client'

/**
 * Dashboard — top-level recording page.
 *
 * Owns all recording state and wires:
 *   Recorder → AudioMixer → StreamingTranscriber → LiveTranscriptFeed
 *
 * State machine:
 *   idle → recording → stopping → done
 *                              ↘ error
 *
 * Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8
 */

import { useCallback, useRef, useState } from 'react'

import RecordingControls from '@/app/components/RecordingControls'
import RecordingTimer from '@/app/components/RecordingTimer'
import LiveTranscriptFeed from '@/app/components/LiveTranscriptFeed'
import NoteGenerationLoader from '@/app/components/NoteGenerationLoader'

import { Recorder } from '@/lib/recorder'
import { AudioMixer } from '@/lib/audio-mixer'
import { StreamingTranscriber, defaultWsUrl } from '@/lib/streaming-transcriber'

import type { TranscriptSegment } from '@/types'
import type { RecorderError } from '@/lib/recorder'

// ─── Types ────────────────────────────────────────────────────────────────────

type RecordingState = 'idle' | 'recording' | 'stopping' | 'done' | 'error'

interface DashboardState {
  recordingState: RecordingState
  segments: TranscriptSegment[]
  permissionError: string | null
  streamReconnectFailed: boolean
  wsDisconnected: boolean
  meetingId: string | null
  shareableSlug: string | null
  noteErrorMessage: string | null
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function Dashboard() {
  const [state, setState] = useState<DashboardState>({
    recordingState: 'idle',
    segments: [],
    permissionError: null,
    streamReconnectFailed: false,
    wsDisconnected: false,
    meetingId: null,
    shareableSlug: null,
    noteErrorMessage: null,
  })

  // Refs keep the instances alive across renders without causing re-renders.
  const recorderRef = useRef<Recorder | null>(null)
  const mixerRef = useRef<AudioMixer | null>(null)
  const transcriberRef = useRef<StreamingTranscriber | null>(null)

  // ── Start recording ────────────────────────────────────────────────────────

  const handleStart = useCallback(async () => {
    // Reset any previous error state.
    setState((prev) => ({
      ...prev,
      permissionError: null,
      streamReconnectFailed: false,
      wsDisconnected: false,
      segments: [],
      shareableSlug: null,
      noteErrorMessage: null,
    }))

    // 1. Create a meeting record on the server.
    let meetingId: string
    try {
      const res = await fetch('/api/meetings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'New Meeting', participantCount: 1 }),
      })
      if (!res.ok) {
        throw new Error(`Failed to create meeting: ${res.statusText}`)
      }
      const data = (await res.json()) as { meetingId: string }
      meetingId = data.meetingId
    } catch (err) {
      setState((prev) => ({
        ...prev,
        permissionError:
          err instanceof Error
            ? err.message
            : 'Failed to create meeting. Please try again.',
      }))
      return
    }

    // 2. Build the StreamingTranscriber so onSegment can close over state.
    const transcriber = new StreamingTranscriber({
      wsUrl: defaultWsUrl(),
      meetingId,
      onSegment: (segment: TranscriptSegment) => {
        setState((prev) => {
          const segments = [...prev.segments]

          if (segment.isFinal) {
            // Replace a matching interim entry when one exists (same
            // speakerLabel + startTimestamp), otherwise append.
            const idx = segments.findIndex(
              (s) =>
                !s.isFinal &&
                s.speakerLabel === segment.speakerLabel &&
                s.startTimestamp.getTime() === segment.startTimestamp.getTime()
            )
            if (idx !== -1) {
              segments[idx] = segment
            } else {
              segments.push(segment)
            }
          } else {
            // Interim: replace existing interim for same speaker+time or push.
            const idx = segments.findIndex(
              (s) =>
                !s.isFinal &&
                s.speakerLabel === segment.speakerLabel &&
                s.startTimestamp.getTime() === segment.startTimestamp.getTime()
            )
            if (idx !== -1) {
              segments[idx] = segment
            } else {
              segments.push(segment)
            }
          }

          return { ...prev, segments }
        })
      },
      onError: (err) => {
        if (err.type === 'connection_failed') {
          setState((prev) => ({ ...prev, wsDisconnected: true }))
        }
      },
    })

    // 3. Build the Recorder.
    const recorder = new Recorder({
      microphoneEnabled: true,
      tabAudioEnabled: true,
      onError: (error: RecorderError) => {
        if (error.type === 'permission_denied') {
          const denied = error.details.deniedPermissions ?? []
          const labels = denied.map((p) =>
            p === 'microphone' ? 'Microphone' : 'Tab Audio'
          )
          setState((prev) => ({
            ...prev,
            permissionError: `Permission denied: ${labels.join(' and ')}. Please allow access and try again.`,
            recordingState: 'idle',
          }))
          // Tear down anything that was partially constructed.
          transcriber.disconnect()
          transcriberRef.current = null
          recorderRef.current = null
        } else if (error.type === 'stream_dropped') {
          setState((prev) => ({ ...prev, streamReconnectFailed: true }))
        }
      },
      onStreamReconnected: (streamType, stream) => {
        mixerRef.current?.reattachStream(stream, streamType)
      },
    })

    // 4. Build the AudioMixer.
    const mixer = new AudioMixer({ chunkDurationMs: 100, format: 'webm' })

    // 5. Start the recorder (acquires permissions + streams).
    try {
      await recorder.start()
    } catch {
      // Errors are handled via onError above; nothing more to do here.
      return
    }

    // If start() silently failed (permission denied → onError called → state
    // already set to idle), bail out before continuing.
    if (!recorder.isRecording()) return

    // 6. Wire streams into the mixer.
    const micStream = recorder.getMicrophoneStream()
    const tabStream = recorder.getTabAudioStream()
    if (micStream) mixer.addStream(micStream, 'microphone')
    if (tabStream) mixer.addStream(tabStream, 'tab_audio')

    // 7. Wire mixer chunks → transcriber.
    mixer.onChunk((chunk: Blob) => {
      transcriberRef.current?.sendAudio(chunk).catch(() => {
        // Individual chunk failures are handled by the transcriber's onError.
      })
    })

    // 8. Connect the transcriber (non-blocking — reconnects automatically).
    transcriber.connect().catch(() => {
      // Connection errors surface via onError; not fatal to start flow.
    })

    // 9. Start the mixer's MediaRecorder.
    mixer.start()

    // 10. Store refs and update state.
    recorderRef.current = recorder
    mixerRef.current = mixer
    transcriberRef.current = transcriber

    setState((prev) => ({
      ...prev,
      recordingState: 'recording',
      meetingId,
    }))
  }, [])

  // ── Stop recording ─────────────────────────────────────────────────────────

  const handleStop = useCallback(async () => {
    setState((prev) => ({ ...prev, recordingState: 'stopping' }))

    const recorder = recorderRef.current
    const mixer = mixerRef.current
    const transcriber = transcriberRef.current
    const { meetingId } = state

    // Flush and tear down in parallel where possible.
    try {
      // Stop the mixer first so no new chunks are queued.
      mixer?.stop()

      // Flush remaining audio to the STT service (waits up to 10 s).
      if (transcriber) {
        await transcriber.flush()
        transcriber.disconnect()
      }

      // Stop all media tracks.
      if (recorder) {
        await recorder.stop()
      }
    } catch {
      // Best-effort cleanup; proceed to generate notes regardless.
    }

    recorderRef.current = null
    mixerRef.current = null
    transcriberRef.current = null

    // Call the stop endpoint to trigger LLM note generation.
    if (!meetingId) {
      setState((prev) => ({
        ...prev,
        recordingState: 'error',
        noteErrorMessage: 'No active meeting to stop.',
      }))
      return
    }

    try {
      const res = await fetch(`/api/meetings/${meetingId}/stop`, {
        method: 'POST',
      })

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string
        }
        throw new Error(body.error ?? `Server returned ${res.status}`)
      }

      const data = (await res.json()) as {
        shareableSlug: string
        notesReady: boolean
      }

      setState((prev) => ({
        ...prev,
        recordingState: 'done',
        shareableSlug: data.shareableSlug,
      }))
    } catch (err) {
      setState((prev) => ({
        ...prev,
        recordingState: 'error',
        noteErrorMessage:
          err instanceof Error
            ? err.message
            : 'Note generation failed. You can still download the transcript.',
      }))
    }
  }, [state])

  // ── Audio toggle handlers ──────────────────────────────────────────────────

  const handleMicToggle = useCallback((enabled: boolean) => {
    recorderRef.current?.toggleMicrophone(enabled)
  }, [])

  const handleTabAudioToggle = useCallback((enabled: boolean) => {
    recorderRef.current?.toggleTabAudio(enabled)
  }, [])

  // ── Derived flags ──────────────────────────────────────────────────────────

  const {
    recordingState,
    segments,
    permissionError,
    streamReconnectFailed,
    wsDisconnected,
    meetingId,
    shareableSlug,
    noteErrorMessage,
  } = state

  const isRecording = recordingState === 'recording'
  const isStopping = recordingState === 'stopping'

  // Map recordingState to the NoteGenerationLoader's status prop.
  const loaderStatus: 'idle' | 'generating' | 'success' | 'error' =
    recordingState === 'stopping'
      ? 'generating'
      : recordingState === 'done'
        ? 'success'
        : recordingState === 'error'
          ? 'error'
          : 'idle'

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col flex-1 min-h-screen bg-zinc-50 dark:bg-zinc-950 font-sans">
      <main className="flex flex-col flex-1 w-full max-w-3xl mx-auto px-4 py-10 gap-8 sm:px-8">

        {/* Header */}
        <header className="flex flex-col gap-1">
          <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
            Vinxa
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Record, transcribe, and generate meeting notes — no extensions required.
          </p>
        </header>

        {/* Recording controls + timer row */}
        <section className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-4">
            <RecordingControls
              isRecording={isRecording}
              onStart={handleStart}
              onStop={handleStop}
              onMicToggle={handleMicToggle}
              onTabAudioToggle={handleTabAudioToggle}
              permissionError={permissionError}
            />

            {(isRecording || isStopping) && (
              <div className="flex items-center gap-2">
                {/* Pulsing red dot while recording */}
                {isRecording && (
                  <span
                    aria-hidden="true"
                    className="inline-block h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse"
                  />
                )}
                <RecordingTimer isRecording={isRecording} />
              </div>
            )}
          </div>
        </section>

        {/* Live transcript feed — visible once recording has started */}
        {(isRecording || isStopping || recordingState === 'done' || recordingState === 'error') && (
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold text-zinc-700 dark:text-zinc-300 uppercase tracking-wide">
              Live Transcript
            </h2>
            <LiveTranscriptFeed
              segments={segments}
              wsDisconnected={wsDisconnected}
              streamReconnectFailed={streamReconnectFailed}
            />
          </section>
        )}

        {/* Note generation status — generating / done / error */}
        {loaderStatus !== 'idle' && (
          <section>
            <NoteGenerationLoader
              status={loaderStatus}
              shareableSlug={shareableSlug ?? undefined}
              errorMessage={noteErrorMessage ?? undefined}
              meetingId={meetingId ?? undefined}
            />
          </section>
        )}

      </main>
    </div>
  )
}
