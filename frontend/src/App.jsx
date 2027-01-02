import React,{createContext,useCallback,useContext,useEffect,useMemo,useRef,useState,Suspense} from 'react';
import {BrowserRouter,Routes,Route,Navigate,useNavigate,useLocation,useParams} from 'react-router-dom';
import {motion,AnimatePresence,useReducedMotion} from 'framer-motion';
import {createPortal} from 'react-dom';
import {LayoutDashboard,Truck,Factory,MapPin,Users,Video,LogOut,Menu,X,Bot,RefreshCw,Moon,Sun,Plus,Edit3,Trash2,Search,Eye,EyeOff,Share2,MapPinned,ChevronRight,ChevronDown,AlertTriangle,Copy,LocateFixed,Maximize2,Minimize2,Download,BarChart3} from 'lucide-react';
import axios from 'axios';
import * as XLSX from 'xlsx';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './index.css';
import './login.css';
import './dashboard.css';
import {getIgnitionCounts,getIgnitionStatus} from './dashboardMetrics.js';
import './permissions.css';
import './chat.css';
import './gps.css';
import './error.css';
import CctvPage from './CctvPage.jsx';
import FleetOperationsPage,{DataPage} from './FleetOperationsPage.jsx';
import {VehicleDocTab,DriverRegisterTab,NotificationBell} from './vehicleRegistryExtensions.jsx';
import NotificationSettingsPage from './NotificationSettingsPage.jsx';
import {normalizeVehicleRegistrationInput,validateVehicleRegistration,VEHICLE_REGISTRATION_ERROR} from './vehicleRegistration.js';
import {getErrorMessage,isGpsSyncSuccessful,isRecordResponse,normalizeDashboardData} from './errorHandling.js';

const configuredApiBase=String(import.meta.env.VITE_API_BASE_URL||'').trim().replace(/\/+$/,'');
const API_BASE_URL=configuredApiBase
 ?(/\/api$/i.test(configuredApiBase)?configuredApiBase:`${configuredApiBase}/api`)
 :'/api';
