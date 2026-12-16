import React, { useState } from 'react'
import {Network} from 'lucide-react'
import Panel from '../../ui/Panel'
import data from '../../mock/panels.json'
import { parseNetworkFiles } from './adapter'
import './network.css'

export const title='Network overview'
export const Icon=Network
export default function Feature({model=data.network, onNetworkLoaded, ...props}){
 const [files,setFiles]=useState({})
 const [error,setError]=useState('')
 const [loaded,setLoaded]=useState(null)
 async function load(){
  try{
   const network=parseNetworkFiles({
    nodesText:await files.nodes.text(),
    pipesText:await files.pipes.text(),
    sensorsText:await files.sensors.text(),
   })
   onNetworkLoaded(network)
   setLoaded(network.counts)
   setError('')
  }catch(reason){
   setError(reason instanceof Error?reason.message:'Could not load network files.')
  }
 }
 return <><Panel {...props} id="network" model={loaded?{
   description:'Member 2 network loaded · coordinates and pipe connections are shown on the map.',
    rows:[
     ['Nodes',String(loaded.nodes)],
     ['Pipes',String(loaded.pipes)],
     ['Sensors',String(loaded.sensors)],
     ['Connected to Q0',loaded.connectedNodes+'/'+loaded.nodes],
     ['Disconnected nodes',loaded.disconnectedNodes.length?loaded.disconnectedNodes.join(', '):'None'],
    ],
   actions:[],
  }:model}/>
  <div className="network-import">
   <p>Load Member 2 CSVs to replace the illustrative map network.</p>
   {['nodes','pipes','sensors'].map(name=><label key={name}>{name}.csv
    <input type="file" accept=".csv,text/csv" onChange={event=>{
     const file=event.target.files?.[0]
     if(file&&file.size>1_000_000){setError('Choose files smaller than 1 MB.');return}
     setFiles(current=>({...current,[name]:file||null}))
     setError('')
    }}/>
   </label>)}
   <button onClick={load} disabled={!files.nodes||!files.pipes||!files.sensors}>Load network on map</button>
   {error&&<p role="alert">{error}</p>}
   {loaded?.disconnectedNodes.length>0&&<p role="alert">Some nodes are not connected to the Q0 inlet through open pipes.</p>}
  </div>
 </>
}
