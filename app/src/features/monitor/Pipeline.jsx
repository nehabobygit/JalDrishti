import React from 'react'
import { displayReading, values } from './telemetryCore'

export default function Pipeline({feed,analysis,inspect}) {
  const {sample,live,status}=feed
  const [flow,...heads]=values(sample)
  const moving=flow>0
  const alert=analysis?.status==='Suspected leak'
  const label=(v,index)=>sample?displayReading(v,index):'—'
  return <section className="jd-pipeline">
    <div className="jd-pipe-card">
      <div className="jd-pipe-title"><h2>Test pipeline</h2><span>{live?'Velxio':'Replay'} · {status}</span></div>
      <svg viewBox="0 0 480 228" role="img" aria-label={'Inlet '+label(flow,0)+', pressure heads '+heads.map(v=>label(v,1)).join(', ')}>
        <defs>
          <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="#4fcbf5"/><stop offset="1" stopColor="#0874cc"/>
          </linearGradient>
        </defs>
        <rect x="14" y="146" width="450" height="44" rx="19" fill="#d3e3ed"/>
        <rect x="17" y="150" width="444" height="36" rx="16" fill={flow==null?'#a5baca':'url(#water)'}/>
        {moving && <path className="jd-current" style={{animationDuration:(8/flow)+'s'}} d="M27 168H451" stroke="#dcf8ff" strokeWidth="4" strokeLinecap="round" strokeDasharray="11 25"/>}
        <g fill="#183953" fontSize="16" fontWeight="600">
          <text x="14" y="110">Q0</text><text x="14" y="134">{label(flow,0)}</text>
          <text x="14" y="215" fontSize="14">{flow==null?'No flow reading':moving?'Inlet flow →':'Flow stopped'}</text>
        </g>
        {heads.map((v,i)=>{
          const zone='ABC'[i]
          const flagged=alert&&analysis.zone===zone
          const fill=Math.min(1,Math.max(0,(v??0)/40))*68
          const color=flagged?'#c33b29':'#075fba'
          return <g key={zone} transform={'translate('+(164+i*125)+' 0)'} textAnchor="middle" fontSize="16" fontWeight="600">
            <rect x="-51" y="5" width="102" height="134" rx="13" fill={flagged?'#fff0ea':'#eef6fc'}/>
            <text y="26" fill="#365573">P{i+1} · {zone}</text>
            <text y="49" fill={color}>{label(v,1)}</text>
            <rect x="-11" y="59" width="22" height="91" rx="6" fill="#c3d7e7"/>
            {v!=null&&<rect x="-7" y={130-fill} width="14" height={fill+16} rx="4" fill={color}/>}
            <path d="M-18 79H18" stroke="#456177" strokeDasharray="3 2"/>
            <circle cx="0" cy="168" r="9" fill={v==null?'#9aabb8':color} stroke="white" strokeWidth="3"/>
            <text y="215" fill={flagged?color:'#547089'} fontSize="14">{flagged?'Suspected':'GPIO '+[35,32,33][i]}</text>
          </g>
        })}
      </svg>
      <p>Q0 controls flow speed. P1–P3 show pressure head at test points A–C. The dashed line marks 30 m.</p>
      {sample && analysis && <div className="jd-pipe-result" data-alert={alert}>
        <strong>{analysis.status}{analysis.zone?' · '+analysis.zone:''}</strong>
        {analysis.lossLitres!=null && <span>{analysis.lossLitres} L estimated loss</span>}
        <button onClick={inspect}>Details</button>
      </div>}
      {!sample && <p role="status">Waiting for fresh data. Run the ESP32 sketch in Velxio or select ESP32 demo and press Play.</p>}
    </div>
  </section>
}