axios.defaults.baseURL=API_BASE_URL;axios.defaults.withCredentials=true;
let refreshPromise=null;
function requestUrl(config){
 const base=String(config?.baseURL||'').replace(/\/+$/,'');
 const path=String(config?.url||'').replace(/^\/+/,'');
 return `${base}/${path}`;
}
function invalidUserResponse(response,endpoint){
 const error=new Error(`Invalid ${endpoint} response (HTTP ${response.status}) from ${requestUrl(response.config)}`);
 error.config=response.config;
 error.response=response;
 error.isApiResponseError=true;
 error.requestContextAdded=true;
 return error;
}
function addRequestContext(error){
 const response=error?.response;
 if(response){
  const contentType=String(response.headers?.['content-type']||'').toLowerCase();
  const data=response.data;
  const structuredBody=data!==null&&(Array.isArray(data)||typeof data==='object');
  const htmlResponse=contentType.includes('text/html')||
   (typeof data==='string'&&/^\s*<(?:!doctype|html|head|body)\b/i.test(data));
  if(htmlResponse||!structuredBody)error.isApiResponseError=true;
 }
 if(error?.config&&!error.requestContextAdded){
  error.message=`${error.message} (HTTP ${error.response?.status??'network'} ${requestUrl(error.config)})`;
  error.requestContextAdded=true;
 }
 return error;
}
axios.interceptors.response.use(
 response=>{
  const contentType=String(response.headers?.['content-type']||'').toLowerCase();
  const data=response.data;
  const structuredBody=data!==null&&(Array.isArray(data)||typeof data==='object');
  const htmlResponse=contentType.includes('text/html')||
   (typeof data==='string'&&/^\s*<(?:!doctype|html|head|body)\b/i.test(data));
  if(structuredBody&&!htmlResponse)return response;
  const url=requestUrl(response.config);
  const error=new Error(`Expected a JSON API response, received ${contentType||'an invalid body'} (HTTP ${response.status}) from ${url}`);
  error.name='ApiResponseError';
  error.config=response.config;
  error.response=response;
  error.isApiResponseError=true;
  error.requestContextAdded=true;
  return Promise.reject(error);
 },
 async error=>{
  const request=error.config;
  if(error.response?.status===401&&request&&!request._authRetried&&!request.url?.startsWith('/auth/')){
   request._authRetried=true;
   try{
    refreshPromise=refreshPromise||axios.post('/auth/refresh');
    await refreshPromise;
    refreshPromise=null;
    return axios(request);
   }catch(refreshError){
    refreshPromise=null;
    if(refreshError.response?.status===401)window.dispatchEvent(new CustomEvent('auth-session-expired'));
   }
  }
  return Promise.reject(addRequestContext(error));
 }
);
const Auth=createContext(null);
const useAuth=()=>useContext(Auth);
const fmt=(d,withTime=true)=>d?new Date(d).toLocaleString('en-IN',{day:'2-digit',month:'2-digit',year:'numeric',...(withTime?{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:true}:{})}):'N/A';
const fmt24=(d)=>{
 if(!d)return 'N/A';
 const date=new Date(d);
 if(!Number.isFinite(date.getTime()))return 'N/A';
 const parts=new Intl.DateTimeFormat('en-GB',{
  timeZone:'Asia/Kolkata',day:'2-digit',month:'2-digit',year:'numeric',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23'
 }).formatToParts(date);
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${values.day}-${values.month}-${values.year} ${values.hour}:${values.minute}`;
};
function downloadExcel(headers,rows,fileName,sheetName='Report',sheetOptions={}){
 const wb=XLSX.utils.book_new();
 const ws=XLSX.utils.aoa_to_sheet([headers,...rows.map(row=>row.map(value=>typeof value==='object'&&value!==null?'':String(value??'')))]);
 if(Array.isArray(sheetOptions.columnWidths)){
  ws['!cols']=sheetOptions.columnWidths.map(width=>({wch:width}));
 }
 if(Array.isArray(sheetOptions.wrapColumns)){
  for(const columnIndex of sheetOptions.wrapColumns){
   for(let rowIndex=1;rowIndex<=rows.length;rowIndex++){
    const address=XLSX.utils.encode_cell({r:rowIndex,c:columnIndex});
    if(!ws[address])continue;
    ws[address].s={alignment:{wrapText:true,vertical:'top'}};
   }
  }
 }
 XLSX.utils.book_append_sheet(wb,ws,sheetName);
 XLSX.writeFile(wb,fileName,{bookType:'biff8'});
}
const formatUserActivity=d=>{
 if(!d)return '-';
 const parts=new Intl.DateTimeFormat('en-GB',{
  timeZone:'Asia/Kolkata',day:'2-digit',month:'2-digit',year:'numeric',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:true
 }).formatToParts(new Date(d));
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${values.day}/${values.month}/${values.year}, ${values.hour}:${values.minute}:${values.second} ${String(values.dayPeriod||'').toLowerCase()}`;
};
const fmtIst=d=>{
 if(!d)return 'N/A';
 const parts=new Intl.DateTimeFormat('en-IN',{
  timeZone:'Asia/Kolkata',day:'2-digit',month:'2-digit',year:'numeric',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:true
 }).formatToParts(new Date(d));
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${values.day}-${values.month}-${values.year} ${values.hour}:${values.minute}:${values.second} ${String(values.dayPeriod||'').toUpperCase()}`;
};
const getServerClockOffset=(serverTime,clientReceivedAt=Date.now())=>{
 const serverAt=Date.parse(serverTime);
 return Number.isFinite(serverAt)?serverAt-clientReceivedAt:0;
};
const formatCountdown=(target,clockOffset=0)=>{
 if(!target)return '--:--:--';
 const targetAt=new Date(target).getTime();
 if(!Number.isFinite(targetAt))return '--:--:--';
 const offset=Number.isFinite(clockOffset)?clockOffset:0;
 const seconds=Math.max(0,Math.floor((targetAt-Date.now()-offset)/1000));
 const hours=Math.floor(seconds/3600);
 const minutes=Math.floor((seconds%3600)/60);
 const remainingSeconds=seconds%60;
 return `${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(remainingSeconds).padStart(2,'0')}`;
};
const indiaDateTimeLocal=value=>{
 const date=new Date(value);
 if(!Number.isFinite(date.getTime()))return '';
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23'
 }).formatToParts(date);
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
};
const indiaDateTimeIso=value=>{
 if(!value)return undefined;
 const normalized=value.length===16?`${value}:00`:value;
 const date=new Date(`${normalized}+05:30`);
 return Number.isFinite(date.getTime())?date.toISOString():undefined;
};
const formatPlanDeparture=value=>{
 if(!value)return 'Not set';
 const date=new Date(value);
 if(!Number.isFinite(date.getTime()))return 'Not set';
 const parts=new Intl.DateTimeFormat('en-GB',{
  timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',
  hour:'2-digit',minute:'2-digit',hour12:true
 }).formatToParts(date);
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${values.day}-${values.month}-${values.year} ${values.hour}:${values.minute} ${String(values.dayPeriod||'').toUpperCase()}`;
};
const formatPlanDepartureExcel=value=>{
 if(!value)return '-';
 const date=new Date(value);
 if(!Number.isFinite(date.getTime()))return '-';
 const parts=new Intl.DateTimeFormat('en-GB',{
  timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',
  hour:'2-digit',minute:'2-digit',hour12:true
 }).formatToParts(date);
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${values.day}-${values.month}-${values.year} ${values.hour}:${values.minute} ${String(values.dayPeriod||'').toUpperCase()}`;
};
const speedText=vehicle=>vehicle?.provider==='FleetX'
 ?vehicle?.speed==null?'N/A':vehicle.speed
 :getIgnitionStatus(vehicle?.ignitionStatus??vehicle?.ignition)==='OFF'
 ?0:vehicle?.speed==null?'N/A':vehicle.speed;
const ignitionText=value=>{
 const status=getIgnitionStatus(value);
 return status==='UNKNOWN'?'N/A':status;
};
const showToast=(text,type='success')=>window.dispatchEvent(new CustomEvent('toast',{detail:{text,type}}));
const isAdminUser=user=>Boolean(user?.isAdmin||String(user?.role||'').toLowerCase()==='admin');
const PERMISSION_PAGES=[
 {key:'dashboard',label:'Dashboard'},
 {key:'vehicleRegistry',label:'Vehicle Registry'},
 {key:'registryHub',label:'Registry Hub'},
 {key:'tripBoard',label:'Trip Board'},
 {key:'report',label:'Report'},
 {key:'gpsTrack',label:'GPS Track'},
 {key:'users',label:'Users'},
 {key:'cctv',label:'CCTV'},
 {key:'sikkaAi',label:'Sikka AI'}
];
const PAGE_TABS={
 vehicleRegistry:['Vehicle Registry','Driver Registry','Vehicle Doc'],
 registryHub:['Plant','Customers'],
 tripBoard:['Trip Board'],
 report:['Live History','Trip Report'],
 users:['Users','Notification Settings']
};
const createDefaultPermissions=()=>({
 dashboard:{view:true,edit:false},
 vehicleRegistry:{view:false,edit:false,tabs:Object.fromEntries(PAGE_TABS.vehicleRegistry.map(tab=>[tab,{view:false,edit:false}]))},
 plant:{view:false,edit:false},
 registryHub:{view:false,edit:false,tabs:Object.fromEntries(PAGE_TABS.registryHub.map(tab=>[tab,{view:false,edit:false}]))},
 tripBoard:{view:false,edit:false,tabs:Object.fromEntries(PAGE_TABS.tripBoard.map(tab=>[tab,{view:false,edit:false}]))},
 report:{view:false,edit:false,tabs:Object.fromEntries(PAGE_TABS.report.map(tab=>[tab,{view:false,edit:false}]))},
 gpsTrack:{view:false,edit:false},
 users:{view:false,edit:false},
 cctv:{view:false,edit:false},
 sikkaAi:{view:false,edit:false}
});
const canView=(user,key)=>Boolean(isAdminUser(user)||key==='dashboard'||user?.permissions?.[key]?.view===true||
 (key==='vehicleRegistry'&&Object.values(user?.permissions?.vehicleRegistry?.tabs||{}).some(access=>access?.view))||
 (key==='registryHub'&&canView(user,'plant'))||
 (key==='tripBoard'&&Boolean(user?.permissions?.tripBoard?.tabs?.['Trip Board']?.view))||
 (key==='report'&&Object.values(user?.permissions?.report?.tabs||{}).some(access=>access?.view)));
const canEdit=(user,key)=>key!=='sikkaAi'&&Boolean(isAdminUser(user)||user?.permissions?.[key]?.edit===true);
const canTabView=(user,key,tab)=>{
 if(isAdminUser(user))return true;
 if(user?.permissions?.[key]?.tabs?.[tab]?.view===true)return true;
 if(key==='vehicleRegistry')return false;
 return false;
};
const canTabEdit=(user,key,tab)=>{
 if(isAdminUser(user))return true;
 return user?.permissions?.[key]?.tabs?.[tab]?.edit===true;
};
const summarizePermissions=permissions=>PERMISSION_PAGES.map(({key,label})=>{
 const access=permissions?.[key]||{};
 const level=key==='sikkaAi'?(access.view?'View':'None'):access.edit?'Edit':access.view?'View':'None';
 return level==='None'?null:`${label}:${level}`;
}).filter(Boolean).join(', ')||'No access';
const modalStack=[];
let savedBodyOverflow='';
let savedRootOverflow='';

function ErrorPage({title,details,onRetry}){
 const readableDetails=typeof details==='string'?details:details==null?'':getErrorMessage(details);
 return <main className="app-error-page" role="alert">
  <section className="app-error-card">
   <h1>{title}</h1>
   {readableDetails&&<pre>{readableDetails}</pre>}
   <div className="app-error-actions">
    {onRetry&&<button type="button" className="animated-btn blue" onClick={onRetry}>Retry</button>}
    <button type="button" className="animated-btn red" onClick={()=>window.location.reload()}>Reload</button>
   </div>
  </section>
 </main>
}

class ErrorBoundary extends React.Component{
 constructor(props){super(props);this.state={error:null}}
 static getDerivedStateFromError(error){return {error}}
 componentDidCatch(error,errorInfo){console.error('Application render error',error,errorInfo)}
 render(){
  if(this.state.error)return <ErrorPage title="Something went wrong" details={this.state.error.message||String(this.state.error)}/>;
  return this.props.children;
 }
}

function RouteLoading({fullScreen=false}){
 return <div className={`route-loading ${fullScreen?'full-screen':''}`} role="status" aria-live="polite">
  <span className="loading-spinner"/><span>Loading…</span>
 </div>
}

function RoutedPage({children}){
 const location=useLocation();
 return <ErrorBoundary key={location.pathname}><Suspense fallback={<RouteLoading/>}>{children}</Suspense></ErrorBoundary>
}

function AnimatedButton({children,variant='blue',loading=false,disabled=false,className='',onClick,type='button',...props}){
 return <motion.button whileHover={!disabled&&!loading?{y:-2}:{}} whileTap={!disabled&&!loading?{scale:.97}:{}} type={type} disabled={disabled||loading}
 onClick={onClick} className={`animated-btn ${variant} ${loading?'is-loading':''} ${className}`} {...props}>
 {loading&&<motion.span className="spinner" animate={{rotate:360}} transition={{repeat:Infinity,duration:.8,ease:'linear'}}/>}
 {children}</motion.button>
}

function Modal({open,onClose,title,children,size='md',disableClose=false,placement='center',closeOnBackdropClick=false}){
 const close=()=>{if(!disableClose)onClose()};
 const closeRef=useRef(()=>{if(!disableClose)onClose()});
 useEffect(()=>{closeRef.current=()=>{if(!disableClose)onClose()}},[onClose,disableClose]);
 useEffect(()=>{
  if(!open)return;
  const entry={close:()=>closeRef.current(),disableClose};
  if(!modalStack.length){
   savedBodyOverflow=document.body.style.overflow;
   savedRootOverflow=document.documentElement.style.overflow;
   document.body.style.overflow='hidden';
   document.documentElement.style.overflow='hidden';
  }
  modalStack.push(entry);
  const onKeyDown=event=>{
   if(event.key==='Escape'&&modalStack[modalStack.length-1]===entry&&!entry.disableClose){
    event.preventDefault();
    event.stopPropagation();
    entry.close();
   }
  };
  document.addEventListener('keydown',onKeyDown);
  return ()=>{
   document.removeEventListener('keydown',onKeyDown);
   const index=modalStack.indexOf(entry);
   if(index>=0)modalStack.splice(index,1);
   if(!modalStack.length){
    document.body.style.overflow=savedBodyOverflow;
    document.documentElement.style.overflow=savedRootOverflow;
   }
  };
 },[open,disableClose]);
 const right=placement==='right';
 const bottom=placement==='bottom';
 return createPortal(<AnimatePresence>{open&&
  <motion.div className={`modal-overlay ${right?'modal-overlay-right':''} ${bottom?'modal-overlay-bottom':''}`} initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}} onClick={event=>{if(closeOnBackdropClick&&event.target===event.currentTarget)close()}}>
  <motion.section role="dialog" aria-modal="true" aria-label={title} className={`app-modal modal-${size} ${right?'app-modal-right':''} ${bottom?'app-modal-bottom':''}`} initial={right?{opacity:0,x:24}:bottom?{opacity:0,y:24,scale:.98}:{opacity:0,y:18,scale:.98}} animate={{opacity:1,x:0,y:0,scale:1}} exit={right?{opacity:0,x:24}:bottom?{opacity:0,y:24,scale:.98}:{opacity:0,y:18,scale:.98}} onClick={event=>event.stopPropagation()}>
   <div className="modal-head"><h2>{title}</h2><AnimatedButton variant="ghost" onClick={close} disabled={disableClose} aria-label="Close"><X size={20}/></AnimatedButton></div>
   <div className="modal-body" tabIndex={size==='vehicle-document'?0:undefined}>{children}</div>
  </motion.section>
  </motion.div>
 }</AnimatePresence>,document.body)
}

function Toasts(){
 const [items,setItems]=useState([]);
 useEffect(()=>{const h=e=>{const id=Date.now();const text=typeof e.detail?.text==='string'?e.detail.text:getErrorMessage(e.detail?.text);setItems(x=>[...x,{...e.detail,id,text}]);setTimeout(()=>setItems(x=>x.filter(i=>i.id!==id)),3500)};window.addEventListener('toast',h);return()=>window.removeEventListener('toast',h)},[]);
 return <div className="toast-stack">{items.map(t=><motion.div key={t.id} className={`toast ${t.type}`} initial={{x:80,opacity:0}} animate={{x:0,opacity:1}}>{t.text}</motion.div>)}</div>
}

function Login(){
 const {login}=useAuth();
 const [username,setUsername]=useState('');
 const [password,setPassword]=useState('');
 const [show,setShow]=useState(false);
 const [loading,setLoading]=useState(false);
 const [shake,setShake]=useState(false);
 const [lampOn,setLampOn]=useState(false);
 const [lightIndex,setLightIndex]=useState(-1);
 const [hue,setHue]=useState(45);
 const [pulling,setPulling]=useState(false);
 const [fieldErrors,setFieldErrors]=useState({});
 const [loginError,setLoginError]=useState('');
 const pullTimer=useRef(null);
 const reducedMotion=useReducedMotion();
 const hues=[45,182,345,150,220];
 useEffect(()=>()=>{if(pullTimer.current)clearTimeout(pullTimer.current)},[]);
 const pullCord=()=>{
  if(pullTimer.current)clearTimeout(pullTimer.current);
  setPulling(true);
  pullTimer.current=setTimeout(()=>{setPulling(false);pullTimer.current=null},170);
  if(lampOn&&lightIndex===hues.length-1){
   setLampOn(false);
   setLightIndex(-1);
   setHue(hues[0]);
   return;
  }
  const nextIndex=lampOn?lightIndex+1:0;
  setLightIndex(nextIndex);
  setHue(hues[nextIndex]);
  setLampOn(true);
 };
 const submit=async event=>{
  event.preventDefault();
  if(loading)return;
  const nextErrors={};
  if(!username.trim())nextErrors.username='Enter your email address or username.';
  if(!password)nextErrors.password='Enter your password.';
  setFieldErrors(nextErrors);
  setLoginError('');
  if(Object.keys(nextErrors).length)return;
  setLoading(true);
  try{await login(username,password)}
  catch(e){
   setShake(true);
   setTimeout(()=>setShake(false),500);
   const message=getErrorMessage(e,e.response?.status===429?'Too many login attempts. Please wait 15 minutes before trying again.':e.isApiResponseError||!e.response||e.response.status>=500?'Cannot reach server':'Login failed');
   setLoginError(message);
   showToast(message,'error');
  }finally{setLoading(false)}
 };
 const clearFieldError=field=>{
  setFieldErrors(errors=>({...errors,[field]:''}));
  setLoginError('');
 };
 return <main className="login-page lamp-login" style={{'--h':hue}}>
  <header className="login-brand">
   <img src="/logo.png" alt="Sikka Fleet logo"/>
   <div className="login-brand-copy"><h1>Sikka Fleet</h1><p>Fleet monitoring</p></div>
  </header>
  <section className={`login-stage ${lampOn?'is-lit':''}`} aria-label="Sikka Fleet sign in">
   <div className={`light-beam ${lampOn?'is-visible':''}`} aria-hidden="true"/>
   <div className={`lamp-scene ${pulling?'is-pulling':''}`}>
    <div className={`lamp-glow ${lampOn?'is-visible':''}`} aria-hidden="true"/>
    <svg className="desk-lamp" viewBox="0 0 320 360" role="img" aria-label="Desk lamp">
     <defs>
      <linearGradient id="lampMetal" x1="0" x2="1" y1="0" y2="1">
       <stop offset="0" stopColor="#747985"/><stop offset=".48" stopColor="#343842"/><stop offset="1" stopColor="#1f2229"/>
      </linearGradient>
      <linearGradient id="lampShade" x1="0" x2="0" y1="0" y2="1">
       <stop offset="0" stopColor="#424650"/><stop offset="1" stopColor="#252831"/>
      </linearGradient>
     </defs>
     <ellipse cx="160" cy="320" rx="77" ry="19" fill="#14161c" stroke="#525762" strokeWidth="2"/>
     <ellipse cx="160" cy="315" rx="56" ry="10" fill="url(#lampMetal)"/>
     <path d="M157 306 194 228" fill="none" stroke="#17191f" strokeWidth="19" strokeLinecap="round"/>
     <path d="M157 306 194 228" fill="none" stroke="url(#lampMetal)" strokeWidth="13" strokeLinecap="round"/>
     <path d="m194 228-43-91" fill="none" stroke="#17191f" strokeWidth="18" strokeLinecap="round"/>
     <path d="m194 228-43-91" fill="none" stroke="url(#lampMetal)" strokeWidth="12" strokeLinecap="round"/>
     <circle cx="194" cy="228" r="13" fill="#323640" stroke="#777d89" strokeWidth="3"/>
     <circle cx="194" cy="228" r="4" fill="#17191f"/>
     <path d="M96 115c7-32 31-50 67-50s60 18 67 50l13 22c-48 18-112 18-160 0z" fill="url(#lampShade)" stroke="#858a95" strokeWidth="2"/>
     <path d="M96 115c45 13 89 13 134 0" fill="none" stroke="#a1a5ad" strokeWidth="3"/>
     <path className="lamp-rim" d="M83 138c49 17 111 17 160 0" fill="none" stroke="#777d89" strokeWidth="7" strokeLinecap="round"/>
     <path d="M99 134c40 11 81 11 120 0" fill="none" stroke="#191b21" strokeWidth="4"/>
     <g className="lamp-cord-control" role="button" tabIndex={0} aria-pressed={lampOn} aria-label={lampOn?'Pull the cord to change the light colour or turn it off':'Pull the cord to turn on the lamp'} onClick={pullCord} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();pullCord()}}}>
      <path className="lamp-cord-line" d="m233 127 8 34" fill="none" stroke="#c4c7cc" strokeWidth="2"/>
      <g className="lamp-pull-knob">
       <circle className="cord-hit-target" cx="242" cy="166" r="22" fill="transparent"/>
       <circle className="cord-knob" cx="242" cy="166" r="8" fill="#d7d9de" stroke="#858a95" strokeWidth="2"/>
       <circle cx="239" cy="163" r="2" fill="#fff" opacity=".8"/>
      </g>
     </g>
    </svg>
    {!lampOn&&<p className="lamp-hint">Pull the cord</p>}
   </div>
   {lampOn&&<motion.form onSubmit={submit} noValidate className={`login-card ${shake?'shake':''}`} initial={reducedMotion?false:{opacity:0,y:18}} animate={{opacity:1,y:0}} transition={{duration:reducedMotion?0:.35,ease:'easeOut'}}>
     <div className="login-card-accent" aria-hidden="true"/>
     <h2>Welcome</h2>
     <p className="login-intro">Log in to continue to Sikka Fleet</p>
     <label className="login-field" htmlFor="login-username">Email/Username
      <input id="login-username" type="text" value={username} onChange={event=>{setUsername(event.target.value);clearFieldError('username')}} autoComplete="username" autoCapitalize="none" spellCheck="false" aria-invalid={Boolean(fieldErrors.username)} aria-describedby={fieldErrors.username?'username-error':undefined}/>
      {fieldErrors.username&&<span className="login-field-error" id="username-error">{fieldErrors.username}</span>}
     </label>
     <label className="login-field" htmlFor="login-password">Password
      <span className="login-password-wrap">
       <input id="login-password" type={show?'text':'password'} value={password} onChange={event=>{setPassword(event.target.value);clearFieldError('password')}} autoComplete="current-password" aria-invalid={Boolean(fieldErrors.password)} aria-describedby={fieldErrors.password?'password-error':undefined}/>
       <button className="login-show-password" type="button" onClick={()=>setShow(!show)} aria-label={show?'Hide password':'Show password'}>{show?<EyeOff size={19}/>:<Eye size={19}/>}</button>
      </span>
      {fieldErrors.password&&<span className="login-field-error" id="password-error">{fieldErrors.password}</span>}
     </label>
     <label className="remember-me"><input type="checkbox"/> <span>Remember me</span></label>
     {loginError&&<p className="login-server-error" role="alert">{loginError}</p>}
     <button className="login-submit" type="submit" disabled={loading}>{loading?'Logging in…':'Log in'}</button>
     <p className="login-help">Need access? Contact your administrator.</p>
    </motion.form>}
  </section>
 </main>
}

function Guard({permission,children}){
const {user}=useAuth();if(!user)return <Navigate to="/login" replace/>;return canView(user,permission)?children:<NoAccess/>
}
function NoAccess(){return <div className="empty-state"><X size={44}/><h2>No access</h2><p>You do not have permission to view this page.</p></div>}

function RegistryHub({PlantsComponent,user}){
 const plantAllowed=canTabView(user,'registryHub','Plant');
 const customerAllowed=canTabView(user,'registryHub','Customers');
 const [tab,setTab]=useState(plantAllowed?'plant':'customers');
 if(!plantAllowed&&!customerAllowed)return <NoAccess/>;
 return <>
  <div className="fleet-tabs registry-hub-tabs">
   {plantAllowed&&<AnimatedButton variant={tab==='plant'?'blue':'ghost'} onClick={()=>setTab('plant')}>Plant</AnimatedButton>}
   {customerAllowed&&<AnimatedButton variant={tab==='customers'?'blue':'ghost'} onClick={()=>setTab('customers')}>Customers</AnimatedButton>}
  </div>
  {tab==='plant'?<PlantsComponent/>:<DataPage isAdmin={isAdminUser(user)} />}
 </>
}

function MovableSikkaAi({openAssistant,visible}){
 const [position,setPosition]=useState(null);
 const positionRef=useRef(null);
 const dragRef=useRef({dragging:false,moved:false,startX:0,startY:0,originX:0,originY:0,pointerId:null});
 const buttonRef=useRef(null);
 useEffect(()=>{positionRef.current=position},[position]);
 useEffect(()=>{
  if(!visible)return;
  const size=()=>buttonRef.current?.getBoundingClientRect();
  let stored=null;
  try{stored=JSON.parse(localStorage.getItem('sikkaAiButtonPosition')||'null')}catch{}
  const rect=size();
  const width=rect?.width||68,height=rect?.height||68;
  if(stored&&Number.isFinite(stored.x)&&Number.isFinite(stored.y)){
   const restored={x:Math.max(8,Math.min(window.innerWidth-width-8,stored.x)),y:Math.max(8,Math.min(window.innerHeight-height-8,stored.y))};
   positionRef.current=restored;setPosition(restored);
  }else{
   const restored={x:window.innerWidth-width-24,y:window.innerHeight-height-24};
   positionRef.current=restored;setPosition(restored);
  }
 },[visible]);
 useEffect(()=>{
  const clamp=()=>setPosition(current=>{
   if(!current)return current;
   const rect=buttonRef.current?.getBoundingClientRect();
   const width=rect?.width||68,height=rect?.height||68;
   const next={x:Math.max(8,Math.min(window.innerWidth-width-8,current.x)),y:Math.max(8,Math.min(window.innerHeight-height-8,current.y))};
   positionRef.current=next;
   localStorage.setItem('sikkaAiButtonPosition',JSON.stringify(next));
   return next;
  });
  window.addEventListener('resize',clamp);
  return()=>window.removeEventListener('resize',clamp);
 },[]);
 const pointerDown=e=>{
  if(e.button!==undefined&&e.button!==0)return;
  const rect=buttonRef.current.getBoundingClientRect();
  dragRef.current={dragging:true,moved:false,startX:e.clientX,startY:e.clientY,originX:rect.left,originY:rect.top,pointerId:e.pointerId};
  buttonRef.current.setPointerCapture?.(e.pointerId);
 };
 const pointerMove=e=>{
  const drag=dragRef.current;
  if(!drag.dragging||drag.pointerId!==e.pointerId)return;
  const dx=e.clientX-drag.startX,dy=e.clientY-drag.startY;
  if(Math.abs(dx)+Math.abs(dy)>4)drag.moved=true;
  if(!drag.moved)return;
  const rect=buttonRef.current.getBoundingClientRect();
  const next={x:Math.max(8,Math.min(window.innerWidth-rect.width-8,drag.originX+dx)),y:Math.max(8,Math.min(window.innerHeight-rect.height-8,drag.originY+dy))};
  positionRef.current=next;
  setPosition(next);
 };
 const pointerUp=e=>{
  const drag=dragRef.current;
  if(drag.pointerId!==e.pointerId)return;
  if(drag.moved&&positionRef.current){
   localStorage.setItem('sikkaAiButtonPosition',JSON.stringify(positionRef.current));
  }
  dragRef.current.dragging=false;
  buttonRef.current.releasePointerCapture?.(e.pointerId);
  window.setTimeout(()=>{dragRef.current.moved=false},0);
 };
 if(!visible)return null;
 return <motion.button ref={buttonRef} whileHover={{scale:1.04}} whileTap={{scale:.96}} className="ai-fab movable-ai-fab"
  style={position?{left:position.x,top:position.y,right:'auto',bottom:'auto'}:undefined}
  onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}
  onClick={()=>{if(!dragRef.current.moved)openAssistant()}}><Bot/> Sikka AI</motion.button>
}

function Layout(){
 const {user,logout}=useAuth();const [drawer,setDrawer]=useState(false);const [ai,setAi]=useState(false);const [dark,setDark]=useState(false);const nav=useNavigate();const location=useLocation();
 useEffect(()=>{document.documentElement.dataset.theme=dark?'dark':'light'},[dark]);
 const links=[
 ['Dashboard','/dashboard',LayoutDashboard,'dashboard'],
 ['Vehicle Registry','/vehicles',Truck,'vehicleRegistry'],
 ['Registry Hub','/plants',Factory,'registryHub'],
 ['Trip Board','/trip-board',Truck,'tripBoard'],
 ['GPS Track','/gps',MapPin,'gpsTrack'],
 ['Report','/reports/live-history',BarChart3,'report'],
 ['CCTV','/cctv',Video,'cctv'],
 ['Users','/users',Users,'users']
 ];
 return <div className={`app-shell ${location.pathname==='/dashboard'?'dashboard-shell':''}`}>
  <AnimatePresence>{drawer&&<motion.div className="drawer-backdrop" onClick={()=>setDrawer(false)} initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}}/>}</AnimatePresence>
  <aside className={`sidebar ${drawer?'open':''}`}><div className="brand"><img src="/logo.png"/><strong>SIKKA FLEET</strong><AnimatedButton variant="ghost" className="drawer-close" onClick={()=>setDrawer(false)}><X/></AnimatedButton></div>
   <nav>{links.map(([name,to,Icon,key])=>(key===null||canView(user,key))&&<NavLink key={name} to={to} name={name} icon={Icon} onClick={()=>setDrawer(false)}/>)}</nav>
  </aside>
  <div className="workspace"><header className="topbar"><AnimatedButton variant="ghost" className="hamburger" onClick={()=>setDrawer(true)}><Menu/></AnimatedButton><div className="top-actions"><NotificationBell isAdmin={isAdminUser(user)} Modal={Modal} AnimatedButton={AnimatedButton} locationKey={location.pathname} hasVehicleRegistryView={canView(user,'vehicleRegistry')}/><AnimatedButton variant="ghost" onClick={()=>setDark(!dark)}>{dark?<Sun size={18}/>:<Moon size={18}/>}</AnimatedButton><span className="user-name">{user?.fullName||user?.username||'User'}</span><AnimatedButton variant="red" onClick={logout}><LogOut size={18}/> Logout</AnimatedButton></div></header>
   <main className="content"><AnimatePresence mode="wait"><motion.div key={location.pathname} initial={{opacity:0,x:18}} animate={{opacity:1,x:0}} exit={{opacity:0,x:-18}} transition={{duration:.22}}><Routes>
    <Route path="/dashboard" element={<RoutedPage><Guard permission="dashboard"><Dashboard/></Guard></RoutedPage>}/>
    <Route path="/vehicles" element={<RoutedPage><Guard permission="vehicleRegistry"><Vehicles/></Guard></RoutedPage>}/>
    <Route path="/plants" element={<RoutedPage><RegistryHub PlantsComponent={Plants} user={user}/></RoutedPage>}/>
    <Route path="/trip-board" element={<RoutedPage>{canView(user,'tripBoard')||isAdminUser(user)?<FleetOperationsPage initialPage="trip-board" isAdmin={isAdminUser(user)} user={user}/>:<NoAccess/>}</RoutedPage>}/>
    <Route path="/gps" element={<RoutedPage><Guard permission="gpsTrack"><Gps/></Guard></RoutedPage>}/>
    <Route path="/reports/live-history" element={<RoutedPage>{canTabView(user,'report','Live History')?<LiveHistory/>:<NoAccess/>}</RoutedPage>}/>
    <Route path="/reports/trip-report" element={<RoutedPage>{canTabView(user,'report','Trip Report')?<TripReport/>:<NoAccess/>}</RoutedPage>}/>
    <Route path="/cctv" element={<RoutedPage><Guard permission="cctv"><CctvPage/></Guard></RoutedPage>}/>
    <Route path="/users" element={<RoutedPage>{isAdminUser(user)||canView(user,'users')||Boolean(user?.notificationSettingsAccess)?<UsersPage/>:<NoAccess/>}</RoutedPage>}/>
    <Route path="*" element={<Navigate to="/dashboard" replace/>}/>
   </Routes></motion.div></AnimatePresence></main>
   <footer className="app-attribution">Postal-code data from <a href="https://www.geonames.org/" target="_blank" rel="noreferrer">GeoNames</a>, licensed under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>.</footer>
  </div>
  <MovableSikkaAi visible={canView(user,'sikkaAi')} openAssistant={()=>setAi(true)}/>
  <AIChat open={ai} onClose={()=>setAi(false)}/>
 </div>
}
function NavLink({to,name,icon:Icon,onClick}){const loc=useLocation();const navigate=useNavigate();const active=loc.pathname===to||loc.pathname.startsWith(to+'/');return <button className={`nav-link ${active?'active':''}`} onClick={()=>{navigate(to);onClick?.()}}><Icon size={19}/><span>{name}</span></button>}

function objectRows(value){return Array.isArray(value)?value.filter(item=>item&&typeof item==='object'&&!Array.isArray(item)):[]}
const GPS_SYNC_SUMMARY_FIELDS=[
 ['Active Registered Vehicles','activeRegisteredVehicles'],
 ['Successfully Synced','successfullySyncedVehicles'],
 ['GPS Not Available','activeVehiclesWithoutGpsData'],
 ['Inactive Vehicles Skipped','inactiveVehiclesSkipped'],
 ['Unregistered Records Ignored','unregisteredGpsRecordsIgnored'],
 ['Actual Errors','actualErrors']
];
function gpsSyncSummaryFields(summary){
 if(!isRecordResponse(summary))return [];
 return GPS_SYNC_SUMMARY_FIELDS
  .filter(([,key])=>Number.isFinite(summary[key]))
  .map(([label,key])=>[label,summary[key]]);
}
function gpsSyncSummaryText(summary){
 const fields=gpsSyncSummaryFields(summary);
 return fields.length?fields.map(([label,value])=>`${label}: ${value}`).join('; '):'';
}
function gpsSyncStatusLabel(status){
 if(status?.lastSyncStatus==='Token error')return 'Failed';
 return status?.lastSyncStatus||'No sync recorded';
}
function Dashboard(){
 const {user}=useAuth();
 const canManage=canEdit(user,'dashboard');
 const canSync=canManage||canEdit(user,'gpsTrack');
 const canTrack=canView(user,'gpsTrack');
 const [data,setData]=useState(null);const [syncStatus,setSyncStatus]=useState(null);const [plantModal,setPlantModal]=useState(null);const [transitModal,setTransitModal]=useState(false);const [planModal,setPlanModal]=useState(null);const [planDetails,setPlanDetails]=useState(null);const [plan,setPlan]=useState({planType:'Loading',remarks:'',expectedDeparture:''});const [planSaving,setPlanSaving]=useState(false);const [plansVersion,setPlansVersion]=useState(0);
 const loadInFlight=useRef(false);const refreshQueued=useRef(false);const syncInFlight=useRef(false);const previousSyncStatus=useRef(null);
 const transitLocationBatch=useLocationBatch(transitModal,data?.transit?.rows||[]);
 const loadSyncStatus=async()=>{
  try{
   const responseData=(await axios.get('/sync/status')).data;
   const nextStatus=isRecordResponse(responseData)
    ?{...responseData,serverClockOffsetMs:getServerClockOffset(responseData.serverTime)}
    :null;
   const previous=previousSyncStatus.current;
   previousSyncStatus.current=nextStatus;
   setSyncStatus(nextStatus);
   const finished=previous?.isSyncing&&!nextStatus?.isSyncing;
   const newSyncRecord=previous?.lastSyncAt&&nextStatus?.lastSyncAt&&
    new Date(nextStatus.lastSyncAt)>new Date(previous.lastSyncAt);
   if(finished||newSyncRecord)void load(true);
  }catch(error){console.error('[dashboard] GPS sync status unavailable',error)}
 };
 const load=async(silent=false)=>{
  if(loadInFlight.current){if(silent)refreshQueued.current=true;return}
  loadInFlight.current=true;
  try{
   const r=await axios.get('/dashboard');
   const responseData=normalizeDashboardData(r.data);
   setData(responseData);
  }
  catch(error){if(!silent){setData(normalizeDashboardData(null));showToast(getErrorMessage(error,'Dashboard data is temporarily unavailable'),'error')}}
  finally{
   loadInFlight.current=false;
   if(refreshQueued.current){refreshQueued.current=false;void load(true)}
  }
 };
 useEffect(()=>{load();loadSyncStatus()},[]);
 useEffect(()=>{const refresh=()=>{load();loadSyncStatus()};window.addEventListener('gps-sync-complete',refresh);return()=>window.removeEventListener('gps-sync-complete',refresh)},[]);
 useEffect(()=>{
  const refresh=()=>{if(!document.hidden)load(true)};
  const interval=window.setInterval(refresh,15000);
  document.addEventListener('visibilitychange',refresh);
  return()=>{window.clearInterval(interval);document.removeEventListener('visibilitychange',refresh)};
 },[]);
 useEffect(()=>{
  const refresh=()=>{if(!document.hidden)loadSyncStatus()};
  const interval=window.setInterval(refresh,30000);
  document.addEventListener('visibilitychange',refresh);
  return()=>{window.clearInterval(interval);document.removeEventListener('visibilitychange',refresh)};
 },[]);
 const sync=async()=>{
  if(syncInFlight.current)return;
  if(syncStatus?.isSyncing){
   showToast('A GPS synchronization is already running. Please wait for it to finish.','error');
   return;
  }
  syncInFlight.current=true;
  void loadSyncStatus();
  try{
   const response=await axios.post('/sync');
   const result=isRecordResponse(response.data)?response.data:{};
   const succeeded=isGpsSyncSuccessful(result);
   const message=succeeded
    ?`GPS sync successful: ${Number(result.totalVehiclesSynced)||0} vehicle(s) synchronized.${gpsSyncSummaryText(result.syncSummary)?` ${gpsSyncSummaryText(result.syncSummary)}.`:''}`
    :getErrorMessage(result,'GPS synchronization did not complete');
   showToast(message,succeeded?'success':'error');
  }catch(error){
   showToast(getErrorMessage(error,'GPS synchronization did not complete'),'error');
  }
  finally{
   window.dispatchEvent(new CustomEvent('gps-sync-complete'));
   await Promise.all([load(true),loadSyncStatus()]);
   syncInFlight.current=false;
  }
 };
 const isSyncing=Boolean(syncStatus?.isSyncing);
 const openPlan=(vehicle,existingPlan=null)=>{
  setPlanModal({...vehicle,planId:existingPlan?._id||null});
  setPlan({
   planType:existingPlan?.planType||'Loading',
   remarks:existingPlan?.remarks||'',
   expectedDeparture:existingPlan?.expectedDeparture
    ?indiaDateTimeLocal(existingPlan.expectedDeparture)
    :indiaDateTimeLocal(new Date())
  });
 };
 const trackNow=vehicleId=>{
  if(!vehicleId){showToast('Vehicle ID is unavailable','error');return}
  window.open(`/live-tracking/${encodeURIComponent(vehicleId)}`,'_blank','noopener,noreferrer');
 };
 const savePlan=async()=>{
  if(planSaving||!planModal)return;
  setPlanSaving(true);
  const payload={
   vehicle:planModal.vehicleNumber,
   plant:plantModal?._id,
   planType:plan.planType,
   remarks:plan.remarks,
   expectedDeparture:indiaDateTimeIso(plan.expectedDeparture)
  };
  try{
   if(planModal.planId)await axios.put('/plans/'+planModal.planId,payload);
   else await axios.post('/plans',payload);
   showToast(planModal.planId?'Plan updated':'Plan saved');
   setPlanModal(null);
   setPlan({planType:'Loading',remarks:'',expectedDeparture:''});
   setPlansVersion(version=>version+1);
   await load(true);
  }catch(e){showToast(e.response?.data?.error||'Failed to save plan','error')}
  finally{setPlanSaving(false)}
 };
 if(!data)return <Skeleton/>
 return <>
 <section className="dashboard-page">
  <div className="dashboard-overview">
   <div className="dashboard-title"><p className="eyebrow">Fleet operations</p><h1>Dashboard</h1></div>
   <div className="dashboard-sync-grid">
    <article className="dashboard-info-card dashboard-sync-state">
     <div><h2>GPS data</h2><strong className="dashboard-sync-state-value" role="status">{isSyncing&&<span className="dashboard-sync-spinner" aria-hidden="true"/>}{isSyncing?'Sync in progress':gpsSyncStatusLabel(syncStatus)}</strong><p>Vehicle location data status</p></div>
    </article>
    {canSync&&<AnimatedButton variant="blue" className="dashboard-manual-sync" loading={isSyncing} disabled={isSyncing} onClick={sync} aria-label="GPS Sync">
     {!isSyncing&&<RefreshCw size={22} aria-hidden="true"/>}<span>{isSyncing?'Syncing...':'Sync Now'}</span>
    </AnimatedButton>}
    <article className="dashboard-info-card dashboard-last-sync">
     <div><h2>Last GPS update</h2><p>{syncStatus?.gpsDataLastUpdated?fmtIst(syncStatus.gpsDataLastUpdated):'No update recorded'}</p></div>
    </article>
   </div>
  </div>
  <div className="widget-grid dashboard-stats">
   {!data.plantsAvailable&&<div className="dashboard-widget-unavailable" role="status">Plant widget data is temporarily unavailable.</div>}
   {data.plantsAvailable&&data.plants.map((p,i)=>{
    const plantType=String(p.plant||'').toLowerCase().includes('tea')?'tea':
     String(p.plant||'').toLowerCase().includes('salt')?'salt':'plant';
    const ignition=getIgnitionCounts(p.rows);
    return <motion.button key={p.plant} className={`plant-widget dashboard-stat-card ${plantType}`} onClick={()=>setPlantModal(p)} initial={{opacity:0,y:15}} animate={{opacity:1,y:0}} transition={{delay:i*.07}}>
     <span className="dashboard-stat-main"><span className="widget-icon"><Factory size={30}/></span><span className="dashboard-stat-copy"><small>{p.plant}</small><Count value={p.count}/></span></span>
     <IgnitionFooter counts={ignition}/>
    </motion.button>;
   })}
   <motion.button className="plant-widget transit dashboard-stat-card" onClick={()=>setTransitModal(true)} initial={{opacity:0,y:15}} animate={{opacity:1,y:0}}>
    <span className="dashboard-stat-main"><span className="widget-icon"><MapPinned size={30}/></span><span className="dashboard-stat-copy"><small>Outside</small>{data.transitAvailable?<Count value={data.transit.count}/>:<strong className="dashboard-widget-fallback">Unavailable</strong>}<em>registered vehicles</em></span></span>
    {data.transitAvailable?<IgnitionFooter counts={getIgnitionCounts(data.transit.rows)}/>:<span className="dashboard-widget-fallback">Widget data unavailable</span>}
   </motion.button>
  </div>
 </section>
 <Modal open={!!plantModal} onClose={()=>setPlantModal(null)} title={`${plantModal?.plant||''} - Vehicles`} size="lg"><PlantPopup plant={plantModal} canPlan={canManage} canTrack={canTrack} onTrack={trackNow} plansVersion={plansVersion} onPlan={openPlan} onViewPlan={setPlanDetails}/></Modal>
 <Modal open={transitModal} onClose={()=>setTransitModal(false)} title="Outside Vehicles" size="lg"><>
  <div className="document-toolbar"><span/><AnimatedButton variant="ghost" onClick={()=>downloadExcel(
   ['Vehicle Number','Last Out Plant Name','Plant Out Date Time','Current Location','Speed','IGN','GPS time','GPS data',...(canTrack?['Track Now']:[])],
   data.transit.rows.map(r=>{
    const resolved=transitLocationBatch.items[r.vehicleId];
    return [r.vehicleNumber,r.leftPlant||'Not recorded',fmt24(r.plantOutDateTime),
     r.noGpsData?'No GPS data':resolved?.location||r.location,speedText(r),
     ignitionText(r.ignitionStatus??r.ignition),fmt24(r.lastGpsUpdatedAt),
     r.noGpsData?'No GPS data':r.stale?'Stale':'Live',
     ...(canTrack?['Available']:[])];
   }),
   `Outside_Vehicles_${new Date().toISOString().slice(0,10)}.xls`,
   'Outside Vehicles'
  )} aria-label="Download Excel"><Download/> Download</AnimatedButton></div>
  <Table headers={['Vehicle Number','Last Out Plant Name','Plant Out Date Time','Current Location','Speed','IGN','GPS time','GPS data',...(canTrack?['']:[])]} rows={data.transit.rows.map(r=>{
  const resolved=transitLocationBatch.items[r.vehicleId];
  return [r.vehicleNumber,r.leftPlant||'Not recorded',fmt24(r.plantOutDateTime),r.noGpsData?'No GPS data':<LocationText
   location={resolved?.location||r.location}
   current={resolved?.addressIsCurrent??r.addressIsCurrent}
   lat={resolved?.lat??r.latitude} lng={resolved?.lng??r.longitude}
   map={resolved?.map} vehicleId={r.vehicleId}
   loading={transitLocationBatch.isLoading(r)}
  />,speedText(r),ignitionText(r.ignitionStatus??r.ignition),fmt(r.lastGpsUpdatedAt),r.noGpsData?'No GPS data':r.stale?'Stale':'Live',
  ...(canTrack?[<AnimatedButton key={r.vehicleId} variant="blue" disabled={r.noGpsData} onClick={()=>trackNow(r.vehicleId)}>Track Now</AnimatedButton>]:[])];
 })}/>
 </></Modal>
 <Modal open={!!planDetails} onClose={()=>setPlanDetails(null)} title="Latest Plan Details" size="sm"><dl className="plan-details"><dt>Plan Type</dt><dd>{planDetails?.planType||'-'}</dd><dt>Expected Departure</dt><dd>{planDetails?.expectedDeparture?formatPlanDeparture(planDetails.expectedDeparture):'-'}</dd><dt>Created By</dt><dd>{planDetails?.createdByDisplayName||planDetails?.createdByName||'-'}</dd><dt>Remarks</dt><dd className="plan-details-remarks">{planDetails?.remarks||'-'}</dd></dl><div className="modal-actions"><AnimatedButton variant="green" onClick={()=>setPlanDetails(null)}>Close</AnimatedButton></div></Modal>
 <Modal open={!!planModal} onClose={()=>setPlanModal(null)} title={`${planModal?.planId?'Edit':'Plan'} - ${planModal?.vehicleNumber||''}`} disableClose={planSaving}><div className="form-grid"><label>Plan Type<select value={plan.planType} onChange={e=>setPlan({...plan,planType:e.target.value})}>{['Loading','Unloading','Maintenance','Waiting','Other'].map(v=><option key={v}>{v}</option>)}</select></label><label>Expected Departure (Asia/Kolkata)<input type="datetime-local" value={plan.expectedDeparture} onChange={e=>setPlan({...plan,expectedDeparture:e.target.value})}/></label><label className="span-2">Remarks<textarea value={plan.remarks} onChange={e=>setPlan({...plan,remarks:e.target.value})}/></label></div><div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setPlanModal(null)} disabled={planSaving}>Cancel</AnimatedButton><AnimatedButton variant="green" loading={planSaving} onClick={savePlan}>{planModal?.planId?'Update Plan':'Save Plan'}</AnimatedButton></div></Modal>
 </>
}
function IgnitionFooter({counts}){
 return <span className="dashboard-ign-footer">
  <span className="dashboard-ign-label">IGN Status</span>
  <span className="dashboard-ign-badges">
   <span className="dashboard-ign-badge off">{counts.off} Vehicle Off</span>
   <span className="dashboard-ign-badge on">{counts.on} Vehicle On</span>
   {counts.unknown>0&&<span className="dashboard-ign-badge unknown">{counts.unknown} Unknown</span>}
  </span>
 </span>
}
function Count({value}){const [n,setN]=useState(0);useEffect(()=>{let cur=0;const step=Math.max(1,Math.ceil(value/20));const i=setInterval(()=>{cur=Math.min(value,cur+step);setN(cur);if(cur>=value)clearInterval(i)},25);return()=>clearInterval(i)},[value]);return <b>{n}</b>}
function PlantPopup({plant,onPlan,canPlan,canTrack,onTrack,plansVersion,onViewPlan}){
 const [search,setSearch]=useState('');
 const [latestPlans,setLatestPlans]=useState({});
 const reportPlan=useCallback((key,plan)=>setLatestPlans(current=>({...current,[key]:plan})),[]);
 const allRows=objectRows(plant?.rows);
 const rows=allRows
  .filter(row=>String(row.vehicleNumber||'').includes(search.toUpperCase()))
  .sort((a,b)=>String(a.vehicleNumber||'').localeCompare(String(b.vehicleNumber||'')));
 const locationBatch=useLocationBatch(Boolean(plant),rows);
 if(!plant)return null;
 return <>
  <div className="document-toolbar"><div className="search-box"><Search/><input placeholder="Search vehicle" value={search} onChange={event=>setSearch(event.target.value.toUpperCase())}/></div><AnimatedButton variant="ghost" onClick={()=>downloadExcel(
   ['Vehicle Number','Entry Time','Stay Hours','GPS time','GPS data','Current Location','Plan Type','Expected Departure','Created By','Remarks',...(canTrack?['Track Now']:[]),...(canPlan?['Plan']:[])],
   allRows.map(row=>{
    const resolved=locationBatch.items[row.vehicleId];
    const plan=latestPlans[`${plant._id}:${row.vehicleNumber||''}`];
    return [row.vehicleNumber||'N/A',fmt24(row.entryTime),row.stayHours==null?'N/A':`${row.stayHours} h ${row.stayMinutes} m`,fmt24(row.gpsTime),
     row.noGpsData?'No GPS data':row.stale?'Stale':'Live',
     row.noGpsData?'No GPS data':resolved?.location||row.location,
     plan?.planType||'-',
     plan?.expectedDeparture?formatPlanDepartureExcel(plan.expectedDeparture):'-',
     plan?.createdByDisplayName||plan?.createdByName||'-',
     plan?.remarks||'-',
     ...(canTrack?['Available']:[]),...(canPlan?['Plan']:[])];
   }),
   `${String(plant.plant||'Plant').replace(/\s+/g,'_')}_Vehicles_${new Date().toISOString().slice(0,10)}.xls`,
   String(plant.plant||'Plant'),
   {columnWidths:[18,22,14,20,16,32,16,24,22,40,...(canTrack?[14]:[]),...(canPlan?[12]:[])],wrapColumns:[9]}
  )} aria-label="Download Excel"><Download/> Download</AnimatedButton></div>
  <Table
   headers={['Vehicle Number','Entry Time','Stay Hours','GPS time','GPS data','Current Location','Latest Plan',...(canTrack?['']:[]),...(canPlan?['']:[])]}
   rows={rows.map(row=>{
    const planKey=`${plant._id}:${row.vehicleNumber||''}`;
    const resolved=locationBatch.items[row.vehicleId];
    return [
     row.vehicleNumber||'N/A',fmt(row.entryTime),row.stayHours==null?'N/A':`${row.stayHours} h ${row.stayMinutes} m`,fmt(row.gpsTime),
     row.noGpsData?'No GPS data':row.stale?'Stale':'Live',
     row.noGpsData?'No GPS data':<LocationText
      location={resolved?.location||row.location}
      current={resolved?.addressIsCurrent??row.addressIsCurrent}
      lat={resolved?.lat??row.lat} lng={resolved?.lng??row.lng}
      map={resolved?.map} vehicleId={row.vehicleId}
      loading={locationBatch.isLoading(row)}
     />,
     <PlanName vehicle={row.vehicleNumber||''} plantId={plant._id} planKey={planKey}
      refreshKey={plansVersion} onViewPlan={onViewPlan} onLoaded={reportPlan}/>,
     ...(canTrack?[     <AnimatedButton key={`track-${row.vehicleNumber}`} variant="blue" disabled={row.noGpsData} onClick={()=>onTrack(row.vehicleId)}>Track Now</AnimatedButton>]:[]),
     ...(canPlan?[<div className="row-actions"><AnimatedButton variant="orange" onClick={()=>onPlan(row)}>
      Plan</AnimatedButton>{latestPlans[planKey]&&<AnimatedButton variant="blue" onClick={()=>onPlan(row,latestPlans[planKey])}>Edit</AnimatedButton>}</div>]:[])
    ];
   })}
  />
 </>;
}
function PlanName({vehicle,plantId,planKey,refreshKey,onViewPlan,onLoaded}){const [plan,setPlan]=useState(undefined);useEffect(()=>{let active=true,expiryTimer;const load=()=>axios.get('/plans/'+encodeURIComponent(vehicle),{params:{plant:plantId}}).then(r=>{if(!active)return;const latest=r.data[0]||null;setPlan(latest);onLoaded(planKey,latest);if(latest?.expiresAt){const delay=new Date(latest.expiresAt).getTime()-Date.now();expiryTimer=setTimeout(load,Math.max(250,delay+1000))}}).catch(()=>{if(active){setPlan(null);onLoaded(planKey,null)}});setPlan(undefined);onLoaded(planKey,undefined);load();return()=>{active=false;clearTimeout(expiryTimer)}},[vehicle,plantId,planKey,refreshKey,onLoaded]);if(plan===undefined)return <>...</>;if(!plan)return <>-</>;return <div className="latest-plan"><b>{plan.planType}</b><AnimatedButton variant="blue" className="latest-plan-view" onClick={()=>onViewPlan(plan)}>View</AnimatedButton></div>}
function Table({headers,rows}){return <div className="table-wrap"><table><thead><tr>{headers.map((h,i)=><th key={i}>{h}</th>)}</tr></thead><tbody>{rows.map((r,i)=><motion.tr key={i} initial={{opacity:0,y:8}} animate={{opacity:1,y:0}} transition={{delay:i*.025}}>{r.map((c,j)=><td key={j}>{c}</td>)}</motion.tr>)}</tbody></table>{!rows.length&&<div className="no-rows">No data found</div>}</div>}
function hasLocationCoordinates(row){
 return row?.lat!=null&&row?.lng!=null&&row.lat!==''&&row.lng!==''&&
  Number.isFinite(Number(row.lat))&&Number.isFinite(Number(row.lng));
}
function isReadableLocation(value,current=true){
 return current!==false&&typeof value==='string'&&value.trim()&&
  !/^\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*$/.test(value)&&
  !/^(?:address|location)\s+unavailable$/i.test(value.trim())&&
  !/\b(?:undefined|null)\b/i.test(value);
}
function formatCoordinate(value){
 return value!=null&&value!==''&&Number.isFinite(Number(value))?Number(value).toFixed(6):'N/A';
}
function formatCoordinates(lat,lng){
 return lat!=null&&lng!=null&&Number.isFinite(Number(lat))&&Number.isFinite(Number(lng))
  ?`${formatCoordinate(lat)}, ${formatCoordinate(lng)}`:'N/A';
}
function vehicleIdsFromLocationKey(key){
 return key?[...new Set(key.split('|').map(value=>value.split(':')[0]))]:[];
}
function useLocationBatch(open,rows,generation=0){
 const needsResolution=objectRows(rows).filter(row=>
  row.vehicleId&&hasLocationCoordinates({lat:row.lat??row.latitude,lng:row.lng??row.longitude})&&
  !isReadableLocation(row.location,row.addressIsCurrent)
 );
 const requestKey=needsResolution.map(row=>
  `${row.vehicleId}:${row.lat??row.latitude}:${row.lng??row.longitude}`
 ).sort().join('|');
 const [result,setResult]=useState(null);
 const [retryCycle,setRetryCycle]=useState(0);
 useEffect(()=>{
  if(!open||!requestKey)return;
  let active=true;
  const vehicleIds=vehicleIdsFromLocationKey(requestKey);
  const chunks=[];
  for(let index=0;index<vehicleIds.length;index+=25)chunks.push(vehicleIds.slice(index,index+25));
  Promise.all(chunks.map(ids=>axios.post('/locations/vehicles/batch',{vehicleIds:ids})
   .then(response=>response.data?.items||[])
   .catch(error=>{
    console.error('Could not resolve vehicle locations',error.message);
    return [];
   })))
   .then(groups=>{
    if(!active)return;
    const items=Object.fromEntries(groups.flat().map(item=>[item.vehicleId,item]));
    setResult({key:requestKey,generation,retryCycle,done:true,items});
   });
  return()=>{active=false};
 },[open,requestKey,generation,retryCycle]);
 const activeResult=result?.key===requestKey&&result?.generation===generation&&
  result?.retryCycle===retryCycle?result:null;
 const items=activeResult?.items||{};
 useEffect(()=>{
  if(!open||!requestKey||!activeResult?.done)return;
  const stillMissing=vehicleIdsFromLocationKey(requestKey).some(vehicleId=>{
   const item=activeResult.items[vehicleId];
   return !item||!isReadableLocation(item.location,item.addressIsCurrent);
  });
  const enrichmentPending=Object.values(activeResult.items).some(item=>item.addressEnrichmentPending);
  if(!stillMissing&&!enrichmentPending)return;
  const retry=setTimeout(()=>setRetryCycle(cycle=>cycle+1),enrichmentPending?5000:5*60*1000);
  return()=>clearTimeout(retry);
 },[open,requestKey,generation,activeResult]);
 const isLoading=row=>{
  const key=`${row.vehicleId}:${row.lat??row.latitude}:${row.lng??row.longitude}`;
  return Boolean(open&&requestKey.split('|').includes(key)&&!activeResult?.done);
 };
 return {items,isLoading};
}
function LocationText({location,current=true,lat,lng,map,vehicleId,resolve=false,loading=false}){
 const [resolvedState,setResolvedState]=useState(null);
 const [refreshCycle,setRefreshCycle]=useState(0);
 const hasCoordinates=lat!=null&&lng!=null&&lat!==''&&lng!==''&&Number.isFinite(Number(lat))&&Number.isFinite(Number(lng));
 const needsResolution=hasCoordinates&&!isReadableLocation(location,current);
 const requestKey=`${vehicleId}:${lat}:${lng}`;
 useEffect(()=>{
  if(!resolve||!vehicleId||!needsResolution)return;
  let active=true;
  axios.get(`/locations/vehicles/${encodeURIComponent(vehicleId)}`)
   .then(response=>{if(active)setResolvedState({key:requestKey,data:response.data})})
   .catch(error=>{
    console.error('Could not resolve vehicle location',error.message);
    if(active)setResolvedState({key:requestKey,data:null});
   });
  return()=>{active=false};
 },[resolve,vehicleId,hasCoordinates,lat,lng,needsResolution,requestKey,refreshCycle]);
 const resolved=resolvedState?.key===requestKey?resolvedState.data:null;
 useEffect(()=>{
  if(!resolved?.addressEnrichmentPending)return;
  const retry=setTimeout(()=>setRefreshCycle(cycle=>cycle+1),5000);
  return()=>clearTimeout(retry);
 },[resolved,requestKey]);
 const displayedLocation=resolved?.location||location;
 const displayedCurrent=resolved?.addressIsCurrent??current;
 const displayedLat=resolved?.lat??lat;
 const displayedLng=resolved?.lng??lng;
 const hasDisplayedCoordinates=displayedLat!=null&&displayedLng!=null&&
  Number.isFinite(Number(displayedLat))&&Number.isFinite(Number(displayedLng));
 const coordinates=hasDisplayedCoordinates?
  `${Number(displayedLat).toFixed(6)}, ${Number(displayedLng).toFixed(6)}`:'';
 const readableLocation=isReadableLocation(displayedLocation,displayedCurrent)?displayedLocation.trim():'';
 const localLoading=resolve&&needsResolution&&resolvedState?.key!==requestKey;
 const text=readableLocation?readableLocation:
  (loading||localLoading?'Fetching address...':coordinates||'Location unavailable');
 const mapUrl=resolved?.map||map||(hasDisplayedCoordinates?`https://www.google.com/maps?q=${displayedLat},${displayedLng}`:null);
 return <span className="location-value" title={text}>
  <span>{text}</span>{mapUrl&&<a className="location-map-link" href={mapUrl} target="_blank" rel="noreferrer">Open in Maps</a>}
 </span>
}
function Skeleton(){return <div className="skeleton-grid">{[1,2,3,4].map(i=><motion.div key={i} className="skeleton" animate={{opacity:[.45,.8,.45]}} transition={{repeat:Infinity,duration:1.2}}/>)}</div>}

