import * as T from './vendor/three.js';
import {GLTFLoader} from './vendor/GLTFLoader.js';
import {OrbitControls} from './vendor/OrbitControls.js';
import {WebARSession} from './series-session.js';
import {PoseFilter} from './pose-filter.js';
import {poseFromH,homography} from './tracker-math.js';
import {stampAlignment} from './stamp-alignment.js';

const $=id=>document.getElementById(id), host=$('view'),guide=$('guide'),status=$('state');
const catalog=await fetch('./catalog.json').then(r=>{if(!r.ok)throw Error('Catalog unavailable');return r.json()});
const preview=document.body.dataset.mode==='preview',scene=new T.Scene(),camera=new T.PerspectiveCamera(42,1,.001,100);
if(!preview){
 const guides=catalog.map(spec=>{
  const img=$('targets').querySelector('[data-for="'+spec.id+'"]');
  img.src=spec.target;img.style.width='100%';return img;
 });
 let guideIndex=0;
 const cycleGuide=()=>guides.forEach((img,i)=>{
  img.hidden=i!==guideIndex;img.style.display=i===guideIndex?'block':'none';
 });
 cycleGuide();
 const guideTimer=setInterval(()=>{if(guide.hidden)return;guideIndex=(guideIndex+1)%guides.length;cycleGuide();},2200);
 window.addEventListener('pagehide',()=>clearInterval(guideTimer),{once:true});
}
let renderer;
try{renderer=new T.WebGLRenderer({alpha:!preview,antialias:true});}
catch{
 const msg='เบราว์เซอร์นี้เปิดภาพ 3D ไม่ได้ ลองเปิดใน Safari หรือ Chrome';
 (preview?$('name'):status).textContent=msg;
 throw Error('WebGL unavailable');
}
renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
renderer.outputColorSpace=T.SRGBColorSpace;
host.append(renderer.domElement);
const orbit=new OrbitControls(camera,renderer.domElement);orbit.enabled=preview;orbit.enableDamping=true;orbit.enablePan=preview;
const requestedFPS=new URLSearchParams(location.search).get('fps')==='60'?60:30;
const specs=new Map(),load=new GLTFLoader();
for(const spec of catalog){
 const group=new T.Group();group.visible=false;scene.add(group);
 specs.set(spec.id,{spec,group,filter:new PoseFilter(),good:0,last:0,retained:0,seen:0});
}
async function loadModels(){
 await Promise.all([...specs.values()].map(async s=>{
  const {spec,group}=s,g=await load.loadAsync('./assets/'+spec.model.file);
  s.mount=new T.Group();s.mount.matrixAutoUpdate=false;group.add(s.mount);s.mount.add(g.scene);g.scene.traverse(o=>{if(o.isMesh)o.frustumCulled=false});
  s.mixer=new T.AnimationMixer(g.scene);s.actions=new Map(g.animations.map(c=>[c.name,s.mixer.clipAction(c)]));
  setAction(s,false);s.box=new T.Box3().setFromObject(group,true);
 }));
}
function setAction(s,toggled){
 const clip=toggled?s.spec.action:s.spec.idle;
 const next=s.actions?.get(clip);
 if(!next)return;
 s.mixer.stopAllAction();next.reset().setLoop(T.LoopRepeat,Infinity).play();s.toggled=toggled;s.mixer.update(0);
 const basis=stampAlignment(s.spec.id,clip);
 s.mount.matrix.copy(preview?new T.Matrix4().makeRotationX(-Math.PI/2).multiply(basis):basis);
 s.mount.matrixWorldNeedsUpdate=true;
}
let ar,chosen;
function size(){
 if(!preview)return;
 const w=host.clientWidth,h=host.clientHeight;if(!h)return;
 camera.aspect=w/h;camera.updateProjectionMatrix();renderer.setSize(w,h);
}
function choose(id){
 chosen=specs.get(id);
 for(const s of specs.values())s.group.visible=s===chosen;
 $('name').textContent=chosen.spec.title;
 $('action').textContent=chosen.spec.id==='cat'?'Dance':'Run';
 const b=chosen.box, ctr=b.getCenter(new T.Vector3()),r=Math.max(.02,b.getSize(new T.Vector3()).length()/2);
 camera.position.copy(ctr).add(new T.Vector3(r*.55,r*.25,r*2.25));orbit.target.copy(ctr);
 camera.near=r*.015;camera.far=r*80;camera.updateProjectionMatrix();orbit.update();
}
// Fit to a stable quadrilateral. Using raw corners here used to put
// frame-to-frame noise back on top of the already filtered 3D pose.
function stableCorners(s, corners, time, confidence) {
 if(corners?.length!==4||corners.some(p=>!Number.isFinite(p.x+p.y)))return null;
 const copy=()=>corners.map(p=>({...p}));
 if(!s.quad||time-s.quadTime>410){s.quad=copy();s.quadRaw=copy();s.quadTime=time;return s.quad;}
 const dt=Math.max(.016,Math.min(.14,(time-s.quadTime)/1000));
 const span=Math.max(12,Math.sqrt(Math.abs(corners.reduce((sum,p,i)=>{
  const q=corners[(i+1)%4];return sum+p.x*q.y-p.y*q.x;
 },0))/2));
 const center=q=>q.reduce((a,p)=>({x:a.x+p.x/4,y:a.y+p.y/4}),{x:0,y:0});
 const raw=center(corners), prev=center(s.quadRaw), out=center(s.quad);
 const dx=raw.x-prev.x,dy=raw.y-prev.y;
 const deltas=corners.map((p,i)=>Math.hypot(p.x-s.quadRaw[i].x,p.y-s.quadRaw[i].y)/span).sort((a,b)=>a-b);
 if(deltas[3]>.075&&deltas[3]>3.2*Math.max(.006,deltas[2]))return null;
 const bend=corners.map((p,i)=>Math.hypot(p.x-s.quadRaw[i].x-dx,p.y-s.quadRaw[i].y-dy)/span).sort((a,b)=>a-b);
 const mix=v=>Math.min(1,Math.max(0,v));
 const travel=Math.hypot(dx,dy)/span;
 const coherence=travel/Math.max(.001,deltas.reduce((a,b)=>a+b,0)/4);
 const centerMove=mix((travel-.015)/.045)*mix((coherence-.47)/.37);
 const shapeMotion=mix(((bend[1]+bend[2])*.5-.020)/.049);
 const q=mix(confidence);
 const pull=(slow,fast,motion)=>1-Math.exp(-dt/(slow*(1-motion)+fast*motion));
 const shift=pull(.185+.09*(1-q),.022,centerMove);
 const form=pull(.255+.10*(1-q),.046,shapeMotion);
 const nx=out.x+(raw.x-out.x)*shift,ny=out.y+(raw.y-out.y)*shift;
 const next=s.quad.map((p,i)=>({
  x:nx+(p.x-out.x)*(1-form)+(corners[i].x-raw.x)*form,
  y:ny+(p.y-out.y)*(1-form)+(corners[i].y-raw.y)*form
 }));
 s.quadRaw=copy();s.quadTime=time;
 // Ignore sub-pixel drift near rest. Sustained motion exits the deadband.
 const adjustment=Math.max(...next.map((p,i)=>Math.hypot(p.x-s.quad[i].x,p.y-s.quad[i].y)));
 const floor=Math.max(.12,Math.min(.48,span*.0027));
 if(adjustment>floor||centerMove>.1||shapeMotion>.1)s.quad=next;
 return s.quad;
}
function resetTracking(s){
 s.group.visible=false;s.good=0;s.last=0;s.corners=null;s.quad=null;s.quadRaw=null;s.quadTime=0;s.filter.reset();
}
function tracking(s,r,session,now){
 const {capture}=session;
 const corners=stableCorners(s,r.corners,r.time??now,r.confidence);
 if(!corners){s.good=0;return;}
 const H=homography([{x:0,y:0},{x:r.tw,y:0},{x:r.tw,y:r.th},{x:0,y:r.th}],corners);
 const pose=H&&poseFromH(H,r.tw,r.th,r.width,capture.width,capture.height,camera.fov);
 if(!pose){s.good=0;return;}
 const {x,y,z,position:p}=pose;
 const raw=new T.Matrix4().set(x[0],y[0],z[0],p[0],x[1],y[1],z[1],p[1],x[2],y[2],z[2],p[2],0,0,0,1);
 if(!s.filter.push(raw,r.confidence)){s.good=0;return;}
 const dt=s.last?Math.max(.016,Math.min(.1,(now-s.last)/1000)):0;
 const m=s.filter.step(dt);
 if(!m){s.good=0;return;}
 s.good++;s.retained=now;s.last=now;
 const decisive=r.inliers>=15&&r.confidence>=.44;
 if(s.good<2&&!s.group.visible&&!decisive)return;
 // Keep full model depth so feet stay on the stamp and the body rises above it.
 // Never apply a planar warp to the model; its pose is rigid.
 s.group.matrix.copy(m);
 const justFound=!s.group.visible;
 s.group.matrixWorldNeedsUpdate=true;s.group.visible=true;s.corners=corners;
 s.pickWorld=m.clone();s.pickProjection=camera.projectionMatrix.clone();
 if(justFound&&(!s.seen||now-s.seen>1050)){setAction(s,false);s.playAt=now+850;}
 s.seen=now;
}
class StampSession extends WebARSession{
 tick(){
  if(this.mode!=='camera')return super.tick();
  if(!this.active)return;
  this.raf=requestAnimationFrame(()=>this.tick());
  const now=performance.now();this.update(now);
  const v=this.video,c=this.capture;
  if(this.busy||now-this.lastCapture<(requestedFPS===60?14:30)||v.readyState<2||!v.videoWidth||!v.videoHeight||v.currentTime===this.lastVideo)return;
  this.lastVideo=v.currentTime;
  // The inherited 640×480 analysis cap shrank portrait feeds to 270px wide.
  // Keep the camera's real detail on small stamps; never upscale past source.
  const factor=Math.min(1,1280/Math.max(v.videoWidth,v.videoHeight),960/Math.min(v.videoWidth,v.videoHeight));
  const fw=Math.max(1,Math.round(v.videoWidth*factor)),fh=Math.max(1,Math.round(v.videoHeight*factor));
  if(c.width!==fw||c.height!==fh){
   c.width=fw;c.height=fh;this.layoutKey='';
   if(this.fhyHasCameraFrame)for(const s of specs.values())resetTracking(s);
   this.layout();
  }
  if(this.snapshot.width!==fw||this.snapshot.height!==fh){this.snapshot.width=fw;this.snapshot.height=fh;}
  this.sc.drawImage(v,0,0,fw,fh);this.cc.drawImage(this.snapshot,0,0,fw,fh);
  if(!this.fhyHasCameraFrame){this.presentFrame();window.dispatchEvent(new Event('fhy-camera-frame'));}
  const pixels=this.cc.getImageData(0,0,fw,fh);
  this.lastCapture=now;this.busy=true;this.pending=++this.sequence;
  this.worker.postMessage({type:'frame',id:this.pending,time:now,width:fw,height:fh,buffer:pixels.data.buffer},[pixels.data.buffer]);
 }
 result(r){
  if(!this.active||this.pending!==r.id)return;
  this.busy=false;this.layout();camera.updateMatrixWorld(true);
  const now=performance.now(),matching=new Map((r.matches??[]).map(m=>[m.targetId,m]));
  // Recover the detector after a prolonged complete loss, without interrupting
  // a surviving marker when only its neighbor goes out of view.
  if(matching.size)this.lastMarkerSignal=now;
  else if(now-(this.lastMarkerSignal||this.started)>850&&now-(this.lastDetectorReset||this.started)>850){
   this.lastDetectorReset=now;
   for(const s of specs.values())resetTracking(s);
   this.worker.postMessage({type:'reset'});
  }
  for(const [id,s] of specs){
   const match=matching.get(id);
   if(match)tracking(s,match,this,now);
   else {
    s.good=0;
    if(s.quad&&now-(s.last||s.quadTime)>305)resetTracking(s);
   }
   if(now-s.retained>305&&s.group.visible)resetTracking(s);
  }
  this.tracked=[...specs.values()].some(s=>s.group.visible);
  this.presentFrame();
  status.textContent=this.tracked?'แตะตัวละครเพื่อไปยัง Mushroom Studio':'เล็งกล้องไปที่ภาพตรา';
 }
 update(now){
  for(const s of specs.values())if(s.group.visible&&now-s.retained>330)resetTracking(s);
 }
 stop(){
  super.stop();document.documentElement.classList.remove('fhy-live');this.lastMarkerSignal=0;this.lastDetectorReset=0;
  for(const s of specs.values()){resetTracking(s);s.retained=0;s.seen=0;s.playAt=null;setAction(s,false);}
 }
}
if(preview){
 scene.background=new T.Color('#18232f');new ResizeObserver(size).observe(host);size();
 await loadModels();choose(catalog[0].id);
 for(const s of specs.values())$('choose-'+s.spec.id).onclick=()=>choose(s.spec.id);
 $('idle').onclick=()=>setAction(chosen,false);$('action').onclick=()=>setAction(chosen,true);
}else{
 for(const s of specs.values())s.group.matrixAutoUpdate=false;
 const dummy=new T.Group();
 ar=new StampSession({host,renderer,camera,controls:orbit,root:dummy,world:scene,target:catalog[0].target,series:catalog.map(q=>({id:q.id,url:q.target,physicalWidth:q.width})),onState:t=>{
  if(t.startsWith('Preparing'))status.textContent='';
  else if(/error|failed|denied|requires|unavailable/i.test(t))status.textContent=t;
 },onExit:()=>{
  guide.hidden=false;
  $('start').disabled=false;
  document.body.classList.add('needs-camera-tap');
 }});
 const ready=Promise.all([loadModels(),ar.ready]);
 ready.catch(()=>{});
 const start=$('start');let starting=false,closed=false,prepared=null;
 const stopPrepared=()=>{prepared?.getTracks().forEach(t=>t.stop());prepared=null;};
 window.addEventListener('pagehide',()=>{closed=true;stopPrepared();});
 const activate=async(auto=false)=>{
  if(starting||closed||ar.active)return;
  starting=true;start.disabled=true;
  document.body.classList.remove('needs-camera-tap','camera-problem');
  try{
   if(!isSecureContext||!navigator.mediaDevices?.getUserMedia)throw Error('Camera unavailable');
   prepared=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720},frameRate:{ideal:requestedFPS,max:requestedFPS}}});
   if(closed||document.hidden)return;
   await ready;
   if(closed||document.hidden)return;
   window.circusCameraWarmup={take:()=>{const stream=prepared;prepared=null;return stream;}};
   await ar.start('camera');
   if(!ar.active)throw Error('The camera did not start');
  }catch(err){
   if(closed)return;
   document.body.classList.add('needs-camera-tap');
   if(!auto){
    document.body.classList.add('camera-problem');
    status.textContent=err?.name==='NotAllowedError'?'อนุญาตใช้กล้องใน Safari แล้วลองอีกครั้ง':'เปิดกล้องไม่สำเร็จ ลองใหม่อีกครั้ง';
   }
  }finally{
   delete window.circusCameraWarmup;stopPrepared();starting=false;start.disabled=false;
   if(!closed&&!ar.active&&!document.hidden)document.body.classList.add('needs-camera-tap');
  }
 };
 start.onclick=()=>activate(false);
 window.addEventListener('fhy-camera-frame',()=>{guide.hidden=true;document.documentElement.classList.add('fhy-live');window.fhyCapture?.reveal();});
 // Let the alternating artwork paint before asking for the camera.
 requestAnimationFrame(()=>requestAnimationFrame(()=>{if(!document.hidden)activate(true);}));
 document.addEventListener('visibilitychange',()=>{
  if(document.hidden){
   if(!starting)stopPrepared();
  }else if(!ar.active&&!starting&&!closed){
   start.disabled=false;document.body.classList.add('needs-camera-tap');
  }
 });
 const ray=new T.Raycaster(),pickCamera=new T.PerspectiveCamera(),screen=new T.Vector2();
 renderer.domElement.addEventListener('click',e=>{
  if(!ar.active)return;
  const b=renderer.domElement.getBoundingClientRect();
  screen.set(2*(e.clientX-b.left)/b.width-1,1-2*(e.clientY-b.top)/b.height);
  let nearest=null;
  for(const s of specs.values()){
   if(!s.group.visible||!s.pickWorld||!s.pickProjection)continue;
   const saved=s.group.matrix.clone();
   s.group.matrix.copy(s.pickWorld);
   try{
    s.group.updateWorldMatrix(true,true);
    s.group.traverse(o=>{if(o.isSkinnedMesh){o.skeleton.update();o.computeBoundingSphere();o.boundingBox=null;}});
    pickCamera.projectionMatrix.copy(s.pickProjection);
    pickCamera.projectionMatrixInverse.copy(s.pickProjection).invert();
    pickCamera.updateMatrixWorld(true);
    ray.setFromCamera(screen,pickCamera);
    const hit=ray.intersectObject(s.mount,true)[0];
    if(hit&&(!nearest||hit.distance<nearest.distance))nearest=hit;
   }finally{
    s.group.matrix.copy(saved);s.group.matrixWorldNeedsUpdate=true;s.group.updateMatrixWorld(true);
   }
  }
  if(nearest)window.location.assign('https://www.mushroom-studio.com/');
 });
}
let last=performance.now();renderer.setAnimationLoop(t=>{
 const dt=Math.min(.08,Math.max(0,(t-last)/1000));last=t;
 for(const s of specs.values())if(s.group.visible){
  if(!preview&&s.playAt&&t>=s.playAt){s.playAt=null;setAction(s,true);}
  s.mixer?.update(dt);
 }
 if(preview)orbit.update();renderer.render(scene,camera);
 if(!preview)window.fhyCapture?.frame(ar,renderer,t);
});
