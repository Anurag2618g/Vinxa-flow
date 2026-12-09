'use client'

import { useState } from 'react'

interface CopyLinkButtonProps {
  slug: string
}

/**
 * CopyLinkButton — Copies the full `/notes/[slug]` URL to the clipboard.
 *
 * On success the button label changes to "Copied!" for 2 seconds (within the
 * 1–3 s range specified by Requirements 5.5, 5.7) before reverting to
 * "Copy Link".  On failure a brief error label is shown.
 *
 * Requirements: 5.5, 5.7
 */
export function CopyLinkButton({ slug }: CopyLinkButtonProps) {
  type ButtonState = 'idle' | 'copied' | 'error'
  const [state, setState] = useState<ButtonState>('idle')

  async function handleClick() {
    const url = `${window.location.origin}/notes/${slug}`
    try {
      await navigator.clipboard.writeText(url)
      setState('copied')
      setTimeout(() => setState('idle'), 2000)
    } catch {
      setState('error')
      setTimeout(() => setState('idle'), 2000)
    }
  }

  const label =
    state === 'copied' ? 'Copied!' : state === 'error' ? 'Failed to copy' : 'Copy Link'

  const colorClasses =
    state === 'copied'
      ? 'bg-green-600 hover:bg-green-700 focus-visible:outline-green-600'
      : state === 'error'
        ? 'bg-red-600 hover:bg-red-700 focus-visible:outline-red-600'
        : 'bg-indigo-600 hover:bg-indigo-700 focus-visible:outline-indigo-600'

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-live="polite"
      className={[
        'inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white shadow-sm',
        'transition-colors focus-visible:outline-2 focus-visible:outline-offset-2',
        colorClasses,
      ].join(' ')}
    >
      {state === 'copied' ? (
        /* Checkmark icon */
        <svg
          className="h-4 w-4"
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            fillRule="evenodd"
            d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z"
            clipRule="evenodd"
          />
        </svg>
      ) : (
        /* Link icon */
        <svg
          className="h-4 w-4"
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M12.232 4.232a2.5 2.5 0 0 1 3.536 3.536l-1.225 1.224a.75.75 0 0 0 1.061 1.06l1.224-1.224a4 4 0 0 0-5.656-5.656l-3 3a4 4 0 0 0 .225 5.865.75.75 0 0 0 .977-1.138 2.5 2.5 0 0 1-.142-3.667l3-3Z" />
          <path d="M11.603 7.963a.75.75 0 0 0-.977 1.138 2.5 2.5 0 0 1 .142 3.667l-3 3a2.5 2.5 0 0 1-3.536-3.536l1.225-1.224a.75.75 0 0 0-1.061-1.06l-1.224 1.224a4 4 0 1 0 5.656 5.656l3-3a4 4 0 0 0-.225-5.865Z" />
        </svg>
      )}
      {label}
    </button>
  )
}