function Vehicles(){
 const {user}=useAuth();
 const location=useLocation();
 const registryAllowed=canTabView(user,'vehicleRegistry','Vehicle Registry');
 const driverAllowed=canTabView(user,'vehicleRegistry','Driver Registry');
 const documentAllowed=canTabView(user,'vehicleRegistry','Vehicle Doc');
 const canManage=canTabEdit(user,'vehicleRegistry','Vehicle Registry');
 const [activeTab,setActiveTab]=useState(registryAllowed?'registry':driverAllowed?'drivers':'documents');
 const [registryTab,setRegistryTab]=useState(documentAllowed?'documents':'active');
 const [selectedVehicle,setSelectedVehicle]=useState(null);
 const notificationVehicle=new URLSearchParams(location.search).get('vehicle')||'';
 const notificationRequest=new URLSearchParams(location.search).get('notification')||'';
 useEffect(()=>{
  const params=new URLSearchParams(location.search);
  if(params.get('tab')==='documents'&&params.get('vehicle')){
   setActiveTab('registry');setRegistryTab('documents');setSelectedVehicle(null);
  }
 },[location.search]);
 const [data,setData]=useState({items:[],total:0,page:1,pages:1});const [search,setSearch]=useState('');const [status,setStatus]=useState('');const [fleet,setFleet]=useState('');const [provider,setProvider]=useState('');const [modal,setModal]=useState(false);const [edit,setEdit]=useState(null);const [deleteTarget,setDeleteTarget]=useState(null);const [deleting,setDeleting]=useState(false);const [unreg,setUnreg]=useState([]);const [form,setForm]=useState({vehicleNumber:'',fleetType:'Own Fleet',gpsLink:'Wheelseye',status:'Active'});const [saving,setSaving]=useState(false);const [pageLoading,setPageLoading]=useState(true);const [pageError,setPageError]=useState(null);
 const load=async()=>{setPageLoading(true);try{const r=await axios.get('/vehicles',{params:{search,status,fleetType:fleet,provider,page:data.page,limit:20}});setData(r.data);const u=await axios.get('/unregistered');setUnreg(u.data);setPageError(null)}catch(e){setPageError(e);showToast('Failed to load vehicles','error')}finally{setPageLoading(false)}};
 useEffect(()=>{load()},[status,fleet,provider,data.page]);useEffect(()=>{const t=setTimeout(()=>load(),300);return()=>clearTimeout(t)},[search]);
 const open=(v=null)=>{setEdit(v);setForm(v?{vehicleNumber:v.vehicleNumber,fleetType:v.fleetType,gpsLink:v.gpsProviderDisplay==='No GPS provider'?'':v.gpsProviderDisplay,status:v.status}:{vehicleNumber:'',fleetType:'Own Fleet',gpsLink:'Wheelseye',status:'Active'});setModal(true)};
 const save=async()=>{if(edit&&form.vehicleNumber===edit.vehicleNumber){ }else{const check=validateVehicleRegistration(form.vehicleNumber);if(!check.valid){showToast(VEHICLE_REGISTRATION_ERROR,'error');return;}}setSaving(true);try{const payload={...form};payload.vehicleNumber=normalizeVehicleRegistrationInput(form.vehicleNumber).replace(/-/g,'');if(edit&&!payload.gpsLink)delete payload.gpsLink;if(edit)await axios.put('/vehicles/'+edit._id,payload);else await axios.post('/vehicles',payload);showToast(edit?'Vehicle updated':'Vehicle added');setModal(false);load()}catch(e){showToast(e.response?.data?.error||'Save failed','error')}finally{setSaving(false)}};
 const syncVehicle=async vehicle=>{try{const result=await axios.post('/vehicles/'+vehicle._id+'/sync'); showToast(result.data.success?`GPS sync successful for ${vehicle.vehicleNumber}`:`GPS sync failed for ${vehicle.vehicleNumber}`,result.data.success?'success':'error');await load()}catch(error){showToast(error.response?.data?.error||'Vehicle GPS sync failed','error')}};
 const remove=v=>setDeleteTarget(v);
 const confirmRemove=async()=>{if(!deleteTarget||deleting)return;setDeleting(true);try{await axios.delete('/vehicles/'+deleteTarget._id);showToast('Vehicle deleted');setDeleteTarget(null);await load()}catch(e){showToast(e.response?.data?.error||'Delete failed','error')}finally{setDeleting(false)}};
 if(pageLoading)return <Skeleton/>;
 if(pageError)return <ErrorPage title="Cannot reach server" details={pageError.message} onRetry={load}/>;
 return <><div className="tabs">{registryAllowed&&<AnimatedButton variant={activeTab==='registry'?'blue':'ghost'} onClick={()=>setActiveTab('registry')}>Vehicle Registry</AnimatedButton>}<>{driverAllowed&&<AnimatedButton variant={activeTab==='drivers'?'blue':'ghost'} onClick={()=>setActiveTab('drivers')}>Driver Register</AnimatedButton>}{documentAllowed&&<AnimatedButton variant={activeTab==='documents'?'blue':'ghost'} onClick={()=>setActiveTab('documents')}>Vehicle Doc</AnimatedButton>}</></div>
 {activeTab==='registry'&&<>
 <><div className="page-head"><div><p className="eyebrow">Fleet master</p><h1>Vehicle Registry</h1></div>{canManage&&<AnimatedButton variant="green" onClick={()=>open()}><Plus/> Add New Vehicle</AnimatedButton>}</div>
 {canManage&&!!unreg.length&&<div className="unregistered"><b>Unregistered GPS vehicle(s)</b>{unreg.slice(0,5).map(v=><button key={`${v.provider}-${v.vehicleNumber}`} onClick={()=>{setEdit(null);setForm({vehicleNumber:v.vehicleNumber,fleetType:'Own Fleet',gpsLink:v.provider,status:'Active'});setModal(true)}}>{v.vehicleNumber} ({v.provider}) <Plus size={14}/></button>)}</div>}
 <div className="filters"><div className="search-box"><Search/><input placeholder="Search vehicle" value={search} onChange={e=>setSearch(e.target.value.toUpperCase())}/></div><select value={fleet} onChange={e=>setFleet(e.target.value)}><option value="">Fleet Type</option><option>Own Fleet</option><option>Contract Fleet</option></select><select value={provider} onChange={e=>setProvider(e.target.value)}><option value="">GPS Provider</option><option value="Wheelseye">WheelsEye</option><option value="FleetX">FleetX</option></select><select value={status} onChange={e=>setStatus(e.target.value)}><option value="">Status</option><option>Active</option><option>Inactive</option></select></div>
 <Table headers={['Vehicle Number','Fleet Type','GPS Link','Driver','Mobile','Plant','Status','Last GPS time',...(canManage?['']:[])]} rows={data.items.map(v=>[<button key="vehicle-number" type="button" className="icon-link" aria-label={`View documents for ${v.vehicleNumber}`} title={`View documents for ${v.vehicleNumber}`} onClick={()=>{if(documentAllowed){setSelectedVehicle(v);setActiveTab('documents')}}}>{v.vehicleNumber}{documentAllowed&&<Eye size={14}/>}</button>,v.fleetType,v.gpsProviderDisplay||'No GPS provider',v.driver||'-',v.mobile||'-',v.plant||'-',<span className={`badge ${v.status.toLowerCase()}`}>{v.status}</span>,fmt(v.lastGps),...(canManage?[<div className="row-actions"><AnimatedButton variant="orange" onClick={()=>syncVehicle(v)} disabled={v.gpsProviderDisplay==='No GPS provider'}>Sync GPS</AnimatedButton><AnimatedButton variant="blue" onClick={()=>open(v)}><Edit3 size={16}/></AnimatedButton><AnimatedButton variant="red" onClick={()=>remove(v)}><Trash2 size={16}/></AnimatedButton></div>]:[])])}/>
 <div className="pagination"><AnimatedButton variant="ghost" disabled={data.page<=1} onClick={()=>setData({...data,page:data.page-1})}>Previous</AnimatedButton><span>Page {data.page} of {data.pages||1}</span><AnimatedButton variant="ghost" disabled={data.page>=data.pages} onClick={()=>setData({...data,page:data.page+1})}>Next</AnimatedButton></div>
 <Modal open={modal} onClose={()=>setModal(false)} title={edit?'Edit Vehicle':'Add New Vehicle'} disableClose={saving}><div className="form-grid"><label>Vehicle Number<input value={form.vehicleNumber} onChange={e=>setForm({...form,vehicleNumber:normalizeVehicleRegistrationInput(e.target.value)})}/></label><label>Fleet Type<select value={form.fleetType} onChange={e=>setForm({...form,fleetType:e.target.value})}><option>Own Fleet</option><option>Contract Fleet</option></select></label><label>GPS Provider<select value={form.gpsLink} onChange={e=>setForm({...form,gpsLink:e.target.value})}><option value="" disabled>No GPS provider</option><option value="Wheelseye">WheelsEye</option><option value="FleetX">FleetX</option></select></label><label>Status<select value={form.status} onChange={e=>setForm({...form,status:e.target.value})}><option>Active</option><option>Inactive</option></select></label></div><div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setModal(false)} disabled={saving}>Cancel</AnimatedButton><AnimatedButton variant="green" loading={saving} onClick={save}>Save</AnimatedButton></div></Modal>
 <Modal open={Boolean(deleteTarget)} onClose={()=>{if(!deleting)setDeleteTarget(null)}} title="Delete Vehicle" disableClose={deleting}><p>Delete vehicle <b>{deleteTarget?.vehicleNumber}</b>? This action cannot be undone.</p><div className="modal-actions"><AnimatedButton variant="red" loading={deleting} onClick={confirmRemove}>Delete Vehicle</AnimatedButton><AnimatedButton variant="ghost" onClick={()=>setDeleteTarget(null)} disabled={deleting}>Cancel</AnimatedButton></div></Modal></>
 </>}
 {activeTab==='documents'&&documentAllowed&&<VehicleDocTab key={notificationRequest} selectedVehicle={selectedVehicle} user={user} Modal={Modal} AnimatedButton={AnimatedButton} Table={Table} searchVehicle={notificationVehicle}/>}
 {activeTab==='drivers'&&<DriverRegisterTab user={user} Modal={Modal} AnimatedButton={AnimatedButton} Table={Table}/>}
 </>
}

