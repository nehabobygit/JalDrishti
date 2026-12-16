import React from 'react'
import {Activity} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'

export const title='Sensor trends'
export const Icon=Activity
// TODO: Supply monitor results and connect controls through the feature adapter.
export default function Feature({model=data.monitor, ...props}){
 return <Panel {...props} id="monitor" model={model}/>
}
