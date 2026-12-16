import React, { useEffect, useState } from 'react'
import { ArrowUpRight, ArrowUp, Menu, X } from 'lucide-react'
import Brand from '../ui/Brand'
import Hero from './Hero'
import { Problem, Solution, HowItWorks, Impact } from './Story'
import Capabilities from './Capabilities'
import MapPreview from './MapPreview'
import './landing.css'

const links = [
  ['home', 'Home'], ['problem', 'Problem'], ['solution', 'Solution'],
  ['features', 'Features'], ['map-view', '3D Map'], ['field-tools', 'Pipeline GPS'], ['how-it-works', 'How it works'], ['impact', 'Impact']
]

function Navigation() {
  const [menu, setMenu] = useState(false)
  const [active, setActive] = useState('home')

  useEffect(() => {
    const sections = links.map(([id]) => document.getElementById(id))
    function currentSection() {
      const bottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 3
      setActive(bottom ? 'impact' : sections.findLast(s => s.getBoundingClientRect().top <= innerHeight * .34)?.id || 'home')
    }
    currentSection()
    window.addEventListener('scroll', currentSection, { passive: true })
    return () => window.removeEventListener('scroll', currentSection)
  }, [])

  useEffect(() => {
    if (!menu) return
    const close = e => {
      if (e.key === 'Escape' || (e.type === 'pointerdown' && !e.target.closest('.jd-header'))) setMenu(false)
    }
    document.addEventListener('keydown', close)
    document.addEventListener('pointerdown', close)
    return () => {
      document.removeEventListener('keydown', close)
      document.removeEventListener('pointerdown', close)
    }
  }, [menu])

  return (
    <header className="jd-header">
      <div className="jd-width" onClick={e => { if (e.target.closest('a')) setMenu(false) }}>
        <Brand />
        <nav aria-label="Main" id="sections" className={menu ? 'is-open' : ''}>
          {links.map(([id, title]) => (
            <a key={id} href={'#' + id} aria-current={active === id ? 'location' : undefined}>{title}</a>
          ))}
        </nav>
        <a className="jd-btn workspace-link" href="#workspace">Open workspace <ArrowUpRight /></a>
        <button type="button" className="menu-button" aria-label={menu ? 'Close menu' : 'Open menu'} aria-controls="sections" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          {menu ? <X /> : <Menu />}
        </button>
      </div>
    </header>
  )
}

export default function Landing() {
  const [example, choose] = useState('refill')
  const [paused, setPaused] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('arrived')
          observer.unobserve(entry.target)
        }
      })
    }, { rootMargin: '0px 0px -5% 0px' })
    document.querySelectorAll('.reveal').forEach(s => observer.observe(s))
    return () => observer.disconnect()
  }, [])

  return (
    <div className={paused ? 'landing still' : 'landing'}>
      <Navigation />
      <main>
        <Hero choose={choose} paused={paused} setPaused={setPaused} />
        <Problem example={example} choose={choose} />
        <Solution />
        <Capabilities />
        <MapPreview />
        <section id="field-tools">
          <div className="jd-width">
            <div><small>FIELD OPERATIONS</small><h2>Pipeline GPS</h2>
                <p>Which pipes share the suspected junction? Test the sensor evidence, compare survey routes and prepare a brief for the repair crew.</p>
                <a className="jd-btn primary" href="#pipeline-gps">Open Pipeline GPS <ArrowUpRight/></a>
              </div>
              <div className="field-example">
                <div><strong>Kengeri · Training case</strong><span>BLR-SW-J2</span></div>
                <svg viewBox="0 0 460 180" role="img" aria-label="Two branches sharing a survey corridor">
                  <defs><pattern id="field-grid" width="23" height="23" patternUnits="userSpaceOnUse"><path d="M23 0H0V23" fill="none" stroke="#25465c"/></pattern></defs>
                  <rect width="460" height="180" fill="url(#field-grid)"/>
                  <g fill="none" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M0 32H124L182 90H318" stroke="#6bb3ff" strokeWidth="6"/>
                    <path d="M0 147H125L182 90" stroke="#81b7c8" strokeWidth="6"/>
                    <path d="M182 90H318" stroke="#5de5ce" strokeWidth="10"/>
                    <circle cx="318" cy="90" r="66" strokeDasharray="5 5" fill="#56e7d422" stroke="#57e2c9"/>
                    <circle cx="318" cy="90" r="10" fill="#ff9258" stroke="white" strokeWidth="4"/>
                  </g>
                  <g fill="white" fontSize="13" fontWeight="600"><text x="24" y="22">BLR-P032</text><text x="24" y="168">BLR-P035</text><text x="195" y="74">Shared route</text></g>
                </svg>
                <div><span>Two candidate pipes</span><span>Illustrative layout</span></div>
              </div>
          </div>
        </section>
        <HowItWorks />
        <Impact />
      </main>
      <footer className="jd-footer">
        <div className="jd-width">
          <Brand />
          <span>Simulation prototype · Bengaluru, Karnataka</span>
          <a href="#home">Back to top <ArrowUp /></a>
        </div>
      </footer>
    </div>
  )
}
