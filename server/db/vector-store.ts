/**
 * VectorStore — Redis Stack integration for semantic transcript search.
 *
 * Stores filtered TranscriptSegments alongside their OpenAI vector embeddings
 * in Redis Stack (using the JSON data type + RediSearch index) so that
 * past meeting content can be retrieved via KNN vector similarity search.
 *
 * Key layout:    transcript:{segmentId}
 * Search index:  idx:transcripts  (created on construction if absent)
 */

import type { Redis } from 'ioredis'
import type { FilteredTranscriptSegment } from '@/types/index'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Minimal client interface for an embeddings API (OpenAI-compatible).
 * Injectable so tests can supply a deterministic fake implementation.
 */
export interface EmbeddingsClient {
  createEmbedding(text: string): Promise<number[]>
}

/** Default embeddings client backed by the OpenAI REST API. */
class OpenAIEmbeddingsClient implements EmbeddingsClient {
  constructor(
    private readonly apiKey: string,
    private readonly model = 'text-embedding-ada-002',
    private readonly url = 'https://api.openai.com/v1/embeddings'
  ) {}

  async createEmbedding(text: string): Promise<number[]> {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: this.model,
        input: text,
      }),
    })

    if (!response.ok) {
      const body = await response.text()
      throw new Error(
        `OpenAI embeddings API error (HTTP ${response.status}): ${body}`
      )
    }

    const json = (await response.json()) as OpenAIEmbeddingResponse
    return json.data[0].embedding
  }
}

/** Constructor options for VectorStore. */
export interface VectorStoreOptions {
  /**
   * Redis client instance. If omitted, the shared connection from
   * `server/db/redis-connection.ts` is resolved lazily on first use
   * (keeps this module import-safe without a running Redis).
   */
  redis?: Redis
  /**
   * Embeddings API client. Defaults to the OpenAI
   * `text-embedding-ada-002` REST client using `LLM_API_KEY`.
   * Inject a fake for testing.
   */
  embeddingsClient?: EmbeddingsClient
}

/**
 * Shape of a document stored in Redis under `transcript:{segmentId}`.
 */
export interface VectorDocument {
  segmentId: string
  meetingId: string
  speakerLabel: string
  /** Unix timestamp in milliseconds */
  startTimestamp: number
  text: string
  /** Segment confidence (0–1) — preserved for round-trip */
  confidence?: number
  /** 1536-dimensional float32 embedding from OpenAI text-embedding-ada-002 */
  vector: number[]
}

/** Raw response from the OpenAI Embeddings API */
interface OpenAIEmbeddingResponse {
  data: Array<{
    embedding: number[]
    index: number
    object: string
  }>
  model: string
  object: string
  usage: {
    prompt_tokens: number
    total_tokens: number
  }
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const INDEX_NAME = 'idx:transcripts'
const KEY_PREFIX = 'transcript:'
const EMBEDDING_DIM = 1536
const DEFAULT_SEARCH_LIMIT = 10

// ---------------------------------------------------------------------------
// VectorStore
// ---------------------------------------------------------------------------

export class VectorStore {
  private redis: Redis | null
  private readonly embeddings: EmbeddingsClient

  constructor(options: VectorStoreOptions = {}) {
    this.redis = options.redis ?? null
    this.embeddings =
      options.embeddingsClient ??
      new OpenAIEmbeddingsClient(
        process.env.LLM_API_KEY ?? '',
        'text-embedding-ada-002'
      )

    // Fire-and-forget: attempt to create the search index; ignore if it
    // already exists (error code is "Index already exists").
    this._ensureIndex().catch((err: Error) => {
      if (!err.message.includes('Index already exists')) {
        console.error('[VectorStore] Failed to create search index:', err)
      }
    })
  }

  /**
   * Resolves the Redis client, lazily falling back to the shared
   * `redis-connection` singleton when no instance was injected.
   */
  private async client(): Promise<Redis> {
    if (this.redis) return this.redis
    const { redisConnection } = await import('./redis-connection')
    this.redis = redisConnection
    return redisConnection
  }

