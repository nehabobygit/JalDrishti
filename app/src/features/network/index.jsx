import React from 'react'
import {Network} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'

export const title='Network overview'
export const Icon=Network
// TODO: Supply network results and connect controls through the feature adapter.
export default function Feature({model=data.network, ...props}){
 return <Panel {...props} id="network" model={model}/>
}
