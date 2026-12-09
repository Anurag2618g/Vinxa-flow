/**
 * Property 18: Missing Environment Variables Cause Descriptive Startup Failure
 *
 * For any non-empty subset of required environment variables removed from the
 * env source, the validation module must:
 *   1. Report each missing variable name (and only the missing ones).
 *   2. Return a non-null result (signalling failure) so the caller can exit.
 *
 * We test the pure `validateEnv(vars)` function, which is the core of
 * `ensureEnvValidated()`. Because it is pure we can verify these properties
 * without spawning a subprocess or mocking `process.exit`.
 *
 * Validates: Requirements 9.4
 */

import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { validateEnv, REQUIRED_ENV_VAR_NAMES } from '../../lib/env'

const ALL_VARS = [...REQUIRED_ENV_VAR_NAMES]

/** Build an env record with all required vars set to non-empty dummy values. */
function fullEnv(): Record<string, string> {
  return Object.fromEntries(ALL_VARS.map((k) => [k, `test_value_${k}`]))
}

/**
 * Arbitrary that generates a non-empty subset of `ALL_VARS` indices.
 * We work with indices so we can easily reconstruct both the removed set and
 * the remaining set.
 */
const nonEmptySubsetArb = fc
  .subarray(ALL_VARS, { minLength: 1 })
  .filter((s) => s.length > 0)

describe('Property 18: Missing Environment Variables Cause Descriptive Startup Failure', () => {
  it('validateEnv reports every missing variable and only missing variables', () => {
    fc.assert(
      fc.property(nonEmptySubsetArb, (missingVars) => {
        const env = fullEnv()

        // Remove the generated subset from the env.
        for (const key of missingVars) {
          delete env[key]
        }

        const result = validateEnv(env)

        // 1. Must be non-null — the caller must receive a failure signal.
        expect(result).not.toBeNull()

        const reported = result!

        // 2. Every missing variable name must appear in the report.
        for (const key of missingVars) {
          expect(reported).toContain(key)
        }

        // 3. Present variables must NOT appear in the report.
        const presentVars = ALL_VARS.filter((k) => !missingVars.includes(k))
        for (const key of presentVars) {
          expect(reported).not.toContain(key)
        }

        // 4. The report length equals the number of missing variables exactly.
        expect(reported).toHaveLength(missingVars.length)
      }),
      { numRuns: 200 }
    )
  })

  it('validateEnv returns null (no failure) when all required variables are present', () => {
    // Sanity check: the full env must always pass.
    expect(validateEnv(fullEnv())).toBeNull()
  })

  it('validateEnv treats empty-string values as missing', () => {
    fc.assert(
      fc.property(nonEmptySubsetArb, (emptyVars) => {
        const env = fullEnv()

        // Set the chosen subset to empty strings instead of deleting them.
        for (const key of emptyVars) {
          env[key] = ''
        }

        const result = validateEnv(env)

        expect(result).not.toBeNull()

        for (const key of emptyVars) {
          expect(result!).toContain(key)
        }
      }),
      { numRuns: 200 }
    )
  })
})
