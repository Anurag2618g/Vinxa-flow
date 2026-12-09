/**
 * MongoDB Atlas connection management
 * Singleton pattern — call connectDB() before any Mongoose model operations.
 * Reconnects automatically on 'disconnected' events.
 */

import mongoose from 'mongoose'

let isConnecting = false

export async function connectDB(): Promise<void> {
  // Already connected or connecting — do nothing
  if (
    mongoose.connection.readyState === 1 || // connected
    mongoose.connection.readyState === 2    // connecting
  ) {
    return
  }

  if (isConnecting) {
    // Wait until the pending connection resolves
    await new Promise<void>((resolve, reject) => {
      mongoose.connection.once('connected', resolve)
      mongoose.connection.once('error', reject)
    })
    return
  }

  const uri = process.env.MONGODB_URI
  if (!uri) {
    throw new Error('MONGODB_URI environment variable is not set')
  }

  isConnecting = true

  try {
    await mongoose.connect(uri, {
      // Mongoose 9 handles pooling internally; these are the recommended defaults
      serverSelectionTimeoutMS: 10_000,
      socketTimeoutMS: 45_000,
    })
  } finally {
    isConnecting = false
  }
}

// Reconnect automatically when the connection drops
mongoose.connection.on('disconnected', () => {
  console.warn('[MongoDB] Connection dropped — attempting reconnect…')
  connectDB().catch((err) => {
    console.error('[MongoDB] Reconnect failed:', err)
  })
})

mongoose.connection.on('error', (err) => {
  console.error('[MongoDB] Connection error:', err)
})

mongoose.connection.on('connected', () => {
  console.log('[MongoDB] Connected successfully')
})
