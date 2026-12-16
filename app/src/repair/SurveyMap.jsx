import React, { useEffect, useRef, useState } from 'react'
import { Crosshair, Map as MapIcon, Minus, Plus, Satellite } from 'lucide-react'
import { configured, loadMaps } from '../map/googleLoader'
import { latLng } from '../map/network'
import './survey.css'

function boundsFor(data,wide,radius) {
  const [x,y]=data.center
  const dy=radius/111195, dx=dy/Math.cos(y*Math.PI/180)
  const points=wide?data.pipes.flatMap(p=>p.coords):[[x-dx,y-dy],[x+dx,y+dy]]
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1])
  return {west:Math.min(...xs),east:Math.max(...xs),south:Math.min(...ys),north:Math.max(...ys)}
}

function localProjection(bounds,width,height) {
  const {west,east,north,south}=bounds
  const cos=Math.cos((north+south)*Math.PI/360)
  const scale=Math.min((width-90)/((east-west)*cos),(height-140)/(north-south))
  return ([x,y])=>[width/2+(x-(west+east)/2)*cos*scale,height/2+((north+south)/2-y)*scale]
}

export default function SurveyMap({data,radius,node}) {
  const [wide,setWide]=useState(false)
  const [aerial,setAerial]=useState(false)
  const [failed,fail]=useState(!configured)
  const [view,setView]=useState(null)
  const host=useRef(null),map=useRef(null)
  const [size,resize]=useState([500,380])
  const [width,height]=size
  const bounds=boundsFor(data,wide,radius)
  const fit=()=>map.current?.fitBounds(bounds,{top:68,bottom:76,left:49,right:49})
  const refit=useRef(fit)
  refit.current=fit

  useEffect(()=>{
    const observer=new ResizeObserver(([entry])=>{
      const {width,height}=entry.contentRect
      if(width && height) resize([width,height])
    })
    observer.observe(host.current)
    return ()=>observer.disconnect()
  },[])
  useEffect(()=>{
    if(failed)return
    let disposed=false,overlay
    const previous=window.gm_authFailure
    const fallback=()=>{if(!disposed)fail(true)}
    window.gm_authFailure=fallback
    const timer=setTimeout(fallback,18000)
    loadMaps().then(async()=>{
      const maps=window.google.maps
      const lib=await maps.importLibrary('maps')
      if(disposed)return
      const base=new lib.Map(host.current,{
        center:latLng(data.center),zoom:16,disableDefaultUI:true,clickableIcons:false,
        gestureHandling:'cooperative',tilt:0,keyboardShortcuts:true,scaleControl:true,
        styles:[
          {featureType:'poi',elementType:'labels',stylers:[{visibility:'off'}]},
          {featureType:'transit',stylers:[{visibility:'off'}]},
          {featureType:'road',elementType:'geometry.fill',stylers:[{color:'#ffffff'}]},
          {featureType:'landscape',elementType:'geometry.fill',stylers:[{color:'#e8eef1'}]},
          {featureType:'water',elementType:'geometry.fill',stylers:[{color:'#b1dafa'}]},
        ]
      })
      map.current=base
      overlay=new lib.OverlayView()
      overlay.onAdd=()=>{}
      overlay.onRemove=()=>{}
      overlay.draw=()=>{
        const projection=overlay.getProjection()
        if(!projection || disposed)return
        clearTimeout(timer)
        setView({project:point=>{
          const p=projection.fromLatLngToContainerPixel(new maps.LatLng(latLng(point)))
          return [p.x,p.y]
        }})
      }
      overlay.setMap(base)
      refit.current()
    }).catch(fallback)
    return ()=>{
      disposed=true
      clearTimeout(timer)
      window.gm_authFailure=previous
      overlay?.setMap(null)
      map.current=null
    }
  },[failed])
  useEffect(()=>{refit.current()},[bounds.west,bounds.east,bounds.north,bounds.south,width,height])
  const online=view&&!failed
  const project=online?view.project:localProjection(bounds,width,height)
  const origin=project(data.center)
  const end=project((wide?data.pipe.coords:data.pipe.trace).at(-1))
  const pixels=Math.abs(project([data.center[0],data.center[1]+radius/111195])[1]-origin[1])
  const path=points=>points.map(p=>project(p).join(',')).join(' ')
  const tag=(point,text,above,main)=>{
    const w=Math.min(146,text.length*7+22)
    const left=Math.min(width-w-8,Math.max(8,point[0]-w/2))
    return <g transform={'translate('+left+','+(point[1]+(above?-51:20))+')'}>
      <rect width={w} height="29" rx="8" fill={main?'#102f48':'white'} stroke={main?'#102f48':'#c3d4dd'}/>
      <text x={w/2} y="19" fill={main?'white':'#164677'} fontSize="12" fontWeight="650" textAnchor="middle">{text}</text>
    </g>
  }
  const apart=Math.hypot(end[0]-origin[0],end[1]-origin[1])>40
  return <div className="survey">
    <div className="pg-switch">{['Survey detail','Full routes'].map((label,i)=><button key={label} aria-pressed={wide===!!i} onClick={()=>setWide(!!i)}>{label}</button>)}</div>
    <div className="survey-frame">
      <div className="survey-base" ref={host} hidden={failed}/>
      <svg className="survey-ink" role="img" aria-label={'Modelled route '+data.pipe.id+' from '+node+' · '+radius+' m survey length'}>
        {!wide&&<circle cx={origin[0]} cy={origin[1]} r={pixels} fill="#1685ee12" stroke="#318ae2" strokeWidth="1.5" strokeDasharray="5 5"/>}
        <g strokeLinejoin="round" strokeLinecap="round" fill="none">
          {data.pipes.map(p=><polyline key={p.id} points={path(p.coords)} stroke="#637f9b" strokeWidth="5" strokeDasharray="5 8"/>)}
          <polyline points={path(data.pipe.coords)} stroke="white" strokeWidth="9"/>
          <polyline points={path(data.pipe.coords)} stroke="#1263d5" strokeWidth="5"/>
          {!wide&&<polyline points={path(data.pipe.trace)} stroke="#008b81" strokeWidth="7"/>}
        </g>
        {apart&&<circle cx={end[0]} cy={end[1]} r="6" fill="white" stroke={wide?'#1263d5':'#008b81'} strokeWidth="4"/>}
        <circle cx={origin[0]} cy={origin[1]} r="20" fill="#f25f3233"/>
        <circle cx={origin[0]} cy={origin[1]} r="11" fill="#ed592c" stroke="white" strokeWidth="3"/>
        <circle cx={origin[0]} cy={origin[1]} r="3" fill="white"/>
        <g className="survey-tags">
          {tag(origin,node,end[1]>=origin[1],true)}
          {apart&&tag(end,wide?data.pipe.other:Math.min(data.pipe.length,radius).toFixed(0)+' m endpoint',end[1]<origin[1],false)}
        </g>
      </svg>
      {online?<><button className="survey-layer" onClick={()=>{map.current.setMapTypeId(aerial?'roadmap':'satellite');map.current.setTilt(0);setAerial(!aerial)}}>
        {aerial?<MapIcon/>:<Satellite/>}{aerial?'Streets':'Satellite'}</button>
        <div className="survey-tools">
          <button title="Recenter survey" onClick={fit}><Crosshair/></button>
          <button title="Zoom in" onClick={()=>map.current.setZoom(map.current.getZoom()+1)}><Plus/></button>
          <button title="Zoom out" onClick={()=>map.current.setZoom(map.current.getZoom()-1)}><Minus/></button>
        </div></>:<span className="survey-note">{failed?'Offline diagram · North up':'Loading streets…'}</span>}
    </div>
    <div className="survey-key"><span>{data.pipe.id}</span>{!wide&&<span>Survey path</span>}<span>Other branches</span><span>Junction</span></div>
  </div>
}
