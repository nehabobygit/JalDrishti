import React from 'react'
import {FlaskConical} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'

export const title='Scenario lab'
export const Icon=FlaskConical
// TODO: Supply scenario results and connect controls through the feature adapter.
export default function Feature({model=data.scenario, ...props}){
 return <Panel {...props} id="scenario" model={model}/>
}