function Plants(){
 const emptyForm=()=>({plantId:'',name:'',address:'',lng:'',lat:'',radius:'500'});
 const {user}=useAuth();
 const canManage=canEdit(user,'plant');
 const [items,setItems]=useState([]);
 const [modal,setModal]=useState(false);
 const [edit,setEdit]=useState(null);
 const [form,setForm]=useState(emptyForm);
 const [errors,setErrors]=useState({});
 const [saving,setSaving]=useState(false);
 const [deleteTarget,setDeleteTarget]=useState(null);
 const [deleteText,setDeleteText]=useState('');
 const [deleting,setDeleting]=useState(false);
 const [pageLoading,setPageLoading]=useState(true);
 const [pageError,setPageError]=useState(null);
 const load=async()=>{
  setPageLoading(true);
  try{setItems((await axios.get('/plants')).data);setPageError(null)}
  catch(error){setPageError(error);showToast(error.response?.data?.error||'Failed to load plants','error')}
  finally{setPageLoading(false)}
 };
 useEffect(()=>{load()},[]);
 const closeForm=()=>{if(saving)return;setModal(false);setEdit(null);setErrors({})};
 const open=plant=>{
  setEdit(plant||null);
  setForm(plant?{
   plantId:String(plant.plantId||''),name:plant.name||'',address:plant.address||'',
   lng:String(plant.lng??''),lat:String(plant.lat??''),radius:String(plant.radius??'')
  }:emptyForm());
  setErrors({});
  setModal(true);
 };
 const validate=()=>{
  const next={};
  if(!form.plantId.trim())next.plantId='Plant ID is required';
  else if(items.some(plant=>plant.plantId?.trim().toLowerCase()===form.plantId.trim().toLowerCase()&&plant._id!==edit?._id))next.plantId='Plant ID already exists';
  if(!form.name.trim())next.name='Plant Name is required';
  if(!form.address.trim())next.address='Address is required';
  const longitude=Number(form.lng);
  if(!form.lng.trim()||!Number.isFinite(longitude)||longitude < -180||longitude > 180)next.lng='Longitude must be between -180 and 180';
  const latitude=Number(form.lat);
  if(!form.lat.trim()||!Number.isFinite(latitude)||latitude < -90||latitude > 90)next.lat='Latitude must be between -90 and 90';
  const radius=Number(form.radius);
  if(!form.radius.trim()||!Number.isFinite(radius)||radius<=0)next.radius='Radius must be a positive number';
  setErrors(next);
  return Object.keys(next).length===0;
 };
 const save=async event=>{
  event.preventDefault();
  if(!validate())return;
  setSaving(true);
  const body={plantId:form.plantId.trim(),name:form.name.trim(),address:form.address.trim(),lng:Number(form.lng),lat:Number(form.lat),radius:Number(form.radius)};
  try{
   if(edit)await axios.put('/plants/'+edit._id,body);
   else await axios.post('/plants',body);
   showToast(edit?'Plant updated':'Plant added');
   setModal(false);setEdit(null);setErrors({});
   await load();
  }catch(error){
   const serverUnavailable=error.isApiResponseError||!error.response||error.response.status>=500;
   const message=getErrorMessage(error,serverUnavailable?`Cannot reach server: ${error.message}`:`Plant could not be saved (HTTP ${error.response.status})`);
   if(error.response?.status===409)setErrors(current=>({...current,plantId:message}));
   showToast(message,'error');
  }finally{setSaving(false)}
 };
 const confirmDelete=async()=>{
  if(deleteText!=='DELETE'||!deleteTarget||deleting)return;
  setDeleting(true);
  try{
   await axios.delete('/plants/'+deleteTarget._id,{data:{confirmation:deleteText}});
   showToast('Plant deleted');
   setDeleteTarget(null);setDeleteText('');
   await load();
  }catch(error){showToast(error.response?.data?.error||'Plant could not be deleted','error')}
  finally{setDeleting(false)}
 };
 const closeDelete=()=>{if(!deleting){setDeleteTarget(null);setDeleteText('')}};
 const field=(key,label,type='text',props={})=><label className="plant-field" key={key}>{label}<input type={type} value={form[key]} onChange={event=>{setForm(current=>({...current,[key]:event.target.value}));setErrors(current=>({...current,[key]:''}))}} aria-invalid={Boolean(errors[key])} {...props}/>{errors[key]&&<small className="field-error">{errors[key]}</small>}</label>;
 if(pageLoading)return <Skeleton/>;
 if(pageError)return <ErrorPage title="Cannot reach server" details={pageError.message} onRetry={load}/>;
 return <>
  <div className="page-head"><div><p className="eyebrow">Registry Hub</p><h1>Plant</h1></div>{canManage&&<AnimatedButton variant="green" onClick={()=>open()}><Plus/> Add Plant</AnimatedButton>}</div>
  <Table headers={['Plant ID','Plant Name','Address','Longitude','Latitude','Radius in Meter','Vehicles Inside','Status',...(canManage?['Actions']:[])]} rows={items.map(plant=>[
   plant.plantId||'-',plant.name,plant.address||'-',plant.lng,plant.lat,plant.radius,
   plant.vehicles?.length?plant.vehicles.map(vehicle=><div key={vehicle.vehicleNumber}>{vehicle.vehicleNumber} · {vehicle.stayHours??0} h {vehicle.stayMinutes??0} m</div>):'No vehicles inside',
   plant.status,
   ...(canManage?[<div className="row-actions" key="actions"><AnimatedButton variant="blue" onClick={()=>open(plant)}><Edit3 size={16}/> Edit</AnimatedButton><AnimatedButton variant="red" onClick={()=>{setDeleteTarget(plant);setDeleteText('')}}><Trash2 size={16}/> Delete</AnimatedButton></div>]:[])
  ])}/>
  <Modal open={modal} onClose={closeForm} title={edit?'Edit Plant':'Add Plant'} size="md" disableClose={saving}>
   <form className="plant-form" onSubmit={save} noValidate>
    <div className="plant-form-grid">
     {field('plantId','Plant ID')}
     {field('name','Plant Name')}
     {field('address','Address')}
     {field('lng','Longitude','number',{step:'any'})}
     {field('lat','Latitude','number',{step:'any'})}
     {field('radius','Radius in Meter','number',{min:'0',step:'any'})}
    </div>
    <div className="modal-actions"><AnimatedButton variant="green" type="submit" loading={saving}>Save</AnimatedButton><AnimatedButton variant="red" onClick={closeForm} disabled={saving}>Cancel</AnimatedButton></div>
   </form>
  </Modal>
  <Modal open={Boolean(deleteTarget)} onClose={closeDelete} title="Confirm Plant Deletion" disableClose={deleting}>
   <div className="plant-delete-warning"><b>Warning: this action permanently deletes the Plant record.</b><p>Deletion is blocked if the plant has vehicle stays or plans. Verify the record before continuing.</p></div>
   <dl className="plant-delete-details"><dt>Plant ID</dt><dd>{deleteTarget?.plantId||'-'}</dd><dt>Plant Name</dt><dd>{deleteTarget?.name||'-'}</dd></dl>
   <label className="plant-delete-confirm">Type DELETE to confirm<input value={deleteText} onChange={event=>setDeleteText(event.target.value)} autoComplete="off"/></label>
   <div className="modal-actions"><AnimatedButton variant="red" onClick={confirmDelete} loading={deleting} disabled={deleteText!=='DELETE'}>Delete Plant</AnimatedButton><AnimatedButton variant="ghost" onClick={closeDelete} disabled={deleting}>Cancel</AnimatedButton></div>
  </Modal>
 </>
}

function validGpsPoint(vehicle){
 const lat=Number(vehicle.lat),lng=Number(vehicle.lng);
 return vehicle.lat!=null&&vehicle.lng!=null&&String(vehicle.lat).trim()!==''&&String(vehicle.lng).trim()!==''&&Number.isFinite(lat)&&Number.isFinite(lng)&&lat>=-90&&lat<=90&&lng>=-180&&lng<=180;
}
function vehiclePopup(vehicle,showProvider=true){
 const content=document.createElement('div');
 const addLine=(label,value)=>{
  const line=document.createElement('div');
  line.textContent=`${label}: ${value??'N/A'}`;
  content.appendChild(line);
 };
 const title=document.createElement('strong');
 title.textContent=vehicle.vehicleNumber||'Vehicle';
 content.appendChild(title);
 if(showProvider)addLine('Provider',vehicle.provider||'N/A');
 addLine('Status',vehicle.runningStatus&&vehicle.runningStatus!=='Unknown'?vehicle.runningStatus:'N/A');
 addLine('Speed',speedText(vehicle));
 addLine('Ignition',ignitionText(vehicle.ignitionStatus??vehicle.ignition));
 if(vehicle.stale)addLine('GPS data','Stale');
 addLine('Location',vehicle.location||(validGpsPoint(vehicle)?formatCoordinates(vehicle.lat,vehicle.lng):'Location unavailable'));
 if(vehicle.location&&!vehicle.addressIsCurrent)addLine('Address status','Last verified address; may be outdated');
 addLine('GPS',formatCoordinates(vehicle.lat,vehicle.lng));
 if(validGpsPoint(vehicle)){
  const mapLink=document.createElement('a');
  mapLink.href=`https://www.google.com/maps?q=${vehicle.lat},${vehicle.lng}`;
  mapLink.target='_blank';
  mapLink.rel='noreferrer';
  mapLink.textContent='Open in Maps';
  content.appendChild(mapLink);
 }
 addLine('Last GPS update',fmt(vehicle.gpsTime));
 return content;
}
function vehicleMapIcon(vehicle,settings={}){
 const runningStatus=vehicle.runningStatus;
 const moving=runningStatus==='Moving';
 const stopped=runningStatus==='Stopped'||runningStatus==='Idle';
 const iconUrl=moving?settings.runningIcon:stopped?settings.stoppedIcon:null;
 return iconUrl?L.icon({iconUrl,iconSize:[38,38],iconAnchor:[19,19],popupAnchor:[0,-18]}):
  L.divIcon({className:'vehicle-marker-icon',html:`<span class="vehicle-marker ${moving?'moving':stopped?'stopped':'unknown'}"></span>`,iconSize:[30,30],iconAnchor:[15,15]});
}
const LIVE_TRACKING_DEFAULT_CENTER=[28.5,78.4];
const LIVE_TRACKING_DEFAULT_ZOOM=7;
const TRACKING_DEFAULT_CENTER=[28.6692,77.4538];
const TRACKING_DEFAULT_ZOOM=12;
function OpenStreetMap({vehicles=[],selectedVehicleNumber,searchQuery='',onSelect,settings={},showRoute=false}){
 const container=React.useRef(null);
 const mapRef=React.useRef(null);
 const markersRef=React.useRef(new Map());
 const routeRef=React.useRef(null);
 const vehiclesRef=React.useRef(vehicles);
 vehiclesRef.current=vehicles;
 const [tileError,setTileError]=useState(false);
 useEffect(()=>{
  if(!container.current)return;
  const markers=markersRef.current;
  const initialCenter=showRoute?[20.5937,78.9629]:TRACKING_DEFAULT_CENTER;
  const initialZoom=showRoute?5:TRACKING_DEFAULT_ZOOM;
  const map=L.map(container.current,{scrollWheelZoom:true}).setView(initialCenter,initialZoom);
  const tiles=L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{
   maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
  }).addTo(map);
  tiles.on('tileerror',()=>setTileError(true));
  mapRef.current=map;
  const resize=setTimeout(()=>map.invalidateSize(),100);
  const observer=typeof ResizeObserver!=='undefined'
   ?new ResizeObserver(()=>map.invalidateSize())
   :null;
  observer?.observe(container.current);
  return ()=>{
   clearTimeout(resize);
   observer?.disconnect();
   markers.clear();
   map.remove();
  };
 },[showRoute]);
 useEffect(()=>{
  const map=mapRef.current;
  if(!map)return;
  const points=vehicles.filter(validGpsPoint);
  const activeKeys=new Set();
  const routePoints=[];
  if(showRoute){
   routeRef.current?.remove();
   routeRef.current=null;
   points.forEach(vehicle=>routePoints.push([Number(vehicle.lat),Number(vehicle.lng)]));
   if(routePoints.length>1){
    routeRef.current=L.polyline(routePoints,{color:'#2563eb',weight:4,opacity:.8}).addTo(map);
   }
  }
  points.forEach((vehicle,index)=>{
   const key=showRoute?`${vehicle.vehicleNumber}:${vehicle.gpsTime||index}`:vehicle.vehicleNumber;
   activeKeys.add(key);
   const position=[Number(vehicle.lat),Number(vehicle.lng)];
   const icon=vehicleMapIcon(vehicle,settings);
   const tooltip=document.createElement('span');
   tooltip.textContent=showRoute?`${vehicle.vehicleNumber} · ${fmt(vehicle.gpsTime)} · ${speedText(vehicle)}`:vehicle.vehicleNumber;
   let marker=markersRef.current.get(key);
   if(!marker){
    marker=L.marker(position,{icon,title:vehicle.vehicleNumber||'',alt:vehicle.vehicleNumber||'Vehicle'}).addTo(map);
    markersRef.current.set(key,marker);
    marker.bindPopup(vehiclePopup(vehicle,!showRoute));
    marker.bindTooltip(tooltip,{direction:'top',offset:[0,-18]});
   }else{
    marker.setLatLng(position);
    marker.setIcon(icon);
    marker.setPopupContent(vehiclePopup(vehicle,!showRoute));
    marker.setTooltipContent(tooltip);
   }
   marker.off('click');
   marker.on('click',()=>onSelect?.(vehicle));
  });
  markersRef.current.forEach((marker,key)=>{
   if(!activeKeys.has(key)){
    marker.remove();
    markersRef.current.delete(key);
   }
  });
  if(showRoute){
   if(points.length){
    const bounds=L.latLngBounds(points.map(point=>[Number(point.lat),Number(point.lng)]));
    map.fitBounds(bounds,{padding:[32,32],maxZoom:13});
   }else{
    map.setView([20.5937,78.9629],5);
   }
  }
 },[vehicles,settings,showRoute,onSelect]);
 useEffect(()=>{
  const map=mapRef.current;
  const query=String(searchQuery||'').trim();
  if(!map||showRoute||!query)return;
  const points=(vehiclesRef.current||[]).filter(validGpsPoint);
  if(!points.length)return;
  if(points.length===1){
   map.setView([Number(points[0].lat),Number(points[0].lng)],Math.max(map.getZoom(),13),{animate:true});
  }else{
   const bounds=L.latLngBounds(points.map(point=>[Number(point.lat),Number(point.lng)]));
   map.fitBounds(bounds,{padding:[32,32],maxZoom:13});
  }
 },[searchQuery,showRoute]);
 useEffect(()=>{
  const map=mapRef.current;
  if(!map||!selectedVehicleNumber)return;
  const marker=Array.from(markersRef.current.entries()).find(([key])=>key===selectedVehicleNumber||key.startsWith(`${selectedVehicleNumber}:`))?.[1];
  if(marker){
   map.setView(marker.getLatLng(),Math.max(map.getZoom(),13),{animate:true});
   marker.openPopup();
  }
 },[selectedVehicleNumber]);
 const hasPoints=vehicles.some(validGpsPoint);
 return <div className="leaflet-map-wrap">
  <div ref={container} className="leaflet-map" role="application" aria-label={showRoute?'Historical vehicle route map':'Live vehicle locations map'}/>
  {tileError&&<div className="map-status">Map tiles are temporarily unavailable. GPS synchronization and the location table continue to work.</div>}
  {!hasPoints&&<div className="map-status">No valid GPS coordinates are currently available.</div>}
 </div>;
}

function MultiSelectDropdown({label,items,selected,setSelected,open,setOpen,resetKey}){
 const [query,setQuery]=useState('');
 const rootRef=useRef(null);
 const searchRef=useRef(null);
 const filtered=useMemo(()=>{
  const normalized=String(query||'').trim().toLowerCase();
  return normalized?items.filter(item=>String(item).toLowerCase().includes(normalized)):items;
 },[items,query]);
 useEffect(()=>setQuery(''),[resetKey]);
 useEffect(()=>{
  if(!open)return;
  const handlePointer=e=>{
   if(rootRef.current&&!rootRef.current.contains(e.target))setOpen(false);
  };
  const handleKey=e=>{
   if(e.key==='Escape')setOpen(false);
  };
  document.addEventListener('mousedown',handlePointer);
  document.addEventListener('keydown',handleKey);
  window.requestAnimationFrame(()=>searchRef.current?.focus());
  return ()=>{
   document.removeEventListener('mousedown',handlePointer);
   document.removeEventListener('keydown',handleKey);
  };
 },[open,setOpen]);
 const allSelected=items.length>0&&items.every(item=>selected.includes(item));
 const summary=selected.length===0?'All':selected.length===1?selected[0]:`${selected.length} Selected`;
 const toggleItem=item=>{
  setSelected(current=>current.includes(item)?current.filter(value=>value!==item):[...current,item]);
 };
 return <div className="trip-filter-field" ref={rootRef}>
  <span className="trip-filter-label">{label}</span>
  <button type="button" className={`trip-filter-trigger${open?' open':''}`} aria-haspopup="listbox" aria-expanded={open} onClick={()=>setOpen(!open)}>
   <span className="trip-filter-value" title={summary}>{summary}</span>
   <ChevronDown size={16} aria-hidden="true"/>
  </button>
  {open&&<div className="trip-filter-popup" role="dialog" aria-label={`${label} options`}>
   <div className="trip-filter-search">
    <Search size={15} aria-hidden="true"/>
    <input ref={searchRef} value={query} onChange={e=>setQuery(e.target.value)} placeholder={`Search ${label.toLowerCase()}...`}/>
   </div>
   <label className="trip-filter-select-all">
    <input type="checkbox" checked={allSelected} onChange={e=>setSelected(e.target.checked?items.slice():[])}/>
    <span>{allSelected?'Deselect All':'Select All'}</span>
   </label>
   <div className="trip-filter-list" role="listbox" aria-multiselectable="true">
    {filtered.length?filtered.map(item=>{
     const checked=selected.includes(item);
     return <label className={`trip-filter-option${checked?' selected':''}`} key={item}>
      <input type="checkbox" checked={checked} onChange={()=>toggleItem(item)} role="option" aria-selected={checked}/>
      <span>{item}</span>
     </label>;
    }):<div className="trip-filter-empty">No matches found</div>}
   </div>
  </div>}
 </div>
}

