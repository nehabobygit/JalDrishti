import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Radio, Waves, MapPin, ChevronLeft, PanelLeft, Play, Pause, RotateCcw, X, Info, Database, Menu, ArrowLeft, Activity } from 'lucide-react'
import Pipeline from './features/monitor/Pipeline'
import NetworkMap from './map/Map'
import { espTiming } from './features/monitor/esp32Demo'
import { useTelemetry } from './features/monitor/useTelemetry'
import { countActiveChannels, isCitywideSample, sampleReadingsMap, scenarioOptions, SCENARIO_DISPLAY_NAMES } from './features/monitor/telemetry'
import { normalizeAnalysis } from './features/analysis'
import { analyzeTelemetryRun, computeIncidentPriorityQueue } from './features/analyticsEngine'
import { digitalTwin, digitalTwinLoadError } from './features/digitalTwinBundle'
import Brand from './ui/Brand'
import { features } from './featureRegistry'
import { syncLeakIncidents, syncSensorSample } from './services/backendApi'

export default function Workspace({ featureId }) {
  const api = useRef()
  const telemetry = useTelemetry(featureId === 'monitor')
  const [customNetwork, setCustomNetwork] = useState(null)
  const activeNetwork = customNetwork ?? digitalTwin?.network ?? null
  const [incidentMap, setIncidentMap] = useState(() => new Map())

  const computedAnalysis = useMemo(() => {
    if (telemetry.live && !telemetry.sample) return null
    if (telemetry.live && telemetry.analysis) return telemetry.analysis
    return analyzeTelemetryRun({
      history: telemetry.history,
      reference: telemetry.reference,
      network: telemetry.fourChannel ? null : activeNetwork,
      digitalTwin: telemetry.fourChannel ? espTiming : digitalTwin,
      periodicBaseline: telemetry.live || telemetry.source === 'custom' || telemetry.hasCustomReference,
    })
  }, [
    telemetry.live,
    telemetry.sample,
    telemetry.analysis,
    telemetry.history,
    telemetry.reference,
    telemetry.source,
    telemetry.hasCustomReference,
    telemetry.fourChannel,
    activeNetwork,
  ])

  const incompatibleReference = telemetry.sample && telemetry.reference?.length &&
    isCitywideSample(telemetry.sample) !== isCitywideSample(telemetry.reference[0])
  const analysis = useMemo(() => {
    const result = normalizeAnalysis(computedAnalysis)
    if (incompatibleReference && result?.status === 'Insufficient data') {
      return { ...result, reason: 'The healthy reference uses different sensors. Load a matching reference in Sensor trends or select a Digital Twin scenario.' }
    }
    return result
  }, [computedAnalysis, incompatibleReference])

  // Track distinct suspected incidents across runs in the session; clear run on reset
  useEffect(() => {
    const activeRun = telemetry.sample?.run ?? analysis?.run
    if (!activeRun) return

    setIncidentMap(prev => {
      const next = new Map(prev)
      let changed = false

      if (!telemetry.live && telemetry.position === 0) {
        for (const key of [...next.keys()]) {
          if (key.startsWith(`live:${activeRun}:`) || key.startsWith(`sim:${activeRun}:`) || key.startsWith(activeRun + ':')) {
            next.delete(key)
            changed = true
          }
        }
        return changed ? next : prev
      }

      const runIncidents =
        Array.isArray(analysis?.incidents) && analysis.incidents.length > 0
          ? analysis.incidents
          : analysis?.status === 'Suspected leak' && analysis.zone && analysis.lossLitres != null
            ? [
                {
                  run: activeRun,
                  zone: analysis.zone,
                  status: analysis.recoveryStatus === 'recovering' ? 'recovering' : 'active',
                  lossLitres: analysis.lossLitres,
                  affectedNodes: analysis.affectedNodes,
                  reason: analysis.reason,
                },
              ]
            : []

      const activeKeysForRun = new Set()
      for (const inc of runIncidents) {
        if (!inc.zone || inc.lossLitres == null) continue
        const incRun = inc.run ?? activeRun
        const key = `${telemetry.live ? 'live' : 'sim'}:${incRun}:${inc.zone}`
        activeKeysForRun.add(key)
        const entry = {
          run: incRun,
          sourceType: telemetry.live ? 'live_esp32' : telemetry.source,
          zone: inc.zone,
          status: inc.status ?? 'active',
          firstAbnormalStep: inc.firstAbnormalStep ?? null,
          firstDetectionStep: inc.firstDetectionStep ?? null,
          estimatedOnsetStep: inc.estimatedOnsetStep ?? null,
          lastAbnormalStep: inc.lastAbnormalStep ?? null,
          recoveryStep: inc.recoveryStep ?? null,
          lossLitres: inc.lossLitres,
          scoringWindowLossLitres: inc.scoringWindowLossLitres ?? null,
          financialImpactInr: inc.financialImpactInr ?? null,
          affectedNodes: inc.affectedNodes ?? analysis?.affectedNodes ?? null,
          impactAvailable: Boolean(inc.impactAvailable ?? analysis?.impactAvailable),
          impactStatus: inc.impactStatus ?? analysis?.impactStatus ?? 'unknown_unavailable',
          minCandidateHeadM: inc.minCandidateHeadM ?? analysis?.minCandidateHeadM ?? null,
          maxPressureDeficitM: inc.maxPressureDeficitM ?? analysis?.maxPressureDeficitM ?? null,
          validFlowIntervals: inc.validFlowIntervals ?? analysis?.validFlowIntervals ?? null,
          missingFlowIntervals: inc.missingFlowIntervals ?? analysis?.missingFlowIntervals ?? null,
          dataCoveragePct: inc.dataCoveragePct ?? analysis?.dataCoveragePct ?? null,
          localisationState: inc.localisationState ?? analysis?.localisationState ?? null,
          reason: inc.reason || analysis?.reason || '',
        }
        const existing = next.get(key)
        if (
          !existing ||
          existing.lossLitres !== entry.lossLitres ||
          existing.affectedNodes !== entry.affectedNodes ||
          existing.impactStatus !== entry.impactStatus ||
          existing.financialImpactInr !== entry.financialImpactInr ||
          existing.status !== entry.status ||
          existing.recoveryStep !== entry.recoveryStep ||
          existing.lastAbnormalStep !== entry.lastAbnormalStep
        ) {
          next.set(key, entry)
          changed = true
        }
      }

      for (const key of [...next.keys()]) {
        if ((key.startsWith(`live:${activeRun}:`) || key.startsWith(`sim:${activeRun}:`)) && !activeKeysForRun.has(key)) {
          next.delete(key)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [
    telemetry.live,
    telemetry.position,
    telemetry.sample?.run,
    analysis?.run,
    analysis?.status,
    analysis?.recoveryStatus,
    analysis?.zone,
    analysis?.lossLitres,
    analysis?.affectedNodes,
    analysis?.reason,
    analysis?.incidents,
  ])

  const sessionIncidents = useMemo(
    () => computeIncidentPriorityQueue([...incidentMap.values()]),
    [incidentMap]
  )

  const syncStepSeconds = telemetry.fourChannel ? 2 : (digitalTwin?.manifest?.sample_seconds ?? 300)
  useEffect(() => {
    if (!telemetry.sample) return
    void syncSensorSample({
      sample: telemetry.sample,
      live: telemetry.live,
      source: telemetry.source,
      sensors: activeNetwork?.sensors,
      stepSeconds: syncStepSeconds,
    })
  }, [telemetry.sample, telemetry.live, telemetry.source, activeNetwork?.sensors, syncStepSeconds])

  useEffect(() => {
    if (!analysis) return
    void syncLeakIncidents({
      analysis,
      sessionIncidents,
      live: telemetry.live,
      source: telemetry.source,
      step: telemetry.sample?.step ?? 0,
      stepSeconds: syncStepSeconds,
    })
  }, [analysis, sessionIncidents, telemetry.live, telemetry.source, telemetry.sample?.step, syncStepSeconds])

  const current = useMemo(
    () => sampleReadingsMap(telemetry.sample, activeNetwork?.sensors),
    [telemetry.sample, activeNetwork?.sensors]
  )
  const channelCounts = useMemo(
    () => countActiveChannels(telemetry.sample, activeNetwork?.sensors),
    [telemetry.sample, activeNetwork?.sensors]
  )
  const stepMinutes = (digitalTwin?.manifest?.sample_seconds ?? 300) / 60
  const [wide, expand] = useState(Boolean(featureId) || innerWidth > 800)
  const [point, pick] = useState()
  const [help, show] = useState(false)
  const [nav, toggle] = useState(false)
  const active = features.find(item => item.id === featureId) || features[0]
  const { default: Feature, title } = active

  useEffect(() => {
    if (featureId) expand(true)
    toggle(false)
    pick(null)
  }, [featureId])

  function select(s) {
    pick(s)
    if (innerWidth < 801) expand(false)
    api.current?.easeTo({ center: s.at, duration: 650 })
  }

  function openFeature(id) {
    expand(true)
    toggle(false)
    pick(null)
    location.hash = 'workspace/' + id
  }

  function clearSessionIncidents() {
    setIncidentMap(new Map())
  }

  const [showPipeMap, setPipeMap] = useState(false)
  const espLive = telemetry.live && telemetry.fourChannel && !customNetwork
  const pipeline = active.id === 'monitor' && telemetry.fourChannel &&
    (telemetry.source === 'espDemo' || (telemetry.live && !(espLive && showPipeMap)))
  const panelNotice = (() => {
    if (digitalTwinLoadError && !telemetry.live) {
      return `Digital Twin unavailable: ${digitalTwinLoadError}`
    }
    if (active.id === 'network' || active.id === 'monitor') return null
    if (telemetry.source === 'espDemo') return 'ESP32 demo · Local replay · A, B and C correspond to P1, P2 and P3'
    if (telemetry.source === 'custom') return 'Imported sensor log · Local replay'
    if (telemetry.live && telemetry.sample) return 'Live ESP32 · Simulated readings'
    if (telemetry.live && !telemetry.sample) {
      return 'Waiting for simulated ESP32 telemetry · Switch to Citywide or Zone replay to inspect runs'
    }
    return null
  })()

  const zoneTitle = analysis?.zone
    ? `Zone ${analysis.zone}${digitalTwin?.zones?.[analysis.zone]?.name ? ' · ' + digitalTwin.zones[analysis.zone].name : ''}`
    : ''
  const locLabel = analysis?.candidateNode
    ? `${zoneTitle} (${analysis.candidateNode})`
    : analysis?.zone
      ? `${zoneTitle} (provisional)`
      : 'Sensor evidence'

  return (
    <main className="workspace">
      <header>
        <button className="mobile" aria-label="Workspace menu" aria-expanded={nav} onClick={() => toggle(!nav)}><Menu /></button>
        <Brand />
        <div className="town"><MapPin />Bengaluru, Karnataka <small>Modelled 9-zone network</small></div>
        <em>Simulation demo</em>
        <button title="About this demo" onClick={() => show(!help)}><Info /></button>
        <a className="workspace-back" href="#home" aria-label="Back to home"><ArrowLeft /><span>Home</span></a>
      </header>
      <article className={pipeline ? 'jd-pipe-mode' : ''}>
        {pipeline ? <Pipeline feed={telemetry} analysis={analysis} inspect={()=>openFeature('detection')}/> :
        <NetworkMap liveCircuit={telemetry.fourChannel && !customNetwork} inletFlow={telemetry.sample?.flow_lps}
          startClassic={espLive && showPipeMap && active.id === 'monitor'} readings={current} analysis={analysis} network={activeNetwork} api={api} select={select} wide={wide} />}
        <nav aria-label="Workspace tools" className={nav ? 'expanded' : ''}>
          {features.map(({ title, Icon, id }) => (
            <button key={id} title={title} aria-label={title} className={active.id === id ? 'active' : ''} onClick={() => openFeature(id)}>
              <Icon /><span>{title}</span>
            </button>
          ))}
        </nav>
        {wide ? (
          <aside className="float" key={active.id}>
            <div className="heading"><h2>{title}</h2><button title="Collapse panel" onClick={() => expand(false)}><ChevronLeft /></button></div>
            {espLive && active.id === 'monitor' && <button className="view-trends" aria-pressed={showPipeMap} onClick={()=>{pick(null);setPipeMap(v=>!v)}}>
              {showPipeMap?'Show test pipeline':'Show Classic pipe map'}
            </button>}
            {panelNotice && <small className="fixture-note">{panelNotice}</small>}
            <Feature
              select={select}
              mapRef={api}
              telemetry={telemetry}
              analysis={analysis}
              network={activeNetwork}
              sessionIncidents={sessionIncidents}
              onClearIncidents={clearSessionIncidents}
              onNetworkLoaded={setCustomNetwork}
            />
          </aside>
        ) : (
          <button className="restore float" title="Open panel" onClick={() => expand(true)}><PanelLeft /></button>
        )}
        {!pipeline && <div className="legend float"><i />Simulated pipe <u />Junction <Radio />Pressure <Waves />Inlet</div>}
        {!pipeline && point && <section className="popup float">
          <button aria-label="Close selection" onClick={() => pick(null)}><X /></button>
          <strong>{point.id} {point.name}</strong>
          <p>{point.at[1].toFixed(5)}° N · {point.at[0].toFixed(5)}° E</p>
          {point.id ? (current?.[point.id] ?? 'No current reading') + ' · ' + telemetry.status : 'Map selection'}
        </section>}
        {help && <section className="about float"><strong>JalDrishti — Bengaluru Water Distribution Monitoring</strong>
          {pipeline ? <p>This four-channel schematic shows the reported ESP32 readings. Use a Digital Twin source for mapped Bengaluru pipes.</p> : <><p>Drag to pan, scroll to zoom, or right-drag to rotate and tilt. Select a sensor or any location.</p>
          Representative 9-zone modelled hydraulic network anchored to Bengaluru OpenStreetMap boundary/corridors (with detailed z14 offline tiles over Kengeri/SW). Pipes are modelled links, not verified underground BWSSB routes; BWSSB and SUEZ metrics are historical Bengaluru reference statistics.</>}
        </section>}
          {!pipeline && analysis && analysis.status !== 'Normal' && <section className={'alert float alert-' + analysis.status.toLowerCase().replaceAll(' ', '-')}>
            <strong>{analysis.status === 'Suspected leak' ? 'Suspected leak' : analysis.status}</strong>
            <p>{locLabel} · {analysis.reason}</p>
            {analysis.lossLitres != null && (
              <span>
                {analysis.lossLitres} L estimated loss
                {analysis.financialImpactInr != null ? ' · ₹' + analysis.financialImpactInr.toFixed(2) : ''}
              </span>
            )}
            <button onClick={() => openFeature(analysis.zone ? 'location' : 'detection')}>{analysis.zone ? 'View localisation' : 'View details'}</button>
          </section>}
        <Replay feed={telemetry} channelCounts={channelCounts} stepMinutes={stepMinutes} openMonitor={() => openFeature('monitor')} />
      </article>
    </main>
  )
}

function Replay({ feed, channelCounts, stepMinutes, openMonitor }) {
  const { live, source, choose, status, sample, position, end, seek, playing, play, speed, setSpeed } = feed

  const zoneOrder = digitalTwin?.network?.zones?.length
    ? digitalTwin.network.zones.map(z => (typeof z === 'string' ? z : z.id))
    : ['CTR', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

  const groupedByZone = useMemo(() => {
    const groups = new Map()
    for (const [id] of scenarioOptions) {
      const meta = digitalTwin?.scenarioMeta?.get(id)
      const zKey = meta?.targetZone || 'citywide'
      const scenKey = meta?.scenario || id
      const scenLabel = SCENARIO_DISPLAY_NAMES[scenKey] || String(scenKey).replaceAll('_', ' ')
      if (!groups.has(zKey)) groups.set(zKey, [])
      groups.get(zKey).push({ id, scenKey, label: scenLabel })
    }
    return groups
  }, [])

  const activeMode = (() => {
    if (source === 'live' || source === 'espDemo' || source === 'custom') return source
    const metaZone = digitalTwin?.scenarioMeta?.get(source)?.targetZone
    if (metaZone) return metaZone
    if (groupedByZone.has('citywide')) return 'citywide'
    return 'unavailable'
  })()

  const activeZoneScenarios = groupedByZone.get(activeMode) ?? []
  const currentScenKey =
    activeZoneScenarios.find(s => s.id === source)?.scenKey || activeZoneScenarios[0]?.scenKey || ''

  function handleZoneChange(nextZone) {
    if (nextZone === 'live' || nextZone === 'espDemo' || nextZone === 'custom') {
      choose(nextZone)
      return
    }
    const candidates = groupedByZone.get(nextZone) ?? []
    if (!candidates.length) return
    const match = candidates.find(c => c.scenKey === currentScenKey) || candidates[0]
    choose(match.id)
  }

  return (
    <section className={'replay float' + (live ? ' is-live' : '')} aria-label="Sensor source and playback">
      {live ? <Radio/> : <Database/>}
      <select aria-label="Zone or telemetry mode" value={activeMode} onChange={e => handleZoneChange(e.target.value)}>
        <optgroup label="ESP32 telemetry">
          <option value="live">ESP32 · Live (MQTT)</option>
          <option value="espDemo">ESP32 · Local demo</option>
        </optgroup>
        {groupedByZone.has('citywide') && (
          <optgroup label="Citywide Digital Twin">
            <option value="citywide">Citywide (All 9 zones)</option>
          </optgroup>
        )}
        <optgroup label="Modelled Bengaluru zones">
          {zoneOrder.filter(z => groupedByZone.has(z)).map(z => (
            <option key={z} value={z}>
              {z}{digitalTwin?.zones?.[z]?.name ? ` · ${digitalTwin.zones[z].name}` : ''}
            </option>
          ))}
        </optgroup>
        {!scenarioOptions.length && <option value="unavailable">Digital Twin unavailable</option>}
        {feed.hasImport && <option value="custom">Imported CSV / serial log</option>}
      </select>
      <select
        aria-label="Scenario"
        value={activeZoneScenarios.length ? source : activeMode}
        disabled={activeMode === 'live' || activeMode === 'espDemo' || activeMode === 'custom' || !activeZoneScenarios.length}
        onChange={e => choose(e.target.value)}
      >
        {activeZoneScenarios.length ? (
          activeZoneScenarios.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)
        ) : (
          <option value={activeMode}>
            {activeMode === 'live' ? 'Live stream' : activeMode === 'espDemo' ? 'Normal to leak' : activeMode === 'custom' ? 'Imported log' : 'Unavailable'}
          </option>
        )}
      </select>
      {live ? <>
        <strong className={sample ? 'receiving' : 'waiting'}>{status}</strong>
        <small>{sample ? `Step ${sample.step} · ${channelCounts.active}/${channelCounts.total} sensors` : 'Public MQTT'}</small>
        <button className="view-trends" onClick={openMonitor}><Activity/>Trends</button>
      </> : <>
        <button title="Restart replay" aria-label="Restart replay" onClick={() => { play(false); seek(0) }}><RotateCcw /></button>
        <button className="play" disabled={!end} aria-label={playing ? 'Pause replay' : 'Play replay'}
          onClick={() => { if (position === end) seek(0); play(!playing) }}>{playing ? <Pause /> : <Play />}</button>
        <input aria-label="Replay position" type="range" min="0" max={end} value={position} onChange={e => seek(+e.target.value)} />
        <strong>{feed.fourChannel ? 'Step ' + (sample?.step ?? 0) : (sample?.step ?? 0) * stepMinutes + ' min'}</strong>
        <select aria-label="Replay speed" value={speed} onChange={e => setSpeed(+e.target.value)}>
          {[0.5, 1, 2, 4].map(n => <option key={n} value={n}>{n}×</option>)}
        </select>
      </>}
    </section>
  )
}
