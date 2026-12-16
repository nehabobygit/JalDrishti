import React from 'react'
import {ListOrdered} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'
import { stations } from '../../mock/network'

export const title='Inspection queue'
export const Icon=ListOrdered
export default function Feature({ analysis, model=data.queue, select, ...props }){
 const incidents=analysis?.incidents || []
 const liveModel=incidents.length ? {
  description:'Member 1 ranked these separate incidents for the same evaluation window.',
  rows:incidents.slice().sort((a,b)=>b.priority-a.priority).map((incident,index)=>[
   (index+1)+'. Zone '+incident.zone+' · '+incident.lossLitres+' L · '+incident.affectedNodes+' nodes',
   incident.priority+' points',
  ]),
  actions:[]
 } : {...model, description:'Example only · Waiting for Member 1 incident queue. ' + model.description}
 return <><Panel {...props} id="queue" model={liveModel}/>
 {incidents.map(incident=>{
  const station=stations.find(item=>item.id==='P'+(incident.zone.charCodeAt(0)-64))
  return station&&<button key={incident.zone} onClick={()=>select?.(station)}>View Zone {incident.zone} on map</button>
 })}</>
}
