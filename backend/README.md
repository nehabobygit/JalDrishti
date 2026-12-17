# JalDrishti Experimental Backend

Local Node.js + Express + SQLite persistence server for storing sensor observations, confirmed leakage episodes, and inspection queue repair statuses.

## Requirements

- Node.js `v22+` / `v24+` (uses built-in `node:sqlite`)
- Dependencies: `express`, `cors` (installed inside `backend/` separately from `app/`)

## Quick Start (PowerShell)

```powershell
cd d:\JalDrishti\backend
npm install
npm start
```

Server binds strictly to `127.0.0.1:5000` by default and persists to `backend/data/jaldrishti.db`.

## Environment Variables (`backend/.env.example`)

- `PORT=5000`
- `HOST=127.0.0.1`
- `SQLITE_DB_PATH=./data/jaldrishti.db`
- `CORS_ORIGIN=http://localhost:5173,http://127.0.0.1:5173,http://localhost:5176,http://127.0.0.1:5176,http://localhost:4173`

## REST Endpoints

- `GET /api/health` — Backend and SQLite health status.
- `POST /api/readings` — Insert a reading or batch `{ readings: [...] }`; ignores exact duplicates `(source, run_id, timestamp, sensor_id)`.
- `GET /api/readings` — Query readings with `?source=&run_id=&zone_id=&sensor_id=&limit=`.
- `POST /api/incidents` — Upsert one incident per `incident_key` (`source:run_id:zone_id`), evolving estimates without resetting `repair_status`.
- `GET /api/incidents` — List incidents joined with `inspection_queue` repair status.
- `GET /api/inspection-queue` — Priority-sorted repair queue joined with incident details.
- `PATCH /api/incidents/:id` — Update `repair_status` (`Pending`, `Under Inspection`, `Resolved`).

## Automated Tests

```powershell
cd d:\JalDrishti\backend
npm test
```