function TripReport(){
 const todayParts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
 const todayValues=Object.fromEntries(todayParts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 const today=`${todayValues.year}-${todayValues.month}-${todayValues.day}`;
 const [from,setFrom]=useState(today);const [to,setTo]=useState(today);
 const [vehicles,setVehicles]=useState([]);const [parties,setParties]=useState([]);
 const [selectedVehicles,setSelectedVehicles]=useState([]);const [selectedParties,setSelectedParties]=useState([]);
 const [search,setSearch]=useState('');const [rows,setRows]=useState([]);const [loading,setLoading]=useState(false);const [loaded,setLoaded]=useState(false);
 const [page,setPage]=useState(1);const [pageSize,setPageSize]=useState(25);
 const [openDropdown,setOpenDropdown]=useState(null);const [resetKey,setResetKey]=useState(0);
 useEffect(()=>{
  Promise.all([axios.get('/vehicles/suggestions'),axios.get('/customers')]).then(([vehicleRes,customerRes])=>{
   setVehicles(Array.isArray(vehicleRes.data?.vehicles)?vehicleRes.data.vehicles:[]);
   setParties([...new Set((Array.isArray(customerRes.data)?customerRes.data:[]).map(customer=>customer.customerName).filter(Boolean))].sort());
  }).catch(()=>{setVehicles([]);setParties([])});
 },[]);
 const load=async event=>{event?.preventDefault();if(!from||!to||from>to){showToast('To Date must not be earlier than From Date','error');return;}setLoading(true);try{
  const response=await axios.get('/trip-report',{params:{from,to,vehicles:selectedVehicles.join(','),shipToParty:selectedParties.join(','),search}});
  setRows(Array.isArray(response.data?.rows)?response.data.rows:[]);setPage(1);setLoaded(true);
 }catch(error){showToast(error.response?.data?.error||'Trip Report could not be loaded','error')}finally{setLoading(false)}};
 useEffect(()=>{load()},[]);
 const formatDateTime=value=>value?new Date(value).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}):'';
 const formatDate=value=>value?new Date(value).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata'}):'';
 const headers=['Trip ID / Date Time','Plant Name','Bill to Party','Ship to Party','City','DO Number','DO Date Time','Vehicle Number','Driver Name','Driver Mobile','Invoice No','CN No','CN Date','Ewaybill No','Qty-CV','Weight MT','Assign Odometer KM','Trip End Odometer','Distance','Load Complete Date Time','Out Date Time','Customer Report Date Time','Delivered Date Time','Return Plant Name','Return Plant Date Time','POD Time','TAT Time','Trip Time','Actual Delivered Qty','Return Qty','Quantity Difference'];
 const tableRows=rows.map(row=>[
  `${row.tripId||'-'}${row.tripDateTime?` / ${formatDateTime(row.tripDateTime)}`:''}`,row.plantName||'-',row.billToParty||'-',row.shipToParty||'-',row.city||'-',row.doNumber||'-',row.doDateTime?row.doDateTime.split(', ').map(formatDateTime).join(', '):'-',row.vehicleNumber||'-',row.driverName||'-',row.driverMobile||'-',row.invoiceNo||'-',row.cnNo||'-',formatDate(row.cnDate)||'-',row.ewaybillNo||'-',row.qtyCv||'-',row.weightMt||'-',row.assignOdometer||'-',row.tripEndOdometer||'-',row.distance===''?'':`${row.distance} KM`,formatDateTime(row.loadCompleteDateTime)||'-',formatDateTime(row.outDateTime)||'-',formatDateTime(row.customerReportDateTime)||'-',formatDateTime(row.deliveredDateTime)||'-',row.returnPlantName||'-',formatDateTime(row.returnPlantDateTime)||'-',formatDateTime(row.podTime)||'-',row.tatTime||'-',row.tripTime||'-',row.actualDeliveredQty||'-',row.returnQty||'-',row.quantityDifference===''?'':row.quantityDifference
 ]);
 const pageCount=Math.max(1,Math.ceil(tableRows.length/pageSize));const shown=tableRows.slice((page-1)*pageSize,page*pageSize);
 return <>
  <div className="tabs"><AnimatedButton variant="ghost" onClick={()=>window.location.assign('/reports/live-history')}>Live History</AnimatedButton><AnimatedButton variant="blue">Trip Report</AnimatedButton></div>
  <div className="page-head document-page-head"><div><p className="eyebrow">Report</p><h1>Trip Report</h1></div></div>
  <form className="trip-report-filters" onSubmit={load}>
   <label>From Date<input type="date" value={from} max={to||today} onChange={e=>setFrom(e.target.value)} required/></label>
   <label>To Date<input type="date" value={to} min={from} max={today} onChange={e=>setTo(e.target.value)} required/></label>
   <MultiSelectDropdown label="Vehicle Number" items={vehicles} selected={selectedVehicles} setSelected={setSelectedVehicles} open={openDropdown==='vehicles'} setOpen={open=>setOpenDropdown(open?'vehicles':null)} resetKey={resetKey}/>
   <MultiSelectDropdown label="Ship to Party" items={parties} selected={selectedParties} setSelected={setSelectedParties} open={openDropdown==='parties'} setOpen={open=>setOpenDropdown(open?'parties':null)} resetKey={resetKey}/>
   <label>Search<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Trip ID, vehicle, customer..."/></label>
   <div className="trip-filter-actions"><AnimatedButton variant="blue" type="submit" loading={loading}>Search</AnimatedButton><AnimatedButton variant="ghost" type="button" onClick={()=>{setFrom(today);setTo(today);setSelectedVehicles([]);setSelectedParties([]);setSearch('');setOpenDropdown(null);setResetKey(key=>key+1);}}>Reset</AnimatedButton></div>
  </form>
  {loading&&!loaded?<Skeleton/>:<><div className="fleet-table-wrap">{<table><thead><tr>{headers.map(header=><th key={header}>{header}</th>)}</tr></thead><tbody>{shown.map((row,index)=><tr key={index}>{row.map((cell,column)=><td key={column}>{cell}</td>)}</tr>)}</tbody></table>}{!shown.length&&<div className="fleet-empty">No trip records match the selected filters.</div>}</div><div className="trip-report-pagination"><label>Rows per page<select value={pageSize} onChange={e=>{setPageSize(Number(e.target.value));setPage(1)}}><option>25</option><option>50</option><option>100</option></select></label><span>Page {page} of {pageCount}</span><AnimatedButton variant="ghost" disabled={page<=1} onClick={()=>setPage(p=>p-1)}>Previous</AnimatedButton><AnimatedButton variant="ghost" disabled={page>=pageCount} onClick={()=>setPage(p=>p+1)}>Next</AnimatedButton></div></>}
 </>
}

function LiveHistory(){
 const {user}=useAuth();
 const todayParts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
 const todayValues=Object.fromEntries(todayParts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 const today=`${todayValues.year}-${todayValues.month}-${todayValues.day}`;
 const [from,setFrom]=useState(today);
 const [to,setTo]=useState(today);
 const [rows,setRows]=useState([]);
 const [loading,setLoading]=useState(false);
 const [loaded,setLoaded]=useState(false);
 const load=async event=>{
  event?.preventDefault();
  if(!from||!to||from>to||to>today){
   showToast('Select a valid date range','error');
   return;
  }
  setLoading(true);
  try{
   const response=await axios.get('/live-history',{params:{from,to}});
   setRows(Array.isArray(response.data?.rows)?response.data.rows:[]);
   setLoaded(true);
  }catch(error){
   showToast(error.response?.data?.error||'Live History could not be loaded','error');
  }finally{
   setLoading(false);
  }
 };
 useEffect(()=>{load()},[]);
 const download=()=>{
  if(!rows.length)return showToast('No Live History rows to export','error');
  const headers=['Date','Vehicle Number','Plant Stay Hour','Outside Stay Hour','GPS Signal Loss','Outside Location 1','Outside Location 2'];
  downloadExcel(headers,rows.map(row=>[
   row.date,row.vehicleNumber,row.plantStayHour,row.outsideStayHour,row.gpsSignalLoss,
   row.outsideLocation1,row.outsideLocation2
  ]),`Live_History_${from}_to_${to}.xls`,'Live History');
 };
 return <>
  <div className="tabs"><AnimatedButton variant="blue">Live History</AnimatedButton>{canTabView(user,'report','Trip Report')&&<AnimatedButton variant="ghost" onClick={()=>window.location.assign('/reports/trip-report')}>Trip Report</AnimatedButton>}</div>
  <div className="page-head document-page-head"><div><p className="eyebrow">Report</p><h1>Live History</h1></div><AnimatedButton variant="ghost" onClick={download} aria-label="Download Excel" disabled={!rows.length}><Download/> Download</AnimatedButton></div>
  <form className="history-filters" onSubmit={load}>
   <label>From Date<input type="date" value={from} max={to||today} onChange={event=>setFrom(event.target.value)} required/></label>
   <label>To Date<input type="date" value={to} min={from} max={today} onChange={event=>setTo(event.target.value)} required/></label>
   <AnimatedButton variant="blue" type="submit" loading={loading}>View Report</AnimatedButton>
  </form>
  {loading&&!loaded?<Skeleton/>:<Table
   headers={['Date','Vehicle Number','Plant Stay Hour','Outside Stay Hour','GPS Signal Loss','Outside Location 1','Outside Location 2']}
   rows={rows.map(row=>[
    row.date,row.vehicleNumber,row.plantStayHour||'-',row.outsideStayHour||'-',
    row.gpsSignalLoss,row.outsideLocation1||'-',row.outsideLocation2||'-'
   ])}
  />}
 </>
}

function Gps(){
 const {user}=useAuth();
 const canManage=canEdit(user,'gpsTrack');
 const canTrack=canView(user,'gpsTrack');
 const [tab,setTab]=useState('tracking'); const [data,setData]=useState({live:[],registeredVehicles:[],summary:{},syncStatus:{},providerStatuses:[]});const [selected,setSelected]=useState(null);const [search,setSearch]=useState('');const [running,setRunning]=useState('');const [provider,setProvider]=useState('');const [pageLoading,setPageLoading]=useState(true);const [pageError,setPageError]=useState(null);
 const gpsLocationBatch=useLocationBatch(tab==='tracking',data.live);
 const [settings,setSettings]=useState({});const [providerSettings,setProviderSettings]=useState([]);const [runningFile,setRunningFile]=useState(null);const [stoppedFile,setStoppedFile]=useState(null);const [saving,setSaving]=useState(false);const [shareUrl,setShareUrl]=useState('');
 const [syncing,setSyncing]=useState(false);const [syncCountdown,setSyncCountdown]=useState('--:--:--');
 const load=async()=>{try{const [r,s,p]=await Promise.all([axios.get('/tracking'),axios.get('/settings'),axios.get('/gps/settings')]);setData({...r.data,serverClockOffsetMs:getServerClockOffset(r.data.syncStatus?.serverTime)});setSelected(current=>current?r.data.live.find(v=>v.vehicleNumber===current.vehicleNumber)||null:null);setSettings(s.data);setProviderSettings(p.data);setPageError(null)}catch(e){setPageError(e);showToast('Failed to load GPS data','error')}finally{setPageLoading(false)}};
 useEffect(()=>{
  load();
  const interval=setInterval(load,60000);
  const syncComplete=()=>load();
  window.addEventListener('gps-sync-complete',syncComplete);
  return()=>{clearInterval(interval);window.removeEventListener('gps-sync-complete',syncComplete)};
 },[]);
 useEffect(()=>{
  const target=data.syncStatus?.nextSyncAt;
  if(!target){setSyncCountdown('--:--:--');return}
  const tick=()=>{
   setSyncCountdown(formatCountdown(target,data.serverClockOffsetMs));
  };
  tick();
  const interval=setInterval(tick,1000);
  return()=>clearInterval(interval);
 },[data.syncStatus?.nextSyncAt,data.serverClockOffsetMs]);
 const manualSync=async()=>{
  if(syncing||data.syncStatus?.isSyncing){
   showToast('A GPS synchronization is already running. Please wait for it to finish.','error');
   return;
  }
  setSyncing(true);
  try{
   const response=await axios.post('/sync');
   const result=isRecordResponse(response.data)?response.data:{};
   const succeeded=isGpsSyncSuccessful(result);
   const message=succeeded
    ?`GPS sync successful: ${Number(result.totalVehiclesSynced)||0} vehicle(s) synchronized.${gpsSyncSummaryText(result.syncSummary)?` ${gpsSyncSummaryText(result.syncSummary)}.`:''}`
    :getErrorMessage(result,'GPS synchronization did not complete');
   showToast(message,succeeded?'success':'error');
  }catch(error){
   showToast(getErrorMessage(error,'GPS synchronization did not complete'),'error');
  }finally{
   await load();
   window.dispatchEvent(new CustomEvent('gps-sync-complete'));
   setSyncing(false);
  }
 };
 const share=async(v)=>{try{const r=await axios.post('/share',{vehicleNumber:v.vehicleNumber});setShareUrl(location.origin+r.data.url);showToast('Share link created')}catch(e){showToast(e.response?.data?.error||'Share failed','error')}};
 const copyShareLink=async()=>{try{await navigator.clipboard.writeText(shareUrl);showToast('Share link copied')}catch{showToast('Copy is unavailable; select and copy the link','error')}};
 const saveIcons=async()=>{setSaving(true);const fd=new FormData();if(runningFile)fd.append('running',runningFile);if(stoppedFile)fd.append('stopped',stoppedFile);try{await axios.post('/settings/icons',fd);showToast('Icons saved');load()}catch(e){showToast(e.response?.data?.error||'Icon upload failed','error')}finally{setSaving(false)}};
 const saveProviderSettings=async setting=>{setSaving(true);try{const response=await axios.put('/gps/settings/'+setting.provider,{enabled:setting.enabled});setProviderSettings(items=>items.map(item=>item.provider===setting.provider?response.data:item));showToast(`${setting.provider} settings saved`)}catch(error){showToast(error.response?.data?.error||`${setting.provider} settings could not be saved`,'error')}finally{setSaving(false)}};
 const providerStatuses=Array.isArray(data.providerStatuses)?data.providerStatuses:[];
 const providerHealth=['Wheelseye','FleetX'].map(name=>({
  name,
  count:data.live.filter(vehicle=>vehicle.provider===name).length,
  missing:data.live.filter(vehicle=>vehicle.provider===name&&vehicle.noGpsData),
  status:providerStatuses.find(item=>item.provider===name)||{provider:name,status:'Disconnected',message:`${name==='FleetX'?'FleetX':'WheelsEye'} has not completed a successful sync yet.`}
 }));
 const live=data.live.filter(v=>(!provider||v.provider===provider)&&(!search||v.vehicleNumber.includes(search))&&
  (!running||(running==='running'?v.runningStatus==='Moving':running==='idle'?v.runningStatus==='Idle':v.runningStatus==='Stopped')));
 const syncStatus=data.syncStatus||{};
 if(pageLoading)return <Skeleton/>;
 if(pageError)return <ErrorPage title="Cannot reach server" details={pageError.message} onRetry={load}/>;
 return <><div className="page-head"><div><p className="eyebrow">Live operations</p><h1>GPS Track</h1></div><div className="sync-controls">{canManage&&<AnimatedButton variant="green" loading={syncing} disabled={syncing||syncStatus.isSyncing} onClick={manualSync}><RefreshCw size={17}/> Sync Now</AnimatedButton>}<AnimatedButton variant="ghost" onClick={load}><RefreshCw size={17}/> Refresh</AnimatedButton></div></div><div className="tabs"><AnimatedButton variant={tab==='tracking'?'blue':'ghost'} onClick={()=>setTab('tracking')}>Tracking</AnimatedButton><AnimatedButton variant={tab==='history'?'blue':'ghost'} onClick={()=>setTab('history')}>History</AnimatedButton>{canManage&&<AnimatedButton variant={tab==='setting'?'blue':'ghost'} onClick={()=>setTab('setting')}>Setting</AnimatedButton>}</div>
 {tab==='tracking'?<>
 <div className="gps-provider-status-grid" aria-label="GPS provider status">
  {providerHealth.map(item=><section className={`gps-provider-status ${item.status.status==='Error'?'has-error':''}`} key={item.name} aria-label={`${item.name} status`}>
   <div className="gps-provider-status-heading"><h2>{item.name==='FleetX'?'FleetX':'WheelsEye'}</h2><strong>{item.count} vehicle(s){item.status.vehiclesReceived>item.count?` · ${item.status.vehiclesReceived} received`:''}</strong></div>
   <p role={item.status.status==='Error'||item.missing.length?'alert':'status'}>{item.status.status==='Error'?item.status.message:item.status.message||item.status.status}</p>
   {item.status.status==='Error'&&item.status.lastSuccessTime&&<small>Last successful sync: {fmtIst(item.status.lastSuccessTime)}. Existing records are marked stale where applicable.</small>}
   {item.missing.length>0&&<p role="alert">{item.name==='FleetX'?'FleetX':'WheelsEye'} has no GPS data for registered vehicle(s): {item.missing.map(vehicle=>vehicle.vehicleNumber).join(', ')}.</p>}
   {item.status.registrationError&&<p role="alert">{item.status.registrationError}</p>}
   {item.status.lastAttemptTime&&<small>Last attempt: {fmtIst(item.status.lastAttemptTime)}</small>}
  </section>)}
 </div>
 <div className="gps-sync-status">
  <div><small>Next Sync</small><b>{syncCountdown}</b></div>
  <div><small>Last Sync Result</small><b>{gpsSyncStatusLabel(syncStatus)}</b></div>
  <div><small>Last Successful Sync (IST)</small><b>{fmtIst(syncStatus.lastSuccessfulSyncAt)}</b></div>
  <div><small>Last Manual Sync (IST)</small><b>{fmtIst(syncStatus.lastManualSyncAt)}</b></div>
  <div><small>Total Vehicles Synced</small><b>{syncStatus.totalVehiclesSynced||0}</b></div>
  <div><small>Sync errors</small><b>{syncStatus.failedVehicleCount||0}</b></div>
  <div><small>GPS Data Last Updated (IST)</small><b>{fmtIst(syncStatus.gpsDataLastUpdated)}</b></div>
 </div>
 <div className="gps-stats">{[['Registered',data.registeredCount||0],['Moving',data.summary?.moving||0],['Stopped',data.summary?.stopped||0],['IGN ON',data.summary?.ignitionOn||0],['IGN OFF',data.summary?.ignitionOff||0],['No GPS data',data.summary?.notResponding||0]].map(([label,value])=><div className="gps-stat" key={label}><small>{label}</small><b>{value}</b></div>)}</div>
 <div className="gps-layout"><div className="gps-map"><OpenStreetMap vehicles={live} selectedVehicleNumber={selected?.vehicleNumber} searchQuery={search} onSelect={setSelected} settings={settings}/></div>
 <div className="gps-list">
  <div className="filters"><div className="search-box"><Search/><input placeholder="Search" value={search} onChange={e=>setSearch(e.target.value.toUpperCase())}/></div><select value={provider} onChange={e=>setProvider(e.target.value)} aria-label="Filter by GPS provider"><option value="">All providers ({data.live.length})</option>{providerHealth.map(item=><option key={item.name} value={item.name}>{item.name==='FleetX'?'FleetX':'WheelsEye'} ({item.count})</option>)}</select><select value={running} onChange={e=>setRunning(e.target.value)}><option value="">Running Status</option><option value="running">Moving</option><option value="idle">Idle</option><option value="stopped">Stopped / Parked</option></select></div>
  <Table headers={['Vehicle','Provider','Fleet Type','Running','IGN','Speed','GPS data','Full address','Latitude','Longitude','Street / Plot','Sector','Nearest location','Distance','City / Village','District','Division','PIN Code','State','Country','Location provider','Nearby provider','Last updated','Driver',...(canTrack?['Track Now']:[]),...(canManage?['Share']:[])]} rows={live.map(v=>{
   const resolved=gpsLocationBatch.items[v.vehicleId];
   const ignition=getIgnitionStatus(v.ignitionStatus??v.ignition);
   const ignitionText=ignition==='UNKNOWN'?'N/A':ignition;
   const runningText=!v.runningStatus||v.runningStatus==='Unknown'?'N/A':v.runningStatus;
   return [<button className="vehicle-select" onClick={()=>setSelected(v)}>{v.vehicleNumber}</button>,v.provider==='FleetX'?'FleetX':v.provider==='Wheelseye'?'WheelsEye':v.provider||'N/A',v.fleetType||'-',runningText,<span className={`ignition ${ignition==='ON'?'on':ignition==='OFF'?'off':''}`}>{ignitionText}</span>,speedText(v),v.noGpsData?'No GPS data':v.stale?'Stale':'Live',<LocationText
    location={resolved?.location||v.location} current={resolved?.addressIsCurrent??v.addressIsCurrent}
    lat={resolved?.lat??v.lat} lng={resolved?.lng??v.lng} map={resolved?.map}
    vehicleId={v.vehicleId} loading={gpsLocationBatch.isLoading(v)}
   />,formatCoordinate(resolved?.lat??v.lat),formatCoordinate(resolved?.lng??v.lng),
   [resolved?.street??v.street,resolved?.plotNumber??v.plotNumber??v.houseNumber].filter(Boolean).join(' / ')||'N/A',
   resolved?.sector||v.sector||'N/A',
   resolved?.nearestLocation||v.nearestLocation||'N/A',
   (resolved?.nearestLocationDistanceMeters??v.nearestLocationDistanceMeters)!=null
    ?`${resolved?.nearestLocationDistanceMeters??v.nearestLocationDistanceMeters} m`:'N/A',
   resolved?.cityOrVillage||v.cityOrVillage||v.city||'N/A',
   resolved?.district||v.district||'N/A',resolved?.division||v.division||'N/A',
   resolved?.pincode||v.pincode||'N/A',resolved?.state||v.state||'N/A',
   resolved?.country||v.country||'N/A',
   resolved?.geocodingProvider||v.geocodingProvider||'N/A',
   resolved?.nearbyProvider||v.nearbyProvider||'N/A',
   fmt(v.gpsTime),v.driverName||v.driver||'-',
   ...(canTrack?[<AnimatedButton key={`track-${v.vehicleNumber}`} variant="blue" disabled={v.noGpsData} onClick={()=>window.open(`/live-tracking/${encodeURIComponent(v.vehicleId)}`,'_blank','noopener,noreferrer')}>Track Now</AnimatedButton>]:[]),
   ...(canManage?[<AnimatedButton key={`share-${v.vehicleNumber}`} variant="blue" disabled={v.noGpsData} onClick={()=>share(v)}><Share2 size={16}/></AnimatedButton>]:[])];
  })}/>
 </div></div>
 <div className="gps-attribution">Offline postal-code location data: GeoNames (CC BY 4.0).</div>
 </>:tab==='history'?<HistoryTab vehicles={data.registeredVehicles||[]}/>:canManage&&tab==='setting'?<div className="icon-settings">
 <section className="gps-provider-settings"><h2>GPS provider settings</h2>{providerSettings.map(item=><div className="gps-provider-setting" key={item.provider}>
  <h3>{item.provider}</h3>
  <label><input type="checkbox" checked={item.enabled} onChange={event=>setProviderSettings(current=>current.map(setting=>setting.provider===item.provider?{...setting,enabled:event.target.checked}:setting))}/> Enabled</label>
  <p>Connection configuration is managed securely by the server.</p>
  <AnimatedButton variant="blue" loading={saving} onClick={()=>saveProviderSettings(item)}>Save provider settings</AnimatedButton>
 </div>)}</section>
 <IconUploader title="Running Vehicle icon" file={runningFile} setFile={setRunningFile} preview={settings.runningIcon}/><IconUploader title="Stopped Vehicle icon" file={stoppedFile} setFile={setStoppedFile} preview={settings.stoppedIcon}/><div className="modal-actions"><AnimatedButton variant="red" onClick={()=>{setRunningFile(null);setStoppedFile(null)}}>Reset</AnimatedButton><AnimatedButton variant="green" loading={saving} onClick={saveIcons}>Save icons</AnimatedButton></div></div>:<HistoryTab vehicles={data.registeredVehicles||[]}/>}
 <Modal open={Boolean(shareUrl)} onClose={()=>setShareUrl('')} title="Vehicle Share Link"><label className="plant-field">Share link<input value={shareUrl} readOnly onFocus={event=>event.target.select()}/></label><div className="modal-actions"><AnimatedButton variant="green" onClick={copyShareLink}>Copy Link</AnimatedButton><AnimatedButton variant="red" onClick={()=>setShareUrl('')}>Close</AnimatedButton></div></Modal>
 </>
}
function LiveTrackingPage(){
 const {vehicleId}=useParams();
 const {user}=useAuth();
 const canShare=canEdit(user,'gpsTrack');
 const [data,setData]=useState(null);
 const [pageLoading,setPageLoading]=useState(true);
 const [refreshing,setRefreshing]=useState(false);
 const [pageError,setPageError]=useState(null);
 const [shareDialog,setShareDialog]=useState(null);
 const [shareLoading,setShareLoading]=useState(false);
 const [isFullscreen,setIsFullscreen]=useState(false);
 const [mapSettings,setMapSettings]=useState({});
 const [mapSettingsError,setMapSettingsError]=useState('');
 const inFlight=useRef(false);
 const shareInFlight=useRef(false);
 const shareRecord=useRef(null);
 const shareInput=useRef(null);
 const mapFrame=useRef(null);

 useEffect(()=>{
  let active=true;
  let loading=false;
  const loadMapSettings=async()=>{
   if(loading)return;
   loading=true;
   try{
    const response=await axios.get('/settings');
    if(active){setMapSettings(response.data||{});setMapSettingsError('')}
   }catch(error){
    if(active)setMapSettingsError(getErrorMessage(error,'Unable to refresh icon settings'));
   }finally{loading=false}
  };
  const refreshOnVisible=()=>{if(!document.hidden)loadMapSettings()};
  loadMapSettings();
  const interval=window.setInterval(loadMapSettings,60000);
  document.addEventListener('visibilitychange',refreshOnVisible);
  return()=>{
   active=false;
   window.clearInterval(interval);
   document.removeEventListener('visibilitychange',refreshOnVisible);
  };
 },[]);

 const load=useCallback(async()=>{
  if(inFlight.current)return {busy:true};
  inFlight.current=true;
  setRefreshing(true);
  try{
   const response=await axios.get('/tracking/vehicles/'+encodeURIComponent(vehicleId));
   setData(response.data);
   setPageError(null);
   return {data:response.data};
  }catch(error){
   setPageError(error);
   return {error};
  }finally{
   inFlight.current=false;
   setPageLoading(false);
   setRefreshing(false);
  }
 },[vehicleId]);

 useEffect(()=>{
  let cancelled=false;
  let timer=null;
  let generation=0;
  const refreshOnSchedule=async()=>{
   const current=++generation;
   const result=await load();
   if(cancelled||current!==generation)return;
   let delay=15000;
   if(result.data){
    const status=result.data.syncStatus||{};
    const serverTime=Date.parse(status.serverTime);
    const nextSync=Date.parse(status.nextAutoSyncAt);
    if(!status.autoSyncActive)delay=60000;
    else if(status.isSyncing)delay=5000;
    else if(Number.isFinite(serverTime)&&Number.isFinite(nextSync)){
     const untilSync=nextSync-serverTime;
     delay=untilSync>1000?untilSync+2000:5000;
    }else delay=60000;
   }else if(result.busy)delay=3000;
   timer=window.setTimeout(()=>{
    if(current===generation)refreshOnSchedule();
   },Math.max(1000,delay));
  };
  const refreshNow=()=>{
   if(document.hidden)return;
   generation++;
   if(timer)window.clearTimeout(timer);
   refreshOnSchedule();
  };
  refreshOnSchedule();
  document.addEventListener('visibilitychange',refreshNow);
  window.addEventListener('gps-sync-complete',refreshNow);
  return()=>{
   cancelled=true;
   generation++;
   if(timer)window.clearTimeout(timer);
   document.removeEventListener('visibilitychange',refreshNow);
   window.removeEventListener('gps-sync-complete',refreshNow);
  };
 },[load]);

 useEffect(()=>{
  const syncFullscreen=()=>setIsFullscreen(Boolean(document.fullscreenElement&&mapFrame.current===document.fullscreenElement));
  document.addEventListener('fullscreenchange',syncFullscreen);
  return()=>document.removeEventListener('fullscreenchange',syncFullscreen);
 },[]);

 const shareLocation=useCallback(async()=>{
  if(!canShare){showToast('GPS Track edit permission is required to share a location','error');return}
  if(!data?.vehicle||!hasValidTrackingCoordinates(data.gps)){showToast('GPS coordinates are unavailable to share','error');return}
  const existing=shareRecord.current;
  if(existing?.vehicleId===data.vehicle.id&&Date.parse(existing.expiresAt)>Date.now()){
   setShareDialog(existing);
   return;
  }
  if(shareInFlight.current)return;
  shareInFlight.current=true;
  setShareLoading(true);
  try{
   const response=await axios.post(`/tracking/vehicles/${encodeURIComponent(data.vehicle.id)}/share`);
   const record={
    vehicleId:data.vehicle.id,vehicleNumber:data.vehicle.vehicleNumber,
    gpsTime:data.gps.gpsTime,url:new URL(response.data.url,window.location.origin).href,
    expiresAt:response.data.expiresAt
   };
   shareRecord.current=record;
   setShareDialog(record);
   showToast('Secure location link created');
  }catch(error){
   showToast(error.response?.data?.error||'Could not create a location link','error');
  }finally{
   shareInFlight.current=false;
   setShareLoading(false);
  }
 },[canShare,data]);

 const copyShareLink=async()=>{
  if(!shareDialog)return;
  try{
   if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(shareDialog.url);
   else{
    shareInput.current?.focus();
    shareInput.current?.select();
    if(!document.execCommand('copy'))throw new Error('Clipboard access is unavailable');
   }
   showToast('Location link copied');
  }catch{
   shareInput.current?.focus();
   shareInput.current?.select();
   showToast('Select the link and copy it','error');
  }
 };

 const nativeShare=async()=>{
  if(!shareDialog||typeof navigator.share!=='function')return;
  try{
   await navigator.share({
    title:`${shareDialog.vehicleNumber} location`,
    text:`Latest GPS update: ${shareDialog.gpsTime?fmtIst(shareDialog.gpsTime):'Not Available'}`,
    url:shareDialog.url
   });
  }catch(error){
   if(error.name!=='AbortError')showToast('Native sharing failed','error');
  }
 };

 const openDirections=useCallback(()=>{
  if(!hasValidTrackingCoordinates(data?.gps)){showToast('Vehicle coordinates are unavailable','error');return}
  const lat=Number(data?.gps?.lat),lng=Number(data?.gps?.lng);
  const destination=`${lat},${lng}`;
  const makeUrl=start=>`https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${encodeURIComponent(start?`${start};${destination}`:`;${destination}`)}`;
  const tab=window.open('about:blank','_blank');
  if(!tab){showToast('Allow popups to open directions','error');return}
  tab.opener=null;
  const fallback=()=>{
   tab.location.replace(makeUrl(''));
   showToast('Starting location unavailable; choose one in OpenStreetMap','error');
  };
  if(!navigator.geolocation){fallback();return}
  try{
   navigator.geolocation.getCurrentPosition(position=>{
    const start=`${position.coords.latitude},${position.coords.longitude}`;
    tab.location.replace(makeUrl(start));
   },fallback,{enableHighAccuracy:false,timeout:8000,maximumAge:60000});
  }catch{fallback()}
 },[data]);

 const toggleFullscreen=async()=>{
  try{
   if(document.fullscreenElement)await document.exitFullscreen();
   else if(mapFrame.current?.requestFullscreen)await mapFrame.current.requestFullscreen();
   else showToast('Fullscreen is not supported by this browser','error');
  }catch{showToast('Could not change fullscreen mode','error')}
 };

 const vehicle=data?.vehicle;
 const gps=data?.gps;
 const gpsStatus=!gps?'GPS data unavailable':gps.stale?'Stale GPS data':'GPS data current';
 if(pageLoading&&!data)return <div className="live-tracking-loading"><Skeleton/></div>;
 if(pageError&&!data)return <div className="live-tracking-error"><ErrorPage title="Vehicle tracking unavailable" details={pageError.message} onRetry={load}/></div>;
 return <main className="live-tracking-page">
  <header className="live-tracking-header">
   <a className="live-tracking-brand" href="/dashboard">SIKKA FLEET</a>
   <div className="live-tracking-heading"><small>Live vehicle tracking</small><h1>{vehicle?.vehicleNumber||'Vehicle'}</h1></div>
   <div className="live-tracking-status">
    <span className={gps?.stale?'is-stale':gps?'is-current':'is-unavailable'} role="status">{gpsStatus}</span>
    <small>Last GPS update: {gps?.gpsTime?fmtIst(gps.gpsTime):'Not Available'}</small>
    <small>Last successful sync: {data?.syncStatus?.lastSuccessfulSyncAt?fmtIst(data.syncStatus.lastSuccessfulSyncAt):'Not Available'}</small>
   </div>
   <AnimatedButton variant="ghost" loading={refreshing} onClick={load}><RefreshCw size={17}/> Refresh</AnimatedButton>
  </header>
  {(pageError&&data||mapSettingsError)&&<div className="live-tracking-warning" role="alert">{pageError&&data&&<div>Could not refresh location. Showing the last available GPS data.</div>}{mapSettingsError&&<div>Could not refresh GPS Track icon settings ({mapSettingsError}). Keeping the last available icon configuration.</div>}</div>}
  <section className="live-map-frame" ref={mapFrame}>
   <LiveTrackingMap vehicleNumber={vehicle?.vehicleNumber} gps={gps} settings={mapSettings} canShare={canShare} onShare={shareLocation} onDirections={openDirections} isFullscreen={isFullscreen} onToggleFullscreen={toggleFullscreen}/>
  </section>
  <Modal open={!!shareDialog} onClose={()=>setShareDialog(null)} title="Share Vehicle Location" size="sm">
   <label className="plant-field">Secure link<input ref={shareInput} value={shareDialog?.url||''} readOnly onFocus={event=>event.target.select()}/></label>
   <p className="live-share-note">The secure link expires at {shareDialog?.expiresAt?fmtIst(shareDialog.expiresAt):'Not Available'}. The page shows the location timestamp.</p>
   <div className="modal-actions">
    <AnimatedButton variant="blue" onClick={copyShareLink}><Copy size={16}/> Copy</AnimatedButton>
    {typeof navigator.share==='function'&&<AnimatedButton variant="green" onClick={nativeShare}><Share2 size={16}/> Share</AnimatedButton>}
    <AnimatedButton variant="ghost" loading={shareLoading} onClick={()=>setShareDialog(null)}>Close</AnimatedButton>
   </div>
  </Modal>
 </main>;
}

function LiveTrackingMap({vehicleNumber,gps,settings,canShare,onShare,onDirections,isFullscreen,onToggleFullscreen}){
 const container=useRef(null);
 const mapRef=useRef(null);
 const markerRef=useRef(null);
 const previousPosition=useRef(null);
 const centered=useRef(false);
 const centeredVehicle=useRef('');
 const [tileError,setTileError]=useState(false);

 useEffect(()=>{
  if(!container.current)return;
  const map=L.map(container.current,{center:LIVE_TRACKING_DEFAULT_CENTER,zoom:LIVE_TRACKING_DEFAULT_ZOOM,scrollWheelZoom:true});
  const standard=L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{
   maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
  });
  const humanitarian=L.tileLayer('https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',{
   maxZoom:19,attribution:'&copy; OpenStreetMap contributors, Humanitarian style hosted by OpenStreetMap France'
  });
  standard.addTo(map);
  L.control.layers({'OpenStreetMap':standard,'OpenStreetMap Humanitarian':humanitarian},null,{collapsed:true}).addTo(map);
  standard.on('tileerror',()=>setTileError(true));
  humanitarian.on('tileerror',()=>setTileError(true));
  mapRef.current=map;
  const resizeObserver=typeof ResizeObserver==='undefined'?null:new ResizeObserver(()=>map.invalidateSize());
  resizeObserver?.observe(container.current);
  const resize=setTimeout(()=>map.invalidateSize(),100);
  return()=>{
   clearTimeout(resize);
   resizeObserver?.disconnect();
   markerRef.current?.remove();
   markerRef.current=null;
   map.remove();
   mapRef.current=null;
  };
 },[]);

 useEffect(()=>{
  const map=mapRef.current;
  if(!map)return;
  const lat=Number(gps?.lat),lng=Number(gps?.lng);
  const valid=hasValidTrackingCoordinates(gps);
  if(!valid){
   markerRef.current?.remove();
   markerRef.current=null;
   previousPosition.current=null;
   centered.current=false;
   centeredVehicle.current=vehicleNumber||'';
   map.setView(LIVE_TRACKING_DEFAULT_CENTER,LIVE_TRACKING_DEFAULT_ZOOM,{animate:false});
   return;
  }
  if(centeredVehicle.current!==vehicleNumber){
   centered.current=false;
   centeredVehicle.current=vehicleNumber||'';
   previousPosition.current=null;
  }
  const position=[lat,lng];
  const icon=vehicleMapIcon(gps,settings);
  const popup=createLiveTrackingPopup({vehicleNumber,gps,canShare,onShare,onDirections});
  let marker=markerRef.current;
  if(!marker){
   marker=L.marker(position,{icon,title:vehicleNumber||'Vehicle',alt:vehicleNumber||'Vehicle'}).addTo(map);
   marker.bindPopup(popup,{maxWidth:300});
   const tooltip=document.createElement('span');
   tooltip.textContent=vehicleNumber||'Vehicle';
   marker.bindTooltip(tooltip,{direction:'top',offset:[0,-20]});
   markerRef.current=marker;
  }else{
   marker.setLatLng(position);
   marker.setIcon(icon);
   marker.setPopupContent(popup);
  }
  const moved=!previousPosition.current||previousPosition.current[0]!==lat||previousPosition.current[1]!==lng;
  if(!centered.current){
   map.setView(position,15,{animate:false});
   marker.openPopup();
   centered.current=true;
  }else if(moved){
   map.panTo(position,{animate:true});
  }
  previousPosition.current=position;
 },[vehicleNumber,gps,settings,canShare,onShare,onDirections]);

 useEffect(()=>{
  const timeout=setTimeout(()=>mapRef.current?.invalidateSize(),100);
  return()=>clearTimeout(timeout);
 },[isFullscreen]);

 const centerOnVehicle=()=>{
  if(!hasValidTrackingCoordinates(gps))return;
  mapRef.current?.setView([Number(gps.lat),Number(gps.lng)],Math.max(mapRef.current.getZoom(),15),{animate:true});
  markerRef.current?.openPopup();
 };
 const coordinatesAvailable=hasValidTrackingCoordinates(gps);
 return <div className="live-map-canvas">
  <div ref={container} className="live-map-leaflet" role="application" aria-label="Live vehicle location map"/>
  <div className="live-map-controls">
   <button type="button" onClick={centerOnVehicle} disabled={!coordinatesAvailable} aria-label="Center on vehicle" title="Center on vehicle"><LocateFixed size={19}/></button>
   <button type="button" onClick={onToggleFullscreen} aria-label={isFullscreen?'Exit fullscreen':'Fullscreen map'} title={isFullscreen?'Exit fullscreen':'Fullscreen map'}>{isFullscreen?<Minimize2 size={19}/>:<Maximize2 size={19}/>}</button>
  </div>
  {tileError&&<div className="live-map-status">Map tiles are temporarily unavailable.</div>}
  {!coordinatesAvailable&&<div className="live-map-status">No valid GPS coordinates are currently available.</div>}
 </div>;
}

