import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildReadingRecords,
  fetchIncidentHistory,
  isBackendEnabled,
  resetBackendSyncCache,
  syncLeakIncidents,
  syncSensorSample,
} from '../../services/backendApi.js'

test('backend API module is disabled cleanly when VITE_BACKEND_URL is absent and builds valid records', async () => {
  resetBackendSyncCache()
  assert.equal(isBackendEnabled(), false)

  const twinSample = {
    run: 'city-N-sudden',
    step: 8,
    sensors: { 'BLR-N-Q0': 1.1134, 'BLR-N-P1': 49.0, 'BLR-N-P2': null },
  }
  const twinRecords = buildReadingRecords({
    sample: twinSample,
    live: false,
    source: 'city-N-sudden',
    sensors: [
      { id: 'BLR-N-Q0', zone: 'N', kind: 'flow', unit: 'L/s' },
      { id: 'BLR-N-P1', zone: 'N', kind: 'pressure', unit: 'm' },
      { id: 'BLR-N-P2', zone: 'N', kind: 'pressure', unit: 'm' },
    ],
    stepSeconds: 300,
  })
  assert.equal(twinRecords.length, 3)
  assert.equal(twinRecords[0].source, 'simulation')
  assert.equal(twinRecords[0].sensor_type, 'flow')
  assert.equal(twinRecords[2].value, null)

  // Re-calling buildReadingRecords for the same simulation step emits the exact same deterministic timestamp
  const twinRecordsReplay = buildReadingRecords({
    sample: twinSample,
    live: false,
    source: 'city-N-sudden',
    sensors: [],
    stepSeconds: 300,
  })
  assert.equal(twinRecordsReplay[0].timestamp, twinRecords[0].timestamp)

  const espRecords = buildReadingRecords({
    sample: { run: 'espDemo', step: 5, flow_lps: 15, head_m: [29, 20, 28] },
    live: true,
    source: 'live',
    stepSeconds: 2,
  })
  assert.equal(espRecords.length, 4)
  assert.equal(espRecords[0].source, 'live_esp32')
  assert.equal(espRecords[0].sensor_id, 'Q0')

  // Disabled calls never throw or perform network calls
  assert.deepEqual(await syncSensorSample({ sample: twinSample }), { ok: false, skipped: true })
  assert.deepEqual(await syncLeakIncidents({ analysis: { status: 'Suspected leak', zone: 'N' } }), [])
  const hist = await fetchIncidentHistory()
  assert.equal(hist.disabled, true)
})
