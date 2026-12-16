import React from 'react'
import {ListOrdered} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'

export const title='Inspection queue'
export const Icon=ListOrdered
// TODO: Supply queue results and connect controls through the feature adapter.
export default function Feature({model=data.queue, ...props}){
 return <Panel {...props} id="queue" model={model}/>
}
