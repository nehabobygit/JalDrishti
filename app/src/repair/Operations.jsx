import React, {useState} from 'react'
import { Activity, Navigation, FileDown } from 'lucide-react'

export function Evidence({audit,result}) {
  const {stable,trials,spread,supported,step}=audit
  const persistence=result.persistence
  return <section className="pg-evidence">
    <div className="pg-verdict"><small><Activity/> HYDRAULIC EVIDENCE · STEP {step}</small>
      <h2>{supported?'Verify the junction':'Hold for sensor review'}</h2>
      <p>{persistence.localizedInWindow} of {persistence.windowSize} recent samples show a local anomaly. {supported?'The model supports a surface survey. It cannot isolate one branch.':'Check missing or influential readings before narrowing the search.'}</p>
    </div>
    <div className="pg-traces">
      <strong>Difference from healthy supply</strong>
      {['Q0','P1','P2','P3'].map(key=>{
        const value=trials.find(t=>t.id.endsWith('-'+key))?.delta
        const flow=key==='Q0'
        const series=result.stepDiagnostics.slice(-8).map(d=>d.sensorResiduals?.['BLR-'+result.zone+'-'+key])
        const max=Math.max(.01,...series.filter(Number.isFinite).map(Math.abs))
        return <div key={key}><span>{key} {flow?'flow':'head'}</span>
          <svg viewBox="0 0 100 24" aria-label={key+' recent changes'} role="img">
            <path d="M0 12H100" stroke="#cbdae4" strokeDasharray="2 2"/>
            {series.map((v,i)=>Number.isFinite(v)?<rect key={i} x={i*12+3} width="8" rx="1.5" y={12-Math.max(0,flow?v:-v)/max*11} height={Math.max(1,Math.abs(v)/max*11)} fill={flow?'#0875dc':'#007e78'}/>:null)}
          </svg>
          <b>{value==null?'Offline':((flow?value:-value)>0?'+':'')+(flow?value:-value).toFixed(2)+(flow?' L/s':' m')}</b></div>
      })}
    </div>
    <div><strong>Sensor sensitivity</strong><h2>{stable} / {trials.length} unchanged</h2>
      <p>Each available local channel is omitted once and the junction match is recalculated.</p>
      <details><summary>Review individual tests</summary>
        {trials.map(t=><p key={t.id}>Without {t.id.split('-').at(-1)} → {t.node??'unresolved'} {t.shift>0?' · '+Math.round(t.shift)+' m away':''}</p>)}
        <p>Largest observed shift {Math.round(spread)} m. Stability cannot establish GPS accuracy.</p>
      </details>
    </div>
  </section>
}

export function Handoff({data,run,result,audit,radius,width,comparison,zone,mode}){
  const [notes,edit]=useState('')
  const [checks,set]=useState({})
  const items=['Operator reviewed route and utility records','Crew verified surface access','Independent survey recorded']
  const done=items.filter(i=>checks[i]).length
  const record={type:'Simulation inspection brief',issued:new Date().toISOString(),source:run||'training-'+mode,zone,
    node:result.candidateNode,coordinateOrder:'longitude, latitude',center:data.center,selected:data.pipe.id,
    branches:data.pipes.map(p=>({id:p.id,to:p.other,inspectionPath:p.trace})),access:data.nearest??null,depthM:data.depth??null,
    sensitivity:audit,surveyLengthM:radius,comparisonLengthM:comparison,widthM:width,estimatedFootprintM2:data.targeted,
    potentialAvoidedM2:data.avoided,checks:items.map(item=>({item,checked:!!checks[item]})),notes,excavationAuthorized:false}
  return <section className="pg-handoff">
    <div><small><Navigation/> CREW HANDOFF</small><h2>{done} of 3 checks recorded</h2>
      {items.map(item=><label key={item}><input type="checkbox" checked={!!checks[item]} onChange={e=>set({...checks,[item]:e.target.checked})}/>{item}</label>)}
    </div>
    <div><label htmlFor="pg-notes">Survey notes</label><textarea id="pg-notes" placeholder="Record observations, asset references or unresolved access…" value={notes} onChange={e=>edit(e.target.value)}/><div className="pg-print-notes">{notes}</div>
      <p>Export before changing the case or branch. Checks and notes stay on this page only.</p>
      <a href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(record,null,2))} download={'inspection-'+result.candidateNode+'.json'}><FileDown/> Download inspection record</a>
    </div>
  </section>
}