function hasValidTrackingCoordinates(gps){
 if(gps?.lat==null||gps?.lng==null||gps.lat===''||gps.lng==='')return false;
 const lat=Number(gps.lat),lng=Number(gps.lng);
 return Number.isFinite(lat)&&Number.isFinite(lng)&&lat>=-90&&lat<=90&&lng>=-180&&lng<=180;
}

function createLiveTrackingPopup({vehicleNumber,gps,canShare,onShare,onDirections}){
 const content=document.createElement('div');
 content.className='live-tracking-popup';
 const title=document.createElement('strong');
 title.textContent=vehicleNumber||'Not Available';
 content.appendChild(title);
 const addLine=(label,value)=>{
  const line=document.createElement('div');
  line.className='live-popup-line';
  const name=document.createElement('b');
  name.textContent=`${label}: `;
  const text=document.createElement('span');
  text.textContent=value||'Not Available';
  line.append(name,text);
  content.appendChild(line);
 };
 addLine('Vehicle Number',vehicleNumber||'Not Available');
 addLine('Human Readable Location',gps?.location||(hasValidTrackingCoordinates(gps)?formatCoordinates(gps.lat,gps.lng):'Not Available'));
 if(hasValidTrackingCoordinates(gps))addLine('GPS',formatCoordinates(gps.lat,gps.lng));
 if(gps?.location&&!gps.addressIsCurrent)addLine('Address status','Last resolved; may be outdated');
 if(hasValidTrackingCoordinates(gps)){
  const mapLink=document.createElement('a');
  mapLink.className='location-map-link';
  mapLink.href=`https://www.google.com/maps?q=${gps.lat},${gps.lng}`;
  mapLink.target='_blank';
  mapLink.rel='noreferrer';
  mapLink.textContent='Open map';
  content.appendChild(mapLink);
 }
 addLine('IGN Status',gps?.ignition==null||gps.ignition===''?'Not Available':String(gps.ignition));
 const displayedSpeed=speedText(gps);
 addLine('Speed',displayedSpeed==='N/A'?'Not Available':String(displayedSpeed));
 addLine('Last GPS Update',gps?.gpsTime?fmtIst(gps.gpsTime):'Not Available');
 if(gps?.stale)addLine('GPS status','Stale - not current');
 const actions=document.createElement('div');
 actions.className='live-popup-actions';
 const addAction=(label,icon,callback,disabled=false)=>{
  const button=document.createElement('button');
  button.type='button';
  button.className='live-popup-action';
  button.setAttribute('aria-label',label);
  button.title=label;
  button.disabled=disabled;
  button.innerHTML=`${icon}<span>${label}</span>`;
  button.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();callback()});
  actions.appendChild(button);
 };
 const shareIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5M5 12v7h14v-7"/></svg>';
 const directionsIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 11 19-8-8 19-2-8-9-3Z"/></svg>';
 const validCoordinates=hasValidTrackingCoordinates(gps);
 addAction('Share Location',shareIcon,onShare,!canShare||!hasValidTrackingCoordinates(gps));
 addAction('Directions',directionsIcon,onDirections,!validCoordinates);
 content.appendChild(actions);
 return content;
}

function HistoryTab({vehicles}){
 const initialTo=new Date();
 const initialFrom=new Date(initialTo.getTime()-24*60*60*1000);
 const localInput=d=>{const x=new Date(d.getTime()-d.getTimezoneOffset()*60000);return x.toISOString().slice(0,16)};
 const [provider,setProvider]=useState('Wheelseye');
 const [vehicleNumber,setVehicleNumber]=useState('');
 const [from,setFrom]=useState(localInput(initialFrom));
 const [to,setTo]=useState(localInput(initialTo));
 const [rows,setRows]=useState([]);
 const [loading,setLoading]=useState(false);
 const available=vehicles.filter(v=>v.provider===provider);
 const changeProvider=value=>{setProvider(value);setVehicleNumber('');setRows([])};
 const search=async e=>{
  e.preventDefault();setLoading(true);setRows([]);
  try{
   const rangeStart=new Date(from),rangeEnd=new Date(to);
   let results;
   if(provider==='FleetX'){
    const ranges=[];
    let dayStart=Date.UTC(rangeStart.getUTCFullYear(),rangeStart.getUTCMonth(),rangeStart.getUTCDate());
    while(dayStart<=rangeEnd.getTime()){
     const nextDay=dayStart+24*60*60*1000;
     ranges.push({
      from:new Date(Math.max(rangeStart.getTime(),dayStart)).toISOString(),
      to:new Date(Math.min(rangeEnd.getTime(),nextDay-1)).toISOString()
     });
     dayStart=nextDay;
    }
    results=new Array(ranges.length);
    let nextRange=0;
    const worker=async()=>{
     while(nextRange<ranges.length){
      const index=nextRange++;
      const response=await axios.get('/history/search',{params:{
       provider,vehicleNumber,...ranges[index]
      }});
      results[index]=response.data;
     }
    };
    await Promise.all(Array.from({length:Math.min(4,ranges.length)},worker));
    const combined=new Map();
    for(const row of results.flat()){
     combined.set(`${row.vehicleNumber}:${new Date(row.gpsTime).getTime()}`,row);
    }
    results=[...combined.values()].sort((a,b)=>new Date(a.gpsTime)-new Date(b.gpsTime));
   }else{
    const response=await axios.get('/history/search',{params:{
     provider,vehicleNumber,from:rangeStart.toISOString(),to:rangeEnd.toISOString()
    }});
    results=response.data;
   }
   setRows(results);showToast(`${results.length} history record(s) loaded`);
  }catch(error){showToast(error.response?.data?.error||'History request failed','error')}
  finally{setLoading(false)}
 };
 const exportCsv=()=>{
  if(!rows.length)return showToast('No history data to export','error');
  const fields=['gpsTime','vehicleNumber','provider','location','lat','lng','speed','ignition','driverName'];
  const escape=value=>`"${String(value??'').replace(/"/g,'""')}"`;
  const content=[fields.join(','),...rows.map(row=>fields.map(k=>escape(k==='location'?row.location:row[k])).join(','))].join('\r\n');
  const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download=`${vehicleNumber}-gps-history.csv`;a.click();URL.revokeObjectURL(url);
 };
 return <section className="history-panel">
  <form className="history-filters" onSubmit={search}>
   <label>Provider<select value={provider} onChange={e=>changeProvider(e.target.value)}><option value="Wheelseye">WheelsEye</option><option value="FleetX">FleetX</option></select></label>
   <label>Vehicle<select value={vehicleNumber} onChange={e=>setVehicleNumber(e.target.value)} required><option value="">Select vehicle</option>{available.map(v=><option key={v.vehicleNumber} value={v.vehicleNumber}>{v.vehicleNumber}</option>)}</select></label>
   <label>From<input type="datetime-local" value={from} max={to} onChange={e=>setFrom(e.target.value)} required/></label>
   <label>To<input type="datetime-local" value={to} max={localInput(new Date())} onChange={e=>setTo(e.target.value)} required/></label>
   <AnimatedButton variant="blue" type="submit" loading={loading}>Search History</AnimatedButton>
  </form>
  <div className="history-map"><OpenStreetMap vehicles={rows} showRoute/></div>
  <div className="history-actions"><AnimatedButton variant="green" onClick={exportCsv} disabled={!rows.length}>Export Excel (CSV)</AnimatedButton><AnimatedButton variant="ghost" onClick={()=>window.print()} disabled={!rows.length}>Print / Save PDF</AnimatedButton></div>
  <Table headers={['GPS time','Vehicle','Provider','Readable Location','Latitude','Longitude','Speed','IGN','Driver']} rows={rows.map(r=>[fmt(r.gpsTime),r.vehicleNumber,r.provider==='FleetX'?'FleetX':r.provider==='Wheelseye'?'WheelsEye':r.provider,<LocationText location={r.location} current={r.addressIsCurrent} lat={r.lat} lng={r.lng}/>,formatCoordinate(r.lat),formatCoordinate(r.lng),speedText(r),ignitionText(r.ignitionStatus??r.ignition),r.driverName||'-'])}/>
 </section>
}
function IconUploader({title,file,setFile,preview}){return <div className="icon-card"><h3>{title}</h3><label className="upload-zone">{file?<img src={URL.createObjectURL(file)} alt="preview"/>:preview?<img src={preview} alt="preview"/>:<Truck/>}<input type="file" accept=".png,.svg,.webp" onChange={e=>setFile(e.target.files[0])}/></label><small>PNG, SVG or WebP - maximum 1 MB</small></div>}

