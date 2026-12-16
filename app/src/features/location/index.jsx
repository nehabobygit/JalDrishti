import React from 'react'
import {Locate} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'

export const title='Localisation'
export const Icon=Locate
// TODO: Supply location results and connect controls through the feature adapter.
export default function Feature({model=data.location, ...props}){
 return <Panel {...props} id="location" model={model}/>
}
