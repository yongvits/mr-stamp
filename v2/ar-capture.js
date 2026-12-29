(() => {
  const home = document.documentElement;
  if (!home.classList.contains('fhy-kiosk')) return;
  const host = document.getElementById('view');
  const fpsPreference = new URLSearchParams(location.search).get('fps');
  const fast = fpsPreference==='60', force30=fpsPreference==='30';
  const targetFPS=30; // validated legacy fallback; WebCodecs adapts to rendered cadence
  if(fast && new URLSearchParams(location.search).get('stats')==='1'){
    const panel=document.createElement('output');
    panel.className='fhy-fps';panel.hidden=true;
    panel.setAttribute('aria-label','Frame rate diagnostics');
    document.body.append(panel);
    let source=null, started=0, epoch=0, cameraFrames=0, lastPresented=null, poseFrames=0, recordFrames=0;
    window.fhyFps={
      pose(){poseFrames++;},
      recordFrame(){recordFrames++;},
      measure(ar,now){
        if(!ar?.active||ar.mode!=='camera'||!home.classList.contains('fhy-live')){
          if(source){source=null;epoch++;}
          panel.hidden=true;
          return;
        }
        const track=ar.stream?.getVideoTracks()[0];
        if(!track)return;
        if(track!==source){
          source=track;const myEpoch=++epoch;
          started=now;cameraFrames=poseFrames=recordFrames=0;lastPresented=null;
          panel.hidden=false;panel.textContent='60 fps test · Measuring…';
          const v=ar.video;
          if(typeof v.requestVideoFrameCallback==='function'){
            const count=(_,meta)=>{
              if(epoch!==myEpoch)return;
              const n=meta.presentedFrames;
              if(Number.isFinite(n)){
                if(lastPresented!==null&&n>lastPresented)cameraFrames+=n-lastPresented;
                lastPresented=n;
              }else cameraFrames++;
              v.requestVideoFrameCallback(count);
            };
            v.requestVideoFrameCallback(count);
          }
        }
        const dt=(now-started)/1000;
        if(dt<1.5)return;
        const settings=track.getSettings?.()||{};
        const cam=lastPresented!==null||cameraFrames>0?Math.round(cameraFrames/dt)+' fps':'–';
        const set=settings.frameRate?Math.round(settings.frameRate)+' fps':'–';
        const poses=Math.round(poseFrames/dt);
        const recording=rec?' · Recorder input '+Math.round(recordFrames/dt)+' fps':'';
        panel.textContent='60 fps test · Camera '+cam+' (set '+set+')\nTracking '+poses+' updates/s'+recording;
        started=now;cameraFrames=poseFrames=recordFrames=0;
      }
    };
  }
  const layer = document.createElement('section');
  layer.className='fhy-capture'; layer.hidden=true; layer.setAttribute('aria-label','AR capture');
  layer.innerHTML='<p class="fhy-rec-time" hidden></p><div class="fhy-capture-dock" hidden><button class="fhy-shutter" type="button" aria-label="Tap for photo. Hold to record."><span></span></button><button class="fhy-last" type="button" hidden>Last capture</button><p class="fhy-capture-hint">Tap for photo · Hold to record</p></div><div class="fhy-capture-result" hidden><button class="fhy-save" type="button">Save to Photos</button><button class="fhy-dismiss" type="button" aria-label="Close save prompt">×</button><span class="fhy-result-label" role="status" hidden></span></div>';
  document.body.append(layer);
  const $ = (s) => layer.querySelector(s);
  const dock=$('.fhy-capture-dock'),shutter=$('.fhy-shutter'),hint=$('.fhy-capture-hint'),timer=$('.fhy-rec-time');
  const result=$('.fhy-capture-result'),label=$('.fhy-result-label'),save=$('.fhy-save');
  const preview=document.createElement('video');preview.controls=true;preview.playsInline=true;preview.hidden=true;preview.preload='metadata';result.prepend(preview);
  const download=document.createElement('button');download.type='button';download.textContent='Download';download.className='fhy-download';result.append(download);let previewUrl=null,fileInfo=null;
  let finalizerPromise=null,preloadTried=false,lastRender=0,renderIntervals=[],cameraTrack=null,cameraFps=0,lastCameraCheck=0;const loadFinalizer=()=>finalizerPromise||=(import('./vendor/video/finalizer.js?v=stamp8').catch(e=>{finalizerPromise=null;throw e}));
  const last=$('.fhy-last');
  const ua=navigator.userAgent||'';
  const ios=/iPhone|iPad|iPod/.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const safari=ios||(/Safari/.test(ua)&&!/Chrome|Chromium|Edg|OPR/.test(ua));
  let audio=null;
  function unlockAudio(){
    try{
      const Audio=window.AudioContext||window.webkitAudioContext;
      if(!Audio)return;
      audio ||= new Audio();
      if(audio.state==='suspended')audio.resume().catch(()=>{});
    }catch{}
  }
  function cue(kind){
    if(!audio||audio.state!=='running')return;
    try{
      const pattern=kind==='photo'?[[1450,0,.027],[580,.035,.045]]:kind==='start'?[[650,0,.085],[930,.085,.12]]:[[930,0,.065],[540,.07,.12]];
      for(const [hz,delay,duration] of pattern){
        const t=audio.currentTime+delay,osc=audio.createOscillator(),gain=audio.createGain();
        osc.type=kind==='photo'?'triangle':'sine';osc.frequency.setValueAtTime(hz,t);
        gain.gain.setValueAtTime(.001,t);gain.gain.exponentialRampToValueAtTime(.16,t+.007);
        gain.gain.exponentialRampToValueAtTime(.001,t+duration);
        osc.connect(gain);gain.connect(audio.destination);osc.start(t);osc.stop(t+duration);
      }
    }catch{}
  }
  const output=document.createElement('canvas'),ctx=output.getContext('2d',{alpha:false});
  const photoHint='Tap for photo · Hold to record';
  let hideTimer,holdTimer,press=null,pending='',work=false,file=null,rec=null,stream=null,parts=[],startTime=0,lastFrame=-Infinity,finalizing=false,aspect=0,toastTimer=0;

  const live=()=>home.classList.contains('fhy-live')&&!document.hidden;
  const videoSupported=()=>typeof VideoEncoder==='function'||(typeof output.captureStream==='function'&&typeof MediaRecorder==='function');
  function reveal(){
    if(!live()||!result.hidden||rec||finalizing)return;
    layer.hidden=false;dock.hidden=false;
    clearTimeout(hideTimer);hideTimer=setTimeout(()=>{if(!press&&!rec&&!pending&&!work)dock.hidden=true;},3800);
  }
  function toast(text){
    hint.textContent=text;hint.hidden=false;layer.hidden=false;dock.hidden=false;
    clearTimeout(toastTimer);toastTimer=setTimeout(()=>{hint.textContent=photoHint;if(!press&&!rec&&!pending&&!work)dock.hidden=true;},2750);
  }
  function saveNote(message){
    label.textContent=message;label.hidden=!message;
  }
  function closeSave(){
    result.hidden=true;dock.hidden=true;
    preview.pause();preview.hidden=true;preview.removeAttribute('src');if(previewUrl){URL.revokeObjectURL(previewUrl);previewUrl=null;}
    saveNote('');
  }
  function showSave(){
    if(!file)return;
    const supported=typeof navigator.share==='function';
    const webm=file.type==='video/webm';
    save.hidden=!supported;
    save.textContent=ios&&!webm?'Save to Photos':'Share file';
    preview.hidden=true;if(previewUrl){preview.pause();preview.removeAttribute('src');URL.revokeObjectURL(previewUrl);previewUrl=null;}
    if(file.type.startsWith('video/')){previewUrl=URL.createObjectURL(file);preview.src=previewUrl;preview.hidden=false;}
    saveNote(fileInfo?fileInfo:supported&&(ios&&!webm||!ios)?'':supported?'This video format may not save to Photos.':'Open this page in Safari on iPhone to save to Photos.');
    layer.hidden=false;dock.hidden=true;result.hidden=false;
  }
  function holdCapture(blob,info=null){
    fileInfo=info;hint.textContent=photoHint;
    const mime=blob.type.split(';')[0]||'video/mp4';
    const ext=mime==='image/png'?'png':mime==='image/jpeg'?'jpg':mime==='video/webm'?'webm':'mp4';
    const name='MR-Stamp-AR-'+new Date().toISOString().replace(/[:.]/g,'-')+'.'+ext;
    try{file=new File([blob],name,{type:mime});}catch{file=null;toast('Could not prepare the file.');return;}
    last.hidden=false;showSave();
  }
  save.addEventListener('click',async()=>{
    const capture=file;
    if(!capture)return;
    const data={files:[capture]};
    try{
      if(typeof navigator.canShare==='function'&&!navigator.canShare(data)){
        saveNote('This browser cannot share this capture.');return;
      }
      if(ios&&capture.type!=='video/webm')saveNote(capture.type.startsWith('image/')?'Choose Save Image in the iPhone menu.':'Choose Save Video in the iPhone menu.');
      await navigator.share(data);
      if(file===capture)closeSave();
    }catch(e){if(file===capture&&e.name!=='AbortError')saveNote('Could not open the save menu. Tap again to retry.');}
  });
  download.addEventListener('click',()=>{if(!file)return;const a=document.createElement('a'),u=URL.createObjectURL(file);a.href=u;a.download=file.name;a.click();setTimeout(()=>URL.revokeObjectURL(u),60000);});
  last.addEventListener('click',()=>{
    if(!file||!live()||press||pending||work||rec||finalizing)return;
    clearTimeout(hideTimer);showSave();
  });
  $('.fhy-dismiss').addEventListener('click',closeSave);
  function updateRecording(on){
    layer.classList.toggle('is-recording',on);timer.hidden=!on;
    hint.hidden=on;
    last.hidden=on||!file;
    if(on){timer.textContent='0:00';dock.hidden=false;layer.hidden=false;}
  }
  function stopRecording(){
    if(!rec)return;
    const active=rec;rec=null;finalizing=true;
    const duration=Math.min(30,Math.max(0,(performance.now()-startTime)/1000));
    updateRecording(false);if(!document.hidden)cue('stop');
    if(active.pending){active.cancelled=true;finalizing=false;toast('Hold the shutter to record.');return;}
    clearTimeout(toastTimer);hint.textContent='Preparing MP4…';hint.hidden=false;layer.hidden=false;dock.hidden=false;
    if(active.cfr){
      const fps=active.cfr.fps,frames=Math.max(1,Math.round(duration*fps));
      active.cfr.finish(frames,null).then(info=>{
        const source=Math.min(fps,Math.round(active.draws/info.duration));
        finalizing=false;holdCapture(info.blob,'MP4 · H.264 · '+fps+' FPS · '+info.duration.toFixed(1)+' s'+(source<fps-2?' · render ~'+source+' FPS':''));
      }).catch(async e=>{console.warn('Capture finalization',e);await active.cfr.cancel();finalizing=false;toast('Recording could not be verified. Please try again.');});
      return;
    }
    active.duration=duration;
    if(active.native.state!=='inactive'){try{active.native.stop();}catch{stream?.getTracks().forEach(t=>t.stop());stream=null;finalizing=false;toast('Could not stop recording.');}}
  }
  function startNative(token){
    const choices=safari?['video/mp4;codecs=avc1.42001f','video/mp4','video/webm;codecs=vp8','video/webm','']:['video/mp4;codecs=avc1.42001f','video/mp4','video/webm;codecs=vp8','video/webm',''];
    try{
      stream=output.captureStream(targetFPS);
      let chosen;
      for(const type of choices){
        if(type&&MediaRecorder.isTypeSupported&&!MediaRecorder.isTypeSupported(type))continue;
        try{chosen=new MediaRecorder(stream,{...(type?{mimeType:type}:{}),videoBitsPerSecond:5000000});chosen.start();break;}
        catch{chosen=null;}
      }
      if(!chosen)throw Error('Recorder not supported');
      token.native=chosen;token.pending=false;parts=[];startTime=lastFrame=performance.now();
      chosen.ondataavailable=e=>{if(e.data?.size)parts.push(e.data);};
      chosen.onerror=()=>{if(rec===token)stopRecording();};
      chosen.onstop=async()=>{
        stream?.getTracks().forEach(t=>t.stop());stream=null;
        const mime=parts.find(b=>/^video\//i.test(b.type))?.type||chosen.mimeType||'video/mp4';
        const blob=new Blob(parts,{type:mime});parts=[];
        try{
          const editor=await loadFinalizer();const elapsed=token.duration??Math.max(.1,(performance.now()-startTime)/1000);
          if(!blob.size)throw Error('No video');
          const info=await editor.finalizeVideo(blob,null,elapsed);
          holdCapture(info.blob,'MP4 · H.264 · Variable FPS · '+info.duration.toFixed(1)+' s');
        }catch(e){console.warn('Native capture',e);toast('Recording could not be verified. Please try again.');}
        finally{finalizing=false;}
      };
      updateRecording(true);cue('start');stream.getVideoTracks()[0]?.requestFrame?.();
    }catch{stream?.getTracks().forEach(t=>t.stop());stream=null;rec=null;toast('Could not record video in this browser.');}
  }
  async function startRecording(now){
    if(!videoSupported()){toast('This browser can take photos but cannot record video.');return;}
    const token={pending:true,cancelled:false};rec=token;aspect=host.clientWidth/host.clientHeight;
    try{
      const editor=await loadFinalizer();
      const measured=renderIntervals.length>=12?1000/(renderIntervals.reduce((a,b)=>a+b,0)/renderIntervals.length):0;
      const desired=!force30&&(fast||(measured>=50&&(!cameraFps||cameraFps>=50)))?60:30;
      let cfr=await editor.createCfrRecorder(output,false,desired);
      if(!cfr&&desired===60)cfr=await editor.createCfrRecorder(output,false,30);
      if(rec!==token||token.cancelled||!press?.held||!live()){await cfr?.cancel();if(rec===token)rec=null;return}
      if(!cfr){startNative(token);return;}
      token.cfr=cfr;token.pending=false;token.draws=1;startTime=lastFrame=performance.now();cfr.frame(0);
      updateRecording(true);cue('start');
    }catch(e){console.warn('CFR init',e);if(rec===token&&!token.cancelled&&press?.held)startNative(token);}
  }
  function takePhoto(){
    work=true;
    output.toBlob(blob=>{work=false;if(blob?.size){cue('photo');holdCapture(blob);}else toast('Could not take the photo.');},ios?'image/jpeg':'image/png',0.95);
  }
  function composite(ar,renderer){
    const box=host.getBoundingClientRect(),top=renderer.domElement;
    if(!box.width||!box.height||!top.width||!top.height)return false;
    const bg=ar.frameLock?ar.background:ar.video;
    // Wait until the paired camera buffer has a frame from this AR session.
    if(ar.frameLock?!ar.fhyHasCameraFrame:!bg?.videoWidth)return false;
    if(!bg||!(bg.width||bg.videoWidth)||!(bg.height||bg.videoHeight))return false;
    if(!rec){
      const factor=Math.min(2,1280/Math.max(box.width,box.height));
      const even=x=>Math.max(2,2*Math.round(x/2));
      const video=pending==='video',portrait=box.height>=box.width;
      const width=video?(portrait?720:1280):even(box.width*factor),height=video?(portrait?1280:720):even(box.height*factor);
      if(output.width!==width||output.height!==height){output.width=width;output.height=height;}
    }
    const f=Math.min(output.width/box.width,output.height/box.height),sx=f,sy=f;
    const ox=(output.width-box.width*f)/2,oy=(output.height-box.height*f)/2;
    function draw(source){
      const r=source.getBoundingClientRect();
      if(r.width>0&&r.height>0)ctx.drawImage(source,ox+(r.left-box.left)*sx,oy+(r.top-box.top)*sy,r.width*sx,r.height*sy);
    }
    ctx.fillStyle='#000';ctx.fillRect(0,0,output.width,output.height);
    if(!renderer.software)draw(bg); // The CPU canvas already contains the camera layer.
    draw(top);
    return true;
  }
  host.addEventListener('click',()=>{if(live()){unlockAudio();reveal();}});
  shutter.addEventListener('contextmenu',e=>e.preventDefault());
  shutter.addEventListener('pointerdown',e=>{
    if(!live()||press||pending||work||finalizing||e.button!==0)return;
    unlockAudio();e.preventDefault(); e.stopPropagation();
    clearTimeout(hideTimer);clearTimeout(toastTimer);press={id:e.pointerId,held:false};
    try{shutter.setPointerCapture(e.pointerId);}catch{}
    holdTimer=setTimeout(()=>{
      if(!press||!live())return;
      press.held=true;
      if(videoSupported())pending='video';else toast('This browser can take photos but cannot record video.');
    },360);
  });
  function released(e,cancelled=false){
    if(!press||press.id!==e.pointerId)return;
    if(!cancelled)unlockAudio();e.preventDefault();e.stopPropagation();
    const was=press;press=null;clearTimeout(holdTimer);
    if(rec){stopRecording();return;}
    if(finalizing)return;
    if(cancelled){pending='';reveal();return;}
    if(!was.held||pending==='video')pending='photo';
  }
  shutter.addEventListener('pointerup',e=>released(e));
  shutter.addEventListener('pointercancel',e=>released(e,true));
  shutter.addEventListener('lostpointercapture',e=>released(e,true));
  shutter.addEventListener('click',e=>{
    e.stopPropagation();unlockAudio();
    if(e.detail===0&&live()&&!pending&&!work&&!finalizing&&!rec)pending='photo';
  });
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden)return;clearTimeout(holdTimer);press=null;pending='';stopRecording();dock.hidden=true;
  });
  window.addEventListener('pagehide',()=>{stopRecording();});
  window.fhyCapture={reveal,
    isFinalizing:()=>finalizing,
    frame(ar,renderer,now){
      if(!ar?.active||ar.mode!=='camera'||!live()){
        lastRender=0;renderIntervals=[];cameraTrack=null;cameraFps=0;
        if(rec)stopRecording();
        if(!live())dock.hidden=true;
        return;
      }
      const track=ar.stream?.getVideoTracks?.()[0];if(track!==cameraTrack||now-lastCameraCheck>1000){cameraTrack=track;cameraFps=Number(track?.getSettings?.().frameRate)||0;lastCameraCheck=now;}
      if(lastRender){const delta=now-lastRender;if(delta>0){renderIntervals.push(Math.min(250,delta));if(renderIntervals.length>30)renderIntervals.shift();}}lastRender=now;
      if(!pending&&!rec){if(!preloadTried&&live()){preloadTried=true;loadFinalizer().catch(()=>{});}return;}
      if(rec?.pending)return;
      if(rec&&(now-startTime>=30000||Math.abs(host.clientWidth/host.clientHeight-aspect)>.22)){stopRecording();return;}
      if(rec?.cfr&&!rec.cfr.needsFrame((now-startTime)/1000))return;
      if(rec?.native&&now-lastFrame<32)return;
      try {
        if(!composite(ar,renderer))return;
        if(pending==='photo'){pending='';takePhoto();}
        if(pending==='video'){pending='';if(press?.held)startRecording(now);}
        if(rec&&!rec.pending){
          lastFrame=now;if(rec.cfr){rec.cfr.frame(Math.max(0,(now-startTime)/1000));rec.draws++;}else stream?.getVideoTracks()[0]?.requestFrame?.();window.fhyFps?.recordFrame();
          const seconds=Math.floor((now-startTime)/1000);timer.textContent='0:'+String(seconds).padStart(2,'0');
        }
      }catch{pending='';if(rec)stopRecording();else toast('Could not capture AR.');}
    }
  };
})();