function UsersPage(){
 const {user}=useAuth();
 const canManage=canEdit(user,'users');
 const isAdmin=isAdminUser(user);
 const canUseNotifications=isAdmin||Boolean(user?.notificationSettingsAccess);
 const [tab,setTab]=useState(isAdmin||canView(user,'users')?'users':'notifications');
 const [items,setItems]=useState([]);
 const [modal,setModal]=useState(false);
 const [edit,setEdit]=useState(null);
 const [deleteTarget,setDeleteTarget]=useState(null);
 const [deleteText,setDeleteText]=useState('');
 const [saving,setSaving]=useState(false);
 const [deleting,setDeleting]=useState(false);
 const [form,setForm]=useState({fullName:'',username:'',password:'',notificationSettingsAccess:false,permissions:createDefaultPermissions()});
 const [pageLoading,setPageLoading]=useState(true);
 const [pageError,setPageError]=useState(null);
 const editingSelf=Boolean(edit&&edit.username.toLowerCase()===user.username.toLowerCase());
 const load=async()=>{
  if(!canView(user,'users')&&!isAdmin){setItems([]);setPageLoading(false);setPageError(null);return;}
  setPageLoading(true);
  try{setItems((await axios.get('/users')).data);setPageError(null)}
  catch(error){setPageError(error);showToast(error.response?.data?.error||'Failed to load users','error')}
  finally{setPageLoading(false)}
 };
 useEffect(()=>{load()},[]);
 const open=u=>{
  if(u?.isAdmin)return;
  const permissions=createDefaultPermissions();
  for(const {key,label} of PERMISSION_PAGES){
   const saved=u?.permissions?.[key]??u?.permissions?.[label];
   if(typeof saved==='string'){
    const level=saved.toLowerCase();
    permissions[key]={view:key==='dashboard'||level==='view'||level==='edit',edit:level==='edit'};
   }else if(saved&&typeof saved==='object'){
    const editAccess=saved.edit===true;
    permissions[key]={view:key==='dashboard'||saved.view===true||editAccess,edit:editAccess,tabs:saved.tabs&&typeof saved.tabs==='object'?saved.tabs:permissions[key].tabs};
   }
  }
  permissions.dashboard.view=true;
  setEdit(u||null);
  setForm({fullName:u?.fullName||'',username:u?.username||'',password:'',notificationSettingsAccess:u?.notificationSettingsAccess===true,permissions});
  setModal(true);
 };
 const changeTabPermission=(key,tab,checked)=>{
  setForm(current=>{
   const tabs=current.permissions[key]?.tabs||Object.fromEntries(PAGE_TABS[key].map(name=>[name,{view:false,edit:false}]));
    const nextTabs={...tabs,[tab]:{view:checked,edit:checked}};
   const selected=Object.values(nextTabs).some(access=>access.view||access.edit);
   return {...current,permissions:{...current.permissions,[key]:{view:selected,edit:selected,tabs:nextTabs}}};
  });
 };
 const changePermission=(key,capability,checked)=>{
  if(key==='dashboard'&&capability==='view')return;
  setForm(current=>{
   const currentAccess=current.permissions[key];
   const next={...currentAccess,[capability]:checked};
   if(capability==='edit'&&checked)next.view=true;
   if(capability==='view'&&!checked)next.edit=false;
   if(key==='dashboard')next.view=true;
   return {...current,permissions:{...current.permissions,[key]:next}};
  });
 };
 const selectAll=capability=>setForm(current=>({
  ...current,
  permissions:Object.fromEntries(PERMISSION_PAGES.map(({key})=>{
   const access=current.permissions[key];
    if(PAGE_TABS[key]){
     const full={view:true,edit:true};
     const tabs=Object.fromEntries(PAGE_TABS[key].map(tab=>[tab,full]));
     return [key,{view:true,edit:true,tabs}];
    }
   if(capability==='edit')return [key,{view:true,edit:true}];
   return [key,{view:true,edit:access.edit}];
  }))
 }));
 const save=async()=>{
  if(saving)return;
  setSaving(true);
  const payload={fullName:form.fullName,username:form.username,password:form.password||undefined};
  if(isAdmin)payload.notificationSettingsAccess=form.notificationSettingsAccess;
  if(!editingSelf)payload.permissions=form.permissions;
  try{
   if(edit)await axios.put('/users/'+edit._id,payload);
   else await axios.post('/users',payload);
   showToast(edit?'User updated':'User created');
   setModal(false);
   await load();
  }catch(error){showToast(error.response?.data?.error||'Save failed','error')}
  finally{setSaving(false)}
 };
 const remove=u=>{if(canManage&&!u.isAdmin&&u.username.toLowerCase()!==user.username.toLowerCase()){setDeleteText('');setDeleteTarget(u)}};
 const confirmRemove=async()=>{
  if(!deleteTarget||deleting||deleteText!=='Delete')return;
  setDeleting(true);
  try{await axios.delete('/users/'+deleteTarget._id,{data:{confirmText:deleteText}});showToast('User deleted');setDeleteTarget(null);setDeleteText('');await load()}
  catch(error){showToast(error.response?.data?.error||'Delete failed','error')}
  finally{setDeleting(false)}
 };
 const toggle=async u=>{
  if(!canManage||u.isAdmin||u.username.toLowerCase()===user.username.toLowerCase())return;
  try{await axios.put('/users/'+u._id,{active:!u.active});showToast(u.active?'User deactivated':'User activated');await load()}
  catch(error){showToast(error.response?.data?.error||'Update failed','error')}
 };
 const strength=form.password.length>=12&&/[!@#$%^&*]/.test(form.password)?'Strong':form.password.length>=8?'Medium':form.password?'Weak':'';
 const permissionsReadOnly=editingSelf;
 const closeForm=()=>{if(!saving)setModal(false)};
 if(pageLoading)return <Skeleton/>;
 if(pageError)return <ErrorPage title="Cannot reach server" details={pageError.message} onRetry={load}/>;
 return <>
  <div className="page-head"><div><p className="eyebrow">Access control</p><h1>Users</h1></div>{canManage&&<AnimatedButton variant="green" onClick={()=>open()}><Plus/> Add User</AnimatedButton>}</div>
  <div className="tabs">
   {(isAdmin||canView(user,'users'))&&<AnimatedButton variant={tab==='users'?'blue':'ghost'} onClick={()=>setTab('users')}>Users</AnimatedButton>}
   {canUseNotifications&&<AnimatedButton variant={tab==='notifications'?'blue':'ghost'} onClick={()=>setTab('notifications')}>Notification Settings</AnimatedButton>}
  </div>
  {tab==='notifications'?<NotificationSettingsPage Modal={Modal} AnimatedButton={AnimatedButton} Table={Table} isAdmin={isAdmin}/>:<>
  <Table headers={['Full Name','Username','Status','Last login','Recent history','Permissions',...(canManage?['']:[])]} rows={items.map(u=>[
   u.fullName,u.username,<span className={`badge ${u.active?'active':'inactive'}`}>{u.active?'Active':'Inactive'}</span>,formatUserActivity(u.lastLogin),
   formatUserActivity(u.lastSeenAt),
   u.isAdmin?'Administrator':summarizePermissions(u.permissions),
   ...(canManage?[u.isAdmin?'-':<div className="row-actions" key="actions">
    <AnimatedButton variant="blue" onClick={()=>open(u)}><Edit3 size={16}/></AnimatedButton>
    {u.username.toLowerCase()!==user.username.toLowerCase()&&<><AnimatedButton variant={u.active?'orange':'green'} onClick={()=>toggle(u)}>{u.active?'Deactivate':'Activate'}</AnimatedButton><AnimatedButton variant="red" onClick={()=>remove(u)}><Trash2 size={16}/></AnimatedButton></>}
   </div>]:[])
  ])}/>
  </>}
  <Modal open={modal} onClose={closeForm} title={edit?'Edit User':'Add User'} size="lg" disableClose={saving}>
   <div className="form-grid">
    <label>Full Name<input value={form.fullName} onChange={event=>setForm({...form,fullName:event.target.value})}/></label>
    <label>Username<input value={form.username} disabled={!!edit} onChange={event=>setForm({...form,username:event.target.value})}/></label>
    <label className="span-2">Password<input type="password" value={form.password} placeholder={edit?'Leave blank to keep password':'Minimum 8 characters'} onChange={event=>setForm({...form,password:event.target.value})}/>{strength&&<div className={`strength ${strength.toLowerCase()}`}>{strength}</div>}</label>
   </div>
    {isAdmin&&edit&&!edit.isAdmin&&<div className="notification-access-control"><label><input type="checkbox" checked={form.notificationSettingsAccess} onChange={event=>setForm({...form,notificationSettingsAccess:event.target.checked})}/> Notification Settings access</label><small>Default OFF. This user can add, edit and remove notification recipients.</small></div>}
   <div className="permissions-heading"><h3>Page Permissions</h3>{permissionsReadOnly&&<small>Your own permissions cannot be changed.</small>}</div>
   <div className="permission-bulk-actions">
    <AnimatedButton variant="ghost" onClick={()=>selectAll('view')} disabled={saving||permissionsReadOnly}>Select All View</AnimatedButton>
    <AnimatedButton variant="ghost" onClick={()=>selectAll('edit')} disabled={saving||permissionsReadOnly}>Select All Edit</AnimatedButton>
   </div>
   <div className="permission-grid">
    {PERMISSION_PAGES.map(({key,label})=>{
     const access=form.permissions[key];
     const lockedDashboardView=key==='dashboard';
     const disabled=saving||permissionsReadOnly;
     return <fieldset className="permission-card" key={key}>
      <legend>{label}</legend>
       {PAGE_TABS[key] ? (
        <div className="permission-options main-tab-options">{PAGE_TABS[key].map(tab=>{
        const tabAccess=access.tabs?.[tab]||{view:false,edit:false};
        return <label className="permission-check" key={tab}>
         <input type="checkbox" checked={tabAccess.view===true||tabAccess.edit===true} disabled={disabled} onChange={e=>changeTabPermission(key,tab,e.target.checked)}/>
         <span className="permission-checkmark" aria-hidden="true">✓</span><span>{tab}</span>
        </label>
        })}</div>
       ) : (
        <div className="permission-options">
         <label className="permission-check">
          <input type="checkbox" checked={lockedDashboardView||access.view} disabled={disabled||lockedDashboardView} onChange={event=>changePermission(key,'view',event.target.checked)}/>
          <span className="permission-checkmark" aria-hidden="true">✓</span><span>View</span>
         </label>
         <label className="permission-check">
          <input type="checkbox" checked={access.edit} disabled={disabled} onChange={event=>changePermission(key,'edit',event.target.checked)}/>
          <span className="permission-checkmark" aria-hidden="true">✓</span><span>Edit</span>
         </label>
        </div>
       )}
      {lockedDashboardView&&<small className="default-permission">Default access</small>}
      {key==='sikkaAi'&&<small className="readonly-permission">Sikka AI remains read-only.</small>}
     </fieldset>
    })}
   </div>
   <div className="modal-actions"><AnimatedButton variant="red" onClick={closeForm} disabled={saving}>Cancel</AnimatedButton><AnimatedButton variant="green" loading={saving} onClick={save}>Save</AnimatedButton></div>
  </Modal>
  <Modal open={Boolean(deleteTarget)} onClose={()=>{if(!deleting){setDeleteTarget(null);setDeleteText('')}}} title="Delete User?" placement="bottom" disableClose={deleting}>
   <div className="delete-user-warning"><AlertTriangle size={28} aria-hidden="true"/><p>Yeh user (<b>{deleteTarget?.fullName} / {deleteTarget?.username}</b>) hamesha ke liye delete ho jayega. Yeh action wapas nahi ho sakta.</p></div>
   <label className="delete-user-confirm">Confirm karne ke liye neeche Delete type karein<input value={deleteText} onChange={event=>setDeleteText(event.target.value)} autoComplete="off" disabled={deleting}/></label>
   <div className="modal-actions"><AnimatedButton variant="ghost" onClick={()=>{setDeleteTarget(null);setDeleteText('')}} disabled={deleting}>Cancel</AnimatedButton><AnimatedButton variant="red" loading={deleting} onClick={confirmRemove} disabled={deleteText!=='Delete'||deleting}>Delete User</AnimatedButton></div>
  </Modal>
 </>
}

function AIChat({open,onClose}){
 const {user}=useAuth();
 const [messages,setMessages]=useState([]);
 const [text,setText]=useState('');
 const [loading,setLoading]=useState(false);
 const [sessionId,setSessionId]=useState(null);
 const [latestLoading,setLatestLoading]=useState(false);
 const [latestError,setLatestError]=useState('');
 const [tab,setTab]=useState('chat');
 const [historySearch,setHistorySearch]=useState('');
 const [historyItems,setHistoryItems]=useState([]);
 const [historyPage,setHistoryPage]=useState(1);
 const [historyPages,setHistoryPages]=useState(1);
 const [historyError,setHistoryError]=useState('');
 const [historyRowsLoading,setHistoryRowsLoading]=useState(false);
 const [adminSearch,setAdminSearch]=useState('');
 const [adminUsername,setAdminUsername]=useState('');
 const [adminFrom,setAdminFrom]=useState('');
 const [adminTo,setAdminTo]=useState('');
 const [adminPage,setAdminPage]=useState(1);
 const [adminData,setAdminData]=useState({items:[],pages:1,total:0,usernames:[]});
 const [adminError,setAdminError]=useState('');
 const messagesRef=useRef(null);
 const sendInFlightRef=useRef(false);
 const isAdmin=Boolean(user?.isAdmin);

 useEffect(()=>{
  if(!open)return;
  let active=true;
  setLatestLoading(true);
  setLatestError('');
  axios.get('/ai/latest').then(response=>{
   if(!active)return;
   const items=Array.isArray(response.data.items)?response.data.items:[];
   const latestSessionId=response.data.sessionId||null;
   setSessionId(latestSessionId);
   setMessages(items.flatMap(chat=>{
    const answer=normalizeChatAnswer(chat.answer);
    const metadata={
     userFullName:chat.userFullName||chat.fullName||user?.fullName,
     askedAt:chat.askedAt||chat.createdAt,
     answeredAt:chat.answeredAt||chat.createdAt,
     language:chat.language||answer.language||'en'
    };
    return [
     {id:`saved-question-${chat._id}`,from:'user',text:chat.question,...metadata},
     {id:`saved-answer-${chat._id}`,from:'bot',question:chat.question,...metadata,...answer}
    ];
   }));
  }).catch(error=>{
   if(active)setLatestError(getErrorMessage(error,'Latest chat could not be loaded.'));
  }).finally(()=>{if(active)setLatestLoading(false)});
  return()=>{active=false};
 },[open,user?.username,user?.fullName]);

 const send=async(question=text)=>{
  const prompt=String(question??'');
  if(!prompt.trim()||sendInFlightRef.current)return;
  sendInFlightRef.current=true;
  const userMessageId=`user-${Date.now()}`;
  setMessages(current=>[...current,{id:userMessageId,from:'user',text:prompt,userFullName:user?.fullName}]);
  setText('');
  setTab('chat');
  setLoading(true);
  try{
   const payload={message:prompt};
   if(typeof sessionId==='string'&&sessionId.trim())payload.sessionId=sessionId;
   const response=await axios.post('/ai/chat',payload,{headers:{'Content-Type':'application/json'}});
   setSessionId(response.data.sessionId||sessionId);
   const answer=normalizeChatAnswer(response.data);
   const metadata={
    userFullName:response.data.userFullName||user?.fullName,
    askedAt:response.data.askedAt,answeredAt:response.data.answeredAt,
    language:response.data.language||answer.language||'en'
   };
   setMessages(current=>[
    ...current.map(item=>item.id===userMessageId?{...item,...metadata}:item),
    {id:`answer-${Date.now()}`,from:'bot',question:prompt,...metadata,...answer}
   ]);
   if(response.data.historySaved===false)showToast(response.data.historyError||'Reply received, but chat history could not be saved.','error');
  }catch(error){
   const status=error.response?.status;
   const message=status===401?'Login session expire ho gaya. Dobara login karein.'
    :status===403?'Aapko Sikka AI ka access nahi hai.'
    :error.code==='ERR_NETWORK'||!error.response
     ?'Sikka AI backend se connection nahi ho pa raha. API server aur frontend proxy connection check karein.'
     :error.response?.data?.text||error.response?.data?.error||
      `Sikka AI request failed${status?` (HTTP ${status})`:''}. Please try again.`;
   const readableMessage=typeof message==='string'?message:getErrorMessage(message);
   const responseData=error.response?.data||{};
   const metadata={
    userFullName:responseData.userFullName||user?.fullName,
    askedAt:responseData.askedAt,answeredAt:responseData.answeredAt,
    language:responseData.language||'en'
   };
   setMessages(current=>[
    ...current.map(item=>item.id===userMessageId?{...item,...metadata}:item),
    {id:`answer-${Date.now()}`,from:'bot',question:prompt,...metadata,text:readableMessage||'Data nahi mila.'}
   ]);
  }finally{sendInFlightRef.current=false;setLoading(false)}
 };

 useEffect(()=>{
  if(open&&tab==='history'){
   let active=true;
   const timer=setTimeout(async()=>{
    setHistoryError('');
    try{
     const response=await axios.get('/ai/history',{params:{search:historySearch,page:1,limit:20}});
     if(active){setHistoryItems(response.data.items||[]);setHistoryPage(1);setHistoryPages(response.data.pages||1)}
    }catch(error){if(active)setHistoryError(getErrorMessage(error,'Chat history load nahi hui.'))}
   },220);
   return()=>{active=false;clearTimeout(timer)};
  }
 },[open,tab,historySearch]);

 useEffect(()=>{
  if(open&&tab==='admin'){
   let active=true;
   const timer=setTimeout(async()=>{
    setAdminError('');
    try{
     const response=await axios.get('/ai/admin/chats',{params:{search:adminSearch,username:adminUsername,from:adminFrom,to:adminTo,page:adminPage,limit:20}});
     if(active)setAdminData(response.data);
    }catch(error){if(active)setAdminError(getErrorMessage(error,'Admin chat history load nahi hui.'))}
   },220);
   return()=>{active=false;clearTimeout(timer)};
  }
 },[open,tab,adminSearch,adminUsername,adminFrom,adminTo,adminPage]);

 useEffect(()=>{
  const container=messagesRef.current;
  if(container)container.scrollTop=container.scrollHeight;
 },[messages,loading,tab,latestLoading]);

 const loadMoreHistory=async()=>{
  const next=historyPage+1;
  try{
   const response=await axios.get('/ai/history',{params:{search:historySearch,page:next,limit:20}});
   setHistoryItems(items=>[...items,...(response.data.items||[])]);
   setHistoryPage(next);
   setHistoryPages(response.data.pages||1);
  }catch(error){setHistoryError(getErrorMessage(error,'More chat history load nahi hui.'))}
 };

 const loadMoreHistoryRows=async message=>{
  const range=message.historyRange;
  if(!range||historyRowsLoading)return;
  setHistoryRowsLoading(true);
  try{
   const response=await axios.get('/ai/history/records',{params:{
    ...(message.vehicleNumber?{vehicleNumber:message.vehicleNumber}:{allVehicles:true}),
    from:range.from,to:range.to,offset:message.rows?.length||0,limit:20
   }});
   setMessages(current=>current.map(item=>item.id===message.id?{...item,rows:[...(item.rows||[]),...(response.data.rows||[])]}:item));
  }catch(error){showToast(error.response?.data?.error||'Vehicle history load nahi hui.','error')}
  finally{setHistoryRowsLoading(false)}
 };

 const showSavedChat=chat=>{
  const answer=normalizeChatAnswer(chat.answer);
  if(chat.sessionId){
   setSessionId(chat.sessionId);
  }
  const metadata={
   userFullName:chat.userFullName||chat.fullName,
   askedAt:chat.askedAt||chat.createdAt,
   answeredAt:chat.answeredAt||chat.createdAt,
   language:chat.language||answer.language||'en'
  };
  setMessages([
   {id:`saved-question-${chat._id}`,from:'user',text:chat.question,...metadata},
   {id:`saved-answer-${chat._id}`,from:'bot',question:chat.question,...metadata,...answer}
  ]);
  setTab('chat');
 };

 return <Modal open={open} onClose={onClose} title="Sikka AI" placement="right">
  <div className="chat">
   <div className="ai-chat-tabs">
    <button type="button" className={tab==='chat'?'active':''} onClick={()=>setTab('chat')}>Chat</button>
    <button type="button" className={tab==='history'?'active':''} onClick={()=>setTab('history')}>History</button>
    {isAdmin&&<button type="button" className={tab==='admin'?'active':''} onClick={()=>setTab('admin')}>All Users Chats</button>}
   </div>
   <div className="ai-chat-retention-note">Chats 7 din baad apne aap delete ho jaati hain aur admin dekh sakta hai.</div>
   {tab==='chat'?<>
    <div className="chat-messages" ref={messagesRef} aria-live="polite">
     {latestLoading&&<div className="typing" role="status"><span className="typing-dots"/>Latest conversation loading...</div>}
     {latestError&&<p className="chat-error">{latestError}</p>}
     {!latestLoading&&!messages.length&&<p className="chat-empty">Ask Sikka AI about fleet vehicles, plants, or recent history.</p>}
     {messages.map(message=><ChatMessage key={message.id} message={message} onAskAgain={send} onLoadMoreHistory={loadMoreHistoryRows} loadingMoreHistory={historyRowsLoading}/>)}
     {loading&&<div className="typing" role="status"><span className="typing-dots"/>Sikka AI typing...</div>}
    </div>
    <form className="chat-input" onSubmit={event=>{event.preventDefault();send()}}>
     <textarea rows={1} value={text} onChange={event=>setText(event.target.value)} placeholder="Ask Sikka AI" aria-label="Ask Sikka AI"/>
     <AnimatedButton variant="blue" type="submit" loading={loading} disabled={loading||!text.trim()} aria-label="Send"><ChevronRight/></AnimatedButton>
    </form>
   </>:tab==='history'?<div className="chat-history-view">
    <div className="chat-history-search"><Search size={16}/><input value={historySearch} onChange={event=>setHistorySearch(event.target.value)} placeholder="Apni chats search karein"/></div>
    {historyError&&<p className="chat-error">{historyError}</p>}
    {!historyError&&!historyItems.length&&<p className="chat-empty">Pichhle 7 din ki koi chat nahi mili.</p>}
    {groupChatsByDay(historyItems).map(group=><section className="chat-history-group" key={group.label}>
     <h3>{group.label}</h3>
     {group.items.map(chat=><article className="chat-history-item" key={chat._id}>
      <button type="button" className="chat-history-open" onClick={()=>showSavedChat(chat)}>
       <b>{chat.userFullName||chat.fullName} · {chat.question}</b><span>{chatAnswerPreview(chat.answer)}</span>
       <small>Asked: {formatChatFooter(chat.askedAt||chat.createdAt)} · Answered: {formatChatFooter(chat.answeredAt||chat.createdAt)}</small>
      </button>
      <button type="button" className="chat-reask" onClick={()=>send(chat.question)}>Is sawal ko dobara poocho</button>
     </article>)}
    </section>)}
    {historyPage<historyPages&&<AnimatedButton variant="ghost" onClick={loadMoreHistory}>Aur history dikhayein</AnimatedButton>}
   </div>:<div className="chat-admin-view">
    <div className="chat-admin-filters">
     <select value={adminUsername} onChange={event=>{setAdminUsername(event.target.value);setAdminPage(1)}} aria-label="Filter by user"><option value="">All users</option>{adminData.usernames.map(username=><option key={username}>{username}</option>)}</select>
     <label>From<input type="date" value={adminFrom} onChange={event=>{setAdminFrom(event.target.value);setAdminPage(1)}}/></label>
     <label>To<input type="date" value={adminTo} onChange={event=>{setAdminTo(event.target.value);setAdminPage(1)}}/></label>
     <div className="chat-history-search"><Search size={16}/><input value={adminSearch} onChange={event=>{setAdminSearch(event.target.value);setAdminPage(1)}} placeholder="Search user, sawal, jawab"/></div>
    </div>
    {adminError&&<p className="chat-error">{adminError}</p>}
    {!adminError&&!adminData.items.length&&<p className="chat-empty">Pichhle 7 din ki koi chat nahi mili.</p>}
    {adminData.items.map(chat=><article className="admin-chat-item" key={chat._id}>
     <div className="admin-chat-user"><b>{chat.userFullName||chat.fullName}</b><span>@{chat.username} · Asked: {formatChatFooter(chat.askedAt||chat.createdAt)} · Answered: {formatChatFooter(chat.answeredAt||chat.createdAt)}</span></div>
     <details><summary>{chat.question}</summary><ChatMessage message={{...normalizeChatAnswer(chat.answer),from:'bot',id:`admin-${chat._id}`,userFullName:chat.userFullName||chat.fullName,askedAt:chat.askedAt||chat.createdAt,answeredAt:chat.answeredAt||chat.createdAt}}/></details>
    </article>)}
    {adminData.pages>1&&<div className="chat-pagination">
     <button type="button" disabled={adminPage<=1} onClick={()=>setAdminPage(page=>page-1)}>Previous</button>
     <span>Page {adminData.page||adminPage} of {adminData.pages} · {adminData.total} chats</span>
     <button type="button" disabled={adminPage>=adminData.pages} onClick={()=>setAdminPage(page=>page+1)}>Next</button>
    </div>}
   </div>}
  </div>
 </Modal>
}

function normalizeChatAnswer(value){
 const answer=typeof value==='string'?{text:value}:value&&typeof value==='object'?value:{};
 return {...answer,text:String(answer.text||answer.reply||answer.error||'Saved answer text is unavailable.')};
}

function chatAnswerPreview(value){
 const answer=normalizeChatAnswer(value);
 return answer.text;
}

function formatChatDate(value){
 return value?new Date(value).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:true}):'';
}

