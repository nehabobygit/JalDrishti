import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createApp } from '../server.js'

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaldrishti-api-test-'))
const dbPath = path.join(tempDir, 'test.db')

after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})

function startServer(instance) {
  return new Promise((resolve, reject) => {
    const server = instance.app.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise(done =>
            server.close(() => {
              instance.db.close()
              done()
            })
          ),
      })
    })
    server.on('error', err => {
      try { instance.db.close() } catch {}
      reject(err)
    })
  })
}

test('backend SQLite persistence, deduplication, CORS, repair status updates, and restart durability', async () => {
  let activeSrv = null
  try {
  const srv1 = await startServer(createApp({ dbPath }))
  activeSrv = srv1

  // 1. Health check
  const healthRes = await fetch(`${srv1.url}/api/health`)
  assert.equal(healthRes.status, 200)
  const healthBody = await healthRes.json()
  assert.equal(healthBody.ok, true)
  assert.equal(healthBody.sqlite, true)
  assert.equal(fs.existsSync(dbPath), true)

  // 2. CORS whitelist restricts unknown external origin
  const blockedCors = await fetch(`${srv1.url}/api/health`, {
    headers: { Origin: 'https://evil.example.com' },
  })
  assert.equal(blockedCors.status, 403)

  // 3. Batch sensor readings insert + duplicate replay prevention + live vs simulation separation
  const batch = [
    {
      timestamp: '2026-01-01T00:40:00.000Z',
      zone_id: 'N',
      sensor_id: 'BLR-N-Q0',
      sensor_type: 'flow',
      value: 1.1134,
      unit: 'L/s',
      source: 'simulation',
      run_id: 'city-N-sudden',
    },
    {
      timestamp: '2026-01-01T00:40:00.000Z',
      zone_id: 'N',
      sensor_id: 'BLR-N-P1',
      sensor_type: 'pressure',
      value: 49.0,
      unit: 'm',
      source: 'simulation',
      run_id: 'city-N-sudden',
    },
    {
      timestamp: '2026-01-01T00:40:02.000Z',
      zone_id: 'B',
      sensor_id: 'Q0',
      sensor_type: 'flow',
      value: 15.0,
      unit: 'L/s',
      source: 'live_esp32',
      run_id: 'board-live-1',
    },
  ]

  const post1 = await fetch(`${srv1.url}/api/readings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ readings: batch }),
  })
  assert.equal(post1.status, 201)
  assert.deepEqual(await post1.json(), { inserted: 3, duplicatesIgnored: 0, totalReceived: 3 })

  // Replay exact same batch -> zero new inserts
  const postDup = await fetch(`${srv1.url}/api/readings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ readings: batch }),
  })
  assert.equal(postDup.status, 200)
  assert.deepEqual(await postDup.json(), { inserted: 0, duplicatesIgnored: 3, totalReceived: 3 })

  const simOnly = await (await fetch(`${srv1.url}/api/readings?source=simulation&run_id=city-N-sudden`)).json()
  assert.equal(simOnly.count, 2)
  const liveOnly = await (await fetch(`${srv1.url}/api/readings?source=live_esp32`)).json()
  assert.equal(liveOnly.count, 1)

  // Invalid reading payload rejected with 400
  const badReading = await fetch(`${srv1.url}/api/readings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ zone_id: 'N', sensor_id: 'BLR-N-Q0', value: 'not-a-number' }),
  })
  assert.equal(badReading.status, 400)

  // 4. Incident creation, update evolution, repair status update & queue verification
  const incPayload = {
    incident_key: 'simulation:city-N-sudden:N',
    detected_at: '2026-01-01T00:35:00.000Z',
    zone_id: 'N',
    candidate_junction: 'BLR-N-J4',
    observed_flow: 1.1134,
    expected_flow: 0.9958,
    residual: 0.1176,
    cusum: 5.4227,
    estimated_loss: 141.1,
    estimated_cost: 3.95,
    priority_score: 60.0,
    status: 'Suspected leak',
    source: 'simulation',
    run_id: 'city-N-sudden',
  }

  const incCreate = await fetch(`${srv1.url}/api/incidents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(incPayload),
  })
  assert.equal(incCreate.status, 201)
  const { created, incident } = await incCreate.json()
  assert.equal(created, true)
  assert.equal(incident.repair_status, 'Pending')

  // Mark Under Inspection
  const patch1 = await fetch(`${srv1.url}/api/incidents/${incident.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repair_status: 'Under Inspection' }),
  })
  assert.equal(patch1.status, 200)
  assert.equal((await patch1.json()).incident.repair_status, 'Under Inspection')

  // Update evolving water loss at step 8 -> single row preserved & repair_status preserved
  const incUpdate = await fetch(`${srv1.url}/api/incidents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...incPayload,
      cusum: 6.783,
      estimated_loss: 176.4,
      estimated_cost: 4.94,
    }),
  })
  assert.equal(incUpdate.status, 200)
  const updBody = await incUpdate.json()
  assert.equal(updBody.created, false)
  assert.equal(updBody.incident.id, incident.id)
  assert.equal(updBody.incident.estimated_loss, 176.4)
  assert.equal(updBody.incident.repair_status, 'Under Inspection')

  // Invalid repair status rejected
  const badPatch = await fetch(`${srv1.url}/api/incidents/${incident.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repair_status: 'Ignored' }),
  })
  assert.equal(badPatch.status, 400)

  // Close server 1 completely to prove durability across restart
  await srv1.close()
  activeSrv = null

  // 5. Restart backend pointing to the SAME SQLite file
  const srv2 = await startServer(createApp({ dbPath }))
  activeSrv = srv2
  const listAfterRestart = await (await fetch(`${srv2.url}/api/incidents`)).json()
  assert.equal(listAfterRestart.count, 1)
  assert.equal(listAfterRestart.incidents[0].estimated_loss, 176.4)
  assert.equal(listAfterRestart.incidents[0].repair_status, 'Under Inspection')

  const qAfterRestart = await (await fetch(`${srv2.url}/api/inspection-queue`)).json()
  assert.equal(qAfterRestart.count, 1)
  assert.equal(qAfterRestart.queue[0].candidate_junction, 'BLR-N-J4')

  const patchResolved = await fetch(`${srv2.url}/api/incidents/${incident.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repair_status: 'Resolved' }),
  })
  assert.equal(patchResolved.status, 200)
  assert.equal((await patchResolved.json()).incident.repair_status, 'Resolved')

  await srv2.close()
  activeSrv = null
  } finally {
    if (activeSrv) await activeSrv.close()
  }
})

