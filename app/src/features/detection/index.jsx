import React from 'react'
import {ScanLine} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'

export const title='Leak detection'
export const Icon=ScanLine
export default function Feature({ analysis, model=data.detection, ...props }){
 const liveModel=analysis ? {
  description: analysis.status + ' · ' + analysis.reason,
  rows: [
   ['Status', analysis.status],
   ['Confidence', analysis.confidence ? analysis.confidence+'%' : 'Unavailable'],
   ['Suspected zone', analysis.zone ? 'Zone '+analysis.zone : 'Pending'],
   ['Evidence', analysis.reason],
  ],
  actions:['Configure thresholds','Save detection']
 } : {...model, description:'Example only · Connect the detector output to display live results. ' + model.description}
 return <Panel {...props} id="detection" model={liveModel}/>
}
