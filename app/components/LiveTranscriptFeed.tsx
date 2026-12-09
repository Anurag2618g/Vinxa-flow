'use client'

import { useEffect, useRef, useState } from 'react'
import type { TranscriptSegment } from '@/types'

interface LiveTranscriptFeedProps {
  segments: TranscriptSegment[]
  wsDisconnected: boolean        // true if WebSocket disconnected > 10s
  streamReconnectFailed: boolean // true if stream reconnection failed after 3 attempts
}

/**
 * Formats a Date as a wall-clock time string: HH:MM:SS
 */
function formatWallClock(date: Date): string {
  const h = date.getHours().toString().padStart(2, '0')
  const m = date.getMinutes().toString().padStart(2, '0')
  const s = date.getSeconds().toString().padStart(2, '0')
  return `${h}:${m}:${s}`
}

/**
 * Sorts segments chronologically and merges interim segments so that a
 * finalized segment replaces its interim counterpart.
 *
 * Strategy:
 *  - Collect all final segments by segmentId.
 *  - For interim segments (isFinal: false) that share a speakerLabel and
 *    whose startTimestamp falls within a final segment's range, skip them.
 *  - Any remaining interim segments are shown at the end (the "in-flight"
 *    partial utterance that has no final replacement yet).
 */
function mergeSegments(segments: TranscriptSegment[]): TranscriptSegment[] {
  const finals = segments.filter((s) => s.isFinal)
  const interims = segments.filter((s) => !s.isFinal)

  // Build a set of startTimestamp + speakerLabel pairs that are covered by
  // a finalized segment, so we can suppress the matching interim entry.
  const coveredKeys = new Set<string>()
  for (const f of finals) {
    coveredKeys.add(`${f.speakerLabel}|${f.startTimestamp.getTime()}`)
  }

  const visibleInterims = interims.filter(
    (s) => !coveredKeys.has(`${s.speakerLabel}|${s.startTimestamp.getTime()}`)
  )

  const merged = [...finals, ...visibleInterims]
  merged.sort(
    (a, b) => a.startTimestamp.getTime() - b.startTimestamp.getTime()
  )
  return merged
}

export default function LiveTranscriptFeed({
  segments,
  wsDisconnected,
  streamReconnectFailed,
}: LiveTranscriptFeedProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const bottomAnchorRef = useRef<HTMLDivElement>(null)
  const [autoScroll, setAutoScroll] = useState(true)

  // Scroll to bottom when new segments arrive, unless the user has scrolled up.
  useEffect(() => {
    if (autoScroll && bottomAnchorRef.current) {
      bottomAnchorRef.current.scrollIntoView({ behavior: 'smooth' })
    }
  }, [segments, autoScroll])

  function handleScroll() {
    const container = scrollContainerRef.current
    if (!container) return

    const { scrollTop, clientHeight, scrollHeight } = container
    const atBottom = scrollTop + clientHeight >= scrollHeight - 4 // 4 px tolerance
    setAutoScroll(atBottom)
  }

  const merged = mergeSegments(segments)

  return (
    <div className="flex flex-col gap-2 w-full">
      {/* Persistent error banner — WebSocket disconnected > 10 s */}
      {wsDisconnected && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-700 dark:bg-red-950 dark:text-red-300"
        >
          <svg
            aria-hidden="true"
            className="h-4 w-4 shrink-0"
            fill="currentColor"
            viewBox="0 0 20 20"
          >
            <path
              fillRule="evenodd"
              d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z"
              clipRule="evenodd"
            />
          </svg>
          <span>
            <strong>Live transcription unavailable.</strong> The connection to
            the transcription service has been lost. Attempting to reconnect…
          </span>
        </div>
      )}

      {/* Non-blocking warning banner — stream reconnection failed after 3 attempts */}
      {streamReconnectFailed && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md border border-yellow-300 bg-yellow-50 px-4 py-3 text-sm text-yellow-800 dark:border-yellow-700 dark:bg-yellow-950 dark:text-yellow-300"
        >
          <svg
            aria-hidden="true"
            className="h-4 w-4 shrink-0"
            fill="currentColor"
            viewBox="0 0 20 20"
          >
            <path
              fillRule="evenodd"
              d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z"
              clipRule="evenodd"
            />
          </svg>
          <span>
            <strong>Audio stream reconnection failed</strong> after 3 attempts.
            Recording continues with the remaining stream.
          </span>
        </div>
      )}

      {/* Transcript scroll container */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="relative h-96 overflow-y-auto rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900"
      >
        {merged.length === 0 ? (
          <p className="text-sm text-zinc-400 dark:text-zinc-500 italic">
            Transcript will appear here once recording begins…
          </p>
        ) : (
          <ul className="space-y-3">
            {merged.map((segment, index) => {
              const key = segment.segmentId ?? `interim-${index}`

              if (!segment.isFinal) {
                // Interim segment: italic, reduced opacity
                return (
                  <li key={key} className="opacity-50 italic text-sm text-zinc-700 dark:text-zinc-300">
                    {segment.text}
                  </li>
                )
              }

              // Final segment: speaker label + wall-clock timestamp + text
              return (
                <li key={key} className="text-sm">
                  <div className="flex items-baseline gap-2">
                    <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                      {segment.speakerLabel}
                    </span>
                    <span className="text-xs text-zinc-400 dark:text-zinc-500 font-mono tabular-nums">
                      {formatWallClock(segment.startTimestamp)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-zinc-700 dark:text-zinc-300">
                    {segment.text}
                  </p>
                </li>
              )
            })}
          </ul>
        )}

        {/* Invisible anchor that we scroll into view */}
        <div ref={bottomAnchorRef} aria-hidden="true" />
      </div>

      {/* Scroll-back-to-bottom hint */}
      {!autoScroll && (
        <button
          type="button"
          onClick={() => {
            setAutoScroll(true)
            bottomAnchorRef.current?.scrollIntoView({ behavior: 'smooth' })
          }}
          className="self-center rounded-full border border-zinc-300 bg-white px-3 py-1 text-xs text-zinc-600 shadow-sm hover:bg-zinc-50 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700"
        >
          ↓ Scroll to latest
        </button>
      )}
    </div>
  )
}
