import React from 'react'
import { House, Gauge, Waves } from 'lucide-react'

// Illustrative artwork, deliberately independent of sensor readings or detection logic.
const traces = {
  flow: [
    'M22 89 L64 88 C91 88 87 32 142 32 S196 75 255 85 S400 89 474 89',
    'M22 89 L64 88 C91 88 87 32 142 32 S196 63 255 62 S398 52 474 46'
  ],
  pressure: [
    'M22 159 L64 159 C91 159 94 213 143 213 S210 164 255 159 S400 159 474 159',
    'M22 159 L64 159 C91 159 94 213 143 213 S210 188 255 189 S412 195 474 202'
  ]
}

export function Curves({ leak }) {
  return (
    <div className="curves">
      <svg viewBox="0 0 498 275" role="img" aria-label={leak ?
        'Flow stays high and pressure stays low after the usual refill window.' :
        'Flow rises and pressure falls, then both return to their usual levels.'}>
        <rect x="65" y="14" width="188" height="221" rx="5" fill="#edf7ff" />
        <path d="M22 59H474M22 89H474M22 159H474M22 191H474M22 235H474" fill="none" stroke="#d4e1ec" strokeDasharray="3 4" />
        <path d="M253 14V235" stroke="#b3cce3" strokeDasharray="5 4" />
        <g fill="#426582" fontSize="14" fontWeight="560">
          <text x="22" y="24">Flow</text>
          <text x="22" y="141">Pressure</text>
          <text x="159" textAnchor="middle" y="258">Tank filling</text>
          <text x="363" textAnchor="middle" y="258">After refill</text>
        </g>
        {Object.values(traces).map(([normal, suspect], i) => (
          <g key={i} fill="none" strokeLinecap="round">
            {leak && <path d={normal} stroke="#8fa5ba" strokeWidth="2.5" strokeDasharray="5 6"/>}
            <path key={String(leak)} className="draw-curve" d={leak ? suspect : normal} pathLength="1" stroke={i ? '#009793' : '#086de5'} strokeWidth="4"/>
            <circle cx="474" cy={leak ? [46,202][i] : [89,159][i]} r="6" stroke="#fff" strokeWidth="2" fill={i ? '#009793' : '#086de5'}/>
          </g>
        ))}
      </svg>
      <div className="chart-key">
        <span>Illustrative curves</span>
        {leak && <span>Dashed line = normal refill</span>}
      </div>
    </div>
  )
}

const branches = ['A','B','C']
export function NetworkDiagram({ highlight = 'network' }) {
  const pattern = React.useId()
  const focus = ['location','impact','queue'].includes(highlight)
  return (
    <svg className="network-art" viewBox="0 0 520 302" role="img" aria-label="Illustrative network. A flow meter at the inlet and one pressure sensor on each of three branches with four demand junctions each.">
      <defs>
        <pattern id={pattern} width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r=".9" fill="#aaccdf"/>
        </pattern>
      </defs>
      <rect width="520" height="302" fill={'url(#' + pattern + ')'} opacity=".7"/>
      <path d="M51 151H147M147 51V251" stroke="#92c9ff" strokeWidth="10" strokeLinejoin="round" />
      <circle cx="51" cy="151" r="29" fill="#e7faf9" stroke="#00a4a7" strokeWidth="2"/>
      <Waves x="35" y="135" size="32" color="#008e91" />
      <text x="51" y="203" fontSize="15" fill="#47677e" textAnchor="middle">Inlet</text>
      <text x="110" y="131" fontWeight="650" fontSize="16" textAnchor="middle" fill="#007e89">Q0</text>
      <circle cx="110" cy="151" r="9" fill="#008e91" stroke="white" strokeWidth="3"/>
      {branches.map((zone,i) => {
        const selected = i === 1 && focus
        const hue = selected ? '#e98530' : '#0874e8'
        return (
          <g key={zone} transform={'translate(147 '+(51+100*i)+')'} opacity={focus && !selected ? .51 : 1}>
            <path d="M0 0H320" stroke={hue} opacity=".4" strokeWidth="10" strokeLinecap="round"/>
            <path className="network-flow" d="M0 0H320" stroke={hue} strokeWidth="3" strokeDasharray="6 21" strokeLinecap="round"/>
            {[0,1,2,3].map(n => <circle key={n} cx={35+65*n} cy="0" r="7" fill={selected && highlight === 'impact' ? hue : 'white'} stroke={hue} strokeWidth="3"/>)}
            <circle cx="165" r="18" fill={hue} stroke="white" strokeWidth="2"/>
            <Gauge x="154" y="-11" size="22" color="white"/>
            <text x="165" y="-26" fill={hue} fontSize="16" fontWeight="650" textAnchor="middle">P{i+1}</text>
            <rect x="291" y="-22" width="46" height="44" rx="10" fill="white" stroke="#c7dfef" />
            <House x="302" y="-12" size="24" color={hue}/>
            <text x="314" y="43" fill="#314f69" fontSize="15" fontWeight="600" textAnchor="middle">Zone {zone}</text>
          </g>
        )
      })}
    </svg>
  )
}
