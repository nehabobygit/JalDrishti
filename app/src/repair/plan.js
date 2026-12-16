import { analyzeTelemetryRun } from '../features/analyticsEngine'
import { matchPressureSignature } from '../features/digitalTwinAdapter'
import { closed } from '../map/network'

export function prediction(twin, zone, run, step, mode='leak') {
  if (!twin) return null
  const rows = twin.exampleRunsById.get(run) ?? twin.blindRunsById.get(run)
  if (run && (!rows || !Number.isInteger(step) || step < 0 || step >= rows.length)) return null
  // Explicit training exercise using the same detector and healthy twin as the workspace.
  const history = rows ? rows.slice(0, step + 1) : twin.healthyBaseline.slice(0,8).map(({step,sensors}) => {
    const values = {...sensors}
    if (step >= 4 && mode !== 'healthy') {
      for (const [key,delta] of Object.entries({Q0:1.2,P1:-0.8,P2:-2.1,P3:-0.5})) {
        values['BLR-' + zone + '-' + key] += delta
      }
    }
    if (mode === 'offline') values['BLR-'+zone+'-P2']=null
    return {run:'exercise',step,sensors:values}
  })
  return analyzeTelemetryRun({history, reference:twin.healthyBaseline, network:twin.network, digitalTwin:twin})
}

const position = p => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0])<=180 && Math.abs(p[1])<=90
export const distance = ([x,y],[u,v]) => 111195*Math.hypot((x-u)*Math.cos((y+v)*Math.PI/360),y-v)
export function readAssets(text) {
  const {manholes=[],depths={}} = JSON.parse(text)
  if (!Array.isArray(manholes) || !depths || typeof depths !== 'object' || Array.isArray(depths) ||
    manholes.some(m=>!m || typeof m.id!=='string'||!m.id.trim()||!position([m.lng,m.lat])||typeof m.accessible!=='boolean') ||
    Object.values(depths).some(d=>!Number.isFinite(d)||d<=0)) throw Error('Invalid asset data')
  return {manholes,depths}
}

// Merge coincident GeoJSON edges, including partial edges traversed in reverse.
function uniqueLength(pipes, limit) {
  const edges = new Map()
  for (const {coords} of pipes) {
    let remaining = limit
    for (let i=1; i<coords.length && remaining>0; i++) {
      const a=coords[i-1], b=coords[i], length=distance(a,b)
      const start=a.join(','), end=b.join(',')
      const key=[start,end].sort().join('|')
      const edge=edges.get(key) ?? {length, forward:0, reverse:0}
      const side=start<end ? 'forward' : 'reverse'
      edge[side]=Math.max(edge[side],Math.min(length,remaining))
      edges.set(key,edge)
      remaining-=length
    }
  }
  return [...edges.values()].reduce((sum,e)=>sum+Math.min(e.length,e.forward+e.reverse),0)
}

export function plan(network,result,assets={},radius=50,width=1.5,selection,comparison=200) {
  if (result?.status !== 'Suspected leak' || !result.candidateNode) return null
  const features = network.geojson.features
  const node = features.find(f=>f.geometry.type==='Point' && f.properties.node_id===result.candidateNode && f.properties.zone===result.zone)
  if (!node) return null
  const center = node.geometry.coordinates
  const pipes = features.filter(f=>f.geometry.type==='LineString' && !closed(f.properties) &&
    [f.properties.from_node,f.properties.to_node].includes(result.candidateNode)).map(f=>{
    const {pipe_id:id,from_node,to_node} = f.properties
    const forward = from_node===result.candidateNode
    const coords = forward ? f.geometry.coordinates : [...f.geometry.coordinates].reverse()
    const length = coords.slice(1).reduce((sum,p,i)=>sum+distance(coords[i],p),0)
    return {id,other:forward?to_node:from_node,coords,length,trace:prefix(coords,radius)}
  }).filter(p=>p.length>0).sort((a,b)=>a.id.localeCompare(b.id))
  if(!pipes.length) return null
  const pipe = pipes.find(p=>p.id===selection) ?? pipes[0]
  const nearest = (assets.manholes??[]).filter(m=>m.accessible).map(m=>({...m,meters:distance(center,[m.lng,m.lat])})).sort((a,b)=>a.meters-b.meters)[0]
  const full = uniqueLength(pipes,comparison)*width
  const targeted = uniqueLength(pipes,radius)*width
  return {center,pipes,pipe,nearest,depth:assets.depths?.[pipe.id],full,targeted,avoided:Math.max(0,full-targeted)}
}

// Clip at cumulative distance along the route, even where it turns.
export function prefix(points, limit) {
  const path=[points[0]]
  for(let i=1;i<points.length && limit>0;i++){
    const a=points[i-1], b=points[i], d=distance(a,b)
    if (!d) continue
    path.push(d<=limit ? b : a.map((v,j)=>v+(b[j]-v)*limit/d))
    limit-=d
  }
  return path
}

// Sensitivity of the matching stage only. This is not a confidence interval.
export function evidence(twin,result) {
  const last=result?.latestResiduals
  if(!result?.candidateNode || !last?.sensorResiduals) return null
  const nodes=new Map(twin.network.geojson.features.filter(f=>f.geometry.type==='Point').map(f=>[f.properties.node_id,f.geometry.coordinates]))
  const origin=nodes.get(result.candidateNode)
  if(!origin)return null
  const input=last.sensorResiduals
  const channels=Object.keys(input).filter(id=>Number.isFinite(input[id]) && id.startsWith('BLR-'+result.zone+'-'))
  const trials=channels.map(id=>{
    const match=matchPressureSignature({step:last.step, observedResiduals:{...input,[id]:null},signaturesByStep:twin.signaturesByStep})
    const node=match?.best.nodeId
    const point=nodes.get(node)
    return {id,node,delta:input[id],shift:point ? distance(origin,point) : null}
  })
  const stable=trials.filter(t=>t.node===result.candidateNode).length
  const spread=Math.max(0,...trials.map(t=>t.shift??0))
  const supported=trials.length>=4 && stable===trials.length && result.stepDiagnostics.at(-1)?.step===last.step
  return {stable,trials,spread,supported,step:last.step}
}
