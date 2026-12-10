import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import axios from 'axios';
import Hls from 'hls.js';
import flvjs from 'flv.js';
import {Camera,ExternalLink,Play,RefreshCw,Search,Video} from 'lucide-react';
import './cctv.css';

const DURATIONS=[5,10,15,30,60];

function istDate(value=new Date()){
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(value);
 const date=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${date.year}-${date.month}-${date.day}`;
}

function istTime(value=new Date()){
 const parts=new Intl.DateTimeFormat('en-GB',{
  timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
 }).formatToParts(value);
 const time=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${time.hour}:${time.minute}`;
}

function epochFromIst(date,time){
 const parsed=new Date(`${date}T${time}:00+05:30`).getTime();
 return Number.isFinite(parsed)?parsed:null;
}

function friendlyError(error){
 const status=error.response?.status;
 if(typeof error.response?.data?.error==='string')return error.response.data.error;
 if(status===401)return 'FleetX login failed. Please check the FleetX API key / username / password in the settings.';
 if(status===403)return 'Camera access is not enabled for this FleetX account. Please contact FleetX support.';
 if(status===404)return 'No recording found for this time. Old footage is overwritten by the camera, try a recent time.';
 if(status===504||error.code==='ECONNABORTED')return 'FleetX is taking too long, please try again.';
 return 'FleetX could not complete this request. Please try again.';
}

