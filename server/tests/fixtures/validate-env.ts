/**
 * Integration fixture for the env-validation tests.
 *
 * Runs the real startup entry point `ensureEnvValidated()` with whatever
 * environment it was spawned with. If validation passes it prints
 * `VALIDATION_PASSED` and exits 0; if any variable is missing the
 * validation itself writes to stderr and exits 1.
 */
import { ensureEnvValidated } from '../../../lib/env.ts'

ensureEnvValidated()

console.log('VALIDATION_PASSED')
