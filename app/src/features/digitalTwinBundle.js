import manifest from '../../../digital_twin/output/bundle-69722e85118a/manifest.json' with { type: 'json' }
import geography from '../../../digital_twin/output/bundle-69722e85118a/geography.json' with { type: 'json' }
import networkGeojsonRaw from '../../../digital_twin/output/bundle-69722e85118a/network.geojson?raw'
import landmarksGeojsonRaw from '../../../digital_twin/output/bundle-69722e85118a/landmarks.geojson?raw'
import healthyBaseline from '../../../digital_twin/output/bundle-69722e85118a/healthy_baseline.json' with { type: 'json' }
import normalBaseline from '../../../digital_twin/output/bundle-69722e85118a/normal_baseline.json' with { type: 'json' }
import exampleRuns from '../../../digital_twin/output/bundle-69722e85118a/example_runs.json' with { type: 'json' }
import blindRuns from '../../../digital_twin/output/bundle-69722e85118a/blind_runs.json' with { type: 'json' }

import nodesCsv from '../../../digital_twin/output/bundle-69722e85118a/nodes.csv?raw'
import pipesCsv from '../../../digital_twin/output/bundle-69722e85118a/pipes.csv?raw'
import sensorsCsv from '../../../digital_twin/output/bundle-69722e85118a/sensors.csv?raw'
import exampleScenariosCsv from '../../../digital_twin/output/bundle-69722e85118a/example_scenarios.csv?raw'
import pressureSignaturesCsv from '../../../digital_twin/output/bundle-69722e85118a/pressure_signatures.csv?raw'
import healthyNodeHeadsCsv from '../../../digital_twin/output/bundle-69722e85118a/healthy_node_heads.csv?raw'
import candidateNodeHeadsCsv from '../../../digital_twin/output/bundle-69722e85118a/candidate_node_heads.csv?raw'
import demandAllocationCsv from '../../../digital_twin/output/bundle-69722e85118a/demand_allocation.csv?raw'

import { buildDigitalTwinContext } from './digitalTwinAdapter.js'

let digitalTwinContext = null
let digitalTwinError = null

try {
  digitalTwinContext = buildDigitalTwinContext({
    manifest,
    geography,
    networkGeojson: JSON.parse(networkGeojsonRaw),
    landmarksGeojson: JSON.parse(landmarksGeojsonRaw),
    nodesCsv,
    pipesCsv,
    sensorsCsv,
    healthyBaseline,
    normalBaseline,
    exampleRuns,
    exampleScenariosCsv,
    blindRuns,
    pressureSignaturesCsv,
    healthyNodeHeadsCsv,
    candidateNodeHeadsCsv,
    demandAllocationCsv,
  })
} catch (error) {
  digitalTwinError = error instanceof Error ? error.message : 'Failed to load Digital Twin bundle.'
}

export const digitalTwin = digitalTwinContext
export const digitalTwinLoadError = digitalTwinError
