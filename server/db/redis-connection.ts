/**
 * Shared ioredis connection for BullMQ and the VectorStore.
 *
 * The connection is created with `lazyConnect: true` so that importing this
 * module is safe without a running Redis instance (important for unit tests);
 * ioredis establishes the connection automatically when the first command is
 * issued (e.g. when BullMQ enqueues a job).
 *
 * The URL is taken from the REDIS_URL environment variable. Startup-time
 * validation of required variables happens in `lib/env.ts`; here we fall
 * back to the local default so imports never throw.
 */

import IORedis from 'ioredis'
import type { Redis } from 'ioredis'

const DEFAULT_REDIS_URL = 'redis://127.0.0.1:6379'

/**
 * Create a new Redis connection.
 *
 * `maxRetriesPerRequest: null` is required by BullMQ: BullMQ issues blocking
 * commands that must not be rejected by ioredis's per-request retry limit.
 */
export function createRedisConnection(url?: string): Redis {
  const connection = new IORedis(url ?? process.env.REDIS_URL ?? DEFAULT_REDIS_URL, {
    maxRetriesPerRequest: null,
    lazyConnect: true,
  })

  connection.on('error', (err) => {
    console.error('[Redis] connection error:', err.message)
  })

  return connection
}

/**
 * Shared Redis connection singleton used by the transcript queue, the
 * transcript worker, and the VectorStore.
 */
export const redisConnection: Redis = createRedisConnection()

/** Lazily resolve the shared connection (alias for DI-friendly consumers). */
export function getRedisConnection(): Redis {
  return redisConnection
}
