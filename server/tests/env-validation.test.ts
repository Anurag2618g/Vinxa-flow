/**
 * Tests for lib/env.ts environment variable validation.
 *
 * Two layers:
 * 1. Unit tests call the pure `validateEnv(vars)` function in-process with
 *    subsets of variables and assert which names it reports as missing.
 * 2. Integration tests spawn `node --experimental-strip-types` on
 *    `server/tests/fixtures/validate-env.ts` (which invokes the real
 *    `ensureEnvValidated()` startup entry point) with controlled env vars,
 *    and assert exit code 1 and each missing variable name in stderr.
 *
 * Validates: Requirements 9.4
 */

import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { join, dirname } from 'path'
import { describe, it, expect } from 'vitest'
import { validateEnv, REQUIRED_ENV_VAR_NAMES } from '../../lib/env'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const FIXTURE = join(HERE, 'fixtures', 'validate-env.ts')

const ALL_REQUIRED = [...REQUIRED_ENV_VAR_NAMES]

/** Builds an env object with all required vars set to dummy values, minus the ones in `omit`. */
function envWith(omit: string[]): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env }

  for (const key of ALL_REQUIRED) {
    base[key] = `test_value_for_${key}`
  }

  for (const key of omit) {
    delete base[key]
  }

  return base
}

/** Runs the fixture with the given env and returns its exit code and stderr. */
function runStartup(
  env: NodeJS.ProcessEnv
): { exitCode: number; stderr: string; stdout: string } {
  const result = spawnSync(
    process.execPath,
    ['--experimental-strip-types', FIXTURE],
    {
      cwd: ROOT,
      env,
      encoding: 'utf8',
      timeout: 15_000,
    }
  )

  return {
    exitCode: result.status ?? -1,
    stderr: result.stderr ?? '',
    stdout: result.stdout ?? '',
  }
}

describe('validateEnv(vars) — pure function', () => {
  it('returns null when every required variable is present', () => {
    const vars: Record<string, string> = {}
    for (const key of ALL_REQUIRED) vars[key] = `value_${key}`
    expect(validateEnv(vars)).toBeNull()
  })

  it('returns every missing name when no variables are provided', () => {
    const missing = validateEnv({})
    expect(missing).not.toBeNull()
    expect([...missing!].sort()).toEqual([...ALL_REQUIRED].sort())
  })

  it('names MONGODB_URI when only it is missing', () => {
    const vars: Record<string, string> = {}
    for (const key of ALL_REQUIRED) vars[key] = `value_${key}`
    delete vars.MONGODB_URI
    expect(validateEnv(vars)).toEqual(['MONGODB_URI'])
  })

  it('names all members of an arbitrary missing subset', () => {
    const missing = ['STT_WEBSOCKET_URL', 'LLM_API_KEY', 'NEXT_PUBLIC_APP_URL']
    const vars: Record<string, string> = {}
    for (const key of ALL_REQUIRED) vars[key] = `value_${key}`
    for (const key of missing) delete vars[key]

    const reported = validateEnv(vars)
    expect(reported).not.toBeNull()
    for (const key of missing) {
      expect(reported).toContain(key)
    }
    // Present variables are never reported
    for (const key of ALL_REQUIRED.filter((k) => !missing.includes(k))) {
      expect(reported).not.toContain(key)
    }
  })

  it('treats an empty-string value as missing', () => {
    const vars: Record<string, string> = {}
    for (const key of ALL_REQUIRED) vars[key] = `value_${key}`
    vars.LLM_MODEL = ''
    expect(validateEnv(vars)).toEqual(['LLM_MODEL'])
  })
})

describe('ensureEnvValidated() — startup integration', () => {
  it('exits 0 and reports success when all required variables are present', () => {
    const { exitCode, stdout } = runStartup(envWith([]))
    expect(exitCode).toBe(0)
    expect(stdout).toContain('VALIDATION_PASSED')
  })

  it('exits 1 and names MONGODB_URI in stderr when it is missing', () => {
    const { exitCode, stderr } = runStartup(envWith(['MONGODB_URI']))
    expect(exitCode).toBe(1)
    expect(stderr).toContain('MONGODB_URI')
  })

  it('exits 1 and names REDIS_URL in stderr when it is missing', () => {
    const { exitCode, stderr } = runStartup(envWith(['REDIS_URL']))
    expect(exitCode).toBe(1)
    expect(stderr).toContain('REDIS_URL')
  })

  it('exits 1 and names STT_WEBSOCKET_URL in stderr when it is missing', () => {
    const { exitCode, stderr } = runStartup(envWith(['STT_WEBSOCKET_URL']))
    expect(exitCode).toBe(1)
    expect(stderr).toContain('STT_WEBSOCKET_URL')
  })

  it('exits 1 and names STT_API_KEY in stderr when it is missing', () => {
    const { exitCode, stderr } = runStartup(envWith(['STT_API_KEY']))
    expect(exitCode).toBe(1)
    expect(stderr).toContain('STT_API_KEY')
  })

  it('exits 1 and names LLM_API_KEY in stderr when it is missing', () => {
    const { exitCode, stderr } = runStartup(envWith(['LLM_API_KEY']))
    expect(exitCode).toBe(1)
    expect(stderr).toContain('LLM_API_KEY')
  })

  it('exits 1 and names LLM_API_URL in stderr when it is missing', () => {
    const { exitCode, stderr } = runStartup(envWith(['LLM_API_URL']))
    expect(exitCode).toBe(1)
    expect(stderr).toContain('LLM_API_URL')
  })

  it('exits 1 and names LLM_MODEL in stderr when it is missing', () => {
    const { exitCode, stderr } = runStartup(envWith(['LLM_MODEL']))
    expect(exitCode).toBe(1)
    expect(stderr).toContain('LLM_MODEL')
  })

  it('exits 1 and names NEXT_PUBLIC_APP_URL in stderr when it is missing', () => {
    const { exitCode, stderr } = runStartup(envWith(['NEXT_PUBLIC_APP_URL']))
    expect(exitCode).toBe(1)
    expect(stderr).toContain('NEXT_PUBLIC_APP_URL')
  })

  it('exits 1 and names all missing variables when several are absent', () => {
    const missing = ['MONGODB_URI', 'LLM_API_KEY', 'NEXT_PUBLIC_APP_URL']
    const { exitCode, stderr } = runStartup(envWith(missing))
    expect(exitCode).toBe(1)
    for (const key of missing) {
      expect(stderr).toContain(key)
    }
  })

  it('exits 1 and names every variable when all are absent', () => {
    const { exitCode, stderr } = runStartup(envWith(ALL_REQUIRED))
    expect(exitCode).toBe(1)
    for (const key of ALL_REQUIRED) {
      expect(stderr).toContain(key)
    }
  })

  it('does not report present variables as missing in stderr', () => {
    const missing = ['MONGODB_URI']
    const { stderr } = runStartup(envWith(missing))
    for (const key of ALL_REQUIRED.filter((k) => !missing.includes(k))) {
      expect(stderr).not.toContain(
        `Missing required environment variable: ${key}`
      )
    }
  })
})
