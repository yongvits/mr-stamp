// Butter Club recording: local-only. Explicit frame clock and regular MP4 mux.
import { Input, MP4, WEBM, BlobSource, Output, BufferTarget, Mp4OutputFormat, Conversion, canEncodeAudio, EncodedVideoPacketSource, EncodedPacket, EncodedPacketSink, AudioBufferSource } from 'mediabunny';
let aacRegistered=false;
async function enableAac(){
 if(!(await canEncodeAudio('aac'))&&!aacRegistered){const ext=await import('./aac-entry.mjs');ext.setupAac();aacRegistered=true;}
}
async function inspect(blob){
 const input=new Input({source:new BlobSource(blob),formats:[MP4,WEBM]});
 const video=await input.getPrimaryVideoTrack(),audio=await input.getPrimaryAudioTrack();
 if(!video)throw Error('Recording contains no video track');
 return {input,video,audio,videoCodec:await video.getCodec(),audioCodec:audio?await audio.getCodec():null,width:await video.getDisplayWidth(),height:await video.getDisplayHeight(),duration:await input.computeDuration()};
}
const durationMatches=(actual,expected)=>Number.isFinite(actual)&&actual>.10&&(!expected||Math.abs(actual-expected)<=Math.max(.25,expected*.08));
export async function finalizeVideo(blob,onProgress,expected){
 const info=await inspect(blob);const input=info.input;
 try{
  if(!durationMatches(info.duration,expected)||!info.width||!info.height)throw Error('Recording duration differs from elapsed time');
  if(info.audio&&info.audioCodec!=='aac')await enableAac();
  const output=new Output({format:new Mp4OutputFormat({fastStart:'in-memory'}),target:new BufferTarget()});
  const conversion=await Conversion.init({input,output,video:{codec:'avc'},audio:{codec:'aac'},showWarnings:false});
  if(!conversion.isValid||conversion.discardedTracks.length)throw Error('H.264/AAC conversion unavailable');
  conversion.onProgress=onProgress||(()=>{});await conversion.execute();
  const result=new Blob([output.target.buffer],{type:'video/mp4'}),check=await inspect(result);
  const metadataDuration=await check.input.getDurationFromMetadata();
  const verified=(metadataDuration==null||durationMatches(metadataDuration,expected||info.duration))&&check.videoCodec==='avc'&&(!info.audio||check.audioCodec==='aac')&&check.width===info.width&&check.height===info.height&&durationMatches(check.duration,expected||info.duration);
  check.input.dispose?.();if(!verified)throw Error('MP4 codec or duration verification failed');
  return {blob:result,compatible:true,videoCodec:'H.264',audioCodec:info.audio?'AAC':null,width:check.width,height:check.height,duration:check.duration};
 }finally{input.dispose?.()}
}
export async function inspectRecording(blob){const i=await inspect(blob);i.input.dispose?.();return {width:i.width,height:i.height,duration:i.duration,videoCodec:i.videoCodec,audioCodec:i.audioCodec,compatible:i.videoCodec==='avc'&&(!i.audio||i.audioCodec==='aac')};}

