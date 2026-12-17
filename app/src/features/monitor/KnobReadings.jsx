import React from 'react'
import { displayReading, values } from './telemetryCore'

const pins = [34,35,32,33]
const names = ['Inlet flow','Head A','Head B','Head C']

export default function KnobReadings({sample,reference,colors,live,source}) {
  const observed = values(sample)
  const baseline = sample && reference.length
    ? reference.find(row=>row.step===sample.step) ?? reference[sample.step % reference.length]
    : null
  const expected = values(baseline)
  const esp = live || source === 'espDemo'
  return <div className="jd-knobs">
    {pins.map((pin,i)=>{
      const value=observed[i], target=expected[i], max=i?40:20
      const present=Number.isFinite(value)
      const valid=present && value>=0 && value<=max
      const pct=valid ? value/max*100 : null
      const showTarget=valid && Number.isFinite(target) && target>=0 && target<=max
      return <div className="jd-channel" key={pin} style={{'--signal':colors[i]}}>
        <div><strong>{i?'P'+i:'Q0'} · {names[i]}</strong>
          <b>{sample ? displayReading(value,i) : '—'}</b>
        </div>
        {esp && <div className="jd-track" aria-hidden="true">
          {valid && <span style={{width:pct+'%'}}/>}
          {showTarget && <i style={{left:target/max*100+'%'}}/>}
        </div>}
        <div className="jd-channel-meta">
          <span>{esp ? 'GPIO '+pin : 'Sensor '+(i+1)}</span>
          {valid && esp && <span>{Number(pct.toFixed(1))}%</span>}
          {present && Number.isFinite(target) && <span>Ref {displayReading(target,i)}</span>}
        </div>
      </div>
    })}
    <details><summary>How to read these channels</summary>
      {esp && <p>Bars show the reported value as a fraction of the simulated range. The tick marks the healthy reference. Q0 spans 0–20 L/s and P1–P3 span 0–40 m of water head.</p>}
      <p>A, B and C are test locations. Zero is a reading. Offline means a missing value. A dash means no current sample.</p>
      {live && <p>Match the run and step with Velxio Serial Monitor at 115200 baud. The sketch samples about every 2 seconds. After 12 seconds without a new packet, current values clear.</p>}
      {sample && <p>Run <code>{sample.run}</code></p>}
    </details>
  </div>
}
