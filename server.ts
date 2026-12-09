import { createServer } from 'http'
import { WebSocketServer } from 'ws'
import next from 'next'
import { ensureEnvValidated } from './lib/env'

// Validate all required environment variables before starting up.
// Runs once even if invoked again later; exits with code 1 and writes to
// stderr if any are missing — before app.prepare() opens anything.
ensureEnvValidated()

const port = parseInt(process.env.PORT || '3000', 10)
const dev = process.env.NODE_ENV !== 'production'

const app = next({ dev })
const handle = app.getRequestHandler()

app.prepare().then(() => {
  const server = createServer((req, res) => {
    handle(req, res)
  })

  const wss = new WebSocketServer({ server, path: '/api/ws' })

  wss.on('connection', (ws) => {
    // WebSocket handling — implemented in server/websocket.ts (Task 8)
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
