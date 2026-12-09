import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { DatabaseFilter } from './database-filter'

const FILLER_WORDS = [
  'um',
  'uh',
  'like',
  'you know',
  'so',
  'actually',
  'basically',
  'right',
] as const

// Words that merely contain fillers as substrings but must never be removed.
const SUBSTRING_WORDS = [
  'also',
  'righteous',
  'Umbrella',
  'some',
  'song',
  'somewhat',
  'insight',
  'homer',
] as const

// Clean filler-free words to interleave.
const CLEAN_WORDS = [
  'hello',
  'world',
  'meeting',
  'notes',
  'the',
  'and',
  'plan',
] as const

const randomCase = (s: string) =>
  s
    .split('')
    .map((c) => (Math.random() < 0.5 ? c.toLowerCase() : c.toUpperCase()))
    .join('')

const fillerArb = fc.constantFrom(...FILLER_WORDS).map(randomCase)
const safeWordArb = fc.constantFrom(...SUBSTRING_WORDS)
const cleanWordArb = fc.constantFrom(...CLEAN_WORDS)

const tokenArb = fc.oneof(fillerArb, safeWordArb, cleanWordArb)
const textArb = fc
  .array(tokenArb, { minLength: 1, maxLength: 20 })
  .map((tokens) => tokens.join(' '))

const isStandaloneFiller = (output: string, filler: string) =>
  new RegExp(`\\b${filler.replace(/\s+/g, '\\s+')}\\b`, 'i').test(output)

describe('Property 6: Filler Word Removal Is Whole-Word and Case-Insensitive', () => {
  // Validates: Requirements 3.5, 8.1
  it('no standalone filler survives removal and substring-containing words are preserved', () => {
    const filter = new DatabaseFilter('meeting-prop-6')

    fc.assert(
      fc.property(textArb, (input) => {
        const output = filter.removeFillerWords(input)
        const outputTokens = output.split(/\s+/).filter(Boolean)
        const inputTokens = input.split(' ')

        // No standalone filler word survives (case-insensitive, whole word).
        for (const filler of FILLER_WORDS) {
          expect(isStandaloneFiller(output, filler)).toBe(false)
        }

        // Substring-containing words and clean words are preserved.
        for (const token of inputTokens) {
          if (
            SUBSTRING_WORDS.includes(token as (typeof SUBSTRING_WORDS)[number]) ||
            CLEAN_WORDS.includes(token as (typeof CLEAN_WORDS)[number])
          ) {
            expect(outputTokens).toContain(token)
          }
        }
      }),
      { numRuns: 200 }
    )
  })
})
