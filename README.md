# Vinxa Web

A zero-install browser application for recording meetings, live speech-to-text transcription with speaker diarization, and automatic AI-generated meeting notes. Built with Next.js 16, BullMQ, MongoDB Atlas, and Redis.

## Prerequisites

- **Node.js** 20 or later
- **npm** 10 or later
- A running **MongoDB Atlas** cluster (free tier works)
- A running **Redis** instance with [Redis Stack](https://redis.io/docs/latest/operate/oss_and_stack/install/install-stack/) (for vector search support)
- API keys for a streaming Speech-to-Text service and an LLM provider (OpenAI, Gemini, or Anthropic)

---

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

Copy the example file and fill in every value:

```bash
cp .env.example .env.local
```

Open `.env.local` and replace each `your_<variable_name>_here` placeholder with a real value. The table below describes each variable; see `.env.example` for inline comments and format hints.

| Variable | Description |
|---|---|
| `MONGODB_URI` | MongoDB Atlas connection string (`mongodb+srv://...`) |
| `REDIS_URL` | Redis connection URL (`redis://...` or `rediss://...` for TLS) |
| `STT_WEBSOCKET_URL` | WebSocket endpoint of your Speech-to-Text service (`wss://...`) |
| `STT_API_KEY` | API key for the STT service |
| `LLM_API_KEY` | API key for your LLM provider (OpenAI / Gemini / Anthropic) |
| `LLM_API_URL` | Base HTTP URL of the LLM provider (`https://api.openai.com/v1`) |
| `LLM_MODEL` | Model identifier (e.g. `gpt-4o`, `gemini-1.5-pro`) |
| `NEXT_PUBLIC_APP_URL` | Public URL of this app, no trailing slash (e.g. `http://localhost:3000`) |

> The server validates all variables at startup and exits with a descriptive error if any are missing.

### 3. Connect to MongoDB Atlas

1. Sign in to [MongoDB Atlas](https://cloud.mongodb.com) and open your project.
2. Under **Database**, click **Connect** on your cluster and choose **Drivers**.
3. Copy the connection string (format: `mongodb+srv://<user>:<password>@<cluster>.mongodb.net/<dbname>?retryWrites=true&w=majority`) and paste it as `MONGODB_URI` in `.env.local`.
4. Under **Network Access**, add your current IP address (or `0.0.0.0/0` for local development) so the server can reach the cluster.
5. The application creates its collections and indexes automatically on first run — no manual schema setup is needed.

### 4. Connect to Redis

1. Start Redis Stack locally (required for the vector search index):
   ```bash
   # Using Docker
   docker run -d --name redis-stack -p 6379:6379 redis/redis-stack:latest
   ```
   Or install Redis Stack directly by following the [official guide](https://redis.io/docs/latest/operate/oss_and_stack/install/install-stack/).
2. Set `REDIS_URL` in `.env.local` to point at your instance, for example:
   ```
   REDIS_URL=redis://localhost:6379
   ```
3. For a managed Redis instance (e.g. Redis Cloud), use the `rediss://` scheme with the provided host, port, and password.

### 5. Start the development server

Vinxa Web uses a custom Node.js server (`server.ts`) that wraps Next.js to co-host the WebSocket endpoint alongside the Next.js request handler. Use the `server` script rather than `next dev`:

```bash
npm run server
```

The application will be available at the URL you set in `NEXT_PUBLIC_APP_URL` (default: [http://localhost:3000](http://localhost:3000)).

> **Note:** `npm run dev` starts Next.js without the WebSocket server, so live transcription will not work in that mode. Always use `npm run server` for local development.

---

## Other commands

| Command | Description |
|---|---|
| `npm run build` | Build the Next.js app for production |
| `npm start` | Start Next.js in production mode (without custom server) |
| `npm test` | Run the full test suite (Vitest) |
| `npm run test:coverage` | Run tests and generate a coverage report |
| `npm run lint` | Run ESLint |
