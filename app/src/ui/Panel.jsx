import React from 'react'
import { ChevronRight, Radio, Waves } from 'lucide-react'
import { digitalTwin } from '../features/digitalTwinBundle'

export default function Panel({ id, model, select, sensors }) {
  if (!model) return <p>No results yet</p>
  const sensorList = sensors ?? digitalTwin?.network?.sensors ?? []
  return (
    <>
      <p>{model.description}</p>
      {model.rows.map(([key, value]) => <div className="row" key={key}>{key}<strong>{value}</strong></div>)}
      {id === 'network' && (
        <>
          <h4>Sensor locations</h4>
          {sensorList.length ? sensorList.map((s, i) => (
            <button className="station" key={s.id} onClick={() => select(s)}>
              {i ? <Radio /> : <Waves />}<strong>{s.id}</strong>{s.name}<ChevronRight />
            </button>
          )) : <p>Sensor locations unavailable</p>}
        </>
      )}
      {Array.isArray(model.actions) && model.actions.length > 0 && (
        <details>
          <summary>Integration preview</summary>
          {model.actions.map(a => <button disabled key={a}>{a}</button>)}
          <p>Controls unlock when the module is connected.</p>
        </details>
      )}
    </>
  )
}
