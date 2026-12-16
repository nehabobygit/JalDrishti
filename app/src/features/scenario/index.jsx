import React from 'react'
import {FlaskConical} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'
import { scenarioOptions } from '../monitor/telemetry'

export const title='Scenario lab'
export const Icon=FlaskConical
export default function Feature({ telemetry, model=data.scenario, ...props }){
 const descriptions={
  normal:'Healthy reference behaviour; illustrative readings.',
  refill:'Demand/refill pulse; illustrative readings.',
  drop:'Gradual pressure change; illustrative readings, not detector output.',
  sudden:'Abrupt pressure change; illustrative readings, not detector output.',
  gap:'Missing P2 samples for testing gap handling.',
 }
 const run=telemetry?.sample?.run||'No run selected'
 const modelNow={...model,description:descriptions[telemetry?.source]||model.description,
  rows:[['Run',run],['Source',telemetry?.live?'Live ESP32':scenarioOptions.find(([id])=>id===telemetry?.source)?.[1]||'Imported CSV'],
   ['Step',telemetry?.sample?.step??'—'],['Samples',telemetry?.history.length??0]],actions:[]}
 return <><label>Replay scenario
  <select value={telemetry?.source||'normal'} onChange={e=>telemetry?.choose(e.target.value)}>
   <option value="live">Live ESP32</option>
   {scenarioOptions.map(([id,label])=><option key={id} value={id}>{label}</option>)}
   {telemetry?.hasImport&&<option value="custom">Imported CSV/serial log</option>}
  </select>
 </label><p>Use the shared playback bar below the map to play, pause, seek, change speed or reset this run.</p>
 <Panel {...props} id="scenario" model={modelNow}/></>
}