function formatChatFooter(value){
 if(!value)return '';
 const parts=new Intl.DateTimeFormat('en-IN',{
  timeZone:'Asia/Kolkata',day:'2-digit',month:'2-digit',year:'numeric',
  hour:'2-digit',minute:'2-digit',hour12:true
 }).formatToParts(new Date(value));
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${values.day}-${values.month}-${values.year} ${values.hour}:${values.minute} ${String(values.dayPeriod||'').toUpperCase()}`.trim();
}

function chatDayKey(value){
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(value));
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${values.year}-${values.month}-${values.day}`;
}

function groupChatsByDay(items){
 const today=chatDayKey(new Date());
 const yesterday=chatDayKey(new Date(Date.now()-24*60*60*1000));
 const groups=new Map();
 for(const item of items){
  const askedAt=item.askedAt||item.createdAt;
  const key=chatDayKey(askedAt);
  const label=key===today?'Aaj':key===yesterday?'Kal':new Date(askedAt).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'long',year:'numeric'});
  if(!groups.has(label))groups.set(label,[]);
  groups.get(label).push(item);
 }
 return [...groups].map(([label,groupItems])=>({label,items:groupItems}));
}

function chatText(language,english,hindi){
 return language==='hi'?hindi:english;
}

function ChatMessage({message,onAskAgain,onLoadMoreHistory,loadingMoreHistory=false}){
 const [visibleRows,setVisibleRows]=useState(20);
 const answer=message.from==='bot'?normalizeChatAnswer(message):null;
 const language=answer?.language||message.language||'en';
 const labels=language==='hi'
  ?{vehicle:'गाड़ी',location:'लोकेशन',coordinates:'निर्देशांक',speed:'स्पीड',ignition:'IGN',gpsTime:'GPS समय',lastUpdate:'अंतिम अपडेट',provider:'प्रदाता',plant:'प्लांट',entry:'प्रवेश',stay:'ठहराव',status:'स्थिति',map:'मैप खोलें',more:'और दिखाएं',outside:'बाहर/ट्रांजिट',records:'रिकॉर्ड',unknown:'पुष्टि नहीं हुई'}
  :{vehicle:'Vehicle',location:'Location',coordinates:'Coordinates',speed:'Speed',ignition:'IGN',gpsTime:'GPS time',lastUpdate:'Last update',provider:'Provider',plant:'Plant',entry:'Entry',stay:'Stay',status:'Status',map:'Open map',more:'Show more',outside:'Outside/Transit',records:'records',unknown:'Availability not confirmed'};
 const rows=answer?.rows||[];
 const showRows=rows.slice(0,visibleRows);
 const timestamp=message.from==='user'
  ?message.askedAt||message.createdAt
  :message.answeredAt||message.createdAt;
 return <motion.div className={`chat-message ${message.from}`} initial={{opacity:0,y:8}} animate={{opacity:1,y:0}}>
  <strong className="chat-message-header">{message.from==='user'?message.userFullName||'User':'Sikka AI'}</strong>
  {message.from==='user'?<p>{message.text}</p>:<>
   <p>{answer.text}</p>
   {answer.type==='plantVehicles'&&rows.length>0&&<div className="chat-answer-card">
    <b>{answer.plantName} · {answer.total??rows.length} {chatText(language,'vehicles','गाड़ियाँ')}</b>
    <div className="chat-answer-table">
     {rows.map((row,index)=><div className="chat-answer-row" key={`${row.vehicleNumber}-${index}`}>
      <strong>{row.vehicleNumber}</strong><span>{labels.location}: <LocationText location={row.location} current={row.addressIsCurrent} lat={row.lat} lng={row.lng} map={row.map} vehicleId={row.vehicleId} resolve={Boolean(row.vehicleId)}/></span><span>{labels.coordinates}: {row.lat??'N/A'}, {row.lng??'N/A'}</span><span>{labels.gpsTime}: {formatChatDate(row.gpsTime)}</span><span>{labels.lastUpdate}: {formatChatDate(row.lastUpdate)}</span><span>{labels.provider}: {row.provider||'N/A'}</span><span>{labels.status}: {row.availabilityStatus||row.status||labels.unknown}</span>
     </div>)}
    </div>
   </div>}
   {answer.type==='plantVehicles'&&answer.unconfirmedRows?.length>0&&<div className="chat-answer-card">
    <b>{labels.unknown} · {answer.unconfirmedRows.length}</b>
    <div className="chat-answer-table">{answer.unconfirmedRows.map((row,index)=><div className="chat-answer-row" key={`unconfirmed-${row.vehicleNumber}-${index}`}><strong>{row.vehicleNumber}</strong><span>{labels.location}: <LocationText location={row.location} current={row.addressIsCurrent} lat={row.lat} lng={row.lng} map={row.map} vehicleId={row.vehicleId} resolve={Boolean(row.vehicleId)}/></span><span>{labels.coordinates}: {row.lat??'N/A'}, {row.lng??'N/A'}</span><span>{labels.gpsTime}: {formatChatDate(row.gpsTime)}</span><span>{labels.lastUpdate}: {formatChatDate(row.lastUpdate)}</span><span>{labels.status}: {row.availabilityStatus}</span></div>)}</div>
   </div>}
   {answer.type==='plants'&&<div className="chat-answer-groups">
    {(answer.plants||[]).map(plant=><section className="chat-answer-card" key={plant.plantName}>
     <b>{plant.plantName} · {plant.count}</b>
     {plant.rows?.length>0&&<div className="chat-answer-table">{plant.rows.map((row,index)=><div className="chat-answer-row" key={`${row.vehicleNumber}-${index}`}><strong>{row.vehicleNumber}</strong><span>{labels.location}: <LocationText location={row.location} current={row.addressIsCurrent} lat={row.lat} lng={row.lng} map={row.map} vehicleId={row.vehicleId} resolve={Boolean(row.vehicleId)}/></span><span>{labels.coordinates}: {row.lat??'N/A'}, {row.lng??'N/A'}</span><span>{labels.gpsTime}: {formatChatDate(row.gpsTime)}</span><span>{labels.lastUpdate}: {formatChatDate(row.lastUpdate)}</span><span>{labels.status}: {row.availabilityStatus}</span></div>)}</div>}
     {plant.unconfirmedRows?.length>0&&<><b>{labels.unknown}</b><div className="chat-answer-table">{plant.unconfirmedRows.map((row,index)=><div className="chat-answer-row" key={`plant-unknown-${row.vehicleNumber}-${index}`}><strong>{row.vehicleNumber}</strong><span>{labels.location}: <LocationText location={row.location} current={row.addressIsCurrent} lat={row.lat} lng={row.lng} map={row.map} vehicleId={row.vehicleId} resolve={Boolean(row.vehicleId)}/></span><span>{labels.coordinates}: {row.lat??'N/A'}, {row.lng??'N/A'}</span><span>{labels.gpsTime}: {formatChatDate(row.gpsTime)}</span><span>{labels.lastUpdate}: {formatChatDate(row.lastUpdate)}</span><span>{labels.status}: {row.availabilityStatus}</span></div>)}</div></>}
    </section>)}
    <section className="chat-answer-card"><b>{labels.outside} · {answer.transit?.count||0}</b>{answer.transit?.vehicles?.length>0&&<span>{answer.transit.vehicles.join(', ')}</span>}</section>
    {answer.unknown?.count>0&&<section className="chat-answer-card"><b>{labels.unknown} · {answer.unknown.count}</b><span>{answer.unknown.vehicles.join(', ')}</span></section>}
   </div>}
   {answer.type==='vehicleList'&&rows.length>0&&<div className="chat-answer-table chat-history-results">
    {rows.map((row,index)=><div className="chat-history-result" key={`${row.vehicleNumber}-${index}`}><strong>{labels.vehicle}: {row.vehicleNumber}</strong><span>{labels.location}: <LocationText location={row.location} current={row.addressIsCurrent} lat={row.lat} lng={row.lng} map={row.map}/></span><span>{labels.coordinates}: {row.lat??'N/A'}, {row.lng??'N/A'}</span><span>{labels.provider}: {row.provider} · {labels.gpsTime}: {formatChatDate(row.gpsTime)} · {labels.lastUpdate}: {formatChatDate(row.lastUpdate)}</span><span>{labels.status}: {row.status}</span></div>)}
   </div>}
    {answer.type==='projectRecords'&&rows.length>0&&<div className="chat-answer-card">
     <b>{answer.source||chatText(language,'Records','रिकॉर्ड')} · {answer.total||rows.length}</b>
     <div className="chat-answer-table">{rows.map((row,index)=>{
      const entries=Object.entries(row).filter(([,value])=>value!==''&&value!==null&&value!==undefined).slice(0,12);
      return <div className="chat-answer-row" key={`project-record-${index}`}>
       {entries.map(([key,value])=><span key={key}><strong>{key.replace(/([A-Z])/g,' $1').replace(/^./,char=>char.toUpperCase())}:</strong> {value instanceof Date?formatChatDate(value):typeof value==='object'?JSON.stringify(value):String(value)}</span>)}
      </div>;
     })}</div>
    </div>}
   {answer.type==='outside'&&<div className="chat-answer-card"><b>{labels.outside} · {answer.count||0}</b>{answer.vehicles?.length>0&&<span>{answer.vehicles.join(', ')}</span>}</div>}
   {answer.type==='outsideHistory'&&rows.length>0&&<div className="chat-answer-table chat-history-results">
    {rows.map((row,index)=><div className="chat-history-result" key={`${row.vehicleNumber}-${index}`}><strong>{row.vehicleNumber} · {row.plantName}</strong><span>{formatChatDate(row.exitTime)}</span></div>)}
   </div>}
   {answer.type==='plantDetails'&&<div className="chat-answer-card"><b>{answer.plantName}</b><span>{answer.address||chatText(language,'Address not recorded','पता दर्ज नहीं')}</span><span>{chatText(language,'Radius','रेडियस')}: {answer.radius} m</span></div>}
   {answer.type==='vehicleDocuments'&&<div className="chat-answer-card">
    <b>{answer.vehicleNumber}</b>
    {answer.showVehicleIdentity&&<span>Chassis Number: {answer.chassisNumber} · Engine Number: {answer.engineNumber}</span>}
    <div className="chat-answer-table">{(answer.certificates||[]).map(certificate=><div className="chat-answer-row" key={certificate.type}>
     <strong>{certificate.name}</strong>
     <span>Number: {certificate.added?certificate.number||'Not added':'Not added'}</span>
     <span>Valid From: {certificate.validFrom} · Valid To: {certificate.validTo}</span>
     <span>{certificate.status}{certificate.remainingText&&certificate.added?` · ${certificate.remainingText}`:''}</span>
     {certificate.added&&certificate.viewUrl&&<a href={certificate.viewUrl} target="_blank" rel="noreferrer">View certificate</a>}
     {certificate.olderVersions>0&&<span>{certificate.olderVersions} older version(s) also available in history.</span>}
    </div>)}</div>
   </div>}
   {answer.type==='driverLicenceDetails'&&(answer.drivers||[]).map((driver,index)=><div className="chat-answer-card" key={`${driver.fullName}-${index}`}>
    <b>{driver.fullName}</b>
    <span>DOB: {driver.dob} · Driving Licence Number: {driver.drivingLicenceNumber}</span>
    <span>Licensing Authority: {driver.licensingAuthority}</span>
    <div className="chat-answer-table">{driver.licences.map(licence=><div className="chat-answer-row" key={licence.type}>
     <strong>{licence.name}</strong>
     <span>Valid From: {licence.validFrom} · Valid To: {licence.validTo}</span>
     <span>{licence.status} · {licence.remainingText}</span>
     {licence.viewUrl&&<a href={licence.viewUrl} target="_blank" rel="noreferrer">View licence</a>}
     {licence.olderVersions>0&&<span>{licence.olderVersions} older version(s) also available in history.</span>}
    </div>)}</div>
   </div>)}
   {answer.type==='registryExpiryList'&&answer.rows?.length>0&&<div className="chat-answer-card">
    <div className="chat-answer-table">{answer.rows.map((row,index)=><div className="chat-answer-row" key={`${row.targetType}-${row.targetName}-${row.certificateType}-${index}`}>
     <strong>{row.targetType==='vehicle'?'Vehicle':'Driver'} {row.targetName} · {row.certificateType}</strong>
     <span>Valid To: {row.validTo}</span>
     <span className={`valid-status ${row.color}`}>{row.status} · {row.remainingText}</span>
    </div>)}</div>
   </div>}
   {answer.type==='plans'&&rows.length>0&&<div className="chat-answer-table chat-history-results">
    {rows.map((row,index)=><div className="chat-history-result" key={`${row.vehicleNumber}-${index}`}><strong>{row.vehicleNumber} · {row.planType} · {row.plantName}</strong><span>{row.remarks}</span><span>{row.expectedDeparture?formatChatDate(row.expectedDeparture):''}</span></div>)}
   </div>}
   {answer.type==='providers'&&rows.length>0&&<div className="chat-answer-table chat-history-results">
    {rows.map(row=><div className="chat-history-result" key={row.provider}><strong>{row.provider} · {row.status}</strong><span>{chatText(language,'Last success','आखिरी सफलता')}: {formatChatDate(row.lastSuccessTime)}</span><span>{chatText(language,'Vehicles','गाड़ियाँ')}: {row.vehicleCount??0} · {chatText(language,'Not responding','जवाब नहीं दे रहीं')}: {row.vehiclesNotResponding??0}</span></div>)}
   </div>}
   {(answer.type==='vehicle'||answer.type==='vehicleMissing')&&answer.location&&<div className="chat-answer-card chat-vehicle-card">
    <span><b>{labels.vehicle}:</b> {answer.vehicleNumber}</span><span><b>{labels.location}:</b> <LocationText location={answer.location} current={answer.addressIsCurrent} lat={answer.lat} lng={answer.lng} map={answer.map}/></span><span><b>{labels.coordinates}:</b> {answer.lat??'N/A'}, {answer.lng??'N/A'}</span><span><b>{labels.speed}:</b> {answer.speed}</span><span><b>{labels.ignition}:</b> {answer.ignition}</span><span><b>{labels.gpsTime}:</b> {formatChatDate(answer.gpsTime)}</span><span><b>{labels.lastUpdate}:</b> {formatChatDate(answer.lastUpdate)}</span><span><b>{labels.provider}:</b> {answer.provider}</span><span><b>{labels.plant}:</b> {answer.plantName}</span><span><b>{labels.status}:</b> {answer.status|| (answer.stale?'Stale':'Unknown')}</span>
    {answer.nearestPlantName&&<span>{chatText(language,'Nearest plant','निकटतम प्लांट')}: {answer.nearestPlantName} · {answer.plantConfirmed?'Confirmed':labels.unknown}</span>}
    {answer.entryTime&&<span><b>{labels.entry}:</b> {formatChatDate(answer.entryTime)} · {labels.stay}: {answer.stay}</span>}
    {answer.stale&&<em>{chatText(language,'GPS data is stale.','GPS डेटा पुराना है।')}</em>}
   </div>}
   {answer.type==='history'&&rows.length>0&&<div className="chat-answer-table chat-history-results">
    {showRows.map((row,index)=><div className="chat-history-result" key={`${row.time}-${index}`}>
     <strong>{row.vehicleNumber?`${row.vehicleNumber} · `:''}{formatChatDate(row.time)}</strong><span>{labels.location}: <LocationText location={row.address} current={row.addressIsCurrent} lat={row.lat} lng={row.lng} map={row.map}/></span><span>{labels.coordinates}: {row.lat??'N/A'}, {row.lng??'N/A'} · {labels.provider}: {row.provider||'N/A'}</span><span>{labels.lastUpdate}: {formatChatDate(row.lastUpdate)} · {labels.speed}: {row.speed} · {labels.ignition}: {row.ignition} · {labels.status}: {row.status}</span>
    </div>)}
    {visibleRows<rows.length&&<button type="button" className="chat-more" onClick={()=>setVisibleRows(count=>count+20)}>{labels.more}</button>}
    {visibleRows>=rows.length&&answer.total>rows.length&&onLoadMoreHistory&&<button type="button" className="chat-more" disabled={loadingMoreHistory} onClick={()=>onLoadMoreHistory(message)}>{loadingMoreHistory?'Loading...':labels.more}</button>}
    {answer.total>rows.length&&<small>{chatText(language,'Showing','दिखाए जा रहे हैं')} {rows.length} {chatText(language,'of','में से')} {answer.total} {labels.records}.</small>}
    {onAskAgain&&<button type="button" className="chat-reask" onClick={()=>onAskAgain(message.question||`${answer.vehicleNumber} history`)}>{chatText(language,'Ask this again','यह सवाल फिर पूछें')}</button>}
   </div>}
   {answer.suggestions?.length>0&&onAskAgain&&<div className="chat-suggestion-chips" aria-label="Suggested questions">
    {answer.suggestions.map(suggestion=><button type="button" key={suggestion.question} onClick={()=>onAskAgain(suggestion.question)}>{suggestion.label}</button>)}
   </div>}
  </>}
  {timestamp&&<small className="chat-message-footer">{formatChatFooter(timestamp)}</small>}
 </motion.div>;
}

function AppRoutes(){
 const {user,authLoading,authError,retryAuth}=useAuth();
 const location=useLocation();
 const lastActivityPing=useRef(0);
 useEffect(()=>{
  if(!user)return;
  const recordActivity=()=>{
   if(document.visibilityState==='hidden')return;
   const now=Date.now();
   if(now-lastActivityPing.current<30*1000)return;
   lastActivityPing.current=now;
   axios.get('/auth/me').catch(error=>{
    if(error.response?.status!==401)console.error('Unable to record user activity',error);
   });
  };
  recordActivity();
  window.addEventListener('focus',recordActivity);
  document.addEventListener('visibilitychange',recordActivity);
  return()=>{
   window.removeEventListener('focus',recordActivity);
   document.removeEventListener('visibilitychange',recordActivity);
  };
 },[user,location.pathname]);
 if(authLoading)return <RouteLoading fullScreen/>;
 if(authError)return <ErrorPage title="Cannot reach server" details={authError} onRetry={retryAuth}/>;
 if(!user)return location.pathname==='/login'?<Login/>:<Navigate to="/login" replace state={{from:location}}/>;
 if(location.pathname==='/login')return <Navigate to="/dashboard" replace/>;
 return <Routes>
  <Route path="/live-tracking/:vehicleId" element={<RoutedPage><Guard permission="gpsTrack"><LiveTrackingPage/></Guard></RoutedPage>}/>
  <Route path="*" element={<Layout/>}/>
 </Routes>;
}

function AuthProvider({children}){
 const [user,setUser]=useState(null);
 const [authLoading,setAuthLoading]=useState(true);
 const [authError,setAuthError]=useState(null);
 const [deferred,setDeferred]=useState(null);
 const [offlineInstall,setOfflineInstall]=useState(false);
 const installApp=async()=>{
  if(!deferred)return;
  try{
   await deferred.prompt();
   await deferred.userChoice;
  }catch(error){
   console.error('Unable to show the app installation prompt',error);
   showToast('Unable to start installation. Try Chrome menu > Install app.','error');
  }finally{
   setDeferred(null);
   setOfflineInstall(false);
  }
 };
 const restore=useCallback(async()=>{
  setAuthLoading(true);
  setAuthError(null);
  try{
   let response;
   try{response=await axios.get('/auth/me')}
   catch(error){
    if(error.response?.status!==401)throw error;
    await axios.post('/auth/refresh');
    response=await axios.get('/auth/me');
   }
   const restoredUser=response.data?.user;
   if(!restoredUser||typeof restoredUser!=='object'||Array.isArray(restoredUser))throw invalidUserResponse(response,'session');
   setUser(restoredUser);
  }catch(error){
   setUser(null);
   setAuthError(error.response?.status===401?null:getErrorMessage(error));
  }finally{setAuthLoading(false)}
 },[]);
 useEffect(()=>{
  const sessionExpired=()=>{setUser(null);setAuthError(null);setAuthLoading(false)};
  window.addEventListener('auth-session-expired',sessionExpired);
  const prompt=e=>{
   e.preventDefault();
   if(window.matchMedia?.('(display-mode: standalone)').matches||window.navigator.standalone===true)return;
   setDeferred(e);
   setOfflineInstall(true);
  };
  const installed=()=>{
   setDeferred(null);
   setOfflineInstall(false);
   showToast('Sikka Fleet installed');
  };
  window.addEventListener('beforeinstallprompt',prompt);
  window.addEventListener('appinstalled',installed);
  restore();
  return()=>{
   window.removeEventListener('auth-session-expired',sessionExpired);
   window.removeEventListener('beforeinstallprompt',prompt);
   window.removeEventListener('appinstalled',installed);
  };
 },[restore]);
 const login=async(username,password)=>{
  const response=await axios.post('/auth/login',{username,password});
  const loggedInUser=response.data?.user;
  if(!loggedInUser||typeof loggedInUser!=='object'||Array.isArray(loggedInUser))throw invalidUserResponse(response,'login');
  setAuthError(null);
  setUser(loggedInUser);
 };
 const logout=async()=>{try{await axios.post('/auth/logout')}finally{setUser(null)}};
 return <Auth.Provider value={{user,login,logout,authLoading,authError,retryAuth:restore}}>{children}
  {offlineInstall&&<div className="install-banner"><b>Install Sikka Fleet</b><AnimatedButton variant="blue" onClick={installApp}>Install App</AnimatedButton></div>}
 </Auth.Provider>;
}

export default function App(){
 return <ErrorBoundary><BrowserRouter><AuthProvider><AppRoutes/><Toasts/></AuthProvider></BrowserRouter></ErrorBoundary>
}
