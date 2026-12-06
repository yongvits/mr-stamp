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
 const a=src.data,pts=[],span=Math.sqrt(Math.abs(area(corners))),radius=Math.max(1,Math.min(4,Math.floor(span*.060)));
 const accept=(x,y)=>x>8&&x<width-9&&y>8&&y<height-9;
 for(let iy=1;iy<=7;iy++)for(let ix=1;ix<=7;ix++){
  if(Math.hypot(ix/8-.5,iy/8-.5)>.47)continue;
  const p=projectPoint(G,ix/8,iy/8);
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
  from.push(old[i]);to.push(p);
 }
 if(from.length<10)return null;
 const H=new J.matrix_t(3,3,J.F32_t|J.C1_t),mask=new J.matrix_t(from.length,1,J.U8_t|J.C1_t),kernel=new J.motion_model.homography2d();
 if(!J.motion_estimator.ransac(new J.ransac_params_t(4,1.45,.45,.995),kernel,from,to,from.length,H,mask,90))return null;
 const inFrom=[],inTo=[];
 for(let i=0;i<from.length;i++)if(mask.data[i]){inFrom.push(from[i]);inTo.push(to[i]);}
 if(inTo.length<10||inTo.length/from.length<.69)return null;
 const spread=(ps,k)=>Math.max(...ps.map(p=>p[k]))-Math.min(...ps.map(p=>p[k]));
 const spreadRatio=spread(inFrom,'x')*spread(inFrom,'y')/(spread(lock.q,'x')*spread(lock.q,'y'));
 if(spreadRatio<.15)return null;
 kernel.run(inFrom,inTo,H,inTo.length);
 const g=Array.from(H.data).slice(0,9),q=lock.q.map(p=>projectPoint(g,p.x,p.y));
 const ar=area(q)/area(lock.q);
 if(!q.every(p=>Number.isFinite(p.x+p.y))||!hull(q)||ar<.74||ar>1.32)return null;
 const normalizedStep=Math.max(...q.map((p,i)=>xx(p,lock.q[i])))/Math.sqrt(area(lock.q));
 if(normalizedStep>.29)return null;
 if(q.every(p=>p.x<1)||q.every(p=>p.y<1)||q.every(p=>p.x>=cur.width)||q.every(p=>p.y>=cur.height))return null;
 return {q,pts:inTo,inliers:inTo.length};
}
export class MarkerBridge {
 constructor(){this.reset();}
 reset(){this.locks=new Map();this.prev=null;this.last=0;}
 process(pixels,w,h,t,matches){
  if(t-this.last>210||this.inputW!==w||this.inputH!==h)this.reset();
  this.last=t;this.inputW=w;this.inputH=h;
  if(!matches.length&&!this.locks.size){this.prev=null;return matches;}
  const cur=framePyramid(pixels,w,h),out=new Map(matches.map(x=>[x.targetId,x]));
  if(this.prev){
   for(const [id,l] of this.locks){
    if(out.has(id))continue;
    const hint=follow(this.prev,cur,l);
    if(!hint||t-l.confirmed>850){this.locks.delete(id);continue;}
    const corners=normalized(hint.q,1/cur.px,1/cur.py);
    const {width,tw,th}=l.target;
    const H=homography([{x:0,y:0},{x:tw,y:0},{x:tw,y:th},{x:0,y:th}],corners);
    if(!H){this.locks.delete(id);continue;}
    l.q=hint.q;l.pts=hint.pts;
    out.set(id,{targetId:id,width,tw,th,H,corners,inliers:hint.inliers,confidence:.39,mode:'CONTINUITY'});
   }
  }
  for(const m of matches){
   if(m.inliers<10||m.confidence<.28)continue;
   const q=normalized(m.corners,cur.px,cur.py),pts=seed(cur,q);
   if(pts.length>=10)this.locks.set(m.targetId,{q,pts,confirmed:t,target:m});
  }
  this.prev=cur;
  return [...out.values()];
 }
}
