import React from 'react'
import {ChartNoAxesCombined} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'

export const title='Evaluation'
export const Icon=ChartNoAxesCombined
// TODO: Supply evaluation results and connect controls through the feature adapter.
export default function Feature({model=data.evaluation, ...props}){
 const local={
  description:'Illustrative frozen-results template · 12 blind runs.',
  rows:[
   ['Combined vs flow only','Ready for Member 1 output'],
   ['Runs with a revealed answer','0 / 12'],
   ['Zone accuracy','Pending'],
   ['Median detection delay','Pending'],
   ['Volume error','Pending'],
   ['Top priority agreement','Pending'],
  ],
  actions:['Import frozen predictions','Import revealed answers','Calculate metrics']
 }
 return <Panel {...props} id="evaluation" model={local}/>
}
