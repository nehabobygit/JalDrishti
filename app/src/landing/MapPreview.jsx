import React, { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Maximize2, X } from 'lucide-react'

const Map = lazy(() => import('../map/Map'))

export default function MapPreview() {
  const host = useRef()
  const api = useRef()
  const [loaded, load] = useState(false)
  const [point, pick] = useState(null)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        load(true)
        observer.disconnect()
      }
    }, { rootMargin: '320px' })
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [])

  return (
    <section id="map-view" className="chapter">
      <div className="jd-width">
        <div className="map-heading">
          <div>
            <div className="kicker">Interactive 3D map</div>
            <h2>Bengaluru, Karnataka</h2>
          </div>
          <a className="jd-btn outline" href="#workspace"><Maximize2/> Open full map</a>
        </div>
        <p>Explore a 9-zone modelled water distribution network anchored across Bengaluru road corridors (not verified underground BWSSB routes). Select a sensor or any point on the map.</p>
        <div className="map-window" ref={host}>
          {loaded && <Suspense fallback={<div className="jd-loading">Loading the map…</div>}>
            <Map api={api} wide={false} embedded select={pick}/>
          </Suspense>}
          {point && <section className="popup float">
            <button onClick={() => pick(null)} aria-label="Dismiss location"><X/></button>
            <strong>{point.id} {point.name}</strong>
            <p>{point.at[1].toFixed(5)}° N · {point.at[0].toFixed(5)}° E</p>
            {point.id && 'Simulated sensor'}
          </section>}
        </div>
        <div className="map-note">
          <span>OpenStreetMap geography · Illustrative heights, pipes and sensors</span>
          <span>Right-drag to tilt or rotate</span>
        </div>
      </div>
    </section>
  )
}
