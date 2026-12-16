export const center=[77.4855,12.9235]
const routes=[
  [[-2,1],[-2,2.5],[.4,2.5],[2,2.5]],
  [[-.9,0],[.9,0],[2.6,0],[3.8,.65]],
  [[-2,-1.4],[-.6,-2.2],[1.4,-2.2],[2.6,-3]]
]
const point=([x,y])=>[center[0]+x*.001,center[1]+y*.001]
export const inlet=point([-2,0])
export const branches=routes.map((points,i)=>({zone:'ABC'[i],path:[inlet,...points.map(point)]}))
export const stations=[{id:'Q0',at:inlet,name:'Reservoir'},...branches.map(({zone,path},i)=>({id:'P'+(i+1),name:'Zone '+zone,at:path[3]}))]
export const labels=[['Kengeri Church',77.48672,12.92848],['National Public School',77.4889,12.92236],['Kengeri Lake',77.48723,12.91593],['Kengeri Railway Station',77.48235,12.91658],['Kengeri Club',77.47287,12.9234]]
