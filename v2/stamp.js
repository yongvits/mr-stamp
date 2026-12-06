import * as T from './vendor/three.js';
import {GLTFLoader} from './vendor/GLTFLoader.js';
import {OrbitControls} from './vendor/OrbitControls.js';
import {WebARSession} from './series-session.js';
import {PoseFilter} from './pose-filter.js';
import {planeLockProjection} from './plane-lock.js';
import {poseFromH} from './tracker-math.js';
import {stampAlignment} from './stamp-alignment.js';

const $=id=>document.getElementById(id), host=$('view'),guide=$('guide'),status=$('state');
const catalog=await fetch('./catalog.json').then(r=>{if(!r.ok)throw Error('Catalog unavailable');return r.json()});
const preview=document.body.dataset.mode==='preview',scene=new T.Scene(),camera=new T.PerspectiveCamera(42,1,.001,100);
const renderer=new T.WebGLRenderer({alpha:!preview,antialias:true});
renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
renderer.outputColorSpace=T.SRGBColorSpace;
host.append(renderer.domElement);
const orbit=new OrbitControls(camera,renderer.domElement);orbit.enabled=preview;orbit.enableDamping=true;orbit.enablePan=preview;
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
function tracking(s,r,session,now){
 const {capture,baseProjection}=session;
 const pose=poseFromH(r.H,r.tw,r.th,r.width,capture.width,capture.height);
 if(!pose){s.good=0;return;}
 const {x,y,z,position:p}=pose;
 const raw=new T.Matrix4().set(x[0],y[0],z[0],p[0],x[1],y[1],z[1],p[1],x[2],y[2],z[2],p[2],0,0,0,1);
 if(!s.filter.push(raw,r.confidence)){s.good=0;return;}
 const dt=s.last?Math.max(.016,Math.min(.1,(now-s.last)/1000)):0;
 const m=s.filter.step(dt),proj=new T.Matrix4();
 if(!planeLockProjection(baseProjection,camera.matrixWorldInverse,m,r.width,r.th/r.tw,r.corners,capture.width,capture.height,proj)){s.good=0;return;}
 s.good++;s.retained=now;s.last=now;
 if(s.good<2&&!s.group.visible)return;
 // Keep full model depth so feet stay on the stamp and the body rises above it.
 // Keep one camera projection; apply each marker's correction on its own group.
 s.group.matrix.copy(baseProjection).invert().multiply(proj).multiply(m);
 const justFound=!s.group.visible;
 s.group.matrixWorldNeedsUpdate=true;s.group.visible=true;s.corners=r.corners;
 s.pickWorld=m.clone();s.pickProjection=proj;
 if(justFound){setAction(s,false);s.playAt=now+850;}
 s.seen=now;
}
class StampSession extends WebARSession{
 result(r){
  if(!this.active||this.pending!==r.id)return;
  this.busy=false;this.layout();camera.updateMatrixWorld(true);
  const now=performance.now(),matching=new Map((r.matches??[]).map(m=>[m.targetId,m]));
  for(const [id,s] of specs){
   const match=matching.get(id);
   if(match)tracking(s,match,this,now);
   else s.good=0;
   if(now-s.retained>160&&s.group.visible){s.group.visible=false;s.filter.reset();s.last=0;s.corners=null;}
  }
  this.tracked=[...specs.values()].some(s=>s.group.visible);
  this.presentFrame();
  status.textContent=this.tracked?'แตะตัวละครเพื่อไปยัง Mushroom Studio':'เล็งกล้องไปที่ภาพตรา';
 }
 update(now){
  for(const s of specs.values())if(s.group.visible&&now-s.retained>220){s.group.visible=false;s.filter.reset();s.last=0;s.good=0;s.corners=null;}
 }
 stop(){
  super.stop();
  for(const s of specs.values()){s.group.visible=false;s.good=0;s.last=0;s.retained=0;s.corners=null;s.filter.reset();setAction(s,false);}
 }
}
if(preview){
 scene.background=new T.Color('#18232f');new ResizeObserver(size).observe(host);size();
 await loadModels();choose(catalog[0].id);
 for(const s of specs.values())$('choose-'+s.spec.id).onclick=()=>choose(s.spec.id);
 $('idle').onclick=()=>setAction(chosen,false);$('action').onclick=()=>setAction(chosen,true);
}else{
 for(const s of specs.values())s.group.matrixAutoUpdate=false;
 for(const spec of catalog)$('targets').querySelector('[data-for="'+spec.id+'"]').src=spec.target;
 const dummy=new T.Group();
 ar=new StampSession({host,renderer,camera,controls:orbit,root:dummy,world:scene,target:catalog[0].target,series:catalog.map(q=>({id:q.id,url:q.target,physicalWidth:q.width})),onState:t=>{
  if(t.startsWith('Preparing'))status.textContent='กำลังเปิดกล้อง…';
  else if(/error|failed|denied|requires|unavailable/i.test(t))status.textContent=t;
 },onExit:()=>guide.hidden=false});
 try{
  await Promise.all([loadModels(),ar.ready]);$('start').disabled=false;status.textContent='เปิดกล้องแล้วเล็งให้เห็นตราทั้งสองใบ';
 }catch(e){status.textContent=e.message;throw e;}
 $('start').onclick=()=>ar.start('camera');
 window.addEventListener('fhy-camera-frame',()=>guide.hidden=true);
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
});
