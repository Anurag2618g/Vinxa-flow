/**
 * NotesPage — Public read-only view of AI-generated meeting notes.
 *
 * Fetches meeting metadata, notes, and transcript by slug.
 * Calls notFound() (HTTP 404) when the slug doesn't match any meeting.
 *
 * Render order (Requirements 5.1, 5.2, 5.3, 5.4, 5.6):
 *   1. Meeting title, start time, end time
 *   2. Executive summary
 *   3. Decisions list
 *   4. Action items table (owner + context)
 *   5. Full timestamped transcript (collapsible <details>)
 *
 * Requirements: 5.1, 5.2, 5.3, 5.4, 5.6
 */

import { notFound } from 'next/navigation'
import { connectDB } from '@/server/db/connection'
import { MeetingStore } from '@/server/db/meeting-store'
import { CopyLinkButton } from './NotesView'
import type { TranscriptSegment, ActionItem } from '@/types'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatDate(date: Date): string {
  return date.toLocaleString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/**
 * Format a Date to [HH:MM:SS] relative to the meeting start, or as an
 * absolute wall-clock time when no base is available.
 */
function formatTimestamp(ts: Date, base: Date): string {
  const totalSeconds = Math.max(0, Math.floor((ts.getTime() - base.getTime()) / 1000))
  const hh = String(Math.floor(totalSeconds / 3600)).padStart(2, '0')
  const mm = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0')
  const ss = String(totalSeconds % 60).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

// ─── Page ─────────────────────────────────────────────────────────────────────

const meetingStore = new MeetingStore()

export default async function NotesPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params

  // Connect to MongoDB before any model operations.
  await connectDB()

  // Fetch meeting by slug — 404 if not found.
  const meeting = await meetingStore.getMeetingBySlug(slug)
  if (!meeting) notFound()

  // Fetch notes and transcript segments in parallel.
  const [notes, segments] = await Promise.all([
    meetingStore.getNotesBySlug(slug),
    meetingStore.getSegments(meeting.meetingId),
  ])

  // A meeting that exists but has no notes is still accessible —
  // we show metadata and transcript but skip the notes sections.
  const hasNotes = notes !== null

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 font-sans">
      <main className="w-full max-w-3xl mx-auto px-4 py-10 sm:px-8 flex flex-col gap-10">

        {/* ── 1. Meeting header ─────────────────────────────────────────── */}
        <header className="flex flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
              {meeting.title}
            </h1>
            <CopyLinkButton slug={slug} />
          </div>

          <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-zinc-500 dark:text-zinc-400">
            <div className="flex gap-1.5">
              <dt className="font-medium text-zinc-700 dark:text-zinc-300">Started</dt>
              <dd>
                <time dateTime={meeting.startTime.toISOString()}>
                  {formatDate(meeting.startTime)}
                </time>
              </dd>
            </div>
            {meeting.endTime && (
              <div className="flex gap-1.5">
                <dt className="font-medium text-zinc-700 dark:text-zinc-300">Ended</dt>
                <dd>
                  <time dateTime={meeting.endTime.toISOString()}>
                    {formatDate(meeting.endTime)}
                  </time>
                </dd>
              </div>
            )}
          </dl>
        </header>

        {/* ── 2. Executive summary ──────────────────────────────────────── */}
        {hasNotes && (
          <section aria-labelledby="summary-heading">
            <h2
              id="summary-heading"
              className="text-lg font-semibold text-zinc-900 dark:text-zinc-50 mb-3"
            >
              Summary
            </h2>
            <p className="text-sm leading-relaxed text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
              {notes!.summary}
            </p>
          </section>
        )}

        {/* ── 3. Decisions list ─────────────────────────────────────────── */}
        {hasNotes && notes!.decisions.length > 0 && (
          <section aria-labelledby="decisions-heading">
            <h2
              id="decisions-heading"
              className="text-lg font-semibold text-zinc-900 dark:text-zinc-50 mb-3"
            >
              Decisions
            </h2>
            <ul className="flex flex-col gap-2">
              {notes!.decisions.map((decision, i) => (
                <li
                  key={i}
                  className="flex gap-3 text-sm text-zinc-700 dark:text-zinc-300"
                >
                  <span
                    aria-hidden="true"
                    className="mt-0.5 shrink-0 h-5 w-5 rounded-full bg-indigo-100 dark:bg-indigo-900 text-indigo-700 dark:text-indigo-300 flex items-center justify-center text-xs font-semibold"
                  >
                    {i + 1}
                  </span>
                  <span>{decision}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* ── 4. Action items table ─────────────────────────────────────── */}
        {hasNotes && notes!.actionItems.length > 0 && (
          <section aria-labelledby="action-items-heading">
            <h2
              id="action-items-heading"
              className="text-lg font-semibold text-zinc-900 dark:text-zinc-50 mb-3"
            >
              Action Items
            </h2>
            <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
              <table className="min-w-full text-sm">
                <thead className="bg-zinc-100 dark:bg-zinc-900">
                  <tr>
                    <th
                      scope="col"
                      className="py-2.5 px-4 text-left font-semibold text-zinc-700 dark:text-zinc-300 w-40"
                    >
                      Owner
                    </th>
                    <th
                      scope="col"
                      className="py-2.5 px-4 text-left font-semibold text-zinc-700 dark:text-zinc-300"
                    >
                      Context
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {notes!.actionItems.map((item: ActionItem, i: number) => (
                    <tr
                      key={i}
                      className="bg-white dark:bg-zinc-950 hover:bg-zinc-50 dark:hover:bg-zinc-900 transition-colors"
                    >
                      <td className="py-2.5 px-4 font-medium text-zinc-800 dark:text-zinc-200 align-top">
                        {item.owner}
                      </td>
                      <td className="py-2.5 px-4 text-zinc-600 dark:text-zinc-400 align-top">
                        {item.context}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* ── 5. Full transcript (collapsible) ──────────────────────────── */}
        {segments.length > 0 && (
          <section aria-labelledby="transcript-heading">
            <details className="group rounded-lg border border-zinc-200 dark:border-zinc-800 overflow-hidden">
              <summary
                id="transcript-heading"
                className="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 bg-zinc-100 dark:bg-zinc-900 hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors select-none list-none"
              >
                <span className="text-sm font-semibold text-zinc-700 dark:text-zinc-300">
                  Full Transcript
                  <span className="ml-2 text-xs font-normal text-zinc-400 dark:text-zinc-500">
                    ({segments.length} segment{segments.length !== 1 ? 's' : ''})
                  </span>
                </span>
                {/* Chevron rotates when open */}
                <svg
                  className="h-4 w-4 text-zinc-500 dark:text-zinc-400 transition-transform group-open:rotate-180"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path
                    fillRule="evenodd"
                    d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
                    clipRule="evenodd"
                  />
                </svg>
              </summary>

              <ol className="divide-y divide-zinc-100 dark:divide-zinc-800/60 bg-white dark:bg-zinc-950">
                {segments.map((seg: TranscriptSegment, i: number) => (
                  <li key={seg.segmentId ?? i} className="flex gap-3 px-4 py-2.5 text-sm">
                    <span className="shrink-0 font-mono text-xs text-zinc-400 dark:text-zinc-500 pt-0.5 w-20">
                      [{formatTimestamp(seg.startTimestamp, meeting.startTime)}]
                    </span>
                    <span className="text-zinc-700 dark:text-zinc-300">
                      <span className="font-medium text-zinc-900 dark:text-zinc-100">
                        {seg.speakerLabel}:
                      </span>{' '}
                      {seg.text}
                    </span>
                  </li>
                ))}
              </ol>
            </details>
          </section>
        )}

        {/* Empty state when there are no notes and no transcript yet */}
        {!hasNotes && segments.length === 0 && (
          <p className="text-sm text-zinc-500 dark:text-zinc-400 italic">
            Notes and transcript are still being processed. Check back shortly.
          </p>
        )}

      </main>
    </div>
  )
}
