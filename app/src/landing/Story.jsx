import React, { useState } from 'react'
import { ArrowRight, ArrowUpRight, Cylinder, Radio, ChartSpline, ClipboardCheck, Trees, House, Wrench } from 'lucide-react'
import { Curves, NetworkDiagram } from './diagrams'

export function Problem({ example, choose }) {
  const leak = example === 'leak'
  return (
    <section id="problem" className="chapter">
      <div className="jd-width split reveal">
        <div>
          <div className="kicker">The problem</div>
          <h2>Two causes.<br/>One pressure drop.</h2>
          <p>When water supply resumes in a Bengaluru distribution zone, many households may refill rooftop tanks at once. More water flows in and pressure falls across the network.</p>
          <p>A pipe leaking underground can give the same early readings. Sending a crew for every dip wastes time. Waiting too long risks losing water.</p>
        </div>
        <div className="example-plot">
          <div className="choice" role="group" aria-label="Compare illustrative events">
            <button aria-pressed={!leak} onClick={() => choose('refill')}>Tank refill</button>
            <button aria-pressed={leak} onClick={() => choose('leak')}>Hidden leak</button>
          </div>
          <Curves leak={leak}/>
          <p aria-live="polite">{leak ? 'Flow stays high and pressure stays low. A leak is one possible cause worth checking.' : 'As tanks fill up, demand settles and pressure recovers. A short dip can be normal.'}</p>
        </div>
      </div>
    </section>
  )
}

const decisions = [
  ['detection','When should we investigate?', 'Compare inlet flow and pressure with a healthy refill at the same supply minute. Look for a mismatch that lasts.'],
  ['location','Where should we start?', 'Compare the pressure pattern across three branches. Show the closest alternative when the evidence is weak.'],
  ['queue','Which inspection comes first?', 'Weigh the estimated litres at risk alongside the number of places that might lose adequate water pressure.']
]

export function Solution() {
  const [index, change] = useState(0)
  return (
    <section id="solution" className="chapter cool">
      <div className="jd-width reveal">
        <div className="kicker">Our solution</div>
        <h2>Four sensors. Three decisions.</h2>
        <p className="lede">A digital twin is a virtual copy of a water network. In our proposed simulation, one flow meter and three pressure sensors give operators a way to compare a suspected leak with an ordinary refill.</p>
        <div className="split solution-pair">
          <div className="blueprint">
            <NetworkDiagram highlight={decisions[index][0]} />
            <div className="chart-key"><span>Simulated network</span><span>{['4 sensor channels','Example match · Zone B','Example priority · Zone B'][index]}</span></div>
          </div>
          <div className="decisions">
            {decisions.map(([id,title,body],i) => (
              <div key={id}>
                <button aria-expanded={i === index} aria-controls={'explain-'+id} onClick={() => change(i)}>
                  <span>0{i+1}</span>{title}<ArrowRight />
                </button>
                <p id={'explain-'+id} hidden={i !== index}>{body} <a href={'#workspace/'+id}>View preview <ArrowUpRight /></a></p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

const stages = [
  [Cylinder,'Model a refill','Simulate healthy supply in a network with one reservoir, three branches and twelve demand junctions.'],
  [Radio,'Replay readings','Use the same four channels from a CSV file or an ESP32 demo. Keep the simulated event hidden.'],
  [ChartSpline,'Compare patterns','Check for persistent deviations, compare possible locations and flag gaps in the evidence.'],
  [ClipboardCheck,'Plan inspections','Order incidents by water at risk and service impact. Save the prediction before revealing the test event.']
]

export function HowItWorks() {
  return (
    <section id="how-it-works" className="chapter cool">
      <div className="jd-width reveal">
        <div className="kicker">How it works</div>
        <h2>From a reading to an inspection.</h2>
        <p className="lede">The proposed workflow uses simulated events so the team can check each decision against a known outcome.</p>
        <ol className="workflow">
          {stages.map(([Icon,title,copy],i) => (
            <li key={title}>
              <div><Icon/><span>0{i+1}</span></div>
              <h3>{title}</h3>
              <p>{copy}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}

const aims = [
  [Trees,'Conserve water','Bring persistent losses to attention sooner so that confirmed leaks can be repaired.'],
  [House,'Protect household supply','Consider how many parts of the neighbourhood might experience low pressure.'],
  [Wrench,'Focus crew time','Give field teams a starting point for inspection and highlight cases that need more evidence.']
]

export function Impact() {
  return (
    <section className="chapter outcomes" id="impact">
      <div className="jd-width split reveal">
        <div>
          <div className="kicker">Expected impact</div>
          <h2>More water reaching homes.</h2>
          <p>That’s the goal. This prototype illustrates a simulation. Measuring actual savings would require verified pipe routes, field readings and repair records.</p>
          <a className="jd-btn primary" href="#workspace">Open workspace <ArrowUpRight/></a>
        </div>
        <div>
          {aims.map(([Icon,title,copy]) => <div className="aim" key={title}><Icon/><div><h3>{title}</h3><p>{copy}</p></div></div>)}
        </div>
      </div>
    </section>
  )
}
