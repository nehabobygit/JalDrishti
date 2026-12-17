import React from 'react'
import { ChevronRight, Radio, Waves } from 'lucide-react'
import { digitalTwin } from '../features/digitalTwinBundle'

export default function Panel({ id, model }) {
  if (!model) return <p>No results yet</p>
  return (
    <>
      {model.description && <p>{model.description}</p>}
      {model.rows.map(([key, value]) => <div className="row" key={key}><span>{key}</span><strong>{value}</strong></div>)}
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
