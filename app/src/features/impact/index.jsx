import React from 'react'
import {Droplets} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'

export const title='Service impact'
export const Icon=Droplets
// TODO: Supply impact results and connect controls through the feature adapter.
export default function Feature({model=data.impact, ...props}){
 return <Panel {...props} id="impact" model={model}/>
}
