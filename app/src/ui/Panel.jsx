import React from 'react'
import {ChevronRight,Radio,Waves} from 'lucide-react'
import {stations} from '../mock/network'
export default function Panel({id,model,select}){
 if(!model)return <p>No results yet</p>
 return <>
 <p>{model.description}</p>
 {model.rows.map(([key,value])=><div className="row" key={key}>{key}<strong>{value}</strong></div>)}
 {id==='network'&&<><h4>Sensor locations</h4>{stations.map((s,i)=><button className="station" key={s.id} onClick={()=>select(s)}>{i?<Radio/>:<Waves/>}<strong>{s.id}</strong>{s.name}<ChevronRight/></button>)}</>}
 <details><summary>Integration preview</summary>{model.actions.map(a=><button disabled key={a}>{a}</button>)}<p>Controls unlock when the module is connected.</p></details></>
}
