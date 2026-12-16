import React from 'react'
import {ScanLine} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'

export const title='Leak detection'
export const Icon=ScanLine
// TODO: Supply detection results and connect controls through the feature adapter.
export default function Feature({model=data.detection, ...props}){
 return <Panel {...props} id="detection" model={model}/>
}