function VideoSource({url,mediaType}){
 const videoRef=useRef(null);
 const [playerError,setPlayerError]=useState('');
 const isHls=mediaType==='hls'||/\.m3u8(?:[?#]|$)/i.test(url);
 const isFlv=mediaType==='flv'||/\.flv(?:[?#]|$)/i.test(url);
 const isDirectVideo=mediaType==='mp4'||/\.(?:mp4|m4v|webm|mov)(?:[?#]|$)/i.test(url);
 const useEmbed=mediaType==='embed'||(!isHls&&!isFlv&&!isDirectVideo);

 useEffect(()=>{
  const video=videoRef.current;
  if(!video||!url)return undefined;
  let hls;
  let flvPlayer;
  if(isHls){
   if(Hls.isSupported()){
    hls=new Hls();
    hls.loadSource(url);
    hls.attachMedia(video);
    hls.on(Hls.Events.ERROR,(_event,data)=>{
     if(data.fatal)setPlayerError('This video could not be played here.');
    });
   }else{
    video.src=url;
   }
  }else if(isFlv){
   if(flvjs.isSupported()){
    flvPlayer=flvjs.createPlayer({type:'flv',url});
    flvPlayer.attachMediaElement(video);
    flvPlayer.load();
    flvPlayer.on(flvjs.Events.ERROR,()=>setPlayerError('This video could not be played here.'));
   }
   else{
    video.src=url;
   }
  }else if(isDirectVideo){
   video.src=url;
  }
  return ()=>{
   hls?.destroy();
   flvPlayer?.destroy();
   video.pause();
   video.removeAttribute('src');
   video.load();
  };
 },[url,isHls,isFlv,isDirectVideo]);

 return  <div className="cctv-player-frame">
  {useEmbed
   ?<iframe title="FleetX recorded video" src={url} referrerPolicy="no-referrer" allow="autoplay; fullscreen" allowFullScreen/>
   :<video ref={videoRef} controls playsInline preload="metadata" onError={()=>setPlayerError('This video could not be played here.')} />}
  {playerError&&<div className="cctv-player-error" role="status">{playerError}</div>}
  <a className="cctv-open-video" href={url} target="_blank" rel="noopener noreferrer">
   <ExternalLink size={16}/> Open video in new tab
  </a>
 </div>;
}

export default function CctvPage(){
 const [date,setDate]=useState(()=>istDate());
 const [startTime,setStartTime]=useState(()=>istTime(new Date(Date.now()-15*60*1000)));
 const [duration,setDuration]=useState(15);
 const [search,setSearch]=useState('');
 const [cameras,setCameras]=useState([]);
 const [selected,setSelected]=useState(null);
 const [camerasLoading,setCamerasLoading]=useState(true);
 const [cameraError,setCameraError]=useState('');
 const [playback,setPlayback]=useState(null);
 const [playbackError,setPlaybackError]=useState('');
 const [playing,setPlaying]=useState(false);
 const pollStartedAt=useRef(0);
 const pollRequest=useRef(null);

 useEffect(()=>{
  let active=true;
  axios.get('/cctv/cameras',{params:{date}})
   .then(response=>{
    if(!active)return;
    setCameras(Array.isArray(response.data?.cameras)?response.data.cameras:[]);
   })
   .catch(error=>{
    if(active)setCameraError(friendlyError(error));
   })
   .finally(()=>{if(active)setCamerasLoading(false)});
  return ()=>{active=false};
 },[date]);

 const visibleCameras=useMemo(()=>{
  const query=search.trim().toLowerCase();
  if(!query)return cameras;
  return cameras.filter(camera=>
   [camera.vehicleNumber,camera.name,camera.deviceId].some(value=>
    String(value||'').toLowerCase().includes(query)
   )
  );
 },[cameras,search]);

 const loadPlayback=useCallback(async(camera,from,to)=>{
  try{
   const response=await axios.get('/cctv/playback',{params:{
    deviceId:camera.deviceId,from,to
   }});
   const result=response.data||{};
   setPlayback(result);
   if(result.status==='notFound'){
    setPlaybackError('No recording found for this time. Old footage is overwritten by the camera, try a recent time.');
   }else{
    setPlaybackError('');
   }
   return result;
  }catch(error){
   setPlaybackError(friendlyError(error));
   setPlayback(null);
   return null;
  }
 },[]);

 useEffect(()=>{
  if(playback?.status!=='preparing')return undefined;
  const request=pollRequest.current;
  if(!request)return undefined;
  let active=true;
  let timer;
  const poll=async()=>{
   if(Date.now()-pollStartedAt.current>=60_000){
    if(active)setPlayback({status:'notReady'});
    return;
   }
   const result=await loadPlayback(request.camera,request.from,request.to);
   if(!active)return;
   if(result?.status==='preparing'){
    if(Date.now()-pollStartedAt.current>=60_000)setPlayback({status:'notReady'});
    else timer=setTimeout(poll,3000);
   }
  };
  timer=setTimeout(poll,3000);
  return ()=>{active=false;clearTimeout(timer)};
 },[playback?.status,loadPlayback]);

 const play=async()=>{
  if(!selected)return;
  const from=epochFromIst(date,startTime);
  if(from===null){
   setPlaybackError('Choose a valid date and start time.');
   return;
  }
  const to=from+Number(duration)*60*1000;
  if(from>=Date.now()){
   setPlaybackError('Choose a recent start time to play recorded video.');
   return;
  }
  setPlaying(true);
  setPlayback(null);
  setPlaybackError('');
  pollStartedAt.current=Date.now();
  pollRequest.current={camera:selected,from,to};
  const result=await loadPlayback(selected,from,to);
  if(result?.status==='preparing'){
   setPlayback({...result,camera:selected,from,to});
  }
  setPlaying(false);
 };

 const chooseCamera=camera=>{
  setSelected(camera);
  setPlayback(null);
  setPlaybackError('');
 };

 return <section className="cctv-page">
  <div className="page-head">
   <div><p className="eyebrow">FleetX video telematics</p><h1>CCTV</h1></div>
   <div className="cctv-date-filter">
    <label htmlFor="cctv-date">Camera date (IST)</label>
    <input id="cctv-date" type="date" value={date} onChange={event=>{
     setSelected(null);
     setPlayback(null);
     setCamerasLoading(true);
     setCameraError('');
     setPlaybackError('');
     setDate(event.target.value);
    }}/>
   </div>
  </div>
  <div className="cctv-layout">
   <aside className="cctv-camera-panel">
    <div className="cctv-panel-heading"><h2><Camera size={19}/> Cameras</h2><span>{cameras.length}</span></div>
    <label className="search-box cctv-search">
     <Search size={17}/><input aria-label="Search cameras" placeholder="Search vehicle or camera" value={search} onChange={event=>setSearch(event.target.value)}/>
    </label>
    {camerasLoading
     ?<div className="cctv-message" role="status"><span className="loading-spinner"/> Loading cameras…</div>
     :cameraError
      ?<div className="cctv-message error" role="alert">{cameraError}</div>
      :visibleCameras.length===0
       ?<div className="cctv-message">{cameras.length?'No cameras match your search.':'No camera found for this date.'}</div>
       :<div className="cctv-camera-list">{visibleCameras.map(camera=>
        <button type="button" className={`cctv-camera-card ${selected?.deviceId===camera.deviceId?'selected':''}`} key={camera.deviceId} onClick={()=>chooseCamera(camera)}>
         <div className="cctv-camera-icon"><Video size={20}/></div>
         <div className="cctv-camera-info">
          <strong>{camera.vehicleNumber||camera.name}</strong>
          <span>{camera.name}</span>
          {camera.vehicleNumber&&camera.name!==camera.vehicleNumber&&<small>{camera.deviceId}</small>}
         </div>
         {camera.status&&<span className={`cctv-status ${camera.status==='online'?'online':camera.status==='offline'?'offline':''}`}>{camera.status}</span>}
        </button>
       )}</div>}
   </aside>
   <section className="cctv-playback-panel">
    {!selected
     ?<div className="cctv-empty-player"><Video size={46}/><h2>Select a camera</h2><p>Choose a FleetX camera to search for recorded video.</p></div>
     :<>
      <div className="cctv-selected-camera"><div><p className="eyebrow">Selected camera</p><h2>{selected.vehicleNumber||selected.name}</h2><span>{selected.name}</span></div></div>
      <div className="cctv-controls">
       <label>Start time (IST)<input type="time" value={startTime} onChange={event=>setStartTime(event.target.value)}/></label>
       <label>Duration<select value={duration} onChange={event=>setDuration(Number(event.target.value))}>{DURATIONS.map(value=><option key={value} value={value}>{value} minutes</option>)}</select></label>
       <button type="button" className="animated-btn green" disabled={playing} onClick={play}>
        {playing?<RefreshCw size={17} className="cctv-spin"/>:<Play size={17}/>} Play
       </button>
      </div>
      {playbackError&&<div className="cctv-playback-error" role="alert">{playbackError}</div>}
      {playback?.status==='preparing'&&<div className="cctv-preparing" role="status"><span className="loading-spinner"/>Preparing video, please wait...</div>}
      {playback?.status==='notReady'&&<div className="cctv-playback-error" role="status">Video is not ready. Please try again.</div>}
      {playback?.status==='ready'&&playback.url&&<VideoSource key={playback.url} url={playback.url} mediaType={playback.mediaType}/>}
     </>}
   </section>
  </div>
 </section>;
}
