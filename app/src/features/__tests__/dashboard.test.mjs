import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const server = await createServer({
  root, configFile: false, envFile: false, appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
})
after(() => server.close())
const load = path => server.ssrLoadModule('/src/' + path)
const { features } = await load('featureRegistry.js')
const { digitalTwin: twin, digitalTwinLoadError } = await load('features/digitalTwinBundle.js')
assert.ok(twin, digitalTwinLoadError)
const { analyzeTelemetryRun, computeIncidentPriorityQueue } = await load('features/analyticsEngine.js')
const { normalizeAnalysis } = await load('features/analysis.js')
const { values, parseReplay, decodeLive, appendReading, toCSV, countActiveChannels, sampleReadingsMap, topic, twinRuns, scenarioOptions } = await load('features/monitor/telemetry.js')
const { zoneColor, activity } = await load('map/network.js')
const network = twin.network
const reference = twin.healthyBaseline
const analyze = history => normalizeAnalysis(analyzeTelemetryRun({ history, network, digitalTwin: twin, reference }))
const normal = twinRuns.get('city-normal')
const offline = twinRuns.get('city-CTR-offline')
function panel(id, history, analysis = analyze(history), source = history.at(-1)?.run) {
  const Component = features.find(f => f.id === id).default
  const telemetry = { history, reference, sample:history.at(-1), source, status:'Digital Twin', position:history.length-1 }
  const sessionIncidents = analysis?.zone && analysis.lossLitres != null ? computeIncidentPriorityQueue([analysis]) : []
  const html = renderToStaticMarkup(React.createElement(Component,{ network, analysis, telemetry, sessionIncidents }))
  assert.doesNotMatch(html, /NaN|undefined|\[object Object\]/)
  return html
}

test('all eight operator panels render from the actual citywide bundle', () => {
  assert.equal(features.length,8)
  for (const f of features) {
    for (const rows of [normal,offline]) assert.ok(panel(f.id, rows.slice(0,6)).length > 50, f.id)
  }
  assert.match(panel('network',normal), /BLR-CTR-Q0/)
  assert.match(panel('evaluation',normal), /independent ground truth/i)
})

test('every example and blind run reaches the analytical engine and resets cleanly', () => {
  const statuses = {}
  for (const [id,rows] of twinRuns) {
    assert.ok(rows.length > 1)
    for (let i=1; i<=rows.length; i++) {
      const result = analyze(rows.slice(0,i))
      assert.ok(result?.status,id)
      statuses[result.status] = (statuses[result.status] || 0) + 1
    }
  }
  console.log('Examples',scenarioOptions.length,'total runs',twinRuns.size,'windows',statuses)
  assert.equal(analyze(normal.slice(0,1)).zone,null)
})

test('citywide readings, active channel counts and chart gaps match the selected step', () => {
  const row=offline[4]
  assert.deepEqual(countActiveChannels(row,network.sensors),{active:35,total:36})
  assert.equal(sampleReadingsMap(row,network.sensors)['BLR-CTR-P2'],'Offline')
  const initial = panel('monitor',normal.slice(0,1))
  const later = panel('monitor',normal.slice(0,7))
  assert.match(later,/Inlet flow in L\/s/)
  assert.match(later,/Pressure head in m/)
  assert.equal((later.match(/<circle cx="/g)||[]).length-(initial.match(/<circle cx="/g)||[]).length,24)
  assert.match(panel('monitor',offline.slice(0,5)),/Offline/)
  assert.deepEqual(parseReplay(toCSV(offline)).map(r=>r.sensors),offline.map(r=>r.sensors))
})

