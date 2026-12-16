import React, { useState } from 'react'
import { ArrowUpRight, ChevronRight, Radio, FileSpreadsheet, ArrowRight, Cpu } from 'lucide-react'
import { features } from '../featureRegistry'
import mock from '../mock/panels.json'
import { NetworkDiagram, Curves } from './diagrams'

const descriptions = {
  network: 'Explore the reservoir, three supply branches and twelve demand junctions in the demonstration network.',
  monitor: 'Follow inlet flow and pressure against an expected refill. Missing readings stay visible as gaps.',
  detection: 'See why a persistent mismatch could trigger a review, even when a single pressure dip would be normal.',
  location: 'Compare the best branch match with the next closest fit. A small difference means the location is uncertain.',
  impact: 'Review unexplained flow and how many demand points could fall below a service pressure threshold.',
  queue: 'Compare separate incidents over the same 30 minutes. Zone B comes first here because more nodes could be affected.',
  scenario: 'Plan a refill or leak in the simulator and replay sample readings from a file or a virtual device.',
  evaluation: 'Test the proposed detector against a flow-only alarm on twelve unseen runs. No results have been recorded.'
}

function PreviewGraphic({ id }) {
  if (id === 'network' || id === 'impact' || id === 'location') {
    return <NetworkDiagram highlight={id}/>
  }
  if (id === 'monitor' || id === 'detection') return <Curves leak={id === 'detection'}/>
  if (id === 'queue') {
    return <div className="rankings">{mock.queue.rows.map(([caption, score]) =>
      <div key={caption}><div>{caption}<strong>{score}</strong></div>
        <div className="score"><span style={{ width: score.split(' ')[0] + '%' }} /></div>
      </div>
    )}</div>
  }
  if (id === 'scenario') {
    return (
      <div className="sources">
        <div><Cpu/>ESP32 demo</div><span>or</span><div><FileSpreadsheet/>CSV replay</div>
        <ArrowRight/><div><Radio/>Q0 · P1–P3</div>
      </div>
    )
  }
  if (id === 'evaluation') {
    return (
      <div className="run-plan">
        {['Normal supply','Tank refill','Slow leak','Sudden leak','Sensor offline'].map((title,i) =>
          <div key={title}><span>{title}</span>
            {Array.from({length:[2,3,3,2,2][i]},(_,n) => <i key={n} />)}
          </div>
        )}
        <span>Each square represents one planned test.</span>
      </div>
    )
  }
  return null
}

export default function Capabilities() {
  const [feature, select] = useState(features[0])
  const { id, title } = feature
  return (
    <section id="features" className="chapter">
      <div className="jd-width reveal">
        <div className="kicker">Platform features</div>
        <h2>Explore the operator’s tools.</h2>
        <p className="lede">Choose a feature to see its planned workspace. All examples use illustrative data.</p>
        <div className="capabilities">
          <div className="feature-picker" role="group" aria-label="Feature previews">
            {features.map(item => (
              <button key={item.id} aria-controls="feature-display" aria-pressed={item.id === id} onClick={() => select(item)}>
                <item.Icon/>{item.title}<ChevronRight />
              </button>
            ))}
          </div>
          <div className="feature-display" id="feature-display" aria-live="polite">
            <div key={id}>
              <div className="preview-title"><h3>{title}</h3><span>Concept preview</span></div>
              <p>{descriptions[id]}</p>
              <div className="preview-graphic"><PreviewGraphic id={id}/></div>
              <a href={'#workspace/' + id}>Open {title.toLowerCase()} <ArrowUpRight/></a>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
