import React, { useEffect, useState } from 'react'
import { ArrowRight, ArrowDown, MapPin, Pause, Play, Activity, Waves, Droplets } from 'lucide-react'
import './hero.css'

function WaterMotion() {
  // Traces only the clear sections of the cutaway. No sensor data drives this illustration.
  return (
    <svg className="water-motion" aria-hidden="true" viewBox="0 0 1254 1254" fill="none">
      <g className="traces" strokeLinecap="round">
        <path d="M116 861L179 889M311 944L429 996M799 1001L890 960" />
        <path d="M144 780L208 774Q226 773 226 753M315 866L388 857Q415 855 415 834M549 959L590 948Q610 943 610 923M897 885L847 870Q835 868 835 849M1070 792L1017 777" />
        <path d="M95 740V695M256 824V758M504 922V849M745 949V886M944 850V792M1101 773V727M1188 732V693" />
      </g>
      {[0,1,2,3,4,5].map(n =>
        <circle key={n} r={n % 2 ? 4 : 6} fill="#f3ffff" stroke="#06a7ee" strokeWidth="1.5">
          <animateMotion dur={0.85 + n * 0.07 + 's'} begin={n * 0.19 + 's'} repeatCount="indefinite"
            path={`M1025 916 Q${1060+n*8} ${927-n*2} ${1056+n*15} ${1014+n*6}`}/>
          <animate attributeName="opacity" values="0;1;1;0" dur={0.85 + n * 0.07 + 's'} begin={n * 0.19 + 's'} repeatCount="indefinite"/>
        </circle>
      )}
    </svg>
  )
}

function Neighbourhood({ choose, animated }) {
  return (
    <div className="cutaway">
      <img className="cutaway-art" src="/neighbourhood.png" width="1254" height="1254" fetchPriority="high"
        alt="Concept model of a Bengaluru neighbourhood with rooftop storage tanks and a leaking water main beneath the street."/>
      {animated && <WaterMotion />}
      <a className="annotation refill" onClick={() => choose('refill')} href="#problem" aria-label="Explore the tank refill example">
        <span className="anchor-dot" />
        <span className="tag"><Waves />Tank refill</span>
      </a>
      <a className="annotation leak" onClick={() => choose('leak')} href="#problem" aria-label="Explore the hidden leak example">
        <span className="anchor-dot" />
        <span className="tag"><Droplets />Hidden leak</span>
      </a>
    </div>
  )
}

function Contours() {
  return (
    <svg className="contours" viewBox="0 0 1440 410" preserveAspectRatio="none" aria-hidden="true">
      {Array.from({ length: 21 }, (_, n) => (
        <path key={n} d={`M-40 ${55+n*12} C196 ${58+n*18} 316 ${432-n*5} 652 ${288+n*10} S1170 ${202+n*18} 1490 ${28+n*8}`}/>
      ))}
    </svg>
  )
}

export default function Hero({ choose, paused, setPaused }) {
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    observer.observe(document.getElementById('home'))
    return () => observer.disconnect()
  }, [])
  return (
    <section className="intro" id="home" aria-labelledby="mission">
      <Contours />
      <div className="jd-width hero-grid">
        <div className="mission">
          <div className="kicker"><Activity />Water network intelligence</div>
          <h1 id="mission">A refill above.<br/><span>A leak below.</span></h1>
          <p>A filling tank and a leaking pipe can cause the same pressure drop. JalDrishti is a digital twin designed to help water crews tell them apart and decide where to inspect first.</p>
          <div className="hero-actions">
            <a className="jd-btn primary" href="#features">Explore platform <ArrowRight /></a>
            <a className="jd-btn outline" href="#how-it-works">How it works <ArrowDown /></a>
          </div>
        </div>
        <Neighbourhood choose={choose} animated={visible && !paused} />
        <div className="hero-foot">
          <a href="#problem"><span className="mouse" />Scroll to discover</a>
          <span className="site-name"><MapPin />Kengeri Satellite Town, Bengaluru</span>
          <button type="button" onClick={() => setPaused(!paused)} aria-label={paused ? 'Play animations' : 'Pause animations'} title={paused ? 'Play animations' : 'Pause animations'}>
            {paused ? <Play /> : <Pause />}
          </button>
        </div>
      </div>
    </section>
  )
}
