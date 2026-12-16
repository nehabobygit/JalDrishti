import React, { useMemo, useState } from 'react'
import { ArrowLeft, Printer, LocateFixed, Ruler, CircleDot, Route, ArrowUpRight } from 'lucide-react'
import Brand from '../ui/Brand'
import { digitalTwin as twin } from '../features/digitalTwinBundle'
import { Evidence, Handoff } from './Operations'
import { prediction, plan, readAssets, evidence } from './plan'
import SurveyMap from './SurveyMap'
import './repair.css'

const fmt = n => n.toLocaleString('en-IN',{maximumFractionDigits:1})
const coords = ([x,y]) => Math.abs(y).toFixed(6)+(y<0?'° S, ':'° N, ')+Math.abs(x).toFixed(6)+(x<0?'° W':'° E')

export default function Repair({hash}) {
  const [,run,index]=hash.split('/')
  const [zone,setZone]=useState('SW')
  const [selected,select]=useState('')
  const [radius,setRadius]=useState(50)
  const [width,setWidth]=useState(1.5)
  const [assets,save]=useState({})
  const [notice,message]=useState('')
  const [mode,changeMode]=useState('leak')
  const [comparison,compare]=useState(200)
  const result=useMemo(()=>prediction(twin,zone,run,Number(index),mode),[zone,run,index,mode])
  const audit=useMemo(()=>evidence(twin,result),[result])
  const data=plan(twin?.network,result,assets,radius,width,selected,comparison)
  const nearest=data?.nearest
  async function upload(e){
    const file=e.target.files[0]
    e.target.value=''
    if(!file)return
    try{
      if(file.size>1000000) throw Error()
      const next=readAssets(await file.text())
      save(next)
      message(file.name+' loaded · '+next.manholes.length+' access records · '+Object.keys(next.depths).length+' depth records')
    } catch { save({}); message('Could not read assets. Check the JSON format and 1 MB limit.') }
  }
  return <div className="pg">
    <header><Brand/><a href="#field-tools"><ArrowLeft/>Home</a><button onClick={()=>window.print()} disabled={!data}><Printer/>Print brief</button></header>
    <main>
      <div className="pg-top"><div><small>JALDRISHTI / FIELD OPERATIONS</small><h1>Pipeline GPS</h1></div>
      {run ? <div>Workspace replay · Step {index} <a href="#pipeline-gps">Open training exercise</a></div> :
      <label>Training zone<select value={zone} onChange={e=>{setZone(e.target.value);select('')}}>
        {Object.entries(twin?.zones??{}).map(([id,z])=><option key={id} value={id}>{z.name}</option>)}
      </select></label>}</div>
      {!run && <div className="pg-switch pg-mode">{[['leak','Leak exercise'],['offline','P2 offline'],['healthy','Healthy supply']].map(([id,title])=><button key={id} aria-pressed={mode===id} onClick={()=>changeMode(id)}>{title}</button>)}</div>}
      <div className="pg-warning"><strong>{run?'Model replay':'Training exercise'}</strong> · {run?'Recalculated from the selected twin run.':mode==='healthy'?'Healthy reference readings only.':'A simulated pressure drop and flow increase are applied to the healthy network.'} Routes are modelled. Confirm utility locations and access with the operator before field work. This brief does not authorize excavation.</div>
      {!data ? <section><h2>{result?.status==='Normal'?'Normal supply · No survey recommended':'No supported pipe prediction'}</h2><p>A suspected leak with a matched city junction is required. A zone alone cannot identify a pipe.</p><a href="#pipeline-gps">Open training exercise</a></section> :
      <div className="pg-layout">
        <Evidence audit={audit} result={result}/>
        <section>
          <small><LocateFixed/> CANDIDATE PIPE CORRIDOR</small>
          <h2>{twin.zones[result.zone]?.name} · {result.candidateNode}</h2>
          <p>{result.candidateNode} → {data.pipe.other} · {fmt(data.pipe.length)} m along the model route</p>
          <SurveyMap data={data} radius={radius} node={result.candidateNode}/>
          <strong>{coords(data.center)}</strong>
          <p>Pressure matching points to {result.candidateNode}. The model cannot distinguish its connected branches. Branches are listed by ID. Shared routes count once in the comparison.</p>
          <div className="pg-pipes">{data.pipes.map(p=><button key={p.id} aria-pressed={p===data.pipe} onClick={()=>select(p.id)}>
            <strong>{p.id}</strong><span>to {p.other}</span><span>{fmt(p.length)} m</span>
          </button>)}</div>
          <p>Survey endpoint on {data.pipe.id} · {coords(data.pipe.trace.at(-1))}</p>
        </section>
        <section>
          <small><Route/> INSPECTION BRIEF</small>
          <h2>{audit.supported?'Survey from '+result.candidateNode:'Restore sensor coverage first'}</h2>
          <p>Verify the junction against utility records. Once the evidence is verified, request a surface leak survey along the first {radius} m of each connected branch, stopping at its endpoint. Confirm the source before planning any opening.</p>
          <div className="pg-item"><CircleDot/><div>Nearest accessible manhole<strong>{nearest ? nearest.id+' · '+fmt(nearest.meters)+' m straight-line' : 'No confirmed access record'}</strong>
            {nearest ? <p>{coords([nearest.lng,nearest.lat])} · Crew-supplied access. Verify the route on site.</p> : <p>Model junctions do not establish manhole access.</p>}</div></div>
          <div className="pg-item"><Ruler/><div>Pipe depth · {data.pipe.id}<strong>{data.depth ? data.depth+' m · crew record' : 'Depth unavailable'}</strong></div></div>
          <details><summary>Load crew asset records</summary>
            <p>Local JSON only. Use surveyed coordinates and pipe IDs. Example format</p>
            <code>{JSON.stringify({manholes:[{id:'MH-example',lat:12.95,lng:77.5,accessible:false}],depths:{'PIPE-ID':1.2}})}</code>
            <input type="file" aria-label="Crew asset JSON" accept=".json" onChange={upload}/>
            <p role="status">{notice}</p>
          </details>
          <div className="pg-controls">
            <label>Survey length per branch<strong>{radius} m</strong></label>
            <input aria-label="Planning radius in metres" type="range" min="10" max="250" step="10" value={radius} onChange={e=>setRadius(+e.target.value)}/>
            <p>Measured along the pipe. The circle shows the maximum reach. A calibrated localization uncertainty radius is unavailable.</p>
            <label>Comparison length per branch<select value={comparison} onChange={e=>compare(+e.target.value)}>{[50,100,150,200,250,300,500].map(n=><option key={n} value={n}>{n} m</option>)}</select></label>
            <label>Assumed corridor width<select value={width} onChange={e=>setWidth(+e.target.value)}>{[1,1.5,2,2.5,3].map(n=><option key={n} value={n}>{n} m</option>)}</select></label>
          </div>
        </section>
        <section className="pg-area">
          <div><small>POTENTIAL EXCAVATION AREA AVOIDED</small><h2>{fmt(data.avoided)} m²</h2></div>
          <div><strong>{fmt(data.full)} m² comparison → {fmt(data.targeted)} m² targeted</strong>
          <p>{data.targeted>=data.full?'No reduction at these settings. ':''}Illustrative comparison of {comparison} m versus {radius} m per branch at {width} m width, capped at each endpoint. Identical route segments count once. Actual excavation and savings are unknown.</p></div>
        </section>
        <Handoff key={result.candidateNode+mode+data.pipe.id} {...{data,run,result,audit,radius,width,comparison,zone:result.zone,mode}}/>
      </div>}
      <a href="#workspace/location">Open leak localisation <ArrowUpRight/></a>
    </main>
  </div>
}
