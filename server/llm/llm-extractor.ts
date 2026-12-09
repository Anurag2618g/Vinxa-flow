/**
 * LLMExtractor module
 *
 * Assembles a timestamped, speaker-labelled transcript and submits it to an
 * LLM API to generate structured meeting notes (summary, decisions, action
 * items). Retries up to 2 times on invalid/missing fields or non-200 HTTP
 * status before throwing.
 *
 * Requirements validated: 4.2 (transcript assembly), 4.3 (prompt +
 * API call), 4.4 (response validation), 4.7 (retry on invalid response).
 */

import type {
  TranscriptSegment,
  MeetingNotes,
  ActionItem,
} from '@/types/index'

/**
 * Raw shape expected from the LLM API response body.
 * The API follows the OpenAI chat-completions contract.
 */
interface LLMApiResponse {
  choices?: Array<{
    message?: {
      content?: string
    }
  }>
}

/**
 * Parsed JSON that the LLM should return.
 * Extra fields are allowed and will be ignored.
 */
export interface ParsedNotes {
  summary: string
  decisions: string[]
  actionItems: ActionItem[]
  [key: string]: unknown
}

/** Injectable fetch signature (compatible with globalThis.fetch). */
export type FetchLike = (
  input: string,
  init: RequestInit
) => Promise<Response>

/**
 * Parse `raw` as JSON and validate it contains the required fields.
 * Extra fields are permitted and do not cause rejection.
 *
 * Accepts iff:
 *   - Valid JSON
 *   - `summary` is a non-empty string
 *   - `decisions` is an array
 *   - `actionItems` is an array
 *
 * Action items are normalized: `owner` defaults to "Unassigned" when missing
 * or not a non-empty string; `context` defaults to "" when missing.
 * A bare-string action item is treated as `{ owner: "Unassigned", context: <string> }`.
 *
 * @throws {Error} with a descriptive message on any validation failure
 */
export function validateLLMResponse(raw: string): ParsedNotes {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`LLM response is not valid JSON: ${raw.slice(0, 200)}`)
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    throw new Error('LLM response JSON is not an object')
  }

  const obj = parsed as Record<string, unknown>

  if (typeof obj.summary !== 'string' || obj.summary.trim() === '') {
    throw new Error(
      'LLM response is missing a non-empty "summary" string field'
    )
  }

  if (!Array.isArray(obj.decisions)) {
    throw new Error('LLM response is missing a "decisions" array field')
  }

  if (!Array.isArray(obj.actionItems)) {
    throw new Error('LLM response is missing an "actionItems" array field')
  }

  const decisions = obj.decisions.map((d) =>
    typeof d === 'string' ? d : String(d)
  )

  const actionItems: ActionItem[] = obj.actionItems.map((item) => {
    if (typeof item === 'string') {
      return { owner: 'Unassigned', context: item }
    }
    if (typeof item === 'object' && item !== null) {
      const rec = item as Record<string, unknown>
      const owner =
        typeof rec.owner === 'string' && rec.owner.trim() !== ''
          ? rec.owner
          : 'Unassigned'
      const context = typeof rec.context === 'string' ? rec.context : ''
      return { owner, context }
    }
    return { owner: 'Unassigned', context: String(item) }
  })

  return { summary: obj.summary, decisions, actionItems }
}

export class LLMExtractor {
  private readonly apiKey: string
  private readonly model: string
  private readonly apiUrl: string
  private readonly fetchFn: FetchLike

  /**
   * All parameters are optional; each falls back to its environment
   * variable (LLM_API_KEY, LLM_MODEL, LLM_API_URL). The fetch function is
   * injectable for unit testing.
   */
  constructor(
    apiKey?: string,
    model?: string,
    apiUrl?: string,
    fetchFn?: FetchLike
  ) {
    this.apiKey = apiKey ?? process.env.LLM_API_KEY ?? ''
    this.model = model ?? process.env.LLM_MODEL ?? ''
    this.apiUrl = apiUrl ?? process.env.LLM_API_URL ?? ''

    if (!this.apiKey) throw new Error('LLM_API_KEY is required')
    if (!this.model) throw new Error('LLM_MODEL is required')
    if (!this.apiUrl) throw new Error('LLM_API_URL is required')

    this.fetchFn = fetchFn ?? ((input, init) => fetch(input, init))
  }

