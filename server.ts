import { createServer } from 'http'
import { WebSocketServer } from 'ws'
import next from 'next'
import { ensureEnvValidated } from './lib/env'
import { wsServerInstance } from './server/websocket'
import { startTranscriptWorker } from './server/queue/transcript-worker'

// Validate all required environment variables before starting up.
// Runs once even if invoked again later; exits with code 1 and writes to
// stderr if any are missing — before app.prepare() opens anything.
ensureEnvValidated()

const port = parseInt(process.env.PORT || '3000', 10)
const dev = process.env.NODE_ENV !== 'production'

const app = next({ dev })
const handle = app.getRequestHandler()

app.prepare().then(async () => {
  // Start the BullMQ transcript worker in the same process so finalized
  // segments are persisted to MongoDB and the vector store (Requirement 3.1).
  await startTranscriptWorker()

  const server = createServer((req, res) => {
    handle(req, res)
  })

  // Mount the WebSocket server on /api/ws alongside the Next.js handler
  // (Requirements 7.4, 7.5).
  const wss = new WebSocketServer({ server, path: '/api/ws' })

  wss.on('connection', (ws) => {
    // Delegate to the shared TranscriptionWebSocketServer instance so the
    // stop route's flushMeeting() call can reach the right connection
    // (Requirement 4.1).
    wsServerInstance.handleConnection(ws as unknown as Parameters<typeof wsServerInstance.handleConnection>[0])
    ws.on('error', (err) => {
      console.error('[WebSocket] connection error:', err)
    })
  })

  server.listen(port, () => {
    console.log(
      `> Server listening at http://localhost:${port} as ${
        dev ? 'development' : process.env.NODE_ENV
      }`
    )
  })
})
