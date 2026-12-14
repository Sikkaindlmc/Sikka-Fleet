import React,{useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import axios from 'axios';
import * as XLSX from 'xlsx';
import {PDFDocument} from 'pdf-lib';
import {Bell,CalendarDays,ChevronDown,ChevronLeft,ChevronRight,Download,Eye,Plus,Search,Trash2,Edit3} from 'lucide-react';
import './vehicleRegistryDatePicker.css';
import './vehicleDocumentAutoRead.css';
import {AutoFillField,DocumentUploadReview} from './VehicleDocumentAutoRead.jsx';
import {normalizeVehicleRegistrationInput,validateVehicleRegistration,VEHICLE_REGISTRATION_ERROR} from './vehicleRegistration.js';
import {dateInputToIso,dateInputValue,documentStatus,documentStatusForRemaining,formatDateDDMMMYYYY,indiaTodayIso,isValidDateInput,normalizeDateInput,parseDateInput} from './documentStatus.js';

const certificateTypes=[
 ['registration','Registration'],['insurance','Insurance'],['fitness','Fitness'],
 ['statePermit','State Permit'],['nationalPermit','National Permit'],['tax','Tax'],['puc','PUC']
];
const certificateNumberLabels={
 registration:null,insurance:'Policy Number',fitness:null,statePermit:'Permit No.',
 nationalPermit:'Permit No.',tax:'Application No.',puc:'Certificate Number'
};
const extractionFields={
 registration:[['chassis_number','chassisNumber'],['engine_number','engineNumber'],
  ['unladen_weight_kgs','unladenWeightKgs'],['laden_gv_weight_kgs','ladenGvWeightKgs']],
 insurance:[['policy_number','number'],['valid_from','validFrom'],['valid_to','validTo']],
 statePermit:[['permit_number','number'],['valid_from','validFrom'],['valid_to','validTo']],
 nationalPermit:[['permit_number','number'],['valid_from','validFrom'],['valid_to','validTo']],
 tax:[['application_number','number'],['receipt_number','receiptNumber'],['valid_from','validFrom'],['valid_to','validTo']],
 puc:[['certificate_number','number'],['valid_from','validFrom'],['valid_to','validTo']]
};

function extractionTargetField(context,section,field){
 if(context!=='add')return field;
 if(field==='number')return section==='tax'?'taxNumber':`${section}Number`;
 if(field==='receiptNumber')return 'taxReceiptNumber';
 if(field==='validFrom'||field==='validTo')return `${section}${field[0].toUpperCase()}${field.slice(1)}`;
 return field;
}

function extractionPatch(context,section,fields,confidence){
 const patch={},metadata={};
 for(const [source,field] of extractionFields[section]||[]){
  const target=extractionTargetField(context,section,field);
  const raw=fields?.[source];
  patch[target]=source==='valid_from'||source==='valid_to'
   ?dateInputValue(raw)
   :raw==null?'':String(raw);
  metadata[target]={confidence:Number(confidence?.[source])||0,edited:false};
 }
 return {patch,metadata};
}

function expiringCertificateTypes(row){
 return certificateTypes.filter(([key])=>Boolean(row?.[key]?.validTo)&&documentStatus(row[key].validTo)!==null);
}

function showToast(text,type='success'){
 window.dispatchEvent(new CustomEvent('toast',{detail:{text,type}}));
}

function DateInput({value,onChange,rangeError=''}){
 const inputId=useId();
 const controlRef=useRef(null);
 const calendarRef=useRef(null);
 const [invalidValue,setInvalidValue]=useState(null);
 const [open,setOpen]=useState(false);
 const [cursor,setCursor]=useState(()=>{
  const [year,month]=(parseDateInput(value)||indiaTodayIso()).split('-').map(Number);
  return [year,month];
 });
 const [position,setPosition]=useState({top:8,left:8});
 const draft=value||'';
 const invalid=Boolean(rangeError||draft&&invalidValue===draft);
 const errorMessage=rangeError||(draft&&invalidValue===draft?'Invalid date. Use dd-mmm-yyyy, e.g. 10-Nov-2027':'');

 useEffect(()=>{
  if(!open)return undefined;
  const updatePosition=()=>{
   const bounds=controlRef.current?.getBoundingClientRect();
   if(!bounds)return;
   const popupWidth=Math.min(320,window.innerWidth-16);
   let left=Math.max(8,Math.min(bounds.left,window.innerWidth-popupWidth-8));
   let top=bounds.bottom+6;
   if(top+360>window.innerHeight-8)top=Math.max(8,bounds.top-366);
   setPosition({top,left});
  };
  const closeFromOutside=event=>{
   if(!controlRef.current?.contains(event.target)&&!calendarRef.current?.contains(event.target))setOpen(false);
  };
  const closeOnEscape=event=>{if(event.key==='Escape')setOpen(false)};
  updatePosition();
  document.addEventListener('pointerdown',closeFromOutside);
  document.addEventListener('keydown',closeOnEscape);
  window.addEventListener('resize',updatePosition);
  window.addEventListener('scroll',updatePosition,true);
  return()=>{
   document.removeEventListener('pointerdown',closeFromOutside);
   document.removeEventListener('keydown',closeOnEscape);
   window.removeEventListener('resize',updatePosition);
   window.removeEventListener('scroll',updatePosition,true);
  };
 },[open]);

 const openCalendar=()=>{
  if(!draft||isValidDateInput(draft))setInvalidValue(null);
  const date=parseDateInput(value)||parseDateInput(draft)||indiaTodayIso();
  const [year,month]=date.split('-').map(Number);
  setCursor([year,month]);
  setOpen(true);
 };
 const finishEntry=()=>{
  if(!draft.trim()){
   setInvalidValue(null);
   onChange('');
   return true;
  }
  const normalized=normalizeDateInput(draft);
  if(!normalized){
   setInvalidValue(draft);
   return false;
  }
  setInvalidValue(null);
  onChange(normalized);
  return true;
 };
 const selectDate=(year,month,day)=>{
  const formatted=`${String(day).padStart(2,'0')}-${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][month-1]}-${String(year).padStart(4,'0')}`;
  setInvalidValue(null);
  onChange(formatted);
  setOpen(false);
 };
 const changeMonth=amount=>{
  const date=new Date(Date.UTC(cursor[0],cursor[1]-1+amount,1));
  setCursor([date.getUTCFullYear(),date.getUTCMonth()+1]);
 };
 const selectedDate=parseDateInput(value);
 const selectedIso=selectedDate||'';
 const todayIso=indiaTodayIso();
 const firstDay=new Date(Date.UTC(cursor[0],cursor[1]-1,1)).getUTCDay();
 const dayCount=new Date(Date.UTC(cursor[0],cursor[1],0)).getUTCDate();
 const calendarCells=[...Array(firstDay).fill(null),...Array.from({length:dayCount},(_,index)=>index+1)];
 while(calendarCells.length%7)calendarCells.push(null);
 const calendar= open&&createPortal(
  <div ref={calendarRef} className="date-picker-calendar" style={{top:position.top,left:position.left}} role="dialog" aria-label="Choose a date">
   <div className="date-picker-calendar-header">
    <button type="button" aria-label="Previous month" disabled={cursor[0]===1960&&cursor[1]===1} onClick={()=>changeMonth(-1)}><ChevronLeft size={17}/></button>
    <select aria-label="Month" value={cursor[1]} onChange={event=>setCursor([cursor[0],Number(event.target.value)])}>
     {['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].map((month,index)=><option key={month} value={index+1}>{month}</option>)}
    </select>
    <select aria-label="Year" value={cursor[0]} onChange={event=>setCursor([Number(event.target.value),cursor[1]])}>
     {Array.from({length:101},(_,index)=>1960+index).map(year=><option key={year} value={year}>{year}</option>)}
    </select>
    <button type="button" aria-label="Next month" disabled={cursor[0]===2060&&cursor[1]===12} onClick={()=>changeMonth(1)}><ChevronRight size={17}/></button>
   </div>
   <div className="date-picker-calendar-grid date-picker-weekdays" aria-hidden="true">
    {['Su','Mo','Tu','We','Th','Fr','Sa'].map(day=><span key={day}>{day}</span>)}
   </div>
   <div className="date-picker-calendar-grid">
    {calendarCells.map((day,index)=>{
     if(!day)return <span key={`empty-${index}`}/>;
     const iso=`${String(cursor[0]).padStart(4,'0')}-${String(cursor[1]).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
     const classes=['date-picker-day',iso===todayIso?'today':'',iso===selectedIso?'selected':''].filter(Boolean).join(' ');
     return <button key={iso} type="button" className={classes} aria-pressed={iso===selectedIso}
      onMouseDown={event=>event.preventDefault()} onClick={()=>selectDate(cursor[0],cursor[1],day)}>{day}</button>;
    })}
   </div>
  </div>,
  document.body
 );
 return <div className="date-picker">
  <div ref={controlRef} className={`date-picker-control${invalid?' invalid':''}`}>
   <input id={inputId} type="text" inputMode="text" autoComplete="off" placeholder="10-Nov-2027" value={draft}
    aria-invalid={invalid} aria-describedby={invalid?`${inputId}-error`:undefined}
    onFocus={openCalendar} onClick={openCalendar} onBlur={finishEntry}
    onChange={event=>{setInvalidValue(null);onChange(event.target.value)}}
    onKeyDown={event=>{
     if(event.key==='Enter'){event.preventDefault();if(finishEntry())setOpen(false)}
    }}/>
   <button type="button" className="date-picker-toggle" aria-label="Open calendar" aria-expanded={open}
    onMouseDown={event=>event.preventDefault()} onClick={()=>open?setOpen(false):openCalendar()}>
    <CalendarDays size={18}/>
   </button>
  </div>
  {errorMessage&&<span id={`${inputId}-error`} className="date-picker-error">{errorMessage}</span>}
  {calendar}
 </div>;
}

function validDateRangeInput(validFrom,validTo,{allowSameDate=false}={}){
 if(!validFrom&&!validTo)return true;
 const from=parseDateInput(validFrom),to=parseDateInput(validTo);
 return Boolean(from&&to&&(allowSameDate?to>=from:to>from));
}

function dateRangeOrderInvalid(validFrom,validTo){
 const from=parseDateInput(validFrom),to=parseDateInput(validTo);
 return Boolean(from&&to&&to<=from);
}

function hasEnteredValue(value){
 return value!=null&&String(value).trim()!=='';
}

function vehicleNumberKey(value){
 return String(value??'').toUpperCase().replace(/[\s-]/g,'');
}

function duplicateValueKey(value){
 return String(value??'').replace(/\s/g,'').toUpperCase();
}

const vehicleDuplicateFieldData={
 vehicleNumber:{label:'Vehicle Number',values:item=>[item.vehicleNumber]},
 policyNumber:{label:'Policy Number',values:item=>[item.insurance?.number]},
 permitNumber:{label:'Permit Number',values:item=>[item.statePermit?.number,item.nationalPermit?.number]},
 receiptNumber:{label:'Receipt Number',values:item=>[item.tax?.receiptNumber]},
 applicationNumber:{label:'Application Number',values:item=>[item.tax?.number]},
 pucNumber:{label:'PUC Certificate Number',values:item=>[item.puc?.number]}
};

function findVehicleDocumentDuplicate(items,checks,excludeId){
 for(const check of checks){
  const normalized=duplicateValueKey(check.value);
  if(!normalized)continue;
  const field=vehicleDuplicateFieldData[check.field];
  const duplicate=items.find(item=>
   !(excludeId!=null&&String(item._id)===String(excludeId))
   &&field.values(item).some(value=>duplicateValueKey(value)===normalized)
  );
  if(duplicate)return `Duplicate entry: this ${field.label} already exists for vehicle ${duplicate.vehicleNumber}.`;
 }
 return null;
}

function vehicleAddDuplicateChecks(form){
 return [
  {field:'vehicleNumber',value:form.vehicleNumber},
  {field:'policyNumber',value:form.insuranceNumber},
  {field:'permitNumber',value:form.statePermitNumber},
  {field:'permitNumber',value:form.nationalPermitNumber},
  {field:'receiptNumber',value:form.taxReceiptNumber},
  {field:'applicationNumber',value:form.taxNumber},
  {field:'pucNumber',value:form.pucNumber}
 ];
}

function vehicleUpdateDuplicateChecks(update){
 if(update.certificateType==='insurance')return [{field:'policyNumber',value:update.number}];
 if(update.certificateType==='statePermit'||update.certificateType==='nationalPermit')
  return [{field:'permitNumber',value:update.number}];
 if(update.certificateType==='tax')return [
  {field:'applicationNumber',value:update.number},
  {field:'receiptNumber',value:update.receiptNumber}
 ];
 if(update.certificateType==='puc')return [{field:'pucNumber',value:update.number}];
 return [];
}

function vehicleCertificateDuplicateField(key){
 if(key==='insurance')return 'policyNumber';
 if(key==='statePermit'||key==='nationalPermit')return 'permitNumber';
 if(key==='tax')return 'applicationNumber';
 if(key==='puc')return 'pucNumber';
 return null;
}

function findDriverDuplicate(items,value,excludeId){
 const normalized=duplicateValueKey(value);
 if(!normalized)return null;
 const duplicate=items.find(item=>
  !(excludeId!=null&&String(item._id)===String(excludeId))
  &&duplicateValueKey(item.drivingLicenceNumber)===normalized
 );
 return duplicate?`Duplicate entry: this DL Number already exists for driver ${duplicate.fullName||duplicate.drivingLicenceNumber}.`:null;
}

function certificateSectionHasValues(values,key){
 return [values[`${key}Number`],values[`${key}ValidFrom`],values[`${key}ValidTo`],
  ...(key==='tax'?[values.taxReceiptNumber]:[]),
  ...(key==='registration'?[values.chassisNumber,values.engineNumber,values.unladenWeightKgs,values.ladenGvWeightKgs]:[])
 ].some(hasEnteredValue);
}

function vehicleCertificateChanged(row,update){
 const current=row?.[update.certificateType]||{};
 return String(current.number||'')!==String(update.number||'')
  ||dateInputValue(current.validFrom)!==update.validFrom
  ||dateInputValue(current.validTo)!==update.validTo
  ||(update.certificateType==='tax'&&String(current.receiptNumber||'')!==String(update.receiptNumber||''))
  ||(update.certificateType==='registration'
   &&(String(row?.chassisNumber||'')!==String(update.chassisNumber||'')
    ||String(row?.engineNumber||'')!==String(update.engineNumber||'')));
}

function driverDocumentChanged(row,update){
 const current=row?.[update.licenceType==='Transport'?'transport':'nonTransport']||{};
 return String(row?.fullName||'')!==String(update.fullName||'')
  ||dateInputValue(row?.dob)!==update.dob
  ||String(row?.drivingLicenceNumber||'')!==String(update.drivingLicenceNumber||'')
  ||dateInputValue(current.validFrom)!==update.validFrom
  ||dateInputValue(current.validTo)!==update.validTo;
}

const pendingRegistryLoads=new Map();
function loadRegistryItems(path,label){
 if(pendingRegistryLoads.has(path))return pendingRegistryLoads.get(path);
 const request=axios.get(path).then(response=>{
  if(!Array.isArray(response.data?.items))throw new Error(`Unexpected ${label} list response`);
  return response.data.items;
 }).catch(error=>{
  console.error(`[Vehicle Registry] ${label} list request failed`,{
   path,status:error.response?.status,data:error.response?.data,message:error.message
  });
  showToast(`Could not load ${label}. Please try again.`,'error');
  return null;
 }).finally(()=>pendingRegistryLoads.delete(path));
 pendingRegistryLoads.set(path,request);
 return request;
}

function notifyRegistryUpdated(){
 window.dispatchEvent(new Event('document-registry-updated'));
}

function excelDateCell(value){
 if(!value)return null;
 const date=new Date(String(value).length===10?`${value}T00:00:00+05:30`:value);
 if(!Number.isFinite(date.getTime()))return null;
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(date);
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,Number(part.value)]));
 const excelDate=new Date(Date.UTC(2000,0,1));
 excelDate.setUTCFullYear(values.year,values.month-1,values.day);
 const serial=excelDate.getTime()/86400000+25569;
 return {t:'n',v:serial,z:'dd-mmm-yyyy'};
}

function createRegistryExportSheet(headers,rows,dateColumns){
 const ws=XLSX.utils.aoa_to_sheet([headers,...rows.map(row=>row.map((value,column)=>
  dateColumns.has(column)?'':String(value??'')
 ))]);
 rows.forEach((row,rowIndex)=>{
  dateColumns.forEach(column=>{
   const cellAddress=XLSX.utils.encode_cell({r:rowIndex+1,c:column});
   const cell=excelDateCell(row[column]);
   if(cell)ws[cellAddress]=cell;
  });
 });
 ws['!cols']=headers.map((header,column)=>{
  const maxLength=rows.reduce((max,row)=>{
   const value=dateColumns.has(column)?formatDateDDMMMYYYY(row[column]):String(row[column]??'');
   return Math.max(max,value.length);
  },header.length);
  return {wch:maxLength+2};
 });
 return ws;
}

async function compressImage(file){
 const bitmap=await createImageBitmap(file);
 const canvas=document.createElement('canvas');
 canvas.width=bitmap.width;canvas.height=bitmap.height;
 const context=canvas.getContext('2d',{alpha:false});
 context.drawImage(bitmap,0,0,canvas.width,canvas.height);
 let quality=0.90,blob=null;
 for(let step=0;step<6&&(!blob||blob.size>350*1024);step++){
  blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
  quality=Math.max(0.40,quality-0.10);
 }
 return {blob:new File([blob],file.name.replace(/\.(png|jpe?g)$/i,'.jpg'),{type:'image/jpeg'}),
  message:blob?.size>350*1024?`Final stored size ${(blob.size/1024).toFixed(0)} KB; compression could not reduce it below 350 KB.`:
  `Compressed to ${(blob.size/1024).toFixed(0)} KB.`};
}

async function prepareUpload(file,{maxSize=4*1024*1024}={}){
 if (!file) return null;
 if (file.size>maxSize) throw new Error(`File is too large. Maximum allowed size is ${maxSize/(1024*1024)} MB.`);
 if (!['application/pdf','image/jpeg','image/png'].includes(file.type)) throw new Error('Invalid file type. Only PDF, JPG, JPEG and PNG files are allowed.');
 if (file.type==='application/pdf'){
  try {
   const bytes=await file.arrayBuffer();
   const pdf=await PDFDocument.load(bytes,{updateMetadata:false});
   pdf.setTitle('');pdf.setAuthor('');pdf.setSubject('');pdf.setKeywords([]);
   const result=await pdf.save({useObjectStreams:true,addDefaultByteRange:false});
   const blob=new Blob([result],{type:'application/pdf'});
   if (blob.size>350*1024) return {file:new File([blob],file.name,{type:'application/pdf'}),
    originalSize:file.size,sizeMessage:`Final stored size ${(blob.size/1024).toFixed(0)} KB; the PDF could not be reduced below 350 KB.`};
   return {file:new File([blob],file.name,{type:'application/pdf'}),originalSize:file.size,
    sizeMessage:`Compressed PDF to ${(blob.size/1024).toFixed(0)} KB.`};
  } catch {
   return {file,originalSize:file.size,sizeMessage:'PDF saved at its smallest available size.'};
  }
 }
 const result=await compressImage(file);
 return {file:result.blob,originalSize:file.size,sizeMessage:result.message};
}

function statusCell(validTo){
 const status=documentStatus(validTo);
 if (!status) return <span>-</span>;
 return <span className={`valid-status ${status.className}`}>{formatDateDDMMMYYYY(validTo)}</span>;
}

export function NotificationBell({Modal,AnimatedButton,locationKey,hasVehicleRegistryView}){
 const [open,setOpen]=useState(false);const [items,setItems]=useState([]);
 const request=useRef(null);
 const close=()=>{
  setOpen(false);
  if(!hasVehicleRegistryView)return;
  axios.get('/document-registry/notifications')
   .then(response=>setItems(Array.isArray(response.data?.items)?response.data.items:[]))
   .catch(error=>console.error('[Vehicle Registry] notification refresh failed',{
    status:error.response?.status,data:error.response?.data,message:error.message
   }));
 };
 useEffect(()=>{
  const load=()=>{
   if(!hasVehicleRegistryView)return Promise.resolve();
   if(request.current)return request.current;
   request.current=axios.get('/document-registry/notifications')
    .then(r=>setItems(Array.isArray(r.data?.items)?r.data.items:[]))
    .catch(error=>console.error('[Vehicle Registry] notification request failed',{
     status:error.response?.status,data:error.response?.data,message:error.message
    }))
    .finally(()=>{request.current=null});
   return request.current;
  };
  load();
  const timer=setInterval(load,5*60*1000);
  window.addEventListener('document-registry-updated',load);
  return()=>{clearInterval(timer);window.removeEventListener('document-registry-updated',load)};
 },[locationKey,hasVehicleRegistryView]);
 useEffect(()=>{
  if(!open||!hasVehicleRegistryView)return;
  axios.post('/document-registry/notifications/seen')
   .catch(error=>console.error('[Vehicle Registry] notification seen update failed',{
    status:error.response?.status,data:error.response?.data,message:error.message
   }));
 },[open,hasVehicleRegistryView]);
 return <>
  <AnimatedButton variant="ghost" className="notification-bell" aria-label="Document expiry notifications" onClick={()=>setOpen(!open)}>
   <Bell size={18}/>{items.length>0&&<span className="notification-count">{items.length}</span>}
  </AnimatedButton>
  <Modal open={open} onClose={close} title="Document Notifications" size="md">
   <div className="notification-list">{!hasVehicleRegistryView?<div className="no-rows">You do not have permission to view document notifications.</div>:items.length?items.map((item,i)=>
    <div key={`${item._id||item.kind}-${i}`} className={`notification-item ${item.kind==='extended'?'extended':documentStatusForRemaining(item.remaining)?.className||'expiring'}`}>
     {item.message}
    </div>):<div className="no-rows">No expiry notifications</div>}</div>
  </Modal>
 </>;
}

export function VehicleDocTab({selectedVehicle,user,Modal,AnimatedButton,Table}) {
  const [items,setItems]=useState([]);const [search,setSearch]=useState('');
  const [addOpen,setAddOpen]=useState(false);const [updateOpen,setUpdateOpen]=useState(false);
  const [renewalOpen,setRenewalOpen]=useState(false);const [renewalType,setRenewalType]=useState('');
  const [renewalForm,setRenewalForm]=useState({number:'',receiptNumber:'',validFrom:'',validTo:'',chassisNumber:'',engineNumber:'',unladenWeightKgs:'',ladenGvWeightKgs:'',file:null});
  const [historyOpen,setHistoryOpen]=useState(false);const [deleteTarget,setDeleteTarget]=useState(null);
  const [history,setHistory]=useState([]);const [row,setRow]=useState(null);const [deleteText,setDeleteText]=useState('');
  const [historyVersionTarget,setHistoryVersionTarget]=useState(null);const [historyDeleteText,setHistoryDeleteText]=useState('');
  const [historyEditOpen,setHistoryEditOpen]=useState(false);const [historyEditVersion,setHistoryEditVersion]=useState(null);
  const [historyEdit,setHistoryEdit]=useState({number:'',receiptNumber:'',validFrom:'',validTo:'',chassisNumber:'',engineNumber:'',unladenWeightKgs:'',ladenGvWeightKgs:'',file:null});
  const empty=()=>({vehicleNumber:'',chassisNumber:'',engineNumber:'',fuelType:'',unladenWeightKgs:'',ladenGvWeightKgs:'',taxReceiptNumber:'',...Object.fromEntries(certificateTypes.flatMap(([key])=>[
   [`${key}Number`,''],[`${key}ValidFrom`,''],[`${key}ValidTo`,'']
  ])),files:{}});
  const [form,setForm]=useState(empty());
  const [update,setUpdate]=useState({certificateType:'registration',number:'',validFrom:'',validTo:'',chassisNumber:'',engineNumber:'',fuelType:'',unladenWeightKgs:'',ladenGvWeightKgs:'',file:null});
  const [autoRead,setAutoRead]=useState({});
  const canManage=Boolean(user?.isAdmin||user?.permissions?.vehicleRegistry?.edit===true);
  const isAdmin=Boolean(user?.isAdmin||String(user?.role||'').toLowerCase()==='admin');
  const load=async()=>{const result=await loadRegistryItems('/document-registry/vehicle-documents','vehicle documents');if(result)setItems(result)};
  useEffect(()=>{
   let active=true;
   loadRegistryItems('/document-registry/vehicle-documents','vehicle documents').then(result=>{
    if(active&&result)setItems(result);
   });
   return()=>{active=false};
  },[]);
  const normalizeValue=e=>normalizeVehicleRegistrationInput(e.target.value);
  const netPassingWeight=(unladen,laden)=>{
   if(unladen===''||laden===''||!Number.isFinite(Number(unladen))||!Number.isFinite(Number(laden)))return '';
   return ((Number(laden)-Number(unladen))/1000).toFixed(3);
  };
  const validPositiveWeights=values=>['unladenWeightKgs','ladenGvWeightKgs'].every(key=>
   values[key]===''||(Number.isFinite(Number(values[key]))&&Number(values[key])>0)
  )&&(!hasEnteredValue(values.unladenWeightKgs)||!hasEnteredValue(values.ladenGvWeightKgs)
   ||Number(values.ladenGvWeightKgs)>Number(values.unladenWeightKgs));
  const weightRangeInvalid=values=>hasEnteredValue(values.unladenWeightKgs)&&hasEnteredValue(values.ladenGvWeightKgs)
   &&Number.isFinite(Number(values.unladenWeightKgs))&&Number.isFinite(Number(values.ladenGvWeightKgs))
   &&Number(values.ladenGvWeightKgs)<=Number(values.unladenWeightKgs);
  const autoReadKey=(context,section)=>`${context}:${section}`;
  const getAutoRead=(context,section)=>autoRead[autoReadKey(context,section)]||{};
  const isAutoReadPending=context=>Object.entries(autoRead).some(([key,state])=>
   key.startsWith(`${context}:`)&&state.loading
  );
  const clearAutoReadContext=context=>setAutoRead(current=>Object.fromEntries(
   Object.entries(current).filter(([key])=>!key.startsWith(`${context}:`))
  ));
  const markAutoFieldEdited=(context,section,field)=>{
   const target=extractionTargetField(context,section,field);
   const key=autoReadKey(context,section);
   setAutoRead(current=>{
    const state=current[key];
    if(!state?.fields?.[target])return current;
    return {...current,[key]:{...state,fields:{...state.fields,[target]:{...state.fields[target],edited:true}}}};
   });
  };
  const clearAutoFilledFields=(context,section,setValues)=>{
   const fields=extractionFields[section]||[];
   const state=getAutoRead(context,section);
   const patch=Object.fromEntries(fields.filter(([,field])=>
    !state.fields?.[extractionTargetField(context,section,field)]?.edited
   ).map(([,field])=>[extractionTargetField(context,section,field),'']));
   setValues(current=>({...current,...patch}));
   setAutoRead(current=>({...current,[autoReadKey(context,section)]:{
    loading:false,fields:Object.fromEntries(Object.entries(state.fields||{}).filter(([,meta])=>meta.edited)),
    warnings:[],error:'',wrongType:false
   }}));
  };
  const readVehicleDocument=async(context,section,file,currentValues,setValues)=>{
   if(!file||!extractionFields[section])return;
   const key=autoReadKey(context,section);
   const previousState=getAutoRead(context,section);
   const previousFields=previousState.fields||{};
   const preservedManualFields=new Set(extractionFields[section].flatMap(([,field])=>{
    const target=extractionTargetField(context,section,field);
    return previousFields[target]?.edited||(!previousFields[target]&&hasEnteredValue(currentValues[target]))
     ?[target]:[];
   }));
   setValues(current=>{
    const next={...current};
    for(const [,field] of extractionFields[section]){
     const target=extractionTargetField(context,section,field);
     if(previousFields[target]&&!previousFields[target].edited)next[target]='';
    }
    return next;
   });
   setAutoRead(current=>({...current,[key]:{
    ...previousState,loading:true,warnings:[],error:'',wrongType:false
   }}));
   const data=new FormData();
   data.append('documentType',section);
   data.append('file',file,file.name);
   const vehicleNumber=context==='add'?currentValues.vehicleNumber:row?.vehicleNumber;
   const existing=items.find(item=>vehicleNumberKey(item.vehicleNumber)===vehicleNumberKey(vehicleNumber));
   data.append('vehicleNumber',vehicleNumber||'');
   data.append('masterChassisNumber',existing?.chassisNumber||currentValues.chassisNumber||row?.chassisNumber||'');
   data.append('masterEngineNumber',existing?.engineNumber||currentValues.engineNumber||row?.engineNumber||'');
   try{
    const response=await axios.post('/document-registry/extract-document',data,{headers:{'Content-Type':'multipart/form-data'}});
    const result=extractionPatch(context,section,response.data?.fields,response.data?.confidence);
    setValues(current=>{
     const next={...current,...result.patch};
     for(const [,field] of extractionFields[section]){
      const target=extractionTargetField(context,section,field);
      if(preservedManualFields.has(target))next[target]=current[target];
     }
     return next;
    });
    setAutoRead(current=>{
     const fields={...result.metadata};
     for(const target of preservedManualFields){
      if(!previousFields[target]?.edited)delete fields[target];
     }
     for(const [target,metadata] of Object.entries(previousFields)){
      if(metadata.edited&&fields[target])fields[target]={...fields[target],edited:true};
     }
     return {...current,[key]:{
      loading:false,fields,warnings:response.data?.warnings||[],error:'',wrongType:false
     }};
    });
   }catch(error){
    const wrongType=error.response?.data?.code==='wrong_document_type';
    setAutoRead(current=>({...current,[key]:{
     loading:false,fields:Object.fromEntries(Object.entries(previousFields).filter(([,metadata])=>metadata.edited)),
     warnings:[],wrongType,
     error:wrongType
      ?error.response?.data?.error||`This does not look like a ${section==='statePermit'||section==='nationalPermit'?'Permit':section} document.`
      :'Could not read the document. Please fill the details manually.'
    }}));
   }
  };
  const selectDocumentFile=(context,section,file,currentValues,setValues)=>{
   if(!file)return;
   if(file.size>10*1024*1024){showToast('File is too large. Maximum allowed size is 10 MB.','error');return;}
   if(!['application/pdf','image/jpeg','image/png'].includes(file.type)){
    showToast('Invalid file type. Only PDF, JPG, JPEG and PNG files are allowed.','error');return;
   }
   if(context==='add')setValues(current=>({...current,files:{...current.files,[section]:file}}));
   else setValues(current=>({...current,file}));
   if(extractionFields[section])readVehicleDocument(context,section,file,currentValues,setValues);
  };
  const warnDuplicate=(field,value,excludeId)=>{
   if(!field)return;
   const error=findVehicleDocumentDuplicate(items,[{field,value}],excludeId);
   if(error)showToast(error,'error');
  };
  const saveAdd=async()=>{
   if(isAutoReadPending('add')){showToast('Please wait for document reading to finish.','error');return;}
   const check=validateVehicleRegistration(form.vehicleNumber);
   if(!check.valid){showToast(VEHICLE_REGISTRATION_ERROR,'error');return;}
   if(certificateTypes.some(([key])=>dateRangeOrderInvalid(form[`${key}ValidFrom`],form[`${key}ValidTo`]))){
    showToast('Valid To must be after Valid From','error');return;
   }
   if(!certificateTypes.every(([key])=>validDateRangeInput(form[`${key}ValidFrom`],form[`${key}ValidTo`]))){showToast('Enter valid dd-mmm-yyyy dates, with Valid To after Valid From.','error');return;}
   const duplicate=findVehicleDocumentDuplicate(items,vehicleAddDuplicateChecks(form));
   if(duplicate){showToast(duplicate,'error');return;}
   const missingUpload=certificateTypes.find(([key])=>certificateSectionHasValues(form,key)&&!form.files[key]);
   if(missingUpload){showToast(`Please upload the ${missingUpload[1]} document for this section.`,'error');return;}
   if(!validPositiveWeights(form)){
    showToast(weightRangeInvalid(form)?'Laden / GV Weight must be greater than Unladen Weight.':'Weights must be positive numbers.','error');return;
   }
   try{
    const data=new FormData();data.append('vehicleNumber',check.normalized);data.append('chassisNumber',form.chassisNumber);data.append('engineNumber',form.engineNumber);
    data.append('fuelType',form.fuelType);data.append('unladenWeightKgs',form.unladenWeightKgs);data.append('ladenGvWeightKgs',form.ladenGvWeightKgs);
    for(const [key] of certificateTypes){
     data.append(`${key}Number`,form[`${key}Number`]||'');
     data.append(`${key}ValidFrom`,dateInputToIso(form[`${key}ValidFrom`]));
     data.append(`${key}ValidTo`,dateInputToIso(form[`${key}ValidTo`]));
     if(key==='tax')data.append('taxReceiptNumber',form.taxReceiptNumber||'');
     if(form.files[key]){
      const prepared=await prepareUpload(form.files[key],{maxSize:10*1024*1024});data.append(`${key}File`,prepared.file,prepared.file.name);
      data.append(`${key}OriginalSize`,String(prepared.originalSize));data.append(`${key}SizeMessage`,prepared.sizeMessage||'');
     }
    }
    await axios.post('/document-registry/vehicle-documents',data,{headers:{'Content-Type':'multipart/form-data'}});
    showToast('Vehicle document added');setAddOpen(false);setForm(empty());notifyRegistryUpdated();load();
   }catch(e){showToast(e.response?.data?.error||e.message||'Save failed','error');}
  };
  const openUpdate=row=>{
   clearAutoReadContext('update');
   setRow(row);setUpdate({certificateType:'registration',number:row.registration?.number||'',receiptNumber:'',validFrom:dateInputValue(row.registration?.validFrom),validTo:dateInputValue(row.registration?.validTo),chassisNumber:row.chassisNumber||'',engineNumber:row.engineNumber||'',fuelType:row.fuelType||'',unladenWeightKgs:row.unladenWeightKgs??'',ladenGvWeightKgs:row.ladenGvWeightKgs??'',file:null});setUpdateOpen(true);
  };
  const changeCertificateType=value=>{
   clearAutoReadContext('update');
   const cert=row?.[value];setUpdate({...update,certificateType:value,number:cert?.number||'',receiptNumber:value==='tax'?cert?.receiptNumber||'':'',validFrom:dateInputValue(cert?.validFrom),validTo:dateInputValue(cert?.validTo),chassisNumber:row?.chassisNumber||'',engineNumber:row?.engineNumber||'',file:null});
  };
  const openRenewal=row=>{
   clearAutoReadContext('renewal');
   setRow(row);setRenewalType('');
   setRenewalForm({number:'',receiptNumber:'',validFrom:'',validTo:'',chassisNumber:'',engineNumber:'',unladenWeightKgs:'',ladenGvWeightKgs:'',file:null});
   setRenewalOpen(true);
  };
  const saveRenewal=async()=>{
   if(isAutoReadPending('renewal')){showToast('Please wait for document reading to finish.','error');return;}
   if(!renewalType){showToast('Select an Update Type.','error');return;}
   if(dateRangeOrderInvalid(renewalForm.validFrom,renewalForm.validTo)){
    showToast('Valid To must be after Valid From','error');return;
   }
   if(!validDateRangeInput(renewalForm.validFrom,renewalForm.validTo,{allowSameDate:!extractionFields[renewalType]})){
    showToast('Enter valid dd-mmm-yyyy dates, with Valid To on or after Valid From.','error');return;
   }
   if(!renewalForm.file){showToast('Please upload the new certificate.','error');return;}
   if(renewalType==='registration'&&!validPositiveWeights(renewalForm)){
    showToast(weightRangeInvalid(renewalForm)?'Laden / GV Weight must be greater than Unladen Weight.':'Weights must be positive numbers.','error');return;
   }
   const duplicateChecks=[
    {field:'vehicleNumber',value:row?.vehicleNumber},
    ...vehicleUpdateDuplicateChecks({
     certificateType:renewalType,
     number:renewalForm.number,
     receiptNumber:renewalForm.receiptNumber
    })
   ];
   const duplicate=findVehicleDocumentDuplicate(items,duplicateChecks,row?._id);
   if(duplicate){showToast(duplicate,'error');return;}
   try{
    const data=new FormData();
    data.append('certificateType',renewalType);
    data.append('number',renewalForm.number);
    data.append('validFrom',dateInputToIso(renewalForm.validFrom));
    data.append('validTo',dateInputToIso(renewalForm.validTo));
    data.append('historyEdit','true');
    data.append('renewal','true');
    if(renewalType==='tax')data.append('taxReceiptNumber',renewalForm.receiptNumber);
    if(renewalType==='registration'){
     data.append('chassisNumber',renewalForm.chassisNumber||row?.chassisNumber||'');
     data.append('engineNumber',renewalForm.engineNumber||row?.engineNumber||'');
     data.append('unladenWeightKgs',renewalForm.unladenWeightKgs||row?.unladenWeightKgs||'');
     data.append('ladenGvWeightKgs',renewalForm.ladenGvWeightKgs||row?.ladenGvWeightKgs||'');
    }
    const prepared=await prepareUpload(renewalForm.file,{maxSize:10*1024*1024});
    data.append('file',prepared.file,prepared.file.name);
    data.append('originalSize',String(prepared.originalSize));
    data.append('sizeMessage',prepared.sizeMessage||'');
    const response=await axios.put(`/document-registry/vehicle-documents/${row._id}`,data,{headers:{'Content-Type':'multipart/form-data'}});
    setRow(response.data);setRenewalOpen(false);notifyRegistryUpdated();
    showToast('New certificate saved');await load();
   }catch(error){showToast(error.response?.data?.error||error.message||'Update failed','error');}
  };
  const saveUpdate=async()=>{
   if(isAutoReadPending('update')){showToast('Please wait for document reading to finish.','error');return;}
   if(dateRangeOrderInvalid(update.validFrom,update.validTo)){showToast('Valid To must be after Valid From','error');return;}
   if(!validDateRangeInput(update.validFrom,update.validTo)){showToast('Enter valid dd-mmm-yyyy dates, with Valid To after Valid From.','error');return;}
   const duplicate=findVehicleDocumentDuplicate(items,vehicleUpdateDuplicateChecks(update),row?._id);
   if(duplicate){showToast(duplicate,'error');return;}
   if(vehicleCertificateChanged(row,update)&&!update.file){showToast('Please upload the document for this change.','error');return;}
   if(!validPositiveWeights(update)){
    showToast(weightRangeInvalid(update)?'Laden / GV Weight must be greater than Unladen Weight.':'Weights must be positive numbers.','error');return;
   }
   try{
    const data=new FormData();data.append('certificateType',update.certificateType);
    data.append('number',certificateNumberLabels[update.certificateType]===null
     ?row?.[update.certificateType]?.number||''
     :update.number);data.append('validFrom',dateInputToIso(update.validFrom));data.append('validTo',dateInputToIso(update.validTo));
    if(update.certificateType==='tax')data.append('taxReceiptNumber',update.receiptNumber||'');
    data.append('chassisNumber',update.chassisNumber);data.append('engineNumber',update.engineNumber);
    data.append('fuelType',update.fuelType);data.append('unladenWeightKgs',update.unladenWeightKgs);data.append('ladenGvWeightKgs',update.ladenGvWeightKgs);
    if(update.file){
     const prepared=await prepareUpload(update.file,{maxSize:10*1024*1024});data.append('file',prepared.file,prepared.file.name);
     data.append('originalSize',String(prepared.originalSize));data.append('sizeMessage',prepared.sizeMessage||'');
    }
    await axios.put(`/document-registry/vehicle-documents/${row._id}`,data,{headers:{'Content-Type':'multipart/form-data'}});
    showToast('Vehicle document updated');setUpdateOpen(false);notifyRegistryUpdated();load();
   }catch(e){showToast(e.response?.data?.error||e.message||'Update failed','error');}
  };
  const openHistory=async(row,type)=>{
   setRow(row);setHistory([]);setHistoryOpen(true);
   try{const r=await axios.get('/document-registry/document-history',{params:{ownerType:'vehicle',ownerId:row._id,certificateType:type}});setHistory(r.data.items||[]);}catch{setHistory([]);}
  };
  const openAllHistory=async row=>{
   setRow(row);setHistory([]);setHistoryOpen(true);
   try{
    const r=await axios.get('/document-registry/document-history',{params:{ownerType:'vehicle',ownerId:row._id}});
    if(!Array.isArray(r.data?.items))throw new Error('Unexpected vehicle document history response');
    setHistory(r.data.items);
   }catch(error){
    setHistory([]);
    showToast(error.response?.data?.error||error.message||'Could not load document history.','error');
   }
  };
  const openHistoryEdit=version=>{
   clearAutoReadContext('history-edit');
   setHistoryEditVersion(version);
   setHistoryEdit({
    number:version.number||'',receiptNumber:row?.tax?.receiptNumber||'',
    validFrom:dateInputValue(version.validFrom),validTo:dateInputValue(version.validTo),
    chassisNumber:version.chassisNumber||row?.chassisNumber||'',
    engineNumber:version.engineNumber||row?.engineNumber||'',
    unladenWeightKgs:row?.unladenWeightKgs??'',ladenGvWeightKgs:row?.ladenGvWeightKgs??'',file:null
   });
   setHistoryEditOpen(true);
  };
  const saveHistoryEdit=async()=>{
   if(isAutoReadPending('history-edit')){showToast('Please wait for document reading to finish.','error');return;}
   const historySection=historyEditVersion?.certificateType;
   const strictDateRange=Boolean(extractionFields[historySection]);
   if(strictDateRange&&dateRangeOrderInvalid(historyEdit.validFrom,historyEdit.validTo)){
    showToast('Valid To must be after Valid From','error');return;
   }
   if(!validDateRangeInput(historyEdit.validFrom,historyEdit.validTo,{allowSameDate:!strictDateRange})){
    showToast('Enter valid dd-mmm-yyyy dates, with Valid To on or after Valid From.','error');return;
   }
   const duplicateChecks=[
    {field:'vehicleNumber',value:row?.vehicleNumber},
    ...vehicleUpdateDuplicateChecks({
     certificateType:historySection,
     number:historyEdit.number,
     receiptNumber:historyEdit.receiptNumber
    })
   ];
   const duplicate=findVehicleDocumentDuplicate(items,duplicateChecks,row?._id);
   if(duplicate){showToast(duplicate,'error');return;}
   if(historySection==='registration'&&!validPositiveWeights(historyEdit)){
    showToast(weightRangeInvalid(historyEdit)?'Laden / GV Weight must be greater than Unladen Weight.':'Weights must be positive numbers.','error');return;
   }
   const current=row?.[historySection]||{};
   const changed=String(current.number||'')!==String(historyEdit.number||'')
    ||dateInputValue(current.validFrom)!==historyEdit.validFrom
    ||dateInputValue(current.validTo)!==historyEdit.validTo
    ||(historySection==='tax'&&String(current.receiptNumber||'')!==String(historyEdit.receiptNumber||''))
    ||(historySection==='registration'&&(String(row?.chassisNumber||'')!==String(historyEdit.chassisNumber||'')
     ||String(row?.engineNumber||'')!==String(historyEdit.engineNumber||'')
     ||String(row?.unladenWeightKgs??'')!==String(historyEdit.unladenWeightKgs??'')
     ||String(row?.ladenGvWeightKgs??'')!==String(historyEdit.ladenGvWeightKgs??'')));
   if(changed&&!historyEdit.file){showToast('Please upload the document for this change.','error');return;}
   try{
    const data=new FormData();
    data.append('certificateType',historySection);
    data.append('number',historyEdit.number);
    data.append('validFrom',dateInputToIso(historyEdit.validFrom));
    data.append('validTo',dateInputToIso(historyEdit.validTo));
    data.append('historyEdit','true');
    if(historySection==='tax')data.append('taxReceiptNumber',historyEdit.receiptNumber);
    if(historySection==='registration'){
     data.append('chassisNumber',historyEdit.chassisNumber);
     data.append('engineNumber',historyEdit.engineNumber);
     data.append('unladenWeightKgs',historyEdit.unladenWeightKgs);
     data.append('ladenGvWeightKgs',historyEdit.ladenGvWeightKgs);
    }
    if(historyEdit.file){
     const prepared=await prepareUpload(historyEdit.file,{maxSize:10*1024*1024});
     data.append('file',prepared.file,prepared.file.name);
     data.append('originalSize',String(prepared.originalSize));
     data.append('sizeMessage',prepared.sizeMessage||'');
    }
    const response=await axios.put(`/document-registry/vehicle-documents/${row._id}`,data,{headers:{'Content-Type':'multipart/form-data'}});
    showToast('Document history updated');
    setHistoryEditOpen(false);setHistoryEditVersion(null);notifyRegistryUpdated();
    await load();
    await openHistory(response.data,historySection);
   }catch(error){showToast(error.response?.data?.error||error.message||'Update failed','error');}
  };
  const removeVersion=async(version)=>{
   if(!isAdmin)return;
   try{
    await axios.delete(`/document-registry/document-history/${version._id}`,{data:{confirmText:historyDeleteText}});
    setHistoryVersionTarget(null);setHistoryDeleteText('');
    await openHistory(row,version.certificateType);
   }catch(e){showToast(e.response?.data?.error||'Delete failed','error');}
  };
  const confirmDelete=async()=>{
   try{await axios.delete(`/document-registry/vehicle-documents/${deleteTarget._id}`,{data:{confirmText:deleteText}});showToast('Vehicle document deleted');setDeleteTarget(null);setDeleteText('');notifyRegistryUpdated();load();}catch(e){showToast(e.response?.data?.error||'Delete failed','error');}
  };
  const normalizedSearch=search.trim().toLowerCase();
  const updateSection=update.certificateType;
  const updateLabel=certificateTypes.find(([key])=>key===updateSection)?.[1]||updateSection;
  const updateRead=getAutoRead('update',updateSection);
  const updateRangeError=dateRangeOrderInvalid(update.validFrom,update.validTo)?'Valid To must be after Valid From':'';
  const renewalRead=getAutoRead('renewal',renewalType);
  const renewalRangeError=dateRangeOrderInvalid(renewalForm.validFrom,renewalForm.validTo)?'Valid To must be after Valid From':'';
  const historyEditSection=historyEditVersion?.certificateType||'';
  const historyEditRead=getAutoRead('history-edit',historyEditSection);
  const historyEditRangeError=dateRangeOrderInvalid(historyEdit.validFrom,historyEdit.validTo)?'Valid To must be after Valid From':'';
  const selectedVehicleKey=vehicleNumberKey(selectedVehicle?.vehicleNumber);
  const filtered=items.filter(item=>{
   const matchesSelectedVehicle=!selectedVehicleKey||vehicleNumberKey(item.vehicleNumber)===selectedVehicleKey;
   const searchable=String(JSON.stringify({
    vehicle:item.vehicleNumber,chassis:item.chassisNumber,engine:item.engineNumber,
    registration:item.registration,insurance:item.insurance,fitness:item.fitness,statePermit:item.statePermit,
    nationalPermit:item.nationalPermit,tax:item.tax,puc:item.puc
   })??'').toLowerCase();
   return matchesSelectedVehicle&&searchable.includes(normalizedSearch);
  });
  const cell=(item,key)=>{
   const cert=item[key];return <div key={key} className="certificate-cell"><div>{cert?.number||'-'} {cert&&<button className="icon-link" onClick={()=>openHistory(item,key)} title="View certificate history"><Eye size={14}/></button>}</div>{key==='tax'&&cert&&<div>Receipt No.: {cert.receiptNumber||'-'}</div>}{statusCell(cert?.validTo)}</div>;
  };
  const download=()=>{
   const headers=[
    'Vehicle Number','Engine Number','Chassis Number',
    'Registration Valid From','Registration Valid To',
    'Policy Number','Insurance Valid From','Insurance Valid To',
    'Fitness Valid From','Fitness Valid To',
    'Permit No.','State Permit Valid From','State Permit Valid To',
    'Permit No.','National Permit Valid From','National Permit Valid To',
    'Application No.','Receipt No.','Tax Valid From','Tax Valid To',
    'PUC Certificate Number','PUC Valid From','PUC Valid To',
    'Fuel Type','Unladen Weight (Kgs)','Laden/GV Weight (Kgs)','Net Passing Weight (MT)'
   ];
   const data=filtered.map(item=>[
    item.vehicleNumber||'',item.engineNumber||'',item.chassisNumber||'',
    item.registration?.validFrom||'',item.registration?.validTo||'',
    item.insurance?.number||'',item.insurance?.validFrom||'',item.insurance?.validTo||'',
    item.fitness?.validFrom||'',item.fitness?.validTo||'',
    item.statePermit?.number||'',item.statePermit?.validFrom||'',item.statePermit?.validTo||'',
    item.nationalPermit?.number||'',item.nationalPermit?.validFrom||'',item.nationalPermit?.validTo||'',
    item.tax?.number||'',item.tax?.receiptNumber||'',item.tax?.validFrom||'',item.tax?.validTo||'',
    item.puc?.number||'',item.puc?.validFrom||'',item.puc?.validTo||'',
    item.fuelType||'',item.unladenWeightKgs??'',item.ladenGvWeightKgs??'',
    item.unladenWeightKgs==null||item.ladenGvWeightKgs==null?'':((item.ladenGvWeightKgs-item.unladenWeightKgs)/1000).toFixed(3)
   ]);
   const dateColumns=new Set([3,4,6,7,8,9,11,12,14,15,18,19,21,22]);
   const wb=XLSX.utils.book_new();const ws=createRegistryExportSheet(headers,data,dateColumns);XLSX.utils.book_append_sheet(wb,ws,'Vehicle Doc');
   XLSX.writeFile(wb,`Vehicle_Doc_History_${formatDateDDMMMYYYY(indiaTodayIso())}.xls`,{bookType:'biff8'});
  };
  return <>
   <div className="page-head document-page-head"><div><p className="eyebrow">Fleet master</p><h1>Vehicle Documents</h1></div>{canManage&&<AnimatedButton variant="green" onClick={()=>{clearAutoReadContext('add');setForm({...empty(),vehicleNumber:selectedVehicle?.vehicleNumber||''});setAddOpen(true)}}><Plus/> Add Vehicle Document</AnimatedButton>}</div>
   <div className="document-toolbar"><div className="search-box"><Search/><input placeholder="Search vehicle documents" value={search} onChange={e=>setSearch(e.target.value)} /></div><AnimatedButton variant="ghost" onClick={download} aria-label="Download Excel"><Download/> Download</AnimatedButton></div>
   <Table headers={['Vehicle / Chassis / Engine','Registration','Insurance','Fitness','State Permit','National Permit','Tax','PUC','Action']}
    rows={filtered.map(item=>{
     const expiring=expiringCertificateTypes(item);
     return [
      <div key="identity"><b>{item.vehicleNumber}</b><button className="icon-link" aria-label="View all document history" title="View all document history" onClick={()=>openAllHistory(item)}><ChevronDown size={14}/></button><br/>{item.chassisNumber||'-'} / {item.engineNumber||'-'}</div>,
      cell(item,'registration'),cell(item,'insurance'),cell(item,'fitness'),cell(item,'statePermit'),cell(item,'nationalPermit'),cell(item,'tax'),cell(item,'puc'),
      <div key="actions" className="row-actions">{canManage&&(expiring.length
       ?<AnimatedButton variant="blue" onClick={()=>openRenewal(item)}>Update</AnimatedButton>
       :<AnimatedButton variant="blue" onClick={()=>openUpdate(item)}><Edit3 size={16}/></AnimatedButton>)}{isAdmin&&<AnimatedButton variant="red" onClick={()=>{setDeleteText('');setDeleteTarget(item)}}><Trash2 size={16}/></AnimatedButton>}</div>
     ];
    })}/>
   <Modal open={addOpen} onClose={()=>setAddOpen(false)} title="Add Vehicle Document" size="lg">
    <div className="form-grid">
     <label className="span-2">Vehicle Registration Number<input value={form.vehicleNumber} onChange={e=>setForm({...form,vehicleNumber:normalizeValue(e)})} onBlur={()=>warnDuplicate('vehicleNumber',form.vehicleNumber)}/></label>
     <label>Fuel Type<select value={form.fuelType} onChange={e=>setForm({...form,fuelType:e.target.value})}><option value="">Select fuel type</option><option>Diesel</option><option>Petrol</option><option>CNG</option><option>Electric</option></select></label>
    </div>
    {certificateTypes.map(([key,label])=>{
     const state=getAutoRead('add',key);
     const rangeError=dateRangeOrderInvalid(form[`${key}ValidFrom`],form[`${key}ValidTo`]);
     return <div className="certificate-section" key={key}><h3>{label} Certificate</h3>
      <DocumentUploadReview sectionLabel={`${label} Certificate`} file={form.files[key]}
       onFileChange={file=>selectDocumentFile('add',key,file,form,setForm)}
       onReRead={()=>readVehicleDocument('add',key,form.files[key],form,setForm)}
       onClear={()=>clearAutoFilledFields('add',key,setForm)} readState={state}
       canAutoRead={Boolean(extractionFields[key])} AnimatedButton={AnimatedButton}>
       <div className="form-grid">
        {key==='registration'&&<>
         <AutoFillField label="Chassis Number" value={form.chassisNumber} fieldMeta={state.fields?.chassisNumber}>
          <input value={form.chassisNumber} onChange={event=>{
           setForm({...form,chassisNumber:event.target.value.toUpperCase().replace(/\s/g,'')});
           markAutoFieldEdited('add','registration','chassisNumber');
          }}/>
         </AutoFillField>
         <AutoFillField label="Engine Number" value={form.engineNumber} fieldMeta={state.fields?.engineNumber}>
          <input value={form.engineNumber} onChange={event=>{
           setForm({...form,engineNumber:event.target.value.toUpperCase().replace(/\s/g,'')});
           markAutoFieldEdited('add','registration','engineNumber');
          }}/>
         </AutoFillField>
         <AutoFillField label="Unladen Weight (Kgs)" value={form.unladenWeightKgs} fieldMeta={state.fields?.unladenWeightKgs}>
          <input type="number" min="0.000001" step="any" inputMode="decimal" value={form.unladenWeightKgs}
           onChange={event=>{setForm({...form,unladenWeightKgs:event.target.value});markAutoFieldEdited('add','registration','unladenWeightKgs')}}/>
         </AutoFillField>
         <AutoFillField label="Laden / GV Weight (Kgs)" value={form.ladenGvWeightKgs} fieldMeta={state.fields?.ladenGvWeightKgs}>
          <input type="number" min="0.000001" step="any" inputMode="decimal" value={form.ladenGvWeightKgs}
           onChange={event=>{setForm({...form,ladenGvWeightKgs:event.target.value});markAutoFieldEdited('add','registration','ladenGvWeightKgs')}}/>
         </AutoFillField>
         <label>Net Passing Weight (MT)<input readOnly value={netPassingWeight(form.unladenWeightKgs,form.ladenGvWeightKgs)}/></label>
        </>}
        {certificateNumberLabels[key]&&<AutoFillField label={certificateNumberLabels[key]}
         value={form[`${key}Number`]} fieldMeta={state.fields?.[extractionTargetField('add',key,'number')]}>
         <input value={form[`${key}Number`]} onChange={event=>{
          setForm({...form,[`${key}Number`]:event.target.value});
          markAutoFieldEdited('add',key,'number');
         }} onBlur={()=>warnDuplicate(vehicleCertificateDuplicateField(key),form[`${key}Number`])}/>
        </AutoFillField>}
        {key==='tax'&&<AutoFillField label="Receipt No." value={form.taxReceiptNumber} fieldMeta={state.fields?.taxReceiptNumber}>
         <input value={form.taxReceiptNumber} onChange={event=>{
          setForm({...form,taxReceiptNumber:event.target.value});
          markAutoFieldEdited('add','tax','receiptNumber');
         }} onBlur={()=>warnDuplicate('receiptNumber',form.taxReceiptNumber)}/>
        </AutoFillField>}
        <AutoFillField label="Valid From" value={form[`${key}ValidFrom`]}
         fieldMeta={state.fields?.[extractionTargetField('add',key,'validFrom')]}>
         <DateInput value={form[`${key}ValidFrom`]} onChange={value=>{
          setForm({...form,[`${key}ValidFrom`]:value});markAutoFieldEdited('add',key,'validFrom');
         }}/>
        </AutoFillField>
        <AutoFillField label="Valid To" value={form[`${key}ValidTo`]}
         fieldMeta={state.fields?.[extractionTargetField('add',key,'validTo')]}>
         <DateInput value={form[`${key}ValidTo`]} rangeError={rangeError?'Valid To must be after Valid From':''}
          onChange={value=>{setForm({...form,[`${key}ValidTo`]:value});markAutoFieldEdited('add',key,'validTo')}}/>
        </AutoFillField>
       </div>
       {key==='registration'&&weightRangeInvalid(form)&&<div className="vehicle-document-validation-error">Laden / GV Weight must be greater than Unladen Weight.</div>}
      </DocumentUploadReview>
     </div>;
    })}
    <div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setAddOpen(false)}>Cancel</AnimatedButton><AnimatedButton variant="green" onClick={saveAdd}>Save</AnimatedButton></div>
   </Modal>
   <Modal open={updateOpen} onClose={()=>setUpdateOpen(false)} title="Update Vehicle Document" size="lg">
    <p><b>Vehicle Number:</b> {row?.vehicleNumber}</p>
    <label>Certificate Type<select value={update.certificateType} onChange={event=>changeCertificateType(event.target.value)}>{certificateTypes.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
    <DocumentUploadReview sectionLabel={`${updateLabel} Certificate`} file={update.file}
     onFileChange={file=>selectDocumentFile('update',updateSection,file,update,setUpdate)}
     onReRead={()=>readVehicleDocument('update',updateSection,update.file,update,setUpdate)}
     onClear={()=>clearAutoFilledFields('update',updateSection,setUpdate)}
     readState={updateRead} canAutoRead={Boolean(extractionFields[updateSection])}
     AnimatedButton={AnimatedButton}>
     <div className="form-grid">
      {certificateNumberLabels[updateSection]&&<AutoFillField label={certificateNumberLabels[updateSection]}
       value={update.number} fieldMeta={updateRead.fields?.[extractionTargetField('update',updateSection,'number')]}>
       <input value={update.number} onChange={event=>{
        setUpdate({...update,number:event.target.value});markAutoFieldEdited('update',updateSection,'number');
       }} onBlur={()=>warnDuplicate(vehicleCertificateDuplicateField(updateSection),update.number,row?._id)}/>
      </AutoFillField>}
      {updateSection==='tax'&&<AutoFillField label="Receipt No." value={update.receiptNumber} fieldMeta={updateRead.fields?.receiptNumber}>
       <input value={update.receiptNumber} onChange={event=>{
        setUpdate({...update,receiptNumber:event.target.value});markAutoFieldEdited('update','tax','receiptNumber');
       }} onBlur={()=>warnDuplicate('receiptNumber',update.receiptNumber,row?._id)}/>
      </AutoFillField>}
      <AutoFillField label="Valid From" value={update.validFrom}
       fieldMeta={updateRead.fields?.[extractionTargetField('update',updateSection,'validFrom')]}>
       <DateInput value={update.validFrom} onChange={value=>{
        setUpdate({...update,validFrom:value});markAutoFieldEdited('update',updateSection,'validFrom');
       }}/>
      </AutoFillField>
      <AutoFillField label="Valid To" value={update.validTo}
       fieldMeta={updateRead.fields?.[extractionTargetField('update',updateSection,'validTo')]}>
       <DateInput value={update.validTo} rangeError={updateRangeError} onChange={value=>{
        setUpdate({...update,validTo:value});markAutoFieldEdited('update',updateSection,'validTo');
       }}/>
      </AutoFillField>
      {updateSection==='registration'&&<>
       <AutoFillField label="Chassis Number" value={update.chassisNumber} fieldMeta={updateRead.fields?.chassisNumber}>
        <input value={update.chassisNumber} onChange={event=>{
         setUpdate({...update,chassisNumber:event.target.value.toUpperCase().replace(/\s/g,'')});
         markAutoFieldEdited('update','registration','chassisNumber');
        }}/>
       </AutoFillField>
       <AutoFillField label="Engine Number" value={update.engineNumber} fieldMeta={updateRead.fields?.engineNumber}>
        <input value={update.engineNumber} onChange={event=>{
         setUpdate({...update,engineNumber:event.target.value.toUpperCase().replace(/\s/g,'')});
         markAutoFieldEdited('update','registration','engineNumber');
        }}/>
       </AutoFillField>
       <AutoFillField label="Unladen Weight (Kgs)" value={update.unladenWeightKgs} fieldMeta={updateRead.fields?.unladenWeightKgs}>
        <input type="number" min="0.000001" step="any" inputMode="decimal" value={update.unladenWeightKgs}
         onChange={event=>{setUpdate({...update,unladenWeightKgs:event.target.value});markAutoFieldEdited('update','registration','unladenWeightKgs')}}/>
       </AutoFillField>
       <AutoFillField label="Laden / GV Weight (Kgs)" value={update.ladenGvWeightKgs} fieldMeta={updateRead.fields?.ladenGvWeightKgs}>
        <input type="number" min="0.000001" step="any" inputMode="decimal" value={update.ladenGvWeightKgs}
         onChange={event=>{setUpdate({...update,ladenGvWeightKgs:event.target.value});markAutoFieldEdited('update','registration','ladenGvWeightKgs')}}/>
       </AutoFillField>
      </>}
      <label>Fuel Type<select value={update.fuelType} onChange={event=>setUpdate({...update,fuelType:event.target.value})}><option value="">Select fuel type</option><option>Diesel</option><option>Petrol</option><option>CNG</option><option>Electric</option></select></label>
      {updateSection==='registration'&&<label>Net Passing Weight (MT)<input readOnly value={netPassingWeight(update.unladenWeightKgs,update.ladenGvWeightKgs)}/></label>}
     </div>
     {updateSection==='registration'&&weightRangeInvalid(update)&&<div className="vehicle-document-validation-error">Laden / GV Weight must be greater than Unladen Weight.</div>}
    </DocumentUploadReview>
    <div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setUpdateOpen(false)}>Cancel</AnimatedButton><AnimatedButton variant="green" onClick={saveUpdate}>Save</AnimatedButton></div>
   </Modal>
   <Modal open={renewalOpen} onClose={()=>setRenewalOpen(false)} title="Update Expiring Certificate" size="md">
    <p><b>Vehicle Number:</b> {row?.vehicleNumber}</p>
    <div className="form-grid">
     <label>Update Type<select value={renewalType} onChange={event=>{
      setRenewalType(event.target.value);
      clearAutoReadContext('renewal');
      setRenewalForm({number:'',receiptNumber:'',validFrom:'',validTo:'',chassisNumber:'',engineNumber:'',unladenWeightKgs:'',ladenGvWeightKgs:'',file:null});
     }}><option value="">Select document type</option>{expiringCertificateTypes(row).map(([key,label])=><option key={key} value={key}>{label} Certificate</option>)}</select></label>
    </div>
    {renewalType&&<DocumentUploadReview sectionLabel={`${certificateTypes.find(([key])=>key===renewalType)?.[1]||renewalType} Certificate`}
     file={renewalForm.file} onFileChange={file=>selectDocumentFile('renewal',renewalType,file,renewalForm,setRenewalForm)}
     onReRead={()=>readVehicleDocument('renewal',renewalType,renewalForm.file,renewalForm,setRenewalForm)}
     onClear={()=>clearAutoFilledFields('renewal',renewalType,setRenewalForm)} readState={renewalRead}
     canAutoRead={Boolean(extractionFields[renewalType])} AnimatedButton={AnimatedButton}>
     <div className="form-grid">
      {certificateNumberLabels[renewalType]&&<AutoFillField label={certificateNumberLabels[renewalType]}
       value={renewalForm.number} fieldMeta={renewalRead.fields?.[extractionTargetField('renewal',renewalType,'number')]}>
       <input value={renewalForm.number} onChange={event=>{
        setRenewalForm({...renewalForm,number:event.target.value});markAutoFieldEdited('renewal',renewalType,'number');
       }} onBlur={()=>warnDuplicate(vehicleCertificateDuplicateField(renewalType),renewalForm.number,row?._id)}/>
      </AutoFillField>}
      {renewalType==='tax'&&<AutoFillField label="Receipt No." value={renewalForm.receiptNumber} fieldMeta={renewalRead.fields?.receiptNumber}>
       <input value={renewalForm.receiptNumber} onChange={event=>{
        setRenewalForm({...renewalForm,receiptNumber:event.target.value});markAutoFieldEdited('renewal','tax','receiptNumber');
       }} onBlur={()=>warnDuplicate('receiptNumber',renewalForm.receiptNumber,row?._id)}/>
      </AutoFillField>}
      <AutoFillField label="Valid From" value={renewalForm.validFrom}
       fieldMeta={renewalRead.fields?.[extractionTargetField('renewal',renewalType,'validFrom')]}>
       <DateInput value={renewalForm.validFrom} onChange={value=>{
        setRenewalForm({...renewalForm,validFrom:value});markAutoFieldEdited('renewal',renewalType,'validFrom');
       }}/>
      </AutoFillField>
      <AutoFillField label="Valid To" value={renewalForm.validTo}
       fieldMeta={renewalRead.fields?.[extractionTargetField('renewal',renewalType,'validTo')]}>
       <DateInput value={renewalForm.validTo} rangeError={renewalRangeError} onChange={value=>{
        setRenewalForm({...renewalForm,validTo:value});markAutoFieldEdited('renewal',renewalType,'validTo');
       }}/>
      </AutoFillField>
      {renewalType==='registration'&&<>
       <AutoFillField label="Chassis Number" value={renewalForm.chassisNumber} fieldMeta={renewalRead.fields?.chassisNumber}>
        <input value={renewalForm.chassisNumber} onChange={event=>{
         setRenewalForm({...renewalForm,chassisNumber:event.target.value.toUpperCase().replace(/\s/g,'')});
         markAutoFieldEdited('renewal','registration','chassisNumber');
        }}/>
       </AutoFillField>
       <AutoFillField label="Engine Number" value={renewalForm.engineNumber} fieldMeta={renewalRead.fields?.engineNumber}>
        <input value={renewalForm.engineNumber} onChange={event=>{
         setRenewalForm({...renewalForm,engineNumber:event.target.value.toUpperCase().replace(/\s/g,'')});
         markAutoFieldEdited('renewal','registration','engineNumber');
        }}/>
       </AutoFillField>
       <AutoFillField label="Unladen Weight (Kgs)" value={renewalForm.unladenWeightKgs} fieldMeta={renewalRead.fields?.unladenWeightKgs}>
        <input type="number" min="0.000001" step="any" inputMode="decimal" value={renewalForm.unladenWeightKgs}
         onChange={event=>{setRenewalForm({...renewalForm,unladenWeightKgs:event.target.value});markAutoFieldEdited('renewal','registration','unladenWeightKgs')}}/>
       </AutoFillField>
       <AutoFillField label="Laden / GV Weight (Kgs)" value={renewalForm.ladenGvWeightKgs} fieldMeta={renewalRead.fields?.ladenGvWeightKgs}>
        <input type="number" min="0.000001" step="any" inputMode="decimal" value={renewalForm.ladenGvWeightKgs}
         onChange={event=>{setRenewalForm({...renewalForm,ladenGvWeightKgs:event.target.value});markAutoFieldEdited('renewal','registration','ladenGvWeightKgs')}}/>
       </AutoFillField>
       <label>Net Passing Weight (MT)<input readOnly value={netPassingWeight(renewalForm.unladenWeightKgs,renewalForm.ladenGvWeightKgs)}/></label>
      </>}
     </div>
     {renewalType==='registration'&&weightRangeInvalid(renewalForm)&&<div className="vehicle-document-validation-error">Laden / GV Weight must be greater than Unladen Weight.</div>}
    </DocumentUploadReview>}
    <div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setRenewalOpen(false)}>Cancel</AnimatedButton><AnimatedButton variant="green" onClick={saveRenewal}>Save</AnimatedButton></div>
   </Modal>
   <Modal open={historyOpen} onClose={()=>setHistoryOpen(false)} title="Document History" size="lg">
     <Table headers={['Document','Upload Date','Uploaded By','Number','Valid From','Valid To','View',...(canManage?['Edit']:[]),'Download',...(isAdmin?['Remove']:[])]} rows={history.map(v=>[
     certificateTypes.find(([type])=>type===v.certificateType)?.[1]||v.certificateType,
     formatDateDDMMMYYYY(v.uploadDate),v.uploadedByName||'-',v.number||'-',formatDateDDMMMYYYY(v.validFrom),formatDateDDMMMYYYY(v.validTo),
      <a key="view" href={`/api/document-registry/files/${v._id}`} target="_blank" rel="noreferrer">View</a>,
       ...(canManage?[<AnimatedButton key="edit" variant="blue" aria-label="Edit document history entry" onClick={()=>openHistoryEdit(v)}><Edit3 size={16}/> Edit</AnimatedButton>]:[]),
      <a key="download" href={`/api/document-registry/files/${v._id}?download=1`}>Download</a>,
      ...(isAdmin?[<AnimatedButton key="remove" variant="red" onClick={()=>{setHistoryDeleteText('');setHistoryVersionTarget(v)}}><Trash2 size={16}/></AnimatedButton>]:[])
    ])}/>
   </Modal>
    <Modal open={historyEditOpen} onClose={()=>setHistoryEditOpen(false)} title="Edit Document History" size="md">
     <p><b>Vehicle Number:</b> {row?.vehicleNumber}</p>
     <DocumentUploadReview sectionLabel={`${certificateTypes.find(([key])=>key===historyEditSection)?.[1]||historyEditSection} Certificate`}
      file={historyEdit.file} onFileChange={file=>selectDocumentFile('history-edit',historyEditSection,file,historyEdit,setHistoryEdit)}
      onReRead={()=>readVehicleDocument('history-edit',historyEditSection,historyEdit.file,historyEdit,setHistoryEdit)}
      onClear={()=>clearAutoFilledFields('history-edit',historyEditSection,setHistoryEdit)}
      readState={historyEditRead} canAutoRead={Boolean(extractionFields[historyEditSection])}
      AnimatedButton={AnimatedButton}>
      <div className="form-grid">
       <AutoFillField label={certificateNumberLabels[historyEditSection]||'Number'} value={historyEdit.number}
        fieldMeta={historyEditRead.fields?.number}>
        <input value={historyEdit.number} onChange={event=>{
         setHistoryEdit({...historyEdit,number:event.target.value});markAutoFieldEdited('history-edit',historyEditSection,'number');
        }} onBlur={()=>warnDuplicate(vehicleCertificateDuplicateField(historyEditSection),historyEdit.number,row?._id)}/>
       </AutoFillField>
       {historyEditSection==='tax'&&<AutoFillField label="Receipt No." value={historyEdit.receiptNumber} fieldMeta={historyEditRead.fields?.receiptNumber}>
        <input value={historyEdit.receiptNumber} onChange={event=>{
         setHistoryEdit({...historyEdit,receiptNumber:event.target.value});markAutoFieldEdited('history-edit','tax','receiptNumber');
        }} onBlur={()=>warnDuplicate('receiptNumber',historyEdit.receiptNumber,row?._id)}/>
       </AutoFillField>}
       <AutoFillField label="Valid From" value={historyEdit.validFrom} fieldMeta={historyEditRead.fields?.validFrom}>
        <DateInput value={historyEdit.validFrom} onChange={value=>{
         setHistoryEdit({...historyEdit,validFrom:value});markAutoFieldEdited('history-edit',historyEditSection,'validFrom');
        }}/>
       </AutoFillField>
       <AutoFillField label="Valid To" value={historyEdit.validTo} fieldMeta={historyEditRead.fields?.validTo}>
        <DateInput value={historyEdit.validTo} rangeError={historyEditRangeError} onChange={value=>{
         setHistoryEdit({...historyEdit,validTo:value});markAutoFieldEdited('history-edit',historyEditSection,'validTo');
        }}/>
       </AutoFillField>
       {historyEditSection==='registration'&&<>
        <AutoFillField label="Chassis Number" value={historyEdit.chassisNumber} fieldMeta={historyEditRead.fields?.chassisNumber}>
         <input value={historyEdit.chassisNumber} onChange={event=>{
          setHistoryEdit({...historyEdit,chassisNumber:event.target.value.toUpperCase().replace(/\s/g,'')});
          markAutoFieldEdited('history-edit','registration','chassisNumber');
         }}/>
        </AutoFillField>
        <AutoFillField label="Engine Number" value={historyEdit.engineNumber} fieldMeta={historyEditRead.fields?.engineNumber}>
         <input value={historyEdit.engineNumber} onChange={event=>{
          setHistoryEdit({...historyEdit,engineNumber:event.target.value.toUpperCase().replace(/\s/g,'')});
          markAutoFieldEdited('history-edit','registration','engineNumber');
         }}/>
        </AutoFillField>
        <AutoFillField label="Unladen Weight (Kgs)" value={historyEdit.unladenWeightKgs} fieldMeta={historyEditRead.fields?.unladenWeightKgs}>
         <input type="number" min="0.000001" step="any" inputMode="decimal" value={historyEdit.unladenWeightKgs}
          onChange={event=>{setHistoryEdit({...historyEdit,unladenWeightKgs:event.target.value});markAutoFieldEdited('history-edit','registration','unladenWeightKgs')}}/>
        </AutoFillField>
        <AutoFillField label="Laden / GV Weight (Kgs)" value={historyEdit.ladenGvWeightKgs} fieldMeta={historyEditRead.fields?.ladenGvWeightKgs}>
         <input type="number" min="0.000001" step="any" inputMode="decimal" value={historyEdit.ladenGvWeightKgs}
          onChange={event=>{setHistoryEdit({...historyEdit,ladenGvWeightKgs:event.target.value});markAutoFieldEdited('history-edit','registration','ladenGvWeightKgs')}}/>
        </AutoFillField>
       </>}
      </div>
      {historyEditSection==='registration'&&weightRangeInvalid(historyEdit)&&<div className="vehicle-document-validation-error">Laden / GV Weight must be greater than Unladen Weight.</div>}
     </DocumentUploadReview>
     <div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setHistoryEditOpen(false)}>Cancel</AnimatedButton><AnimatedButton variant="green" onClick={saveHistoryEdit}>Save</AnimatedButton></div>
    </Modal>
   <Modal open={Boolean(deleteTarget)} onClose={()=>setDeleteTarget(null)} title="Delete Vehicle Document">
    <p>Type <b>Delete</b> manually to confirm deletion of <b>{deleteTarget?.vehicleNumber}</b>.</p>
    <input className="delete-confirm-input" value={deleteText} onChange={e=>setDeleteText(e.target.value)}/>
    <div className="modal-actions"><AnimatedButton variant="ghost" onClick={()=>setDeleteTarget(null)}>Cancel</AnimatedButton><AnimatedButton variant="red" disabled={deleteText!== 'Delete'} onClick={confirmDelete}>Delete</AnimatedButton></div>
   </Modal>
   <Modal open={Boolean(historyVersionTarget)} onClose={()=>setHistoryVersionTarget(null)} title="Remove Document Version">
    <p>Type <b>Delete</b> manually to remove this uploaded version.</p>
    <input className="delete-confirm-input" value={historyDeleteText} onChange={e=>setHistoryDeleteText(e.target.value)}/>
    <div className="modal-actions"><AnimatedButton variant="ghost" onClick={()=>setHistoryVersionTarget(null)}>Cancel</AnimatedButton><AnimatedButton variant="red" disabled={historyDeleteText!== 'Delete'} onClick={()=>removeVersion(historyVersionTarget)}>Delete</AnimatedButton></div>
   </Modal>
  </>
}

export function DriverRegisterTab({user,Modal,AnimatedButton,Table}) {
  const [items,setItems]=useState([]);const [search,setSearch]=useState('');
  const [addOpen,setAddOpen]=useState(false);const [updateOpen,setUpdateOpen]=useState(false);
  const [historyOpen,setHistoryOpen]=useState(false);const [deleteTarget,setDeleteTarget]=useState(null);
  const [deleteText,setDeleteText]=useState('');const [history,setHistory]=useState([]);const [row,setRow]=useState(null);
  const [historyVersionTarget,setHistoryVersionTarget]=useState(null);const [historyDeleteText,setHistoryDeleteText]=useState('');
  const empty={fullName:'',dob:'',drivingLicenceNumber:'',transportValidFrom:'',transportValidTo:'',nonTransportValidFrom:'',nonTransportValidTo:'',licensingAuthority:'',licenceType:'Transport',file:null};
  const [form,setForm]=useState(empty);const [update,setUpdate]=useState(empty);
  const canManage=Boolean(user?.isAdmin||user?.permissions?.vehicleRegistry?.edit===true);
  const isAdmin=Boolean(user?.isAdmin||String(user?.role||'').toLowerCase()==='admin');
  const load=async()=>{const result=await loadRegistryItems('/document-registry/drivers','drivers');if(result)setItems(result)};
  useEffect(()=>{
   let active=true;
   loadRegistryItems('/document-registry/drivers','drivers').then(result=>{
    if(active&&result)setItems(result);
   });
   return()=>{active=false};
  },[]);
   const warnDuplicate=(value,excludeId)=>{
    const error=findDriverDuplicate(items,value,excludeId);
    if(error)showToast(error,'error');
   };
  const saveAdd=async()=>{
   if(!isValidDateInput(form.dob)){showToast('Enter DOB as a valid dd-mmm-yyyy date.','error');return;}
   if(!validDateRangeInput(form.transportValidFrom,form.transportValidTo)||!validDateRangeInput(form.nonTransportValidFrom,form.nonTransportValidTo)){showToast('Enter valid dd-mmm-yyyy dates, with Valid To after Valid From.','error');return;}
    const duplicate=findDriverDuplicate(items,form.drivingLicenceNumber);
    if(duplicate){showToast(duplicate,'error');return;}
   if(['fullName','dob','drivingLicenceNumber','transportValidFrom','transportValidTo','nonTransportValidFrom','nonTransportValidTo','licensingAuthority'].some(key=>hasEnteredValue(form[key]))&&!form.file){showToast('Please upload the driver document for this section.','error');return;}
   try{
    const data=new FormData();
    for(const key of ['fullName','dob','drivingLicenceNumber','transportValidFrom','transportValidTo','nonTransportValidFrom','nonTransportValidTo','licensingAuthority','licenceType']){
     const isDate=['dob','transportValidFrom','transportValidTo','nonTransportValidFrom','nonTransportValidTo'].includes(key);
     data.append(key,isDate?dateInputToIso(form[key]):form[key]||'');
    }
    if(form.file){const prepared=await prepareUpload(form.file);data.append('file',prepared.file,prepared.file.name);data.append('originalSize',String(prepared.originalSize));data.append('sizeMessage',prepared.sizeMessage||'');}
    await axios.post('/document-registry/drivers',data,{headers:{'Content-Type':'multipart/form-data'}});
    showToast('Driver added');setAddOpen(false);setForm(empty);notifyRegistryUpdated();load();
   }catch(e){showToast(e.response?.data?.error||e.message||'Save failed','error');}
  };
  const openUpdate=row=>{
   setRow(row);const licenceType='Transport';
   setUpdate({fullName:row.fullName||'',dob:dateInputValue(row.dob),drivingLicenceNumber:row.drivingLicenceNumber||'',licenceType,validFrom:dateInputValue(row.transport?.validFrom),validTo:dateInputValue(row.transport?.validTo),file:null});
   setUpdateOpen(true);
  };
  const changeLicenceType=licenceType=>{
   const cert=licenceType==='Transport'?row?.transport:row?.nonTransport;
   setUpdate({...update,licenceType,validFrom:dateInputValue(cert?.validFrom),validTo:dateInputValue(cert?.validTo),file:null});
  };
  const saveUpdate=async()=>{
   if(!isValidDateInput(update.dob)){showToast('Enter DOB as a valid dd-mmm-yyyy date.','error');return;}
   if(!validDateRangeInput(update.validFrom,update.validTo)){showToast('Enter valid dd-mmm-yyyy dates, with Valid To after Valid From.','error');return;}
   const duplicate=findDriverDuplicate(items,update.drivingLicenceNumber,row?._id);
   if(duplicate){showToast(duplicate,'error');return;}
   if(driverDocumentChanged(row,update)&&!update.file){showToast('Please upload the document for this change.','error');return;}
   try{
    const data=new FormData();
    for(const key of ['fullName','dob','drivingLicenceNumber','licenceType','validFrom','validTo']){
     const isDate=['dob','validFrom','validTo'].includes(key);
     data.append(key,isDate?dateInputToIso(update[key]):update[key]||'');
    }
    if(update.file){const prepared=await prepareUpload(update.file);data.append('file',prepared.file,prepared.file.name);data.append('originalSize',String(prepared.originalSize));data.append('sizeMessage',prepared.sizeMessage||'');}
    await axios.put(`/document-registry/drivers/${row._id}`,data,{headers:{'Content-Type':'multipart/form-data'}});
    showToast('Driver updated');setUpdateOpen(false);notifyRegistryUpdated();load();
   }catch(e){showToast(e.response?.data?.error||e.message||'Update failed','error');}
  };
  const openHistory=async(row,certificateType)=>{
   setRow(row);setHistory([]);
   try{const r=await axios.get('/document-registry/document-history',{params:{ownerType:'driver',ownerId:row._id,certificateType}});setHistory(r.data.items||[]);setHistoryOpen(true);}catch{setHistory([]);setHistoryOpen(true);}
  };
  const openAllHistory=async row=>{
   setRow(row);setHistory([]);setHistoryOpen(true);
   try{
    const r=await axios.get('/document-registry/document-history',{params:{ownerType:'driver',ownerId:row._id}});
    if(!Array.isArray(r.data?.items))throw new Error('Unexpected driver document history response');
    setHistory(r.data.items);
   }catch(error){
    setHistory([]);
    showToast(error.response?.data?.error||error.message||'Could not load document history.','error');
   }
  };
  const removeVersion=async(version)=>{
   try{await axios.delete(`/document-registry/document-history/${version._id}`,{data:{confirmText:historyDeleteText}});setHistoryVersionTarget(null);setHistoryDeleteText('');await openHistory(row,version.certificateType);}catch(e){showToast(e.response?.data?.error||'Delete failed','error');}
  };
  const confirmDelete=async()=>{
   try{await axios.delete(`/document-registry/drivers/${deleteTarget._id}`,{data:{confirmText:deleteText}});showToast('Driver deleted');setDeleteTarget(null);setDeleteText('');notifyRegistryUpdated();load();}catch(e){showToast(e.response?.data?.error||'Delete failed','error');}
  };
  const download=()=>{
   const headers=['Driver Full Name','DOB','Driving Licence Number','Transport Licence Valid From','Transport Licence Valid To','Non-Transport Licence Valid From','Non-Transport Licence Valid To','Licensing Authority'];
   const rows=filtered.map(driver=>[
    driver.fullName||'',driver.dob||'',driver.drivingLicenceNumber||'',
    driver.transport?.validFrom||'',driver.transport?.validTo||'',
    driver.nonTransport?.validFrom||'',driver.nonTransport?.validTo||'',
    driver.licensingAuthority||''
   ]);
   const dateColumns=new Set([1,3,4,5,6]);
   const wb=XLSX.utils.book_new();const ws=createRegistryExportSheet(headers,rows,dateColumns);XLSX.utils.book_append_sheet(wb,ws,'Driver Register');
   XLSX.writeFile(wb,`Driver_Register_${formatDateDDMMMYYYY(indiaTodayIso())}.xls`,{bookType:'biff8'});
  };
  const filtered=items.filter(driver=>String(JSON.stringify(driver)??'').toLowerCase().includes(search.trim().toLowerCase()));
  return <>
   <div className="page-head document-page-head"><div><p className="eyebrow">Fleet master</p><h1>Driver Register</h1></div>{canManage&&<AnimatedButton variant="green" onClick={()=>setAddOpen(true)}><Plus/> Add Driver</AnimatedButton>}</div>
   <div className="document-toolbar"><div className="search-box"><Search/><input placeholder="Search drivers" value={search} onChange={e=>setSearch(e.target.value)}/></div><AnimatedButton variant="ghost" onClick={download}><Download/> Download</AnimatedButton></div>
   <Table headers={['Driver Full Name','DOB','Driving Licence Number','Transport Valid From','Transport Valid To','Non-Transport Valid From','Non-Transport Valid To','Licensing Authority','View Certificate','Action']} rows={filtered.map(driver=>[
    driver.fullName||'-',formatDateDDMMMYYYY(driver.dob),driver.drivingLicenceNumber||'-',
    formatDateDDMMMYYYY(driver.transport?.validFrom),statusCell(driver.transport?.validTo),
    formatDateDDMMMYYYY(driver.nonTransport?.validFrom),statusCell(driver.nonTransport?.validTo),
    driver.licensingAuthority||'-',
    <div key="history"><button className="icon-link" aria-label="View all licence history" title="View all licence history" onClick={()=>openAllHistory(driver)}><ChevronDown size={14}/></button><button className="icon-link" onClick={()=>openHistory(driver,'transport')}><Eye size={14}/> Transport</button><button className="icon-link" onClick={()=>openHistory(driver,'nonTransport')}><Eye size={14}/> Non-Transport</button></div>,
    <div key="actions" className="row-actions">{canManage&&<AnimatedButton variant="blue" onClick={()=>openUpdate(driver)}><Edit3 size={16}/></AnimatedButton>}{isAdmin&&<AnimatedButton variant="red" onClick={()=>{setDeleteText('');setDeleteTarget(driver)}}><Trash2 size={16}/></AnimatedButton>}</div>
   ])}/>
   <Modal open={addOpen} onClose={()=>setAddOpen(false)} title="Add Driver" size="lg">
    <div className="form-grid">
     <label>Driver Full Name<input value={form.fullName} onChange={e=>setForm({...form,fullName:e.target.value})}/></label>
     <label>DOB<DateInput value={form.dob} onChange={value=>setForm({...form,dob:value})}/></label>
     <label>Driving Licence Number<input value={form.drivingLicenceNumber} onChange={e=>setForm({...form,drivingLicenceNumber:e.target.value})} onBlur={()=>warnDuplicate(form.drivingLicenceNumber)}/></label>
     <label>Licensing Authority<input value={form.licensingAuthority} onChange={e=>setForm({...form,licensingAuthority:e.target.value})}/></label>
     <label>Transport Valid From<DateInput value={form.transportValidFrom} onChange={value=>setForm({...form,transportValidFrom:value})}/></label>
     <label>Transport Valid To<DateInput value={form.transportValidTo} onChange={value=>setForm({...form,transportValidTo:value})}/></label>
     <label>Non-Transport Valid From<DateInput value={form.nonTransportValidFrom} onChange={value=>setForm({...form,nonTransportValidFrom:value})}/></label>
     <label>Non-Transport Valid To<DateInput value={form.nonTransportValidTo} onChange={value=>setForm({...form,nonTransportValidTo:value})}/></label>
     <label className="span-2">Upload DL<input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={e=>setForm({...form,file:e.target.files?.[0]||null})}/></label>
    </div><div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setAddOpen(false)}>Cancel</AnimatedButton><AnimatedButton variant="green" onClick={saveAdd}>Save</AnimatedButton></div>
   </Modal>
   <Modal open={updateOpen} onClose={()=>setUpdateOpen(false)} title="Update Driver" size="lg">
    <div className="form-grid">
     <label>Driver Full Name<input value={update.fullName} onChange={e=>setUpdate({...update,fullName:e.target.value})}/></label>
     <label>DOB<DateInput value={update.dob} onChange={value=>setUpdate({...update,dob:value})}/></label>
     <label>Driving Licence Number<input value={update.drivingLicenceNumber} onChange={e=>setUpdate({...update,drivingLicenceNumber:e.target.value})} onBlur={()=>warnDuplicate(update.drivingLicenceNumber,row?._id)}/></label>
     <label>Licence Type<select value={update.licenceType} onChange={e=>changeLicenceType(e.target.value)}><option>Transport</option><option>Non-Transport</option></select></label>
     <label>Valid From<DateInput value={update.validFrom} onChange={value=>setUpdate({...update,validFrom:value})}/></label>
     <label>Valid To<DateInput value={update.validTo} onChange={value=>setUpdate({...update,validTo:value})}/></label>
     <label className="span-2">Upload DL<input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={e=>setUpdate({...update,file:e.target.files?.[0]||null})}/></label>
    </div><div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setUpdateOpen(false)}>Cancel</AnimatedButton><AnimatedButton variant="green" onClick={saveUpdate}>Save</AnimatedButton></div>
   </Modal>
   <Modal open={historyOpen} onClose={()=>setHistoryOpen(false)} title="DL Document History" size="lg">
    <Table headers={['Document','Upload Date','Uploaded By','Number','Valid From','Valid To','View','Download',...(isAdmin?['Remove']:[])]} rows={history.map(v=>[
     v.certificateType==='transport'?'Transport':v.certificateType==='nonTransport'?'Non-Transport':v.certificateType,
     formatDateDDMMMYYYY(v.uploadDate),v.uploadedByName||'-',v.number||'-',formatDateDDMMMYYYY(v.validFrom),formatDateDDMMMYYYY(v.validTo),
     <a key="view" href={`/api/document-registry/files/${v._id}`} target="_blank" rel="noreferrer">View</a>,
     <a key="download" href={`/api/document-registry/files/${v._id}?download=1`}>Download</a>,
     ...(isAdmin?[<AnimatedButton key="remove" variant="red" onClick={()=>{setHistoryDeleteText('');setHistoryVersionTarget(v)}}><Trash2 size={16}/></AnimatedButton>]:[])
    ])}/>
   </Modal>
   <Modal open={Boolean(deleteTarget)} onClose={()=>setDeleteTarget(null)} title="Delete Driver">
    <p>Type <b>Delete</b> manually to confirm deletion of <b>{deleteTarget?.fullName}</b>.</p><input className="delete-confirm-input" value={deleteText} onChange={e=>setDeleteText(e.target.value)} />
    <div className="modal-actions"><AnimatedButton variant="ghost" onClick={()=>setDeleteTarget(null)}>Cancel</AnimatedButton><AnimatedButton variant="red" disabled={deleteText!== 'Delete'} onClick={confirmDelete}>Delete</AnimatedButton></div>
   </Modal>
   <Modal open={Boolean(historyVersionTarget)} onClose={()=>setHistoryVersionTarget(null)} title="Remove DL Version">
    <p>Type <b>Delete</b> manually to remove this uploaded version.</p><input className="delete-confirm-input" value={historyDeleteText} onChange={e=>setHistoryDeleteText(e.target.value)} />
    <div className="modal-actions"><AnimatedButton variant="ghost" onClick={()=>setHistoryVersionTarget(null)}>Cancel</AnimatedButton><AnimatedButton variant="red" disabled={historyDeleteText!== 'Delete'} onClick={()=>removeVersion(historyVersionTarget)}>Delete</AnimatedButton></div>
   </Modal>
  </>
}
