/**
 * Environment variable validation.
 *
 * - `validateEnv(vars)` is a PURE function: given a record of variable
 *   name -> value, it returns the list of missing required variable names,
 *   or `null` when everything is present. It has no side effects, which
 *   makes it directly unit-testable.
 *
 * - `ensureEnvValidated()` is the startup entry point: it runs the
 *   validation once (guarded against double invocation), writes a
 *   descriptive message to stderr for every missing variable, and exits
 *   the process with code 1 if any are absent. Call it at the very top of
 *   `server.ts`, before `app.prepare()` or any external connection is
 *   opened.
 */

/** Environment variable names the server refuses to start without. */
export const REQUIRED_ENV_VAR_NAMES: readonly string[] = [
  'MONGODB_URI',
  'REDIS_URL',
  'STT_WEBSOCKET_URL',
  'STT_API_KEY',
  'LLM_API_KEY',
  'LLM_API_URL',
  'LLM_MODEL',
  'NEXT_PUBLIC_APP_URL',
] as const

const REQUIRED_ENV_VARS: Record<string, string> = {
  MONGODB_URI: 'MongoDB Atlas connection string',
  REDIS_URL: 'Redis connection URL (BullMQ queue backend and Vector Store)',
  STT_WEBSOCKET_URL: 'Speech-to-Text service WebSocket endpoint',
  STT_API_KEY: 'Speech-to-Text service API key',
  LLM_API_KEY: 'LLM provider API key',
  LLM_API_URL: 'LLM provider base URL',
  LLM_MODEL: 'LLM model identifier',
  NEXT_PUBLIC_APP_URL: 'Next.js public application URL',
}

export type EnvSource = Record<string, string | undefined>

/**
 * Pure validation: returns the names of all missing required variables,
 * or `null` if every required variable has a non-empty value.
 */
export function validateEnv(vars: EnvSource): string[] | null {
  const missing = REQUIRED_ENV_VAR_NAMES.filter((key) => !vars[key])

  return missing.length > 0 ? missing : null
}

/** Whether `ensureEnvValidated()` has already run in this process. */
let envValidated = false

/**
 * Startup entry point. Validates `process.env` exactly once, writes each
 * missing variable name (and its description) to stderr, and exits with
 * code 1 when anything is missing. Safe to call multiple times.
 */
export function ensureEnvValidated(): void {
  if (envValidated) return
  envValidated = true

  const missing = validateEnv(process.env as EnvSource)
  if (missing === null) return

  for (const key of missing) {
    process.stderr.write(
      `[env] Missing required environment variable: ${key} — ${REQUIRED_ENV_VARS[key]}\n`
    )
  }

  process.exit(1)
}