test('Velxio serial and MQTT use the same channels and reject stale and invalid samples', () => {
  const firmware = readFileSync(new URL('../../../../iot/esp32_simulation.ino',import.meta.url),'utf8')
  assert.ok(firmware.includes(topic))
  assert.match(firmware,/Serial.begin\(115200\)/)
  assert.match(firmware,/mqtt.publish\(topic, packet, false\)/)
  const line = '{"run":"r03a6d2fc991067b4","step":2,"flow_lps":10.19,"head_m":[29.98,30.31,29.98]}'
  const row=decodeLive(line)
  assert.deepEqual(parseReplay('MQTT connected\n'+line),[row])
  assert.deepEqual(parseReplay(toCSV([row]).replace('run,step','RUN,STEP')),[row])
  assert.throws(()=>parseReplay('run,step,P1,P1\nr1,0,1,2'), /sensor IDs/)
  assert.deepEqual(values(row),[10.19,29.98,30.31,29.98])
  const history=[row]
  assert.equal(appendReading(history,row),history)
  assert.equal(appendReading(history,{...row,step:1}),history)
  assert.equal(appendReading(history,{...row,run:'next'}).length,1)
  assert.equal(decodeLive(line.replace('10.19','1000')),null)
  assert.match(panel('monitor',history,null,'custom'),/10.19 L\/s/)
  assert.match(panel('monitor',history,null,'custom'),/from Step 2 to Step 2/)
})

test('a controlled NE disturbance on the WNTR baseline highlights existing pipes only', () => {
  const rows=reference.slice(0,8).map(({step,sensors})=>{
    const v={...sensors}
    if(step>=4) {
      v['BLR-NE-Q0']+=1.2
      v['BLR-NE-P1']-=0.8
      v['BLR-NE-P2']-=2.1
      v['BLR-NE-P3']-=0.5
    }
    return {step,sensors:v,run:'qa'}
  })
  const a=analyze(rows)
  assert.equal(a.zone,'NE')
  assert.equal(a.status,'Suspected leak')
  assert.equal(zoneColor(a),'#dc2636')
  const pipes=network.geojson.features.filter(f=>f.geometry.type==='LineString'&&f.properties.zone===a.zone)
  assert.ok(pipes.length)
  assert.ok(pipes.some(f=>activity(f.properties,network.sensors,sampleReadingsMap(rows[7],network.sensors))))
  assert.equal(a.lossLitres,1440)
  for (const id of ['detection','location','impact','queue']) panel(id,rows,a)
  assert.equal(analyze(rows.slice(0,1)).zone,null)
})

test('four-channel demo moves from healthy to suspected leak with two-second samples', async () => {
  const { espReference, espDemo, espTiming } = await load('features/monitor/esp32Demo.js')
  const check = history => normalizeAnalysis(analyzeTelemetryRun({
    history, reference: espReference, digitalTwin: espTiming, periodicBaseline: true,
  }))
  assert.equal(check(espDemo.slice(0,5)).status, 'Normal')
  const result = check(espDemo)
  console.log('ESP demo', result.status, result.zone, result.lossLitres)
  assert.equal(result.status, 'Suspected leak')
  assert.equal(result.zone, 'B')
})

test('Pipeline GPS ties inspection corridors to matched nodes across all nine zones', async () => {
  const { prediction, plan, readAssets } = await load('repair/plan.js')
  assert.equal(Object.keys(twin.zones).length,9)
  for(const zone of Object.keys(twin.zones)) {
    const result=prediction(twin,zone)
    const brief=plan(network,result)
    assert.equal(result.zone,zone)
    assert.ok(brief.pipes.length)
    assert.equal(brief.nearest,undefined)
    assert.equal(brief.depth,undefined)
    assert.ok(brief.avoided >= 0)
    const [lng,lat]=brief.center
    const pipe=brief.pipes.at(-1)
    const assets=readAssets(JSON.stringify({manholes:[
      {id:'closed',lng,lat,accessible:false},
      {id:'far',lng,lat:lat+.01,accessible:true},
      {id:'near',lng,lat:lat+.001,accessible:true}
    ],depths:{[pipe.id]:1.4}}))
    const next=plan(network,result,assets,100,1.5,pipe.id)
    assert.equal(next.nearest.id,'near')
    assert.ok(Math.abs(next.nearest.meters-111)<1)
    assert.equal(next.depth,1.4)
    assert.ok(next.avoided < brief.avoided)
    assert.ok(next.targeted >= 149.99 && next.targeted <= 150*brief.pipes.length + 0.01)
    if(zone==='SW') assert.equal(Math.round(next.targeted),150)
  }
  assert.equal(plan(network,prediction(twin,'SW','city-normal',6)),null)
  assert.equal(plan(network,{status:'Suspected leak',zone:'B'}),null)
  assert.throws(()=>readAssets('{"depths":{"test":-1}}'))
})

