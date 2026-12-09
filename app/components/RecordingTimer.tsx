'use client'

import { useEffect, useState } from 'react'

interface RecordingTimerProps {
  isRecording: boolean
}

function formatElapsed(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  return [hours, minutes, seconds]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

export default function RecordingTimer({ isRecording }: RecordingTimerProps) {
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    if (!isRecording) {
      setElapsed(0)
      return
    }

    const id = setInterval(() => {
      setElapsed((prev) => prev + 1)
    }, 1000)

    return () => clearInterval(id)
  }, [isRecording])

  return (
    <span
      className="font-mono text-sm tabular-nums text-gray-700"
      aria-label="Recording duration"
      aria-live="off"
    >
      {formatElapsed(elapsed)}
    </span>
  )
}
