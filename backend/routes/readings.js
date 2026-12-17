import express from 'express'
import { withTransaction } from '../database.js'

const MAX_BATCH_SIZE = 500
const MAX_LIMIT = 1000

function cleanString(value, field, maxLen = 80) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} must be a non-empty string`)
  }
  return value.trim().slice(0, maxLen)
}

function cleanTimestamp(value) {
  if (value === undefined || value === null || value === '') {
    return new Date().toISOString()
  }
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('timestamp must be a valid string when provided')
  }
  return value.trim().slice(0, 64)
}

function cleanOptionalFinite(value, field) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number or null`)
  }
  return value
}

export function createReadingsRouter(db) {
  const router = express.Router()

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO sensor_readings (
      timestamp, zone_id, sensor_id, sensor_type, value, unit, source, run_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)

  router.post('/readings', (req, res, next) => {
    try {
      const rawItems = Array.isArray(req.body)
        ? req.body
        : Array.isArray(req.body?.readings)
          ? req.body.readings
          : req.body && typeof req.body === 'object'
            ? [req.body]
            : null

      if (!rawItems || !rawItems.length) {
        return res.status(400).json({ error: 'Provide a sensor reading object or non-empty readings array.' })
      }
      if (rawItems.length > MAX_BATCH_SIZE) {
        return res.status(400).json({ error: `Batch size cannot exceed ${MAX_BATCH_SIZE} readings.` })
      }

      const normalized = rawItems.map(item => {
        if (!item || typeof item !== 'object') {
          throw new Error('Each reading must be a JSON object')
        }
        return {
          timestamp: cleanTimestamp(item.timestamp),
          zone_id: cleanString(item.zone_id, 'zone_id', 32),
          sensor_id: cleanString(item.sensor_id, 'sensor_id', 64),
          sensor_type: cleanString(item.sensor_type, 'sensor_type', 32).toLowerCase(),
          value: cleanOptionalFinite(item.value, 'value'),
          unit: cleanString(item.unit, 'unit', 24),
          source: cleanString(item.source, 'source', 64),
          run_id: cleanString(item.run_id, 'run_id', 80),
        }
      })

      const summary = withTransaction(db, () => {
        let inserted = 0
        let duplicatesIgnored = 0
        for (const r of normalized) {
          const info = insertStmt.run(
            r.timestamp,
            r.zone_id,
            r.sensor_id,
            r.sensor_type,
            r.value,
            r.unit,
            r.source,
            r.run_id
          )
          if (Number(info.changes) > 0) inserted += 1
          else duplicatesIgnored += 1
        }
        return { inserted, duplicatesIgnored, totalReceived: normalized.length }
      })

      return res.status(summary.inserted > 0 ? 201 : 200).json(summary)
    } catch (err) {
      if (err instanceof Error && !err.message.startsWith('SQLITE')) {
        return res.status(400).json({ error: err.message })
      }
      return next(err)
    }
  })

  router.get('/readings', (req, res, next) => {
    try {
      const clauses = []
      const params = []
      for (const field of ['source', 'run_id', 'zone_id', 'sensor_id', 'sensor_type']) {
        const val = req.query[field]
        if (typeof val === 'string' && val.trim()) {
          clauses.push(`${field} = ?`)
          params.push(val.trim())
        }
      }

      const rawLimit = Number.parseInt(String(req.query.limit ?? '100'), 10)
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, MAX_LIMIT) : 100

      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
      const rows = db
        .prepare(
          `SELECT id, timestamp, zone_id, sensor_id, sensor_type, value, unit, source, run_id
           FROM sensor_readings
           ${where}
           ORDER BY timestamp DESC, id DESC
           LIMIT ?`
        )
        .all(...params, limit)

      return res.status(200).json({ count: rows.length, readings: rows })
    } catch (err) {
      return next(err)
    }
  })

  return router
}