test('GPS separates missing readings from stable findings and caps projected savings', async () => {
  const { prediction, plan, evidence, prefix, distance } = await load('repair/plan.js')
  const result = prediction(twin,'SW')
  assert.equal(evidence(twin,result).stable,4)
  assert.equal(evidence(twin,prediction(twin,'SW',null,null,'offline')).supported,false)
  assert.equal(plan(network,prediction(twin,'SW',null,null,'healthy')),null)
  const a=plan(network,result,{},100,1.5,null,50)
  assert.equal(a.avoided,0)
  const path=prefix([[0,0],[0,.001],[.001,.001]],150)
  assert.equal(path.length,3)
  assert.ok(Math.abs(distance(path[0],path[1])+distance(path[1],path[2])-150)<.001)
  const Page=(await load('repair/Repair.jsx')).default
  const html=renderToStaticMarkup(React.createElement(Page,{hash:'#pipeline-gps'}))
  assert.match(html,/Sensor sensitivity/)
  assert.match(html,/Download inspection record/)
})

test('ESP32 pin display distinguishes zero, unavailable and maximum readings', async () => {
  const {default:Knobs}=await load('features/monitor/KnobReadings.jsx')
  const {espReference}=await load('features/monitor/esp32Demo.js')
  const render=sample=>renderToStaticMarkup(React.createElement(Knobs,{
    live:true,sample,reference:espReference,colors:['red','blue','green','purple']
  }))
  const row=decodeLive('{"run":"board","step":95,"flow_lps":10,"head_m":[0,null,40]}')
  const html=render(row)
  assert.match(html,/10.00 L\/s.*GPIO 34.*50%/)
  assert.match(html,/0.00 m.*GPIO 35.*0%/)
  assert.match(html,/Offline.*GPIO 32/)
  assert.match(html,/40.00 m.*GPIO 33.*100%/)
  assert.match(html,/Ref 30.00 m/)
  assert.doesNotMatch(render(null),/NaN|0.00 m|Offline<\/b>/)
  assert.equal(decodeLive(JSON.stringify({...row,head_m:[0,1,40.01]})),null)
  assert.equal(decodeLive(JSON.stringify({...row,flow_lps:-1})),null)
})

test('test pipe responds to each live channel and stops on zero or lost flow',async()=>{
  const {default:Pipeline}=await load('features/monitor/Pipeline.jsx')
  const render=(flow,heads=[30,30,30],analysis=null)=>renderToStaticMarkup(React.createElement(Pipeline,{
    feed:{live:true,sample:flow===undefined?null:decodeLive(JSON.stringify({run:'test',step:1,flow_lps:flow,head_m:heads}))},analysis
  }))
  assert.match(render(10),/animation-duration:0.8s/)
  assert.match(render(20),/animation-duration:0.4s/)
  assert.doesNotMatch(render(0),/jd-current/)
  assert.doesNotMatch(render(undefined),/jd-current/)
  assert.match(render(10,[0,1.25,40]),/pressure heads 0.00 m, 1.25 m, 40.00 m/)
  assert.match(render(15,[29,20,28],{status:'Suspected leak',zone:'B'}),/Suspected leak.*B/)
})

test('Classic advances continuously with live Q0 and stops on zero or signal loss', async () => {
  const { inletMotion } = await load('map/espNetwork.js')
  const move = inletMotion()
  const sample = (step, flow_lps, head_m = [30,30,30]) =>
    decodeLive(JSON.stringify({run:'board', step, flow_lps, head_m}))?.flow_lps
  const start = move(0, sample(0,5))
  const slow = move(.2, sample(1,5))
  const fast = move(.4, sample(2,20))
  const pressure = move(.6, sample(3,20,[10,25,20]))
  assert.equal(start.length,12)
  for (const i of [0,4,8]) {
    const delta = (a,b) => Math.hypot(a[i][0]-b[i][0],a[i][1]-b[i][1])
    assert.ok(delta(start,slow)>0)
    assert.ok(Math.abs(delta(slow,fast)/delta(start,slow)-4)<1e-7)
    assert.ok(Math.abs(delta(fast,pressure)/delta(slow,fast)-1)<1e-7)
  }
  assert.deepEqual(move(.8,sample(4,0)),[])
  assert.deepEqual(move(1,undefined),[])
  assert.equal(move(1.2,sample(5,10)).length,12)
})
