import React, { useEffect, useState } from 'react'
import {Locate} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'
import { stations } from '../../mock/network'

export const title='Localisation'
export const Icon=Locate
// TODO: Supply location results and connect controls through the feature adapter.
export default function Feature({ telemetry, analysis, model=data.location, select, ...props }){
 const [saved,setSaved]=useState(null)
 const [revealed,setRevealed]=useState(null)
 const run=telemetry?.sample?.run
 useEffect(()=>{setSaved(null);setRevealed(null)},[run])
 const liveModel=analysis ? {
  description: analysis.zone ? 'Detector candidate · '+(saved?'prediction saved':'save the prediction before revealing truth') :
   'No candidate zone is available from the connected detector.',
  rows:[
   ['First · Zone '+(analysis.zone||'—'),analysis.confidence==null?'Not provided':analysis.confidence+'%'],
   ['Alternative · Zone '+(analysis.alternative||'—'),analysis.alternative?'Candidate':'Not provided'],
   ['Prediction',saved?'Saved for run '+saved.run:'Not saved'],
   ['Actual event',revealed?String(revealed.event||'Revealed'):'Truth source not connected'],
  ],
  actions:[]
 } : {...model, description:'Example only · Candidate zones and distances require Member 1 signatures. ' + model.description}
 const candidate=analysis?.zone&&stations.find(item=>item.id==='P'+(analysis.zone.charCodeAt(0)-64))
 function savePrediction(){
  if(!analysis?.zone)return
  setSaved({run:run||'current',step:telemetry?.sample?.step??null,zone:analysis.zone,at:new Date().toISOString()})
 }
 async function revealEvent(){
  if(!saved||typeof telemetry?.revealEvent!=='function')return
  const event=await telemetry.revealEvent(saved)
  if(event)setRevealed(event)
 }
 return <div><Panel id="location" model={liveModel} select={select}/>
  {analysis&&<div className="location-actions">
   {candidate&&<button onClick={()=>select?.(candidate)}>View candidate zone</button>}
   <button onClick={savePrediction} disabled={!analysis.zone||Boolean(saved)}>Save prediction</button>
   <button onClick={revealEvent} disabled={!saved||typeof telemetry?.revealEvent!=='function'||Boolean(revealed)}>
    {typeof telemetry?.revealEvent!=='function'?'Reveal unavailable':revealed?'Event revealed':'Reveal actual event'}
   </button>
  </div>}</div>
}