// The recorder writes an independent 30/60 Hz clock, not Safari MediaRecorder's
// capture-stream timescale. Late frames repeat the previous image instead of
// speeding up the recording. One actual elapsed second is exactly the selected number of samples.
export async function createCfrRecorder(canvas,includeAudio,preferredFps=30){
 if(typeof VideoEncoder!=='function'||typeof VideoFrame!=='function')return null;
 let config=null,fps=preferredFps>=60?60:30;
 for(const rate of (fps===60?[60,30]:[30])){
  const base={width:canvas.width,height:canvas.height,bitrate:rate===60?6500000:4800000,framerate:rate,latencyMode:'realtime',avc:{format:'avc'}};
  const level=rate===60?'28':'1F';
  for(const codec of ['avc1.42E0'+level,'avc1.4200'+level,'avc1.4D40'+level,'avc1.6400'+level]){
   try{const result=await VideoEncoder.isConfigSupported({...base,codec});if(result.supported){config=result.config;fps=rate;break}}catch{}
  }
  if(config)break;
 }
 if(!config)return null;
 const output=new Output({format:new Mp4OutputFormat({fastStart:'in-memory'}),target:new BufferTarget()});
 const video=new EncodedVideoPacketSource('avc');output.addVideoTrack(video,{frameRate:fps});
 let audio=null;
 if(includeAudio&&(globalThis.OfflineAudioContext||globalThis.webkitOfflineAudioContext)){audio=new AudioBufferSource({codec:'aac',bitrate:128000});output.addAudioTrack(audio);}
 await output.start();
 let index=0,previous=null,closed=false,failure=null,chain=Promise.resolve(),written=0;
 const encoder=new VideoEncoder({output(chunk,meta){
  const packet=EncodedPacket.fromEncodedChunk(chunk).clone({duration:1/fps});
  chain=chain.then(()=>video.add(packet,meta)).then(()=>{written++}).catch(e=>{failure=e});
 },error(e){failure=e}});
 try{encoder.configure(config)}catch(e){await output.cancel();throw e}
 function check(){if(failure)throw failure;if(closed)throw Error('Recorder is closed')}
 function encode(image){
  check();const stamp=Math.round(index*1000000/fps),end=Math.round((index+1)*1000000/fps);
  const frame=new VideoFrame(image,{timestamp:stamp,duration:end-stamp});
  try{encoder.encode(frame,{keyFrame:index%(2*fps)===0})}finally{frame.close()}
  index++;
 }
 const api={
  fps,
  needsFrame(t){return !failure&&!closed&&Math.floor(t*fps+1e-6)>=index&&encoder.encodeQueueSize<8},
  frame(t){
   if(closed||failure)return;
   const target=Math.min(60*fps-1,Math.max(0,Math.floor(t*fps+1e-6)));
   if(index>target)return;
   try{
    if(!previous)previous=new VideoFrame(canvas,{timestamp:0});
    while(index<target&&encoder.encodeQueueSize<8)encode(previous);
    if(index===target&&encoder.encodeQueueSize<8){const next=new VideoFrame(canvas,{timestamp:0});previous.close();previous=next;encode(previous)}
   }catch(e){failure=e}
  },
  async finish(frames,audioBuffer){
   check();frames=Math.max(index,Math.min(60*fps,frames)); // include frames already captured before Stop
   if(!previous)previous=new VideoFrame(canvas,{timestamp:0});
   while(index<frames){if(encoder.encodeQueueSize>=8)await encoder.flush();encode(previous)}
   await encoder.flush();check();encoder.close();previous.close();previous=null;
   if(audio){
    if(!audioBuffer)throw Error('Sound could not be rendered');
    await enableAac();await audio.add(audioBuffer);audio.close();
   }
   await chain;check();if(written!==frames)throw Error('Encoded video lost frames');
   video.close();await output.finalize();closed=true;
   const blob=new Blob([output.target.buffer],{type:'video/mp4'}),info=await inspect(blob);
   try{
    let n=0,minimum=Infinity,maximum=0;const sink=new EncodedPacketSink(info.video);
    for await(const packet of sink.packets(undefined,undefined,{metadataOnly:true})){n++;minimum=Math.min(minimum,packet.timestamp);maximum=Math.max(maximum,packet.timestamp+packet.duration);if(!Number.isFinite(packet.timestamp)||Math.abs(packet.duration-1/fps)>.0005)throw Error('Unexpected FPS sample duration');}
    const headerDuration=await info.input.getDurationFromMetadata(),headerVideoDuration=await info.video.getDurationFromMetadata();
    if((headerDuration!=null&&Math.abs(headerDuration-frames/fps)>.08)||(headerVideoDuration!=null&&Math.abs(headerVideoDuration-frames/fps)>.02)||n!==frames||Math.abs(minimum)>.002||Math.abs(maximum-frames/fps)>.02||Math.abs(info.duration-frames/fps)>.08||info.videoCodec!=='avc'||(audio&&info.audioCodec!=='aac')||info.width!==canvas.width||info.height!==canvas.height)throw Error('Final duration or frame count verification failed');
    return {blob,compatible:true,videoCodec:'H.264',audioCodec:audio?'AAC':null,width:info.width,height:info.height,duration:frames/fps,fps};
   }finally{info.input.dispose?.()}
  },
  async cancel(){if(closed)return;closed=true;try{encoder.close()}catch{}previous?.close();previous=null;try{await output.cancel()}catch{}}
 };
 return api;
}
