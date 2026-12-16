import { espDemo, espReference } from './esp32Demo'
import { isCitywideSample } from './telemetryCore'
import { useEffect, useState } from 'react'
import {
  appendReading,
  broker,
  decodeLive,
  historyLimit,
  scenarioOptions,
  staleMs,
  topic,
  twinHealthyBaseline,
  twinRuns,
} from './telemetry'
import { normalizeAnalysis } from '../analysis'
import { digitalTwin } from '../digitalTwinBundle'

const analysisTopic = topic + '/analysis'
const initial = { history: [], status: 'Connecting', lastSeen: 0, analysis: null }

function decodeAnalysis(text) {
  if (text.length > 2048) return null
  try {
    const packet = JSON.parse(text)
    if (typeof packet.run !== 'string' || !/^[a-zA-Z0-9][\w-]{0,39}$/.test(packet.run)) return null
    const result = normalizeAnalysis(packet)
    return result ? { run: packet.run, result } : null
  } catch {
    return null
  }
}

function useLive(enabled) {
  const [feed, setFeed] = useState(initial)
  useEffect(() => {
    if (!enabled) {
      setFeed(initial)
      return
    }
    let client, closed = false, expiry
    const status = (status, clearAnalysis = false) => {
      if (clearAnalysis) {
        currentAnalysis = null
        pendingAnalysis.clear()
      }
      if (!closed) setFeed(prev => ({ ...prev, status, analysis: clearAnalysis ? null : prev.analysis }))
    }
    async function subscribe() {
      const { default: mqtt } = await import('mqtt')
      if (closed) return
      client = mqtt.connect(broker, {
        reconnectPeriod: 4000, connectTimeout: 10000, resubscribe: false,
      })
      client.on('connect', () => {
        client.subscribe([topic, analysisTopic], { qos: 0 }, (error, grants) => {
          if (error || grants?.length !== 2 || grants.some(grant => grant.qos !== 0)) {
            status('Subscription failed', true)
          } else {
            status('Waiting for ESP32', true)
          }
        })
      })
      client.on('message', (name, bytes, packet) => {
        if (closed || packet.retain) return
        if (name === analysisTopic) {
          if (bytes.length > 2048) return
          const packetData = decodeAnalysis(bytes.toString())
          if (!packetData) return
          pendingAnalysis.set(packetData.run, packetData.result)
          while (pendingAnalysis.size > 8) pendingAnalysis.delete(pendingAnalysis.keys().next().value)
          if (current.at(-1)?.run === packetData.run) {
            currentAnalysis = packetData.result
            setFeed(prev => prev.status === 'Receiving' ? { ...prev, analysis: packetData.result } : prev)
          }
          return
        }
        if (name !== topic || bytes.length > 2048) return
        const row = decodeLive(bytes.toString())
        if (!row) return
        const history = appendReading(current, row)
        if (current === history) return
        if (current.at(-1)?.run !== row.run) {
          currentAnalysis = pendingAnalysis.get(row.run) || null
          pendingAnalysis.clear()
        }
        current = history
        setFeed({ history, status: 'Receiving', lastSeen: Date.now(), analysis: currentAnalysis })
        clearTimeout(expiry)
        expiry = setTimeout(() => status('Signal lost', true), staleMs)
      })
      client.on('error', () => status('Broker unavailable', true))
      client.on('close', () => {
        clearTimeout(expiry)
        status('Reconnecting', true)
      })
    }
    let current = []
    let currentAnalysis = null
    const pendingAnalysis = new Map()
    subscribe().catch(() => status('Client unavailable'))
    return () => {
      closed = true
      clearTimeout(expiry)
      client?.end(true)
    }
  }, [enabled])
  return feed
}

export function useTelemetry(openMonitor) {
  const defaultSource = openMonitor
    ? 'live'
    : (scenarioOptions[0]?.[0] ?? 'unavailable')
  const [source, setSource] = useState(defaultSource)
  const [custom, setCustom] = useState([])
  const [customReference, setCustomReference] = useState(null)
  const [position, seek] = useState(0)
  const [playing, play] = useState(false)
  const [speed, setSpeed] = useState(1)
  const live = source === 'live'
  const feed = useLive(live)
  const rows = source === 'espDemo' ? espDemo : source === 'custom' ? custom : (twinRuns.get(source) ?? [])
  const end = live ? 0 : Math.max(0, rows.length - 1)

  useEffect(() => {
    if (!playing || live) return
    if (position >= end) { play(false); return }
    const timer = setTimeout(() => seek(position + 1), 2000 / speed)
    return () => clearTimeout(timer)
  }, [playing, position, end, speed, live])

  function choose(next, imported) {
    if (imported) setCustom(imported)
    play(false)
    seek(0)
    setSource(next)
  }

  function chooseReference(imported) {
    setCustomReference(Array.isArray(imported) && imported.length ? imported : null)
  }

  const fourChannel = live ? !isCitywideSample(feed.history.at(-1)) : !!rows.length && !isCitywideSample(rows[0])
  const hasCustomReference = !!customReference && isCitywideSample(customReference[0]) !== fourChannel
  const reference = hasCustomReference ? customReference : fourChannel ? espReference : twinHealthyBaseline
  const history = live ? feed.history : rows.slice(Math.max(0, position + 1 - historyLimit), position + 1)
  const status = live
    ? feed.status
    : !rows.length
      ? 'Digital Twin unavailable'
      : playing
        ? 'Playing'
        : source === 'espDemo' ? 'ESP32 demo' : source === 'custom' ? 'Imported replay' : 'Digital Twin'
  const sample = live && status !== 'Receiving' ? null : history.at(-1)

  return {
    live,
    source,
    choose,
    history,
    reference,
    hasCustomReference,
    fourChannel,
    digitalTwinAvailable: Boolean(digitalTwin),
    bundleId: digitalTwin?.bundle ?? null,
    chooseReference,
    sample,
    status,
    lastSeen: feed.lastSeen,
    hasImport: !!custom.length,
    position,
    end,
    seek,
    playing,
    play,
    speed,
    setSpeed,
    analysis: live ? feed.analysis : null,
  }
}
