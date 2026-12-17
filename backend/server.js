import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import cors from 'cors'
import express from 'express'
import { initDatabase } from './database.js'
import { createReadingsRouter } from './routes/readings.js'
import { createIncidentsRouter } from './routes/incidents.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_CORS_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5176',
  'http://127.0.0.1:5176',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
]

function loadLocalEnvFile() {
  const envPath = path.join(__dirname, '.env')
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath)
  }
}

export function createApp({
  dbPath = process.env.SQLITE_DB_PATH || path.join(__dirname, 'data', 'jaldrishti.db'),
  corsOrigins = null,
} = {}) {
  const db = initDatabase(dbPath)
  const app = express()

  const allowedList = (
    corsOrigins ||
    (process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : DEFAULT_CORS_ORIGINS)
  )
    .map(origin => origin.trim())
    .filter(Boolean)
  const allowedSet = new Set(allowedList)

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedSet.has(origin)) {
          callback(null, true)
        } else {
          const err = new Error(`Origin ${origin} not allowed by CORS`)
          err.status = 403
          callback(err)
        }
      },
      methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
    })
  )

  app.use(express.json({ limit: '512kb' }))

  app.get('/api/health', (req, res, next) => {
    try {
      const check = db.prepare('SELECT 1 AS ok').get()
      return res.status(200).json({
        ok: Boolean(check?.ok === 1),
        service: 'jaldrishti-backend',
        status: 'healthy',
        sqlite: true,
        timestamp: new Date().toISOString(),
      })
    } catch (err) {
      return next(err)
    }
  })

  app.use('/api', createReadingsRouter(db))
  app.use('/api', createIncidentsRouter(db))

  app.use((req, res) => {
    res.status(404).json({ error: `Route ${req.method} ${req.originalUrl} not found` })
  })

  app.use((err, req, res, _next) => {
    const status = Number.isInteger(err?.status) ? err.status : 500
    res.status(status).json({
      error: status >= 500 ? 'Internal server error' : err.message,
    })
  })

  return { app, db }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadLocalEnvFile()
  const port = Number.parseInt(process.env.PORT || '5000', 10)
  const host = process.env.HOST || '127.0.0.1'
  const dbPath = process.env.SQLITE_DB_PATH || path.join(__dirname, 'data', 'jaldrishti.db')
  const { app, db } = createApp({ dbPath })

  const server = app.listen(port, host, () => {
    console.log(`JalDrishti backend listening at http://${host}:${port} (SQLite: ${path.resolve(dbPath)})`)
  })

  const shutdown = () => {
    server.close(() => {
      try {
        db.close()
      } finally {
        process.exit(0)
      }
    })
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
