import manifest from '../../../digital_twin/output/citywide-200ccc4e9834/manifest.json' with { type: 'json' }
import validation from '../../../digital_twin/output/citywide-200ccc4e9834/validation.json' with { type: 'json' }
import modelAssumptions from '../../../digital_twin/output/citywide-200ccc4e9834/model_assumptions.json' with { type: 'json' }
import geography from '../../../digital_twin/output/citywide-200ccc4e9834/geography.json' with { type: 'json' }
import boundaryGeojsonRaw from '../../../digital_twin/output/citywide-200ccc4e9834/boundary.geojson?raw'
import networkGeojsonRaw from '../../../digital_twin/output/citywide-200ccc4e9834/network.geojson?raw'
import roadCorridorsGeojsonRaw from '../../../digital_twin/output/citywide-200ccc4e9834/road_corridors.geojson?raw'
import healthyBaseline from '../../../digital_twin/output/citywide-200ccc4e9834/healthy_baseline.json' with { type: 'json' }
import normalBaseline from '../../../digital_twin/output/citywide-200ccc4e9834/normal_baseline.json' with { type: 'json' }
import exampleRuns from '../../../digital_twin/output/citywide-200ccc4e9834/example_runs.json' with { type: 'json' }
import blindRuns from '../../../digital_twin/output/citywide-200ccc4e9834/blind_runs.json' with { type: 'json' }

import nodesCsv from '../../../digital_twin/output/citywide-200ccc4e9834/nodes.csv?raw'
import pipesCsv from '../../../digital_twin/output/citywide-200ccc4e9834/pipes.csv?raw'
import sensorsCsv from '../../../digital_twin/output/citywide-200ccc4e9834/sensors.csv?raw'
import sensorCoverageCsv from '../../../digital_twin/output/citywide-200ccc4e9834/sensor_coverage.csv?raw'
import exampleScenariosCsv from '../../../digital_twin/output/citywide-200ccc4e9834/example_scenarios.csv?raw'
import pressureSignaturesCsv from '../../../digital_twin/output/citywide-200ccc4e9834/pressure_signatures.csv?raw'
import leakSensorSensitivityCsv from '../../../digital_twin/output/citywide-200ccc4e9834/leak_sensor_sensitivity.csv?raw'
import demandAllocationCsv from '../../../digital_twin/output/citywide-200ccc4e9834/demand_allocation.csv?raw'
import healthyNodeHeadsCsv from '../../../digital_twin/output/citywide-200ccc4e9834/healthy_node_heads.csv?raw'
import candidateNodeHeadsCsv from '../../../digital_twin/output/citywide-200ccc4e9834/candidate_node_heads.csv?raw'

import { buildDigitalTwinContext } from './digitalTwinAdapter.js'

let digitalTwinContext = null
let digitalTwinError = null

try {
  digitalTwinContext = buildDigitalTwinContext({
    manifest,
    validation,
    modelAssumptions,
    geography,
    boundaryGeojson: JSON.parse(boundaryGeojsonRaw),
    networkGeojson: JSON.parse(networkGeojsonRaw),
    roadCorridorsGeojson: JSON.parse(roadCorridorsGeojsonRaw),
    nodesCsv,
    pipesCsv,
    sensorsCsv,
    sensorCoverageCsv,
    healthyBaseline,
    normalBaseline,
    exampleRuns,
    exampleScenariosCsv,
    blindRuns,
    pressureSignaturesCsv,
    leakSensorSensitivityCsv,
    demandAllocationCsv,
    healthyNodeHeadsCsv,
    candidateNodeHeadsCsv,
  })
} catch (error) {
  digitalTwinError = error instanceof Error ? error.message : 'Failed to load Digital Twin bundle.'
}

export const digitalTwin = digitalTwinContext
export const digitalTwinLoadError = digitalTwinError