  /** Construct an LLMExtractor from environment variables. */
  static fromEnv(fetchFn?: FetchLike): LLMExtractor {
    return new LLMExtractor(undefined, undefined, undefined, fetchFn)
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Sort `segments` by `startTimestamp` ascending and format each line as:
   *   [HH:MM:SS] SpeakerLabel: text
   *
   * HH:MM:SS is derived from the Date's time-of-day hours/minutes/seconds,
   * zero-padded to two digits each.
   */
  assembleTranscript(segments: TranscriptSegment[]): string {
    const sorted = [...segments].sort(
      (a, b) => a.startTimestamp.getTime() - b.startTimestamp.getTime()
    )

    return sorted
      .map((seg) => {
        const ts = seg.startTimestamp
        const hh = String(ts.getHours()).padStart(2, '0')
        const mm = String(ts.getMinutes()).padStart(2, '0')
        const ss = String(ts.getSeconds()).padStart(2, '0')
        return `[${hh}:${mm}:${ss}] ${seg.speakerLabel}: ${seg.text}`
      })
      .join('\n')
  }

  /**
   * Build the structured JSON output prompt for the LLM.
   */
  buildPrompt(transcript: string): string {
    return (
      `You are a meeting note assistant. Analyze the following timestamped, ` +
      `speaker-labeled transcript and generate structured notes in JSON format.\n\n` +
      `Transcript:\n${transcript}\n\n` +
      `Generate a JSON object with these fields:\n` +
      `- summary: A concise executive summary (1-5000 characters)\n` +
      `- decisions: An array of key decisions made (max 100)\n` +
      `- actionItems: An array of objects with "owner" and "context" fields (max 100)\n\n` +
      `If no owner is mentioned for an action item, use "Unassigned".\n\n` +
      `Output only valid JSON, no markdown code blocks.`
    )
  }

  /**
   * Assemble the transcript, call the LLM API, validate the response, and
   * return a `MeetingNotes` object.  Retries up to 2 times on failure
   * (invalid JSON, missing required fields, or non-200 HTTP status).
   *
   * @throws {Error} after all retry attempts are exhausted
   */
  async extractNotes(
    transcript: TranscriptSegment[],
    meetingId: string
  ): Promise<MeetingNotes> {
    const assembled = this.assembleTranscript(transcript)
    const prompt = this.buildPrompt(assembled)

    const MAX_ATTEMPTS = 3 // 1 initial + 2 retries
    let lastError: Error = new Error(
      'Note generation failed: LLM extraction failed after all retries'
    )

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const parsed = await this.callLLM(prompt)
        return {
          meetingId,
          summary: parsed.summary,
          decisions: parsed.decisions,
          actionItems: parsed.actionItems,
        }
      } catch (err) {
        lastError =
          err instanceof Error
            ? err
            : new Error(`Note generation failed: ${String(err)}`)
      }
    }

    throw lastError
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * Perform one HTTP POST to the LLM API and return validated parsed notes.
   * Uses a 60-second AbortController timeout. Throws if the HTTP status is
   * not 200, the request times out, or the response body fails validation.
   */
  private async callLLM(prompt: string): Promise<ParsedNotes> {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 60_000)

    let response: Response
    try {
      response = await this.fetchFn(this.apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timeoutId)
    }

    if (!response.ok) {
      throw new Error(
        `LLM API returned HTTP ${response.status}: ${response.statusText}`
      )
    }

    const body = (await response.json()) as LLMApiResponse
    const content = body?.choices?.[0]?.message?.content

    if (typeof content !== 'string' || content.trim() === '') {
      throw new Error('LLM API response contained no message content')
    }

    return validateLLMResponse(content)
  }
}
