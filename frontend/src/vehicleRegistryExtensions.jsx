import React,{useEffect,useRef,useState} from 'react';
import axios from 'axios';
import * as XLSX from 'xlsx';
import {PDFDocument} from 'pdf-lib';
import {Bell,ChevronDown,Download,Eye,Plus,Search,Trash2,Edit3} from 'lucide-react';
import {normalizeVehicleRegistrationInput,validateVehicleRegistration,VEHICLE_REGISTRATION_ERROR} from './vehicleRegistration.js';
import {constrainDateInput,dateInputValue,documentStatus,documentStatusForRemaining,formatDateDDMMMYYYY,formatDateMMDDYYYY,indiaTodayIso,isValidDateInput,parseDateMMDDYYYY} from './documentStatus.js';

const certificateTypes=[
 ['registration','Registration'],['insurance','Insurance'],['fitness','Fitness'],
 ['statePermit','State Permit'],['nationalPermit','National Permit'],['tax','Tax'],['puc','PUC']
];
const certificateNumberLabels={
 registration:null,insurance:'Policy Number',fitness:null,statePermit:'Permit No.',
 nationalPermit:'Permit No.',tax:'Application No.',puc:'Certificate Number'
};

function expiringCertificateTypes(row){
 return certificateTypes.filter(([key])=>Boolean(row?.[key]?.validTo)&&documentStatus(row[key].validTo)!==null);
}

function showToast(text,type='success'){
 window.dispatchEvent(new CustomEvent('toast',{detail:{text,type}}));
}

function DateInput({value,onChange}){
 return <input type="text" inputMode="numeric" placeholder="MM/DD/YYYY" value={value}
  onChange={event=>{
   const next=constrainDateInput(event.target.value);
   if(next!==null)onChange(next);
  }}/>;
}

function validDateRangeInput(validFrom,validTo,{allowSameDate=false}={}){
 if(!validFrom&&!validTo)return true;
 const from=parseDateMMDDYYYY(validFrom),to=parseDateMMDDYYYY(validTo);
 return Boolean(from&&to&&(allowSameDate?to>=from:to>from));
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
 applicationNumber:{label:'Application Number',values:item=>[item.tax?.number]}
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
  {field:'applicationNumber',value:form.taxNumber}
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
 return [];
}

function vehicleCertificateDuplicateField(key){
 if(key==='insurance')return 'policyNumber';
 if(key==='statePermit'||key==='nationalPermit')return 'permitNumber';
 if(key==='tax')return 'applicationNumber';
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
  ...(key==='tax'?[values.taxReceiptNumber]:[])].some(hasEnteredValue);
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
 return {t:'n',v:serial,z:'mm/dd/yyyy'};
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
   const value=dateColumns.has(column)?formatDateMMDDYYYY(row[column]):String(row[column]??'');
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

