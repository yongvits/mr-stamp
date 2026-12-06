import init from './vendor/tracear/tracear_wasm.js';
import {SeriesTracker} from './series-tracker.js?v=2';
import {MarkerBridge} from './marker-bridge.js';
import {detailFrame} from './marker-input.js';
let tracker=null;
const bridge=new MarkerBridge();
self.onmessage=async({data:r})=>{
 try{
  if(r.type==='compile-series'){
   await init();
   tracker=new SeriesTracker(r.markers);bridge.reset();
   self.postMessage({type:'compiled',engine:'TraceAR Series'});
  }else if(r.type==='reset'){tracker?.reset();bridge.reset();}
  else if(r.type==='frame'&&tracker){
   const start=performance.now(),pixels=new Uint8Array(r.buffer);
   const direct=tracker.processAll(detailFrame(pixels,r.width,r.height),r.width,r.height,r.time);
   const match=bridge.process(pixels,r.width,r.height,r.time,direct);
   self.postMessage({type:'result',id:r.id,time:r.time,matches:match,ms:performance.now()-start});
  }
 }catch(e){self.postMessage({type:'error',message:e.message});}
};
