import React from 'react'
import {Droplets} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'

export const title='Service impact'
export const Icon=Droplets
export default function Feature({ analysis, model=data.impact, ...props }){
 const liveModel=analysis ? {
  description: analysis.status==='Suspected leak'
   ? 'Unexplained flow across the most recent observed interval.'
   : 'No confirmed loss estimate until a suspected leak is detected.',
  rows:[
   ['Estimated volume',analysis.lossLitres==null?'Pending':analysis.lossLitres+' L'],
   ['Affected nodes',analysis.affectedNodes==null?'Pending':analysis.affectedNodes],
   ['Predicted zone',analysis.zone?'Zone '+analysis.zone:'Pending'],
   ['Confidence',analysis.confidence?analysis.confidence+'%':'Unavailable'],
  ],
  actions:['View node estimates','Export impact']
 } : {...model, description:'Example only · Waiting for Member 1 impact results. ' + model.description}
 return <Panel {...props} id="impact" model={liveModel}/>
}
