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
  ['features', 'Features'], ['map-view', '3D Map'], ['how-it-works', 'How it works'], ['impact', 'Impact']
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
        <HowItWorks />
        <Impact />
      </main>
      <footer className="jd-footer">
        <div className="jd-width">
          <Brand />
          <span>Simulation prototype · Kengeri Satellite Town, Bengaluru</span>
          <a href="#home">Back to top <ArrowUp /></a>
        </div>
      </footer>
    </div>
  )
}