async function prepareUpload(file){
 if (!file) return null;
 if (file.size>4*1024*1024) throw new Error('File is too large. Maximum allowed size is 4 MB.');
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
 return <span className={`valid-status ${status.className}`}>{formatDateMMDDYYYY(validTo)}</span>;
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
  const [renewalForm,setRenewalForm]=useState({number:'',receiptNumber:'',validFrom:'',validTo:'',file:null});
  const [historyOpen,setHistoryOpen]=useState(false);const [deleteTarget,setDeleteTarget]=useState(null);
  const [history,setHistory]=useState([]);const [row,setRow]=useState(null);const [deleteText,setDeleteText]=useState('');
  const [historyVersionTarget,setHistoryVersionTarget]=useState(null);const [historyDeleteText,setHistoryDeleteText]=useState('');
  const [historyEditOpen,setHistoryEditOpen]=useState(false);const [historyEditVersion,setHistoryEditVersion]=useState(null);
  const [historyEdit,setHistoryEdit]=useState({number:'',validFrom:'',validTo:'',file:null});
  const empty=()=>({vehicleNumber:'',chassisNumber:'',engineNumber:'',fuelType:'',unladenWeightKgs:'',ladenGvWeightKgs:'',taxReceiptNumber:'',...Object.fromEntries(certificateTypes.flatMap(([key])=>[
   [`${key}Number`,''],[`${key}ValidFrom`,''],[`${key}ValidTo`,'']
  ])),files:{}});
  const [form,setForm]=useState(empty());
  const [update,setUpdate]=useState({certificateType:'registration',number:'',validFrom:'',validTo:'',chassisNumber:'',engineNumber:'',fuelType:'',unladenWeightKgs:'',ladenGvWeightKgs:'',file:null});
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
  );
  const warnDuplicate=(field,value,excludeId)=>{
   if(!field)return;
   const error=findVehicleDocumentDuplicate(items,[{field,value}],excludeId);
   if(error)showToast(error,'error');
  };
  const saveAdd=async()=>{
   const check=validateVehicleRegistration(form.vehicleNumber);
   if(!check.valid){showToast(VEHICLE_REGISTRATION_ERROR,'error');return;}
   if(!certificateTypes.every(([key])=>validDateRangeInput(form[`${key}ValidFrom`],form[`${key}ValidTo`]))){showToast('Enter valid MM/DD/YYYY dates, with Valid To after Valid From.','error');return;}
   const duplicate=findVehicleDocumentDuplicate(items,vehicleAddDuplicateChecks(form));
   if(duplicate){showToast(duplicate,'error');return;}
   const missingUpload=certificateTypes.find(([key])=>certificateSectionHasValues(form,key)&&!form.files[key]);
   if(missingUpload){showToast(`Please upload the ${missingUpload[1]} document for this section.`,'error');return;}
   if(!validPositiveWeights(form)){showToast('Weights must be positive numbers.','error');return;}
   try{
    const data=new FormData();data.append('vehicleNumber',check.normalized);data.append('chassisNumber',form.chassisNumber);data.append('engineNumber',form.engineNumber);
    data.append('fuelType',form.fuelType);data.append('unladenWeightKgs',form.unladenWeightKgs);data.append('ladenGvWeightKgs',form.ladenGvWeightKgs);
    for(const [key] of certificateTypes){
     data.append(`${key}Number`,form[`${key}Number`]||'');
     data.append(`${key}ValidFrom`,form[`${key}ValidFrom`]||'');
     data.append(`${key}ValidTo`,form[`${key}ValidTo`]||'');
     if(key==='tax')data.append('taxReceiptNumber',form.taxReceiptNumber||'');
     if(form.files[key]){
      const prepared=await prepareUpload(form.files[key]);data.append(`${key}File`,prepared.file,prepared.file.name);
      data.append(`${key}OriginalSize`,String(prepared.originalSize));data.append(`${key}SizeMessage`,prepared.sizeMessage||'');
     }
    }
    await axios.post('/document-registry/vehicle-documents',data,{headers:{'Content-Type':'multipart/form-data'}});
    showToast('Vehicle document added');setAddOpen(false);setForm(empty());notifyRegistryUpdated();load();
   }catch(e){showToast(e.response?.data?.error||e.message||'Save failed','error');}
  };
  const openUpdate=row=>{
   setRow(row);setUpdate({certificateType:'registration',number:row.registration?.number||'',receiptNumber:'',validFrom:dateInputValue(row.registration?.validFrom),validTo:dateInputValue(row.registration?.validTo),chassisNumber:row.chassisNumber||'',engineNumber:row.engineNumber||'',fuelType:row.fuelType||'',unladenWeightKgs:row.unladenWeightKgs??'',ladenGvWeightKgs:row.ladenGvWeightKgs??'',file:null});setUpdateOpen(true);
  };
  const changeCertificateType=value=>{
   const cert=row?.[value];setUpdate({...update,certificateType:value,number:cert?.number||'',receiptNumber:value==='tax'?cert?.receiptNumber||'':'',validFrom:dateInputValue(cert?.validFrom),validTo:dateInputValue(cert?.validTo),chassisNumber:row?.chassisNumber||'',engineNumber:row?.engineNumber||'',file:null});
  };
  const openRenewal=row=>{
   setRow(row);setRenewalType('');
   setRenewalForm({number:'',receiptNumber:'',validFrom:'',validTo:'',file:null});
   setRenewalOpen(true);
  };
  const saveRenewal=async()=>{
   if(!renewalType){showToast('Select an Update Type.','error');return;}
   if(!validDateRangeInput(renewalForm.validFrom,renewalForm.validTo,{allowSameDate:true})){
    showToast('Enter valid MM/DD/YYYY dates, with Valid To on or after Valid From.','error');return;
   }
   if(!renewalForm.file){showToast('Please upload the new certificate.','error');return;}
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
    data.append('validFrom',renewalForm.validFrom);
    data.append('validTo',renewalForm.validTo);
    data.append('historyEdit','true');
    data.append('renewal','true');
    if(renewalType==='tax')data.append('taxReceiptNumber',renewalForm.receiptNumber);
    const prepared=await prepareUpload(renewalForm.file);
    data.append('file',prepared.file,prepared.file.name);
    data.append('originalSize',String(prepared.originalSize));
    data.append('sizeMessage',prepared.sizeMessage||'');
    const response=await axios.put(`/document-registry/vehicle-documents/${row._id}`,data,{headers:{'Content-Type':'multipart/form-data'}});
    setRow(response.data);setRenewalOpen(false);notifyRegistryUpdated();
    showToast('New certificate saved');await load();
   }catch(error){showToast(error.response?.data?.error||error.message||'Update failed','error');}
  };
  const saveUpdate=async()=>{
   if(!validDateRangeInput(update.validFrom,update.validTo)){showToast('Enter valid MM/DD/YYYY dates, with Valid To after Valid From.','error');return;}
   const duplicate=findVehicleDocumentDuplicate(items,vehicleUpdateDuplicateChecks(update),row?._id);
   if(duplicate){showToast(duplicate,'error');return;}
   if(vehicleCertificateChanged(row,update)&&!update.file){showToast('Please upload the document for this change.','error');return;}
   if(!validPositiveWeights(update)){showToast('Weights must be positive numbers.','error');return;}
   try{
    const data=new FormData();data.append('certificateType',update.certificateType);
    data.append('number',certificateNumberLabels[update.certificateType]===null
     ?row?.[update.certificateType]?.number||''
     :update.number);data.append('validFrom',update.validFrom);data.append('validTo',update.validTo);
    if(update.certificateType==='tax')data.append('taxReceiptNumber',update.receiptNumber||'');
    data.append('chassisNumber',update.chassisNumber);data.append('engineNumber',update.engineNumber);
    data.append('fuelType',update.fuelType);data.append('unladenWeightKgs',update.unladenWeightKgs);data.append('ladenGvWeightKgs',update.ladenGvWeightKgs);
    if(update.file){
     const prepared=await prepareUpload(update.file);data.append('file',prepared.file,prepared.file.name);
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
   setHistoryEditVersion(version);
   setHistoryEdit({number:version.number||'',validFrom:dateInputValue(version.validFrom),validTo:dateInputValue(version.validTo),file:null});
   setHistoryEditOpen(true);
  };
  const saveHistoryEdit=async()=>{
   if(!validDateRangeInput(historyEdit.validFrom,historyEdit.validTo,{allowSameDate:true})){
    showToast('Enter valid MM/DD/YYYY dates, with Valid To on or after Valid From.','error');return;
   }
   const duplicateChecks=[
    {field:'vehicleNumber',value:row?.vehicleNumber},
    ...vehicleUpdateDuplicateChecks({
     certificateType:historyEditVersion.certificateType,
     number:historyEdit.number,
     receiptNumber:row?.tax?.receiptNumber
    })
   ];
   const duplicate=findVehicleDocumentDuplicate(items,duplicateChecks,row?._id);
   if(duplicate){showToast(duplicate,'error');return;}
   const current=row?.[historyEditVersion.certificateType]||{};
   const changed=String(current.number||'')!==String(historyEdit.number||'')
    ||dateInputValue(current.validFrom)!==historyEdit.validFrom
    ||dateInputValue(current.validTo)!==historyEdit.validTo;
   if(changed&&!historyEdit.file){showToast('Please upload the document for this change.','error');return;}
   try{
    const data=new FormData();
    data.append('certificateType',historyEditVersion.certificateType);
    data.append('number',historyEdit.number);
    data.append('validFrom',historyEdit.validFrom);
    data.append('validTo',historyEdit.validTo);
    data.append('historyEdit','true');
    if(historyEdit.file){
     const prepared=await prepareUpload(historyEdit.file);
     data.append('file',prepared.file,prepared.file.name);
     data.append('originalSize',String(prepared.originalSize));
     data.append('sizeMessage',prepared.sizeMessage||'');
    }
    const response=await axios.put(`/document-registry/vehicle-documents/${row._id}`,data,{headers:{'Content-Type':'multipart/form-data'}});
    showToast('Document history updated');
    setHistoryEditOpen(false);setHistoryEditVersion(null);notifyRegistryUpdated();
    await load();
    await openHistory(response.data,historyEditVersion.certificateType);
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
   <div className="page-head document-page-head"><div><p className="eyebrow">Fleet master</p><h1>Vehicle Documents</h1></div>{canManage&&<AnimatedButton variant="green" onClick={()=>{setForm({...empty(),vehicleNumber:selectedVehicle?.vehicleNumber||''});setAddOpen(true)}}><Plus/> Add Vehicle Document</AnimatedButton>}</div>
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
     <label>Chassis Number<input value={form.chassisNumber} onChange={e=>setForm({...form,chassisNumber:e.target.value})}/></label>
     <label>Engine Number<input value={form.engineNumber} onChange={e=>setForm({...form,engineNumber:e.target.value})}/></label>
     <label>Fuel Type<select value={form.fuelType} onChange={e=>setForm({...form,fuelType:e.target.value})}><option value="">Select fuel type</option><option>Diesel</option><option>Petrol</option><option>CNG</option><option>Electric</option></select></label>
     <label>Unladen Weight (Kgs)<input type="number" min="0.000001" step="any" inputMode="decimal" value={form.unladenWeightKgs} onChange={e=>setForm({...form,unladenWeightKgs:e.target.value})}/></label>
     <label>Laden/GV Weight (Kgs)<input type="number" min="0.000001" step="any" inputMode="decimal" value={form.ladenGvWeightKgs} onChange={e=>setForm({...form,ladenGvWeightKgs:e.target.value})}/></label>
     <label>Net Passing Weight (MT)<input readOnly value={netPassingWeight(form.unladenWeightKgs,form.ladenGvWeightKgs)}/></label>
    </div>
    {certificateTypes.map(([key,label])=><div className="certificate-section" key={key}><h3>{label} Certificate</h3><div className="form-grid">
     {certificateNumberLabels[key]&&<label>{certificateNumberLabels[key]}<input value={form[`${key}Number`]} onChange={e=>setForm({...form,[`${key}Number`]:e.target.value})} onBlur={()=>warnDuplicate(vehicleCertificateDuplicateField(key),form[`${key}Number`])}/></label>}
     {key==='tax'&&<label>Receipt No.<input value={form.taxReceiptNumber} onChange={e=>setForm({...form,taxReceiptNumber:e.target.value})} onBlur={()=>warnDuplicate('receiptNumber',form.taxReceiptNumber)}/></label>}
     <label>Valid From<DateInput value={form[`${key}ValidFrom`]} onChange={value=>setForm({...form,[`${key}ValidFrom`]:value})}/></label>
     <label>Valid To<DateInput value={form[`${key}ValidTo`]} onChange={value=>setForm({...form,[`${key}ValidTo`]:value})}/></label>
     <label>Upload<input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={e=>setForm({...form,files:{...form.files,[key]:e.target.files?.[0]||null}})}/></label>
    </div></div>)}
    <div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setAddOpen(false)}>Cancel</AnimatedButton><AnimatedButton variant="green" onClick={saveAdd}>Save</AnimatedButton></div>
   </Modal>
   <Modal open={updateOpen} onClose={()=>setUpdateOpen(false)} title="Update Vehicle Document" size="lg">
    <p><b>Vehicle Number:</b> {row?.vehicleNumber}</p>
    <div className="form-grid"><label>Certificate Type<select value={update.certificateType} onChange={e=>changeCertificateType(e.target.value)}>{certificateTypes.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
     {certificateNumberLabels[update.certificateType]&&<label>{certificateNumberLabels[update.certificateType]}<input value={update.number} onChange={e=>setUpdate({...update,number:e.target.value})} onBlur={()=>warnDuplicate(vehicleCertificateDuplicateField(update.certificateType),update.number,row?._id)}/></label>}
     {update.certificateType==='tax'&&<label>Receipt No.<input value={update.receiptNumber} onChange={e=>setUpdate({...update,receiptNumber:e.target.value})} onBlur={()=>warnDuplicate('receiptNumber',update.receiptNumber,row?._id)}/></label>}
     <label>Valid From<DateInput value={update.validFrom} onChange={value=>setUpdate({...update,validFrom:value})}/></label>
     <label>Valid To<DateInput value={update.validTo} onChange={value=>setUpdate({...update,validTo:value})}/></label>
     {update.certificateType==='registration'&&<><label>Chassis Number<input value={update.chassisNumber} onChange={e=>setUpdate({...update,chassisNumber:e.target.value})}/></label><label>Engine Number<input value={update.engineNumber} onChange={e=>setUpdate({...update,engineNumber:e.target.value})}/></label></>}
     <label>Fuel Type<select value={update.fuelType} onChange={e=>setUpdate({...update,fuelType:e.target.value})}><option value="">Select fuel type</option><option>Diesel</option><option>Petrol</option><option>CNG</option><option>Electric</option></select></label>
     <label>Unladen Weight (Kgs)<input type="number" min="0.000001" step="any" inputMode="decimal" value={update.unladenWeightKgs} onChange={e=>setUpdate({...update,unladenWeightKgs:e.target.value})}/></label>
     <label>Laden/GV Weight (Kgs)<input type="number" min="0.000001" step="any" inputMode="decimal" value={update.ladenGvWeightKgs} onChange={e=>setUpdate({...update,ladenGvWeightKgs:e.target.value})}/></label>
     <label>Net Passing Weight (MT)<input readOnly value={netPassingWeight(update.unladenWeightKgs,update.ladenGvWeightKgs)}/></label>
     <label className="span-2">Upload certificate<input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={e=>setUpdate({...update,file:e.target.files?.[0]||null})}/></label>
    </div><div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setUpdateOpen(false)}>Cancel</AnimatedButton><AnimatedButton variant="green" onClick={saveUpdate}>Save</AnimatedButton></div>
   </Modal>
   <Modal open={renewalOpen} onClose={()=>setRenewalOpen(false)} title="Update Expiring Certificate" size="md">
    <p><b>Vehicle Number:</b> {row?.vehicleNumber}</p>
    <div className="form-grid">
     <label>Update Type<select value={renewalType} onChange={event=>{
      setRenewalType(event.target.value);
      setRenewalForm({number:'',receiptNumber:'',validFrom:'',validTo:'',file:null});
     }}><option value="">Select document type</option>{expiringCertificateTypes(row).map(([key,label])=><option key={key} value={key}>{label} Certificate</option>)}</select></label>
     {renewalType&&<>
      <label>{certificateNumberLabels[renewalType]||'Number'}<input value={renewalForm.number} onChange={event=>setRenewalForm({...renewalForm,number:event.target.value})}/></label>
      {renewalType==='tax'&&<label>Receipt No.<input value={renewalForm.receiptNumber} onChange={event=>setRenewalForm({...renewalForm,receiptNumber:event.target.value})}/></label>}
      <label>Valid From<DateInput value={renewalForm.validFrom} onChange={value=>setRenewalForm({...renewalForm,validFrom:value})}/></label>
      <label>Valid To<DateInput value={renewalForm.validTo} onChange={value=>setRenewalForm({...renewalForm,validTo:value})}/></label>
      <label className="span-2">Upload new certificate<input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={event=>setRenewalForm({...renewalForm,file:event.target.files?.[0]||null})}/></label>
     </>}
    </div>
    <div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setRenewalOpen(false)}>Cancel</AnimatedButton><AnimatedButton variant="green" onClick={saveRenewal}>Save</AnimatedButton></div>
   </Modal>
   <Modal open={historyOpen} onClose={()=>setHistoryOpen(false)} title="Document History" size="lg">
     <Table headers={['Document','Upload Date','Uploaded By','Number','Valid From','Valid To','View',...(canManage?['Edit']:[]),'Download',...(isAdmin?['Remove']:[])]} rows={history.map(v=>[
     certificateTypes.find(([type])=>type===v.certificateType)?.[1]||v.certificateType,
     formatDateMMDDYYYY(v.uploadDate),v.uploadedByName||'-',v.number||'-',formatDateMMDDYYYY(v.validFrom),formatDateMMDDYYYY(v.validTo),
      <a key="view" href={`/api/document-registry/files/${v._id}`} target="_blank" rel="noreferrer">View</a>,
       ...(canManage?[<AnimatedButton key="edit" variant="blue" aria-label="Edit document history entry" onClick={()=>openHistoryEdit(v)}><Edit3 size={16}/> Edit</AnimatedButton>]:[]),
      <a key="download" href={`/api/document-registry/files/${v._id}?download=1`}>Download</a>,
      ...(isAdmin?[<AnimatedButton key="remove" variant="red" onClick={()=>{setHistoryDeleteText('');setHistoryVersionTarget(v)}}><Trash2 size={16}/></AnimatedButton>]:[])
    ])}/>
   </Modal>
    <Modal open={historyEditOpen} onClose={()=>setHistoryEditOpen(false)} title="Edit Document History" size="md">
     <p><b>Vehicle Number:</b> {row?.vehicleNumber}</p>
     <div className="form-grid">
      <label>Number<input value={historyEdit.number} onChange={event=>setHistoryEdit({...historyEdit,number:event.target.value})}/></label>
      <label>Valid From<DateInput value={historyEdit.validFrom} onChange={value=>setHistoryEdit({...historyEdit,validFrom:value})}/></label>
      <label>Valid To<DateInput value={historyEdit.validTo} onChange={value=>setHistoryEdit({...historyEdit,validTo:value})}/></label>
      <label className="span-2">Replace document<input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={event=>setHistoryEdit({...historyEdit,file:event.target.files?.[0]||null})}/></label>
     </div>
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
   if(!isValidDateInput(form.dob)){showToast('Enter DOB as a valid MM/DD/YYYY date.','error');return;}
   if(!validDateRangeInput(form.transportValidFrom,form.transportValidTo)||!validDateRangeInput(form.nonTransportValidFrom,form.nonTransportValidTo)){showToast('Enter valid MM/DD/YYYY dates, with Valid To after Valid From.','error');return;}
    const duplicate=findDriverDuplicate(items,form.drivingLicenceNumber);
    if(duplicate){showToast(duplicate,'error');return;}
   if(['fullName','dob','drivingLicenceNumber','transportValidFrom','transportValidTo','nonTransportValidFrom','nonTransportValidTo','licensingAuthority'].some(key=>hasEnteredValue(form[key]))&&!form.file){showToast('Please upload the driver document for this section.','error');return;}
   try{
    const data=new FormData();
    for(const key of ['fullName','dob','drivingLicenceNumber','transportValidFrom','transportValidTo','nonTransportValidFrom','nonTransportValidTo','licensingAuthority','licenceType'])data.append(key,form[key]||'');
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
   if(!isValidDateInput(update.dob)){showToast('Enter DOB as a valid MM/DD/YYYY date.','error');return;}
   if(!validDateRangeInput(update.validFrom,update.validTo)){showToast('Enter valid MM/DD/YYYY dates, with Valid To after Valid From.','error');return;}
   const duplicate=findDriverDuplicate(items,update.drivingLicenceNumber,row?._id);
   if(duplicate){showToast(duplicate,'error');return;}
   if(driverDocumentChanged(row,update)&&!update.file){showToast('Please upload the document for this change.','error');return;}
   try{
    const data=new FormData();
    for(const key of ['fullName','dob','drivingLicenceNumber','licenceType','validFrom','validTo'])data.append(key,update[key]||'');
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
    driver.fullName||'-',formatDateMMDDYYYY(driver.dob),driver.drivingLicenceNumber||'-',
    formatDateMMDDYYYY(driver.transport?.validFrom),statusCell(driver.transport?.validTo),
    formatDateMMDDYYYY(driver.nonTransport?.validFrom),statusCell(driver.nonTransport?.validTo),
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
     formatDateMMDDYYYY(v.uploadDate),v.uploadedByName||'-',v.number||'-',formatDateMMDDYYYY(v.validFrom),formatDateMMDDYYYY(v.validTo),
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
