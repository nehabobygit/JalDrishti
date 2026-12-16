import React from 'react'
import {ChartNoAxesCombined} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'

export const title='Evaluation'
export const Icon=ChartNoAxesCombined
// TODO: Supply evaluation results and connect controls through the feature adapter.
export default function Feature({model=data.evaluation, ...props}){
 return <Panel {...props} id="evaluation" model={model}/>
}
