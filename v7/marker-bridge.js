import J from './vendor/jsfeat-module.js';
import {homography,projectPoint} from './tracker-math.js';

const luma=(a,i)=>(a[i]*77+a[i+1]*150+a[i+2]*29)>>8;
const xx=(p,q)=>Math.hypot(p.x-q.x,p.y-q.y);
const area=ps=>ps.reduce((sum,p,i)=>{const q=ps[(i+1)%4];return sum+p.x*q.y-p.y*q.x;},0)*.5;
const hull=q=>q.every((p,i)=>{const v=q[(i+1)%4],w=q[(i+2)%4];return (v.x-p.x)*(w.y-v.y)>(v.y-p.y)*(w.x-v.x);});
const unit=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
function normalized(q,px,py){return q.map(p=>({x:p.x*px,y:p.y*py}));}
function framePyramid(a,w,h){
 const scale=Math.min(1,640/Math.max(w,h)),width=Math.max(1,Math.round(w*scale)),height=Math.max(1,Math.round(h*scale));
 const src=new J.matrix_t(width,height,J.U8_t|J.C1_t),xw=w/width,yh=h/height;
 for(let y=0;y<height;y++){
  const i0=Math.min(h-1,Math.floor(y*yh)),i1=Math.min(h-1,i0+1);
  for(let x=0;x<width;x++){
   const j0=Math.min(w-1,Math.floor(x*xw)),j1=Math.min(w-1,j0+1);
   src.data[y*width+x]=(luma(a,4*(i0*w+j0))+luma(a,4*(i0*w+j1))+luma(a,4*(i1*w+j0))+luma(a,4*(i1*w+j1)))>>2;
  }
 }
 const pyr=new J.pyramid_t(3);
 pyr.allocate(width,height,J.U8_t|J.C1_t);pyr.build(src,false);
 return {pyr,src,width,height,px:width/w,py:height/h};
}
function seed(frame,corners){
 const {width,height,src}=frame,G=homography(unit,corners);
 if(!G||Math.abs(area(corners))<280)return [];
 const a=src.data,pts=[],span=Math.sqrt(Math.abs(area(corners))),radius=Math.max(1,Math.min(4,Math.floor(span*.052))),grid=span>=115?10:8;
 const accept=(x,y)=>x>8&&x<width-9&&y>8&&y<height-9;
 for(let iy=1;iy<grid;iy++)for(let ix=1;ix<grid;ix++){
  if(Math.hypot(ix/grid-.5,iy/grid-.5)>.47)continue;
  const p=projectPoint(G,ix/grid,iy/grid);
  let best=0,fi=null;
  for(let oy=-radius;oy<=radius;oy+=2)for(let ox=-radius;ox<=radius;ox+=2){
   const x=Math.round(p.x)+ox,y=Math.round(p.y)+oy;
   if(!accept(x,y))continue;
   let gx2=0,gy2=0,gxy=0;
   for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
    const k=(y+i)*width+x+j,dx=a[k+1]-a[k-1],dy=a[k+width]-a[k-width];
    gx2+=dx*dx;gy2+=dy*dy;gxy+=dx*dy;
   }
   const score=.5*(gx2+gy2-Math.hypot(gx2-gy2,2*gxy));
   if(score>best){best=score;fi={x,y,score};}
  }
  if(fi&&fi.score>180&&!pts.some(p=>xx(p,fi)<3))pts.push(fi);
 }
 return pts;
}
function follow(prev,cur,lock){
 const old=lock.pts,n=old.length;
 if(n<10)return null;
 const x=new Float32Array(n*2),y=new Float32Array(n*2),back=new Float32Array(n*2),yes=new Uint8Array(n),backYes=new Uint8Array(n);
 for(let i=0;i<n;i++){x[i*2]=old[i].x;x[i*2+1]=old[i].y;}
 J.optical_flow_lk.track(prev.pyr,cur.pyr,x,y,n,19,24,yes,.01,.001);
 J.optical_flow_lk.track(cur.pyr,prev.pyr,y,back,n,19,24,backYes,.01,.001);
 const from=[],to=[];
 for(let i=0;i<n;i++){
  if(!yes[i]||!backYes[i]||Math.hypot(back[2*i]-x[2*i],back[2*i+1]-x[2*i+1])>1.25)continue;
  const p={x:y[2*i],y:y[2*i+1]};
  if(p.x<8||p.x>=cur.width-8||p.y<8||p.y>=cur.height-8)continue;
  from.push(old[i]);to.push({...p,ref:old[i].ref});
 }
 if(from.length<10)return null;
 // Each tracked point carries its immutable position on the original
 // keyframe. Fit from that keyframe to current observations, not by repeatedly
 // transforming the previous frame's corner coordinates.
 const H=new J.matrix_t(3,3,J.F32_t|J.C1_t),mask=new J.matrix_t(from.length,1,J.U8_t|J.C1_t),kernel=new J.motion_model.homography2d();
 if(!J.motion_estimator.ransac(new J.ransac_params_t(4,1.45,.45,.995),kernel,from,to,from.length,H,mask,90))return null;
 const inFrom=[],inTo=[];
 for(let i=0;i<from.length;i++)if(mask.data[i]){inFrom.push(from[i]);inTo.push(to[i]);}
 if(inTo.length<10||inTo.length/from.length<.69)return null;
 const spread=(ps,k)=>Math.max(...ps.map(p=>p[k]))-Math.min(...ps.map(p=>p[k]));
 const spreadRatio=spread(inFrom,'x')*spread(inFrom,'y')/(spread(lock.q,'x')*spread(lock.q,'y'));
 if(spreadRatio<.15)return null;
 // Require points from at least three regions of the marker, so an
 // occluded sliver cannot define the pose of the entire stamp.
 const quadrants=new Set();
 for(const p of inTo){
  const uv=projectPoint(lock.refToUnit,p.ref.x,p.ref.y);
  quadrants.add(Number(uv.x>=.5)+2*Number(uv.y>=.5));
 }
 if(quadrants.size<3)return null;
 if(kernel.run(inFrom,inTo,H,inTo.length)<1)return null;
 const relativeMatrix=Array.from(H.data).slice(0,9),relative=lock.q.map(p=>projectPoint(relativeMatrix,p.x,p.y));
 const reference=inTo.map(p=>p.ref);
 // Fit from the original plane using adjacent-frame consensus to reject
 // bad optical flow first. If a subset has drifted in the reference,
 // reject it before fitting again instead of extrapolating from bad points.
 if(kernel.run(reference,inTo,H,inTo.length)<1)return null;
 let g=Array.from(H.data).slice(0,9);
 const clean=inTo.filter(p=>xx(p,projectPoint(g,p.ref.x,p.ref.y))<1.5);
 if(clean.length>=10&&clean.length<inTo.length&&kernel.run(clean.map(p=>p.ref),clean,H,clean.length)>0)g=Array.from(H.data).slice(0,9);
 let q=lock.refQ.map(p=>projectPoint(g,p.x,p.y));
 const diff=Math.max(...q.map((p,i)=>xx(p,relative[i])));
 if(!Number.isFinite(diff)||diff>3.2){
  // Refine the point set at the next independent scan, but avoid a
  // visible model jump if the fit disagrees with adjacent-frame motion.
  q=relative;
  q=q.map(p=>({x:p.x,y:p.y}));
  return hull(q)&&area(q)/area(lock.q)>.74&&area(q)/area(lock.q)<1.32&&
   Math.max(...q.map((p,i)=>xx(p,lock.q[i])))/Math.sqrt(area(lock.q))<=.29
   ? {q,pts:inTo,inliers:inTo.length,recheck:true}:null;
 }
 const ar=area(q)/area(lock.q);
 if(!q.every(p=>Number.isFinite(p.x+p.y))||!hull(q)||ar<.74||ar>1.32)return null;
 const normalizedStep=Math.max(...q.map((p,i)=>xx(p,lock.q[i])))/Math.sqrt(area(lock.q));
 if(normalizedStep>.29)return null;
 if(q.every(p=>p.x<1)||q.every(p=>p.y<1)||q.every(p=>p.x>=cur.width)||q.every(p=>p.y>=cur.height))return null;
 return {q,pts:inTo,inliers:inTo.length};
}
const unitToPixel=(target,q)=>homography([{x:0,y:0},{x:target.tw,y:0},{x:target.tw,y:target.th},{x:0,y:target.th}],q);
const REFRESH_MS=220, SEARCH_MS=100, VALIDATION_MS=1450;
export class PlanarAnchor {
 constructor(detect,count){this.detect=detect;this.count=count;this.reset();}
 reset(){this.locks=new Map();this.prev=null;this.dim='';this.lastFrame=-Infinity;this.scan=-Infinity;}
 step(pixels,w,h,t){
  const dim=w+'x'+h;
  if(dim!==this.dim||t-this.lastFrame>210){this.reset();this.dim=dim;}
  this.lastFrame=t;
  const cur=framePyramid(pixels,w,h), advanced=new Map();
  if(this.prev)for(const [id,state] of this.locks){
   if(t-state.confirmed>VALIDATION_MS)continue;
   const hint=follow(this.prev,cur,state);
   if(hint)advanced.set(id,{...state,...hint});
  }
  const lost=advanced.size<this.locks.size;
  const elapsed=t-this.scan;
  if(lost || elapsed >= (advanced.size===this.count && [...advanced.values()].every(x=>x.pts.length>=26&&!x.recheck) ? REFRESH_MS : SEARCH_MS)){
   this.scan=t;
   for(const m of this.detect(pixels,w,h,t)){
    if(m.inliers<10||m.confidence<.28)continue;
    const raw=normalized(m.corners,cur.px,cur.py);
    if(!hull(raw)||area(raw)<280)continue;
    const old=advanced.get(m.targetId);
    if(old){
     const err=Math.max(...raw.map((p,i)=>xx(p,old.q[i])))/Math.sqrt(area(old.q));
     if(err>.12 && (m.inliers<17||m.confidence<.46))continue;
     old.confirmed=t;
     if(old.pts.length<34||err>.016||old.recheck){
      // Verify/replenish corners periodically against the known artwork. Quiet
      // detections don't move good anchors; larger, reliable corrections are
      // blended and force a fresh feature set on the same reference plane.
      const k=err>.044?.63:err>.016?.30:0;
      const q=raw.map((p,i)=>({x:old.q[i].x+(p.x-old.q[i].x)*k,y:old.q[i].y+(p.y-old.q[i].y)*k}));
      const nowToRef=homography(q,old.refQ);
      if(nowToRef){
       const fresh=seed(cur,q).map(p=>({...p,ref:projectPoint(nowToRef,p.x,p.y)})).filter(p=>Number.isFinite(p.ref.x+p.ref.y));
       if(fresh.length>Math.max(12,old.pts.length*.73)){
        old.q=q;old.pts=fresh;old.inliers=fresh.length;old.recheck=false;
       }
      }
     }
     continue;
    }
    const refToUnit=homography(raw,unit),pts=seed(cur,raw).map(p=>({...p,ref:{x:p.x,y:p.y}}));
    if(!refToUnit||pts.length<10)continue;
    advanced.set(m.targetId,{q:raw,refQ:raw,refToUnit,pts,confirmed:t,target:m,inliers:pts.length,raw:true});
   }
  }
  this.prev=cur;this.locks=advanced;
  const out=[];
  for(const [id,l] of advanced){
   const {width,tw,th,confidence}=l.target,corners=normalized(l.q,1/cur.px,1/cur.py);
   const H=unitToPixel(l.target,corners);
   if(H)out.push({targetId:id,width,tw,th,H,corners,points:normalized(l.pts,1/cur.px,1/cur.py),inliers:l.inliers||l.pts.length,confidence:l.raw?confidence:Math.min(.76,.39+.011*l.inliers),mode:l.raw?'DETECT':'FLOW'});
   l.raw=false;
  }
  return out;
 }
}
