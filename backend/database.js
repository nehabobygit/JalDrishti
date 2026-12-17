import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const ALLOWED_REPAIR_STATUSES = ['Pending', 'Under Inspection', 'Resolved']

export function initDatabase(dbPath = process.env.SQLITE_DB_PATH || './data/jaldrishti.db') {
  const resolved = dbPath === ':memory:' ? ':memory:' : path.resolve(dbPath)
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
  }

  const db = new DatabaseSync(resolved)
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS sensor_readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      zone_id TEXT NOT NULL,
      sensor_id TEXT NOT NULL,
      sensor_type TEXT NOT NULL,
      value REAL,
      unit TEXT NOT NULL,
      source TEXT NOT NULL,
      run_id TEXT NOT NULL,
      UNIQUE (source, run_id, timestamp, sensor_id)
    );

    CREATE INDEX IF NOT EXISTS idx_sensor_readings_run_time
      ON sensor_readings (source, run_id, timestamp DESC);

    CREATE INDEX IF NOT EXISTS idx_sensor_readings_zone_sensor
      ON sensor_readings (zone_id, sensor_id, timestamp DESC);

    CREATE TABLE IF NOT EXISTS leak_incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_key TEXT NOT NULL UNIQUE,
      detected_at TEXT NOT NULL,
      zone_id TEXT NOT NULL,
      candidate_junction TEXT,
      observed_flow REAL,
      expected_flow REAL,
      residual REAL,
      cusum REAL,
      estimated_loss REAL,
      estimated_cost REAL,
      priority_score REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Suspected leak',
      source TEXT NOT NULL,
      run_id TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_leak_incidents_source_run
      ON leak_incidents (source, run_id);

    CREATE INDEX IF NOT EXISTS idx_leak_incidents_zone
      ON leak_incidents (zone_id, detected_at DESC);

    CREATE TABLE IF NOT EXISTS inspection_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id INTEGER NOT NULL UNIQUE REFERENCES leak_incidents(id) ON DELETE CASCADE,
      priority_score REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      repair_status TEXT NOT NULL DEFAULT 'Pending'
        CHECK (repair_status IN ('Pending', 'Under Inspection', 'Resolved'))
    );

    CREATE INDEX IF NOT EXISTS idx_inspection_queue_priority
      ON inspection_queue (priority_score DESC, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_inspection_queue_status
      ON inspection_queue (repair_status);
  `)

  return db
}

export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // Ignore rollback errors if transaction was already aborted.
    }
    throw err
  }
}
