import React from 'react'
import {ChevronRight,Radio,Waves} from 'lucide-react'
import {stations} from '../mock/network'
export default function Panel({id,model,select}){
 if(!model)return <p>No results yet</p>
 return <>
 <p>{model.description}</p>
 {id==='monitor'&&<><svg viewBox="0 0 280 95" className="chart"><path stroke="#90a5bc" strokeDasharray="5 4" d="M0 80L55 72 90 42 145 31 220 58 280 65"/><path stroke="#0677ed" d="M0 77L55 68 90 35 145 16 220 37 280 40"/></svg>Q0 · Observed / dashed expected</>}
 {model.rows.map(([key,value])=><div className="row" key={key}>{key}<strong>{value}</strong></div>)}
 {['network','monitor'].includes(id)&&<><h4>Sensor locations</h4>{stations.map((s,i)=><button className="station" key={s.id} onClick={()=>select(s)}>{i?<Radio/>:<Waves/>}<strong>{s.id}</strong>{s.name}<ChevronRight/></button>)}</>}
 <details><summary>Integration preview</summary>{model.actions.map(a=><button disabled key={a}>{a}</button>)}<p>Controls unlock when the module is connected.</p></details></>
}
