import { render, cleanup, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RecordingTimer from './RecordingTimer'

/** Returns the timer's displayed text for the most recently rendered component. */
function timerText(container: HTMLElement): string {
  const el = container.querySelector('[aria-label="Recording duration"]')
  if (!el) throw new Error('RecordingTimer element not found')
  return el.textContent ?? ''
}

describe('RecordingTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('displays 00:00:00 when not recording', () => {
    const { container } = render(<RecordingTimer isRecording={false} />)
    expect(timerText(container)).toBe('00:00:00')
  })

  it('starts at 00:00:00 when recording begins', () => {
    const { container } = render(<RecordingTimer isRecording={true} />)
    expect(timerText(container)).toBe('00:00:00')
  })

  it('increments every second while recording', () => {
    const { container } = render(<RecordingTimer isRecording={true} />)

    act(() => { vi.advanceTimersByTime(1000) })
    expect(timerText(container)).toBe('00:00:01')

    act(() => { vi.advanceTimersByTime(1000) })
    expect(timerText(container)).toBe('00:00:02')

    act(() => { vi.advanceTimersByTime(58000) })
    expect(timerText(container)).toBe('00:01:00')
  })

  it('formats hours correctly', () => {
    const { container } = render(<RecordingTimer isRecording={true} />)

    act(() => { vi.advanceTimersByTime(3600 * 1000) })
    expect(timerText(container)).toBe('01:00:00')
  })

  it('resets to 00:00:00 when recording stops', () => {
    const { container, rerender } = render(<RecordingTimer isRecording={true} />)

    act(() => { vi.advanceTimersByTime(5000) })
    expect(timerText(container)).toBe('00:00:05')

    rerender(<RecordingTimer isRecording={false} />)
    expect(timerText(container)).toBe('00:00:00')
  })

  it('does not advance while not recording', () => {
    const { container } = render(<RecordingTimer isRecording={false} />)

    act(() => { vi.advanceTimersByTime(10000) })
    expect(timerText(container)).toBe('00:00:00')
  })

  it('restarts from zero when recording starts again after stopping', () => {
    const { container, rerender } = render(<RecordingTimer isRecording={true} />)

    act(() => { vi.advanceTimersByTime(3000) })
    expect(timerText(container)).toBe('00:00:03')

    rerender(<RecordingTimer isRecording={false} />)
    rerender(<RecordingTimer isRecording={true} />)

    act(() => { vi.advanceTimersByTime(1000) })
    expect(timerText(container)).toBe('00:00:01')
  })
})
