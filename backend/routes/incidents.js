import express from 'express'
import { ALLOWED_REPAIR_STATUSES, withTransaction } from '../database.js'

const MAX_LIMIT = 500

function cleanString(value, field, maxLen = 120) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} must be a non-empty string`)
  }
  return value.trim().slice(0, maxLen)
}

function cleanOptionalString(value, field, maxLen = 120) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') {
    throw new Error(`${field} must be a string or null`)
  }
  return value.trim().slice(0, maxLen) || null
}

function cleanOptionalNumber(value, field) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number or null`)
  }
  return value
}

export function createIncidentsRouter(db) {
  const router = express.Router()

  const findByKeyStmt = db.prepare(`SELECT id FROM leak_incidents WHERE incident_key = ?`)
  const upsertIncidentStmt = db.prepare(`
    INSERT INTO leak_incidents (
      incident_key, detected_at, zone_id, candidate_junction, observed_flow,
      expected_flow, residual, cusum, estimated_loss, estimated_cost,
      priority_score, status, source, run_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(incident_key) DO UPDATE SET
      candidate_junction = COALESCE(excluded.candidate_junction, leak_incidents.candidate_junction),
      observed_flow = COALESCE(excluded.observed_flow, leak_incidents.observed_flow),
      expected_flow = COALESCE(excluded.expected_flow, leak_incidents.expected_flow),
      residual = COALESCE(excluded.residual, leak_incidents.residual),
      cusum = COALESCE(excluded.cusum, leak_incidents.cusum),
      estimated_loss = COALESCE(excluded.estimated_loss, leak_incidents.estimated_loss),
      estimated_cost = COALESCE(excluded.estimated_cost, leak_incidents.estimated_cost),
      priority_score = excluded.priority_score,
      status = excluded.status
  `)
  const upsertQueueStmt = db.prepare(`
    INSERT INTO inspection_queue (incident_id, priority_score, created_at, repair_status)
    VALUES (?, ?, ?, 'Pending')
    ON CONFLICT(incident_id) DO UPDATE SET
      priority_score = excluded.priority_score
  `)
  const selectJoinedByIdStmt = db.prepare(`
    SELECT
      li.id,
      li.incident_key,
      li.detected_at,
      li.zone_id,
      li.candidate_junction,
      li.observed_flow,
      li.expected_flow,
      li.residual,
      li.cusum,
      li.estimated_loss,
      li.estimated_cost,
      li.priority_score,
      li.status,
      li.source,
      li.run_id,
      iq.id AS queue_id,
      iq.created_at AS queue_created_at,
      iq.repair_status
    FROM leak_incidents li
    LEFT JOIN inspection_queue iq ON iq.incident_id = li.id
    WHERE li.id = ?
  `)

  router.post('/incidents', (req, res, next) => {
    try {
      const body = req.body
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ error: 'Request body must be a JSON object.' })
      }

      const source = cleanString(body.source, 'source', 64)
      const run_id = cleanString(body.run_id, 'run_id', 80)
      const zone_id = cleanString(body.zone_id, 'zone_id', 32)
      const incident_key = cleanOptionalString(body.incident_key, 'incident_key', 160) || `${source}:${run_id}:${zone_id}`
      const detected_at = cleanOptionalString(body.detected_at, 'detected_at', 64) || new Date().toISOString()
      const candidate_junction = cleanOptionalString(body.candidate_junction, 'candidate_junction', 64)
      const observed_flow = cleanOptionalNumber(body.observed_flow, 'observed_flow')
      const expected_flow = cleanOptionalNumber(body.expected_flow, 'expected_flow')
      const residual = cleanOptionalNumber(body.residual, 'residual')
      const cusum = cleanOptionalNumber(body.cusum, 'cusum')
      const estimated_loss = cleanOptionalNumber(body.estimated_loss, 'estimated_loss')
      const estimated_cost = cleanOptionalNumber(body.estimated_cost, 'estimated_cost')
      const priority_score = cleanOptionalNumber(body.priority_score, 'priority_score') ?? 0
      const status = cleanOptionalString(body.status, 'status', 48) || 'Suspected leak'

      const { created, incident } = withTransaction(db, () => {
        const existing = findByKeyStmt.get(incident_key)
        upsertIncidentStmt.run(
          incident_key,
          detected_at,
          zone_id,
          candidate_junction,
          observed_flow,
          expected_flow,
          residual,
          cusum,
          estimated_loss,
          estimated_cost,
          priority_score,
          status,
          source,
          run_id
        )
        const row = findByKeyStmt.get(incident_key)
        upsertQueueStmt.run(row.id, priority_score, detected_at)
        return {
          created: !existing,
          incident: selectJoinedByIdStmt.get(row.id),
        }
      })

      return res.status(created ? 201 : 200).json({ created, incident })
    } catch (err) {
      if (err instanceof Error && !err.message.startsWith('SQLITE')) {
        return res.status(400).json({ error: err.message })
      }
      return next(err)
    }
  })

  router.get('/incidents', (req, res, next) => {
    try {
      const clauses = []
      const params = []
      for (const [param, col] of [
        ['source', 'li.source'],
        ['run_id', 'li.run_id'],
        ['zone_id', 'li.zone_id'],
        ['status', 'li.status'],
        ['repair_status', 'iq.repair_status'],
      ]) {
        const val = req.query[param]
        if (typeof val === 'string' && val.trim()) {
          clauses.push(`${col} = ?`)
          params.push(val.trim())
        }
      }

      const rawLimit = Number.parseInt(String(req.query.limit ?? '100'), 10)
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, MAX_LIMIT) : 100
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''

      const rows = db
        .prepare(
          `SELECT
            li.id, li.incident_key, li.detected_at, li.zone_id, li.candidate_junction,
            li.observed_flow, li.expected_flow, li.residual, li.cusum,
            li.estimated_loss, li.estimated_cost, li.priority_score,
            li.status, li.source, li.run_id,
            iq.id AS queue_id, iq.created_at AS queue_created_at, iq.repair_status
          FROM leak_incidents li
          LEFT JOIN inspection_queue iq ON iq.incident_id = li.id
          ${where}
          ORDER BY li.detected_at DESC, li.id DESC
          LIMIT ?`
        )
        .all(...params, limit)

      return res.status(200).json({ count: rows.length, incidents: rows })
    } catch (err) {
      return next(err)
    }
  })

  router.get('/inspection-queue', (req, res, next) => {
    try {
      const clauses = []
      const params = []
      if (typeof req.query.repair_status === 'string' && req.query.repair_status.trim()) {
        clauses.push('iq.repair_status = ?')
        params.push(req.query.repair_status.trim())
      }
      if (typeof req.query.source === 'string' && req.query.source.trim()) {
        clauses.push('li.source = ?')
        params.push(req.query.source.trim())
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''

      const rows = db
        .prepare(
          `SELECT
            iq.id AS queue_id,
            iq.incident_id,
            iq.priority_score,
            iq.created_at,
            iq.repair_status,
            li.incident_key,
            li.detected_at,
            li.zone_id,
            li.candidate_junction,
            li.observed_flow,
            li.expected_flow,
            li.residual,
            li.cusum,
            li.estimated_loss,
            li.estimated_cost,
            li.status,
            li.source,
            li.run_id
          FROM inspection_queue iq
          INNER JOIN leak_incidents li ON li.id = iq.incident_id
          ${where}
          ORDER BY
            CASE iq.repair_status
              WHEN 'Pending' THEN 0
              WHEN 'Under Inspection' THEN 1
              ELSE 2
            END ASC,
            iq.priority_score DESC,
            iq.created_at DESC`
        )
        .all(...params)

      return res.status(200).json({ count: rows.length, queue: rows })
    } catch (err) {
      return next(err)
    }
  })

  router.patch('/incidents/:id', (req, res, next) => {
    try {
      const id = Number.parseInt(req.params.id, 10)
      if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== req.params.id.trim()) {
        return res.status(400).json({ error: 'Incident ID must be a positive integer.' })
      }

      const nextStatus = req.body?.repair_status ?? req.body?.status
      if (typeof nextStatus !== 'string' || !ALLOWED_REPAIR_STATUSES.includes(nextStatus.trim())) {
        return res.status(400).json({
          error: `repair_status must be one of: ${ALLOWED_REPAIR_STATUSES.join(', ')}`,
        })
      }
      const cleanRepair = nextStatus.trim()

      const updated = withTransaction(db, () => {
        const existing = db.prepare(`SELECT id, detected_at, priority_score FROM leak_incidents WHERE id = ?`).get(id)
        if (!existing) return null
        db.prepare(`
          INSERT INTO inspection_queue (incident_id, priority_score, created_at, repair_status)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(incident_id) DO UPDATE SET repair_status = excluded.repair_status
        `).run(id, existing.priority_score ?? 0, existing.detected_at, cleanRepair)
        return selectJoinedByIdStmt.get(id)
      })

      if (!updated) {
        return res.status(404).json({ error: `Incident ${id} not found.` })
      }
      return res.status(200).json({ incident: updated })
    } catch (err) {
      return next(err)
    }
  })

  return router
}
