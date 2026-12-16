import React, { lazy, Suspense, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import './theme.css'
import Landing from './landing/Landing'
import { features } from './featureRegistry'

const Repair = lazy(() => import('./repair/Repair'))
const Workspace = lazy(() => import('./Workspace'))

function App() {
  const [hash, setHash] = useState(location.hash)
  const [route, feature] = hash.split('/')
  const repair = route === '#pipeline-gps'
  const workspace = route === '#workspace'
  const id = features.some(item => item.id === feature) ? feature : null

  useLayoutEffect(() => {
    const followLink = () => setHash(location.hash)
    window.addEventListener('hashchange', followLink)
    return () => window.removeEventListener('hashchange', followLink)
  }, [])

  useLayoutEffect(() => {
    document.title = repair ? 'Pipeline GPS · JalDrishti' : workspace
      ? 'JalDrishti — Bengaluru Workspace'
      : 'JalDrishti — Bengaluru Water Distribution Monitoring'
    // Restore the requested section when it did not exist during the hash change.
    if (workspace || repair) window.scrollTo(0, 0)
    else if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'instant' })
  }, [workspace, repair])

  if (repair) return <Suspense fallback={<div role="status">Preparing inspection brief…</div>}><Repair key={hash} hash={hash}/></Suspense>

  if (!workspace) return <Landing />
  return (
    <Suspense fallback={<div className="jd-loading" role="status">Opening workspace…</div>}>
      <Workspace featureId={id} />
    </Suspense>
  )
}

createRoot(document.getElementById('root')).render(<App />)
