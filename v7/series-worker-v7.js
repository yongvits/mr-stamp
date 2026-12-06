import init from './vendor/tracear/tracear_wasm.js';
import {SeriesTracker} from './series-tracker.js';
import {PlanarAnchor as MarkerBridge} from './marker-bridge.js?v=rigid1';
import {detailFrame} from './marker-input.js';
let tracker,flow;
self.onmessage=async({data:r})=>{
 try{
  if(r.type==='compile-series'){
   await init();
   for(const m of r.markers){
    const px=new Uint8Array(m.buffer);
    for(let i=0;i<px.length;i+=4){
     const alpha=px[i+3]/255;
     if(alpha===1)continue;
     for(let c=0;c<3;c++)px[i+c]=Math.round(px[i+c]*alpha+255*(1-alpha));
     px[i+3]=255;
    }
   }
   tracker=new SeriesTracker(r.markers);
   flow=new MarkerBridge((pixels,w,h,t)=>tracker.processAll(detailFrame(pixels,w,h),w,h,t),r.markers.length);
   self.postMessage({type:'compiled',engine:'Rigid Planar Points'});
  }else if(r.type==='reset'){tracker?.reset();flow?.reset();}
  else if(r.type==='frame'&&flow){
   const start=performance.now();
   const raw=flow.step(new Uint8Array(r.buffer),r.width,r.height,r.time);
   const matches=raw.map(({points,...m})=>m);
   self.postMessage({type:'result',id:r.id,time:r.time,matches,ms:performance.now()-start});
  }
 }catch(e){self.postMessage({type:'error',message:e.message});}
};