  /** Raw Redis command invocation (ioredis `call`). */
  private async redisCall(
    ...args: [string, ...unknown[]]
  ): Promise<unknown> {
    const redis = await this.client()
    return (redis as unknown as {
      call: (...a: unknown[]) => Promise<unknown>
    }).call(...args)
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Returns the 1536-dimensional embedding for `text` from the OpenAI
   * `text-embedding-ada-002` model.
   */
  async getEmbedding(text: string): Promise<number[]> {
    const vector = await this.embeddings.createEmbedding(text)
    if (vector.length !== EMBEDDING_DIM) {
      throw new Error(
        `Expected ${EMBEDDING_DIM}-dimensional embedding, got ${vector.length}`
      )
    }
    return vector
  }

  /**
   * Persists a filtered segment and its pre-computed embedding to Redis Stack.
   *
   * Key: `transcript:{segmentId}`
   * Value: JSON-serialized VectorDocument (including the full float32 vector)
   */
  async saveSegment(
    segment: FilteredTranscriptSegment,
    embedding: number[]
  ): Promise<void> {
    if (embedding.length !== EMBEDDING_DIM) {
      throw new Error(
        `[VectorStore] Embedding for segment ${segment.segmentId} must have ` +
          `${EMBEDDING_DIM} dimensions, got ${embedding.length}`
      )
    }

    const doc: VectorDocument = {
      segmentId: segment.segmentId,
      meetingId: segment.meetingId,
      speakerLabel: segment.speakerLabel,
      startTimestamp: segment.startTimestamp instanceof Date
        ? segment.startTimestamp.getTime()
        : Number(segment.startTimestamp),
      text: segment.text,
      confidence: segment.confidence,
      vector: embedding,
    }

    const key = `${KEY_PREFIX}${segment.segmentId}`
    // JSON.SET key $ <value>
    await this.redisCall('JSON.SET', key, '$', JSON.stringify(doc))
  }

  /**
   * Performs a KNN vector-similarity search against `idx:transcripts`.
   *
   * @param query     Natural-language query string; embedded on the fly.
   * @param meetingId Optional filter — restricts results to a single meeting.
   * @param limit     Maximum number of results to return (default 10).
   */
  async searchSemantic(
    query: string,
    meetingId?: string,
    limit: number = DEFAULT_SEARCH_LIMIT
  ): Promise<FilteredTranscriptSegment[]> {
    const queryEmbedding = await this.getEmbedding(query)

    // Encode the float32 vector as a little-endian binary buffer for Redis
    const vectorBuffer = float32ArrayToBuffer(queryEmbedding)

    // Build the FT.SEARCH query string
    // When a meetingId filter is provided, combine a TAG filter with the KNN clause.
    const knnClause = `KNN ${limit} @vector $vec`
    const searchQuery = meetingId
      ? `(@meetingId:{${escapeTag(meetingId)}})=>[${knnClause}]`
      : `(*)=>[${knnClause}]`

    const rawResult = (await this.redisCall(
      'FT.SEARCH',
      INDEX_NAME,
      searchQuery,
      'PARAMS',
      '2',
      'vec',
      vectorBuffer,
      'DIALECT',
      '2',
      'LIMIT',
      '0',
      String(limit)
    )) as unknown[]

    return parseSearchResults(rawResult)
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  /**
   * Creates the RediSearch index for transcript documents.
   * Throws if creation fails for any reason other than "already exists".
   */
  private async _ensureIndex(): Promise<void> {
    await this.redisCall(
      'FT.CREATE',
      INDEX_NAME,
      'ON', 'JSON',
      'PREFIX', '1', KEY_PREFIX,
      'SCHEMA',
      '$.segmentId',      'AS', 'segmentId',      'TAG',
      '$.meetingId',      'AS', 'meetingId',      'TAG',
      '$.speakerLabel',   'AS', 'speakerLabel',   'TEXT',
      '$.startTimestamp', 'AS', 'startTimestamp', 'NUMERIC', 'SORTABLE',
      '$.text',           'AS', 'text',           'TEXT',
      '$.vector',         'AS', 'vector',         'VECTOR', 'FLAT',
        '6',
        'TYPE',            'FLOAT32',
        'DIM',             String(EMBEDDING_DIM),
        'DISTANCE_METRIC', 'COSINE'
    )
  }
}

// ---------------------------------------------------------------------------
// Module-level helpers
// ---------------------------------------------------------------------------

/**
 * Encodes an array of JavaScript numbers as a little-endian Float32 Buffer,
 * which is the wire format expected by Redis Vector FLAT/HNSW fields.
 */
function float32ArrayToBuffer(values: number[]): Buffer {
  const buf = Buffer.allocUnsafe(values.length * 4)
  for (let i = 0; i < values.length; i++) {
    buf.writeFloatLE(values[i], i * 4)
  }
  return buf
}

/**
 * Escapes characters that have special meaning inside a RediSearch TAG query.
 * See: https://redis.io/docs/stack/search/reference/query_syntax/
 */
function escapeTag(value: string): string {
  // Characters that need escaping in TAG filters
  return value.replace(/[,.<>{}[\]"':;!@#$%^&*()\-+=~|]/g, '\\$&')
}

/**
 * Parses the flat array returned by FT.SEARCH into an array of
 * `FilteredTranscriptSegment` objects.
 *
 * FT.SEARCH returns:
 *   [ totalCount, key1, [field, value, ...], key2, [...], ... ]
 *
 * With ON JSON the field array contains a single entry:
 *   ["$", "<json string>"]
 */
function parseSearchResults(raw: unknown[]): FilteredTranscriptSegment[] {
  if (!Array.isArray(raw) || raw.length < 1) return []

  const segments: FilteredTranscriptSegment[] = []

  // Iterate over (key, fieldArray) pairs starting at index 1
  for (let i = 1; i < raw.length; i += 2) {
    const fields = raw[i + 1]
    if (!Array.isArray(fields)) continue

    // For JSON documents FT.SEARCH returns pairs like ["$", "<json>"]
    let jsonStr: string | null = null
    for (let f = 0; f < fields.length - 1; f += 2) {
      if (fields[f] === '$') {
        jsonStr = fields[f + 1] as string
        break
      }
    }
    if (!jsonStr) continue

    try {
      const doc = JSON.parse(jsonStr) as VectorDocument
      segments.push({
        segmentId: doc.segmentId,
        meetingId: doc.meetingId,
        speakerLabel: doc.speakerLabel,
        startTimestamp: new Date(doc.startTimestamp),
        text: doc.text,
        confidence: doc.confidence ?? 0,
      })
    } catch {
      // Skip malformed documents
    }
  }

  return segments
}
