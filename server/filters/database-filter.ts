import { createHash, randomUUID } from 'crypto'
import type {
  FilterResult,
  FilteredTranscriptSegment,
  TranscriptSegment,
} from '../../types/index'

const FILLER_WORDS = [
  'you know', // multi-word first to avoid partial matches
  'actually',
  'basically',
  'right',
  'like',
  'um',
  'uh',
  'so',
]

// Build a single regex that removes all filler words as whole words, case-insensitively.
// Multi-word fillers (e.g. "you know") are matched with \b on each end.
// After removal, surrounding whitespace may leave double-spaces which normalizeWhitespace cleans up.
const FILLER_REGEX = new RegExp(
  FILLER_WORDS.map((w) => `\\b${w.replace(/\s+/g, '\\s+')}\\b`).join('|'),
  'gi'
)

export class DatabaseFilter {
  private readonly meetingId: string
  private readonly seenHashes: Set<string>

  constructor(meetingId: string) {
    this.meetingId = meetingId
    this.seenHashes = new Set()
  }

  removeFillerWords(text: string): string {
    return text.replace(FILLER_REGEX, '')
  }

  normalizeWhitespace(text: string): string {
    return text.replace(/\s+/g, ' ').trim()
  }

  async isDuplicate(normalizedText: string): Promise<boolean> {
    const hash = createHash('sha256').update(normalizedText).digest('hex')
    const key = `${this.meetingId}:${hash}` // scope dedup to this meeting
    if (this.seenHashes.has(key)) {
      return true
    }
    this.seenHashes.add(key)
    return false
  }

  async filter(segment: TranscriptSegment): Promise<FilterResult> {
    // 1. Confidence threshold
    if (segment.confidence < 0.6) {
      return { accepted: false, rejectionReason: 'low_confidence' }
    }

    // 2. Filler word removal + whitespace normalization
    const normalized = this.normalizeWhitespace(
      this.removeFillerWords(segment.text)
    )

    // 3. Empty text check
    if (normalized.length === 0) {
      return { accepted: false, rejectionReason: 'empty_text' }
    }

    // 4. Duplicate check (scoped to this meeting)
    if (await this.isDuplicate(normalized)) {
      return { accepted: false, rejectionReason: 'duplicate' }
    }

    const filtered: FilteredTranscriptSegment = {
      segmentId: segment.segmentId ?? randomUUID(),
      meetingId: segment.meetingId,
      speakerLabel: segment.speakerLabel,
      startTimestamp: segment.startTimestamp,
      text: normalized,
      confidence: segment.confidence,
    }

    return { accepted: true, segment: filtered }
  }

  serialize(segment: FilteredTranscriptSegment): string {
    const obj = {
      confidence: segment.confidence,
      meetingId: segment.meetingId,
      segmentId: segment.segmentId,
      text: segment.text,
    }
    // Alphabetically sorted keys, no whitespace between tokens.
    return JSON.stringify(obj, Object.keys(obj).sort())
  }
}