test('real Digital Twin city-N-sudden simulation steps persist without duplicates across replays', async () => {
  const realDbPath = path.join(tempDir, 'citywide-replay.db')
  const exampleRuns = JSON.parse(
    fs.readFileSync(path.resolve('../digital_twin/output/citywide-200ccc4e9834/example_runs.json'), 'utf8')
  )
  const nSuddenRows = exampleRuns.filter(r => r.run === 'city-N-sudden' && r.step <= 8)
  assert.equal(nSuddenRows.length, 9)

  let activeSrv = null
  try {
    activeSrv = await startServer(createApp({ dbPath: realDbPath }))
    const batch = nSuddenRows.flatMap(row =>
      Object.entries(row.sensors).map(([sensorId, value]) => ({
        timestamp: new Date(Date.UTC(2026, 0, 1) + row.step * 300 * 1000).toISOString(),
        zone_id: sensorId.split('-')[1] || 'UNKNOWN',
        sensor_id: sensorId,
        sensor_type: sensorId.endsWith('-Q0') ? 'flow' : 'pressure',
        value,
        unit: sensorId.endsWith('-Q0') ? 'L/s' : 'm',
        source: 'simulation',
        run_id: row.run,
      }))
    )

    const r1 = await fetch(`${activeSrv.url}/api/readings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readings: batch }),
    })
    assert.equal(r1.status, 201)
    assert.deepEqual(await r1.json(), { inserted: 324, duplicatesIgnored: 0, totalReceived: 324 })

    const r2 = await fetch(`${activeSrv.url}/api/readings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readings: batch }),
    })
    assert.equal(r2.status, 200)
    assert.deepEqual(await r2.json(), { inserted: 0, duplicatesIgnored: 324, totalReceived: 324 })

    const fetched = await (await fetch(`${activeSrv.url}/api/readings?run_id=city-N-sudden&zone_id=N&limit=100`)).json()
    assert.equal(fetched.count, 36)
  } finally {
    if (activeSrv) await activeSrv.close()
  }
})
