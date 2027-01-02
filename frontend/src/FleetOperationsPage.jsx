import React,{useEffect,useMemo,useRef,useState} from 'react';
import axios from 'axios';
import * as XLSX from 'xlsx';
import {Plus,Edit3,Trash2,Download,Upload,X,ChevronDown} from 'lucide-react';
import './fleetOperations.css';

let lastFleetToast='';
let lastFleetToastAt=0;
const showToast=(text,type='success')=>{
 const now=Date.now();
 if(lastFleetToast===`${type}:${text}`&&now-lastFleetToastAt<1500)return;
 lastFleetToast=`${type}:${text}`;lastFleetToastAt=now;
 window.dispatchEvent(new CustomEvent('toast',{detail:{text,type}}));
};
const toLocal=(value)=>{
 const date=new Date(value||Date.now());
 if(Number.isNaN(date.getTime()))return '';
 const pad=n=>String(n).padStart(2,'0');
 return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const toIstDate=(value)=>{
 const date=new Date(value||Date.now());
 if(Number.isNaN(date.getTime()))return '';
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(date);
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${values.year}-${values.month}-${values.day}`;
};
const toIstDateTime=(value)=>{
 const date=new Date(value||Date.now());
 if(Number.isNaN(date.getTime()))return '';
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23'
 }).formatToParts(date);
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
};
const tomorrowIst=()=>{
 const now=Date.now()+24*60*60*1000;
 return toIstDate(now);
};
const INDIAN_STATE_UT_CODES=new Set(['AN','AP','AR','AS','BR','CH','CG','DN','DD','DL','GA','GJ','HR','HP','JK','JH','KA','KL','LA','LD','MP','MH','MN','ML','MZ','NL','OD','PY','PB','RJ','SK','TN','TS','TR','UP','UK','WB']);
const blankTripValue=value=>String(value??'').trim()==='';
const normalizeTripVehicle=value=>String(value||'').trim().toUpperCase().replace(/[ -]/g,'');
function validateTripVehicle(value){
 const vehicle=normalizeTripVehicle(value);
 if(!vehicle)return 'Vehicle Number is required';
 const bh=/^[0-9]{2}BH[0-9]{4}[A-Z]{1,2}$/.test(vehicle);
 const regular=/^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/.test(vehicle);
 if(!bh&&!regular)return 'Invalid Vehicle Number';
 if(regular&&!INDIAN_STATE_UT_CODES.has(vehicle.slice(0,2)))return 'Invalid Vehicle Number';
 return '';
}
const gstPan=(gstin='')=>{
 const value=gstin.trim().toUpperCase();
 return value.length>=12?{pan:value.slice(2,12),stateMap:value.slice(0,2)}:{pan:'',stateMap:''};
};
const states={'01':'Jammu and Kashmir','02':'Himachal Pradesh','03':'Punjab','04':'Chandigarh','05':'Uttarakhand','06':'Haryana','07':'Delhi','08':'Rajasthan','09':'Uttar Pradesh','10':'Bihar','11':'Sikkim','12':'Arunachal Pradesh','13':'Nagaland','14':'Manipur','15':'Mizoram','16':'Tripura','17':'Meghalaya','18':'Assam','19':'West Bengal','20':'Jharkhand','21':'Odisha','22':'Chhattisgarh','23':'Madhya Pradesh','24':'Gujarat','25':'Daman and Diu','26':'Dadra and Nagar Haveli','27':'Maharashtra','28':'Andhra Pradesh','29':'Karnataka','30':'Goa','31':'Lakshadweep','32':'Kerala','33':'Tamil Nadu','34':'Puducherry','35':'Andaman and Nicobar Islands','36':'Telangana','37':'Andhra Pradesh','38':'Ladakh','97':'Other Territory','99':'Centre Jurisdiction'};
const GST_FORMAT=/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const GST_STATE_CODES=new Set(['01','02','03','04','05','06','07','08','09','10','11','12','13','14','15','16','17','18','19','20','21','22','23','24','25','26','27','28','29','30','31','32','33','34','35','36','37','38','97','99']);
function validateGstin(value){
 const gstin=String(value||'').trim().toUpperCase();
 if(!gstin)return 'GSTIN is required';
 if(gstin.length!==15)return 'GSTIN must be 15 characters';
 if(!GST_FORMAT.test(gstin))return 'Invalid GSTIN format';
 if(!GST_STATE_CODES.has(gstin.slice(0,2)))return 'Invalid GSTIN state code';
 let sum=0;
 for(let index=0;index<14;index++){
  const character=gstin[index];
  const charValue=/[0-9]/.test(character)?Number(character):character.charCodeAt(0)-55;
  const product=charValue*(index%2===0?1:2);
  sum+=Math.floor(product/36)+(product%36);
 }
 const remainder=(36-(sum%36))%36;
 const check=remainder<10?String(remainder):String.fromCharCode(55+remainder);
 if(check!==gstin[14])return 'Invalid GSTIN check digit';
 return '';
}

function Modal({open,title,onClose,children,size='md'}){
 useEffect(()=>{
  if(!open)return;
  const handler=e=>{if(e.key==='Escape')onClose()};
  document.addEventListener('keydown',handler);
  return()=>document.removeEventListener('keydown',handler);
 },[open,onClose]);
 if(!open)return null;
 return <div className="fleet-modal-overlay" onClick={e=>e.stopPropagation()}>
  <section className={`fleet-modal ${size==='lg'?'fleet-modal-lg':''}`} role="dialog" aria-modal="true">
   <div className="fleet-modal-head"><h2>{title}</h2><button className="fleet-icon-button" onClick={onClose} aria-label="Close"><X size={18}/></button></div>
   <div className="fleet-modal-body">{children}</div>
  </section>
 </div>
}

function Button({children,variant='blue',onClick,type='button',disabled=false,className=''}){return <button type={type} className={`fleet-btn ${variant} ${className}`} onClick={onClick} disabled={disabled}>{children}</button>}

function PlantMultiSelect({plants,value=[],onChange}){
 const [open,setOpen]=useState(false);
 const [search,setSearch]=useState('');
 const rootRef=useRef(null);
 const options=plants.map(plant=>({
  code:String(plant.plantId||plant.code||plant.name||'').trim(),
  name:String(plant.name||plant.plantId||plant.code||'').trim()
 })).filter(option=>option.code);
 const selected=Array.isArray(value)?value:[value].filter(Boolean);
 const filtered=options.filter(option=>`${option.code} ${option.name}`.toLowerCase().includes(search.toLowerCase()));
 useEffect(()=>{
  if(!open)return;
  const outside=e=>{if(rootRef.current&&!rootRef.current.contains(e.target))setOpen(false)};
  const escape=e=>{if(e.key==='Escape')setOpen(false)};
  document.addEventListener('mousedown',outside);
  document.addEventListener('keydown',escape);
  return()=>{
   document.removeEventListener('mousedown',outside);
   document.removeEventListener('keydown',escape);
  };
 },[open]);
 const toggle=code=>onChange(selected.includes(code)?selected.filter(item=>item!==code):[...selected,code]);
 const toggleAll=checked=>{
  const codes=filtered.map(option=>option.code);
  onChange(checked?[...new Set([...selected,...codes])]:selected.filter(code=>!codes.includes(code)));
 };
 const allFiltered=filtered.length>0&&filtered.every(option=>selected.includes(option.code));
 return <div className="fleet-plant-multiselect" ref={rootRef}>
  <button type="button" className="fleet-plant-trigger" onClick={()=>setOpen(v=>!v)} aria-haspopup="listbox" aria-expanded={open}>
   <span>{selected.length?selected.join(', '):'Select plant(s)'}</span><ChevronDown size={16}/>
  </button>
  {open&&<div className="fleet-plant-menu">
   <div className="fleet-plant-search"><input type="text" placeholder="Search plants" value={search} onChange={e=>setSearch(e.target.value)} autoFocus/></div>
   <label className="fleet-plant-option fleet-select-all"><input type="checkbox" checked={allFiltered} onChange={e=>toggleAll(e.target.checked)} ref={input=>{if(input)input.indeterminate=filtered.some(o=>selected.includes(o.code))&&!allFiltered}}/><b>Select All</b></label>
   <div className="fleet-plant-options" role="listbox" aria-multiselectable="true">
    {filtered.map(option=><label className="fleet-plant-option" key={option.code}><input type="checkbox" checked={selected.includes(option.code)} onChange={()=>toggle(option.code)} onClick={e=>e.stopPropagation()}/><span>{option.code}{option.name&&option.name!==option.code?` - ${option.name}`:''}</span></label>)}
    {!filtered.length&&<div className="fleet-plant-no-results">No plants found</div>}
   </div>
  </div>}
 </div>
}

function CustomerForm({open,customer,plants,onClose,onSaved}){
 const empty={plantCodes:[],customerCode:'',customerName:'',address:'',city:'',postalCode:'',mobile:'',gstin:'',pan:'',state:'',latitude:'',longitude:''};
 const [form,setForm]=useState(empty);
 const [errors,setErrors]=useState({});
 useEffect(()=>{
  if(open){
   setErrors({});
  setErrors({});
   const legacyPlant=customer?.plantCode||customer?.plant;
   const normalized=Array.isArray(customer?.plantCodes)?customer.plantCodes:(customer?.plantCodes?String(customer.plantCodes).split(',').map(v=>v.trim()).filter(Boolean):[]);
   setForm(customer?{...empty,...customer,plantCodes:normalized.length?normalized:(legacyPlant?[String(legacyPlant).trim()]:[])}:empty);
  }
 },[open,customer]);
 const set=(key,value)=>{setErrors(current=>({...current,[key]:''}));setForm(current=>{
  const next={...current,[key]:value};
  if(key==='gstin'){
   const data=gstPan(value);
   next.pan=data.pan;
   next.state=states[data.stateMap]||current.state;
  }
  return next;
  })};
 const save=async e=>{
  e.preventDefault();
  const nextErrors={};
  if(!form.plantCodes.length)nextErrors.plantCodes='Plant is required';
  if(!form.customerCode.trim())nextErrors.customerCode='Customer Code is required';
  if(!form.customerName.trim())nextErrors.customerName='Customer Name is required';
  if(!form.city.trim())nextErrors.city='City is required';
  const gstError=validateGstin(form.gstin);
  if(gstError)nextErrors.gstin=gstError;
  setErrors(nextErrors);
  if(Object.keys(nextErrors).length)return;
  try{
   const body={...form,customerCode:form.customerCode.trim().toUpperCase(),latitude:Number(form.latitude)||undefined,longitude:Number(form.longitude)||undefined};
   if(customer?._id)await axios.put(`/customers/${customer._id}`,body);else await axios.post('/customers',body);
   showToast(customer?'Customer updated':'Customer saved');
   onSaved();onClose();
  }catch(error){
   const message=error.response?.data?.error||'Customer could not be saved';
   if(/customer code/i.test(message))setErrors(current=>({...current,customerCode:message}));
   else if(/GSTIN|state code|check digit|format/i.test(message))setErrors(current=>({...current,gstin:message}));
   else if(/plant/i.test(message))setErrors(current=>({...current,plantCodes:message}));
   showToast(message,'error');
  }
 };
 const setDelivery=(index,key,value)=>{
  setForm(current=>({...current,deliveryOrders:current.deliveryOrders.map((delivery,deliveryIndex)=>deliveryIndex===index?{...delivery,[key]:value}:delivery)}));
  setErrors(current=>{const next={...current};delete next[`deliveryOrder${key==='number'?'Number':'DateTime'}${index}`];return next});
 };
 return <Modal open={open} title={customer?'Edit Customer':'Register Customer'} onClose={onClose} size="lg">
  <form onSubmit={save}>
   <div className="fleet-form-grid">
    <label>Plant <span className="required">*</span><PlantMultiSelect plants={plants} value={form.plantCodes} onChange={value=>set('plantCodes',value)} />{errors.plantCodes&&<small className="fleet-field-error">{errors.plantCodes}</small>}</label>
    <label>Customer Code <span className="required">*</span><input value={form.customerCode} onChange={e=>set('customerCode',e.target.value)} aria-invalid={Boolean(errors.customerCode)} required/>{errors.customerCode&&<small className="fleet-field-error">{errors.customerCode}</small>}</label>
    <label>Customer Name <span className="required">*</span><input value={form.customerName} onChange={e=>set('customerName',e.target.value)} aria-invalid={Boolean(errors.customerName)} required/>{errors.customerName&&<small className="fleet-field-error">{errors.customerName}</small>}</label>
    <label>Address<textarea value={form.address} onChange={e=>set('address',e.target.value)} /></label>
    <label>City <span className="required">*</span><input value={form.city} onChange={e=>set('city',e.target.value)} aria-invalid={Boolean(errors.city)} required/>{errors.city&&<small className="fleet-field-error">{errors.city}</small>}</label>
    <label>Postal Code<input value={form.postalCode} onChange={e=>set('postalCode',e.target.value)} /></label>
    <label>Mobile<input value={form.mobile} onChange={e=>set('mobile',e.target.value)} /></label>
    <label>GSTIN <span className="required">*</span><input value={form.gstin} onChange={e=>set('gstin',e.target.value)} aria-invalid={Boolean(errors.gstin)} required/>{errors.gstin&&<small className="fleet-field-error">{errors.gstin}</small>}</label>
    <label>PAN (auto)<input value={form.pan} readOnly/></label>
    <label>State (auto)<input value={form.state} readOnly/></label>
    <label>Latitude<input type="number" step="any" value={form.latitude||''} onChange={e=>set('latitude',e.target.value)} /></label>
    <label>Longitude<input type="number" step="any" value={form.longitude||''} onChange={e=>set('longitude',e.target.value)} /></label>
   </div>
   <div className="fleet-modal-actions"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="green">Save</Button></div>
  </form>
 </Modal>
}

function VehicleTypeahead({vehicles,value,onChange}){
 const [open,setOpen]=useState(false);
 const [highlight,setHighlight]=useState(0);
 const normalized=normalizeTripVehicle(value);
 const matches=useMemo(()=>{
  return vehicles.map(v=>normalizeTripVehicle(v.vehicleNumber||v)).filter(Boolean)
   .filter(v=>!normalized||v.includes(normalized)).slice(0,10);
 },[vehicles,normalized]);
 const select=vehicle=>{onChange(normalizeTripVehicle(vehicle));setOpen(false)};
 return <div className="customer-typeahead">
  <input value={value} onChange={e=>{onChange(normalizeTripVehicle(e.target.value));setOpen(true);setHighlight(0)}} onFocus={()=>setOpen(true)}
   onKeyDown={e=>{
    if(e.key==='ArrowDown'){e.preventDefault();setHighlight(h=>Math.min(h+1,Math.max(matches.length-1,0)))}
    if(e.key==='ArrowUp'){e.preventDefault();setHighlight(h=>Math.max(h-1,0))}
    if(e.key==='Enter'&&matches[highlight]){e.preventDefault();select(matches[highlight])}
   }} aria-label="Vehicle Number"/>
  {open&&value&&matches.length===0&&<div className="customer-options"><button type="button" onMouseDown={e=>e.preventDefault()} disabled>No registered vehicle found. Please check Vehicle Registry.</button></div>}
  {open&&matches.length>0&&<div className="customer-options">{matches.map((vehicle,index)=><button type="button" key={vehicle} className={index===highlight?'active':''} onMouseDown={e=>e.preventDefault()} onClick={()=>select(vehicle)}>{vehicle}</button>)}</div>}
 </div>
}

function CustomerTypeahead({customers,fieldName,value,onChange}){
 const [open,setOpen]=useState(false);
 const [highlight,setHighlight]=useState(0);
 const matches=useMemo(()=>{
  const q=String(value||'').trim().toLowerCase();
  return q?customers.filter(c=>`${c.customerName} ${c.customerCode}`.toLowerCase().includes(q)).slice(0,8):customers.slice(0,8);
 },[value,customers]);
 const select=c=>{onChange(c);setOpen(false)};
 return <div className="customer-typeahead">
  <input value={value} onChange={e=>{onChange(e.target.value);setOpen(true);setHighlight(0)}} onFocus={()=>setOpen(true)} onKeyDown={e=>{
   if(!open)return;
   if(e.key==='ArrowDown'){e.preventDefault();setHighlight(h=>Math.min(h+1,matches.length-1))}
   if(e.key==='ArrowUp'){e.preventDefault();setHighlight(h=>Math.max(h-1,0))}
   if(e.key==='Enter'&&matches[highlight]){e.preventDefault();select(matches[highlight])}
  }} aria-label={fieldName}/>
  {open&&matches.length>0&&<div className="customer-options">{matches.map((c,i)=><button type="button" key={c._id||c.customerCode} className={i===highlight?'active':''} onMouseDown={e=>e.preventDefault()} onClick={()=>select(c)}><b>{c.customerName}</b><small>{c.city} · {c.postalCode}</small></button>)}</div>}
 </div>
}

export function DataPage({isAdmin,plants,onRegisterBulk}){
 const [customers,setCustomers]=useState([]);
 const [plantOptions,setPlantOptions]=useState(Array.isArray(plants)?plants:[]);
 const [formOpen,setFormOpen]=useState(false);
 const [edit,setEdit]=useState(null);
 const [deleteTarget,setDeleteTarget]=useState(null);
 const [deleteText,setDeleteText]=useState('');
 const [selected,setSelected]=useState([]);
 const [bulkOpen,setBulkOpen]=useState(false);
 const [bulkReport,setBulkReport]=useState(null);
 const fileRef=useRef(null);
 const load=async()=>{try{setCustomers((await axios.get('/customers')).data)}catch(error){showToast(error.response?.data?.error||'Customers could not be loaded','error');}};
 useEffect(()=>{load()},[]);
 useEffect(()=>{
  if(!plantOptions.length)axios.get('/plants').then(response=>setPlantOptions(Array.isArray(response.data)?response.data:[])).catch(()=>setPlantOptions([]));
 },[]);
 const downloadTemplate=()=>{
  const plantCode=plantOptions.find(p=>String(p.plantId||p.code||'').trim())?.plantId||plantOptions.find(p=>p.code)?.code||'1426';
  const headers=['Plant*','Customer Code*','Customer Name*','Address','City*','Postal Code','Mobile','GSTIN*','PAN','State','Latitude','Longitude'];
  const wb=XLSX.utils.book_new();
  const data=XLSX.utils.aoa_to_sheet([headers,[`${plantCode},1412`,`CUST001`,`Sample Customer`,`Sample Address`,`Pune`,`411001`,`9876543210`,`27AAPFU0939F1ZV`,`AAPFU0939F`,`Maharashtra`,`18.5204`,`73.8567`]]);
  data['!cols']=headers.map(header=>({wch:Math.max(header.length+2,18)}));
  ['A2','B2','F2','G2'].forEach(cell=>{if(data[cell])data[cell].z='@'});
  XLSX.utils.book_append_sheet(wb,data,'Customer Template');
  const instructions=[
   ['Sikka Fleet Customer Bulk Upload Instructions'],
   ['1','Use the Customer Template sheet only.'],
   ['2','Plant, Customer Code, Customer Name, City and GSTIN are mandatory.'],
   ['3','Multiple plant codes use commas, for example 1426,1412.'],
   ['4','Plant codes must exist in Plant data.'],
   ['5','Customer codes must be unique.'],
   ['6','PAN and State are auto-filled from GSTIN during upload.'],
   ['7','Do not change the header names or add merged headers.']
  ];
  const instructionsSheet=XLSX.utils.aoa_to_sheet(instructions);
  instructionsSheet['!cols']=[{wch:8},{wch:80}];
  XLSX.utils.book_append_sheet(wb,instructionsSheet,'Instructions');
  XLSX.writeFile(wb,'Customer_Bulk_Upload_Template.xlsx');
 };
 const bulk=async event=>{
  const file=event.target.files?.[0];if(!file)return;
  try{
   const data=await file.arrayBuffer();
   const workbook=XLSX.read(data,{type:'array'});
   const rows=XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]],{defval:''});
   const mapped=rows.map(row=>({
    plantCodes:String(row['Plant*']||row['Plant Code']||row['Plant']||'').split(',').map(v=>v.trim()).filter(Boolean),
    customerCode:String(row['Customer Code*']||row['Customer Code']||row['Customer code']||'').trim(),
    customerName:String(row['Customer Name*']||row['Customer Name']||row['Name']||'').trim(),
    address:String(row['Address']||''),city:String(row['City*']||row['City']||''),postalCode:String(row['Postal Code*']||row['Postal Code']||row['Postal code']||'').trim(),
    mobile:String(row['Mobile']||''),gstin:String(row['GSTIN']||''),pan:String(row['PAN']||''),
    state:String(row['State']||''),latitude:Number(row['Latitude'])||undefined,longitude:Number(row['Longitude'])||undefined
   }));
   const result=(await axios.post('/customers/bulk',{rows:mapped})).data;
   setBulkReport(result);
   showToast(`Bulk upload: ${result.inserted} imported, ${result.errors?.length||0} rejected`);
   await load();
  }catch(error){showToast(error.response?.data?.error||'Excel upload failed','error')}
  finally{event.target.value='';setBulkOpen(false);}
 };
 const confirmDelete=async()=>{
  if(deleteText!=='DELETE'||!deleteTarget)return;
  try{
   await axios.delete(`/customers/${deleteTarget._id}`,{data:{confirmation:'DELETE'}});
   showToast('Customer deleted');setDeleteTarget(null);setDeleteText('');await load();
  }catch(error){showToast(error.response?.data?.error||'Customer could not be deleted','error')}
 };
 const bulkDelete=async()=>{
  if(!isAdmin||!selected.length||!window.confirm(`Delete ${selected.length} selected customers?`))return;
  for(const id of selected){
   try{await axios.delete(`/customers/${id}`,{data:{confirmation:'DELETE'}})}catch(error){}
  }
  setSelected([]);showToast('Selected customers deleted');await load();
 };
 return <>
  <div className="fleet-page-head"><div><p className="fleet-eyebrow">Registry Hub</p><h1>Customers</h1></div><div className="fleet-head-actions">{isAdmin&&selected.length>0&&<Button variant="red" onClick={bulkDelete}><Trash2 size={16}/> Delete Selected</Button>}<input ref={fileRef} type="file" accept=".xls,.xlsx" hidden onChange={bulk}/><Button variant="blue" onClick={downloadTemplate}><Download size={16}/> Bulk Template</Button><Button variant="orange" onClick={()=>setBulkOpen(true)}><Upload size={16}/> Register Bulk</Button><Button variant="green" onClick={()=>{setEdit(null);setFormOpen(true)}}><Plus size={16}/> Register Customer</Button></div></div>
  <div className="fleet-table-wrap"><table><thead><tr>{isAdmin&&<th><input type="checkbox" checked={customers.length>0&&selected.length===customers.length} onChange={e=>setSelected(e.target.checked?customers.map(c=>c._id):[])}/></th>}<th>Customer ID</th><th>Customer Name</th><th>City</th><th>State</th><th>Postal code</th><th>Mobile</th><th>Action</th></tr></thead><tbody>{customers.map(c=><tr key={c._id}>
   {isAdmin&&<td><input type="checkbox" checked={selected.includes(c._id)} onChange={e=>setSelected(s=>e.target.checked?[...s,c._id]:s.filter(id=>id!==c._id))}/></td>}
   <td>{c.customerCode}</td><td>{c.customerName}</td><td>{c.city}</td><td>{c.state||'-'}</td><td>{c.postalCode}</td><td>{c.mobile||'-'}</td>
   <td><div className="fleet-row-actions"><Button variant="blue" onClick={()=>{setEdit(c);setFormOpen(true)}}><Edit3 size={15}/> Edit</Button>{isAdmin&&<Button variant="red" onClick={()=>{setDeleteTarget(c);setDeleteText('')}}><Trash2 size={15}/> Delete</Button>}</div></td>
  </tr>)}</tbody></table>{!customers.length&&<div className="fleet-empty">No active customers</div>}</div>
  <CustomerForm open={formOpen} customer={edit} plants={plantOptions} onClose={()=>setFormOpen(false)} onSaved={load}/>
  <Modal open={bulkOpen} title="Register Bulk" onClose={()=>setBulkOpen(false)}>
   <p>Download the template, complete the customer rows, then upload the .xlsx file.</p>
   <div className="fleet-head-actions">
    <Button variant="blue" onClick={downloadTemplate}><Download size={16}/> Download Template</Button>
    <Button variant="orange" onClick={()=>fileRef.current?.click()}><Upload size={16}/> Upload Excel</Button>
   </div>
  </Modal>
  <Modal open={Boolean(bulkReport)} title="Bulk Upload Report" onClose={()=>setBulkReport(null)}>
   <p><b>{bulkReport?.inserted||0}</b> imported · <b>{bulkReport?.errors?.length||0}</b> rejected</p>
   {bulkReport?.errors?.length?<div className="fleet-table-wrap"><table><thead><tr><th>Row Number</th><th>Customer Code</th><th>Reason</th></tr></thead><tbody>{bulkReport.errors.map((error,i)=><tr key={i}><td>{error.row}</td><td>{error.customerCode||'-'}</td><td>{error.reason}</td></tr>)}</tbody></table></div>:<div className="fleet-empty">No rejected rows</div>}
   <div className="fleet-modal-actions"><Button variant="ghost" onClick={()=>setBulkReport(null)}>Close</Button></div>
  </Modal>
  <Modal open={Boolean(deleteTarget)} title="Confirm Customer Deletion" onClose={()=>setDeleteTarget(null)}>
   <div className="fleet-danger">Warning: this permanently deletes the customer record.</div><p>Type <b>DELETE</b> to confirm.</p><input className="fleet-confirm-input" value={deleteText} onChange={e=>setDeleteText(e.target.value)}/>
   <div className="fleet-modal-actions"><Button variant="red" disabled={deleteText!=='DELETE'} onClick={confirmDelete}>Delete</Button><Button variant="ghost" onClick={()=>setDeleteTarget(null)}>Cancel</Button></div>
  </Modal>
 </>
}

const tripTabs=['Assign Trip','Load Status','Transit Status','Delivery Status','Return Plant','e-POD','Closed Trip'];
const emptyTrip=()=>({
  tripId:'',tripDateTime:toIstDateTime(Date.now()),loadPlants:[],billToParty:'',shipToParty:'',city:'',postalCode:'',
  vehicleNumber:'',driverName:'',mobile:'',deliveryOrders:[{number:'',dateTime:toIstDateTime(Date.now())}],
  cnNumber:'',cnDate:toIstDate(Date.now()),loadQuantity:'',loadWeight:'',invoiceNumber:'',invoiceDate:toIstDate(Date.now()),ewaybillNumber:'',
  ewaybillExpiry:tomorrowIst(),assignOdometer:''
});

const plantCodeFor=plant=>String(plant?.plantId||plant?.code||plant?.name||'').trim();
const plantNameFor=(code,plants)=>{
  const normalized=String(code||'').trim();
  const plant=(plants||[]).find(item=>plantCodeFor(item)===normalized);
  return plant?.name||normalized;
};
const plantNamesFor=(codes,plants)=>{
  return (Array.isArray(codes)?codes:[codes]).filter(Boolean).map(code=>plantNameFor(code,plants)).join(', ');
};

const istDateKey=value=>{
  const date=new Date(value||Date.now());
  if(Number.isNaN(date.getTime()))return '';
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
  const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
  return `${values.year}-${values.month}-${values.day}`;
};

function TripForm({open,trip,plants,customers,vehicles,onClose,onSaved}){
  const [form,setForm]=useState(emptyTrip());
  const [errors,setErrors]=useState({});
  useEffect(()=>{
   if(open){
     if(trip)setForm({...emptyTrip(),...trip,tripDateTime:toIstDateTime(trip.tripDateTime),deliveryOrders:trip.deliveryOrders?.length?trip.deliveryOrders.map(d=>({...d,dateTime:toIstDateTime(d.dateTime)})):[{number:'',dateTime:toIstDateTime(Date.now())}],loadPlants:trip.loadPlants||[],invoiceDate:trip.invoiceDate?toIstDate(trip.invoiceDate):'',cnDate:trip.cnDate?toIstDate(trip.cnDate):'',ewaybillExpiry:trip.ewaybillExpiry?toIstDate(trip.ewaybillExpiry):''});
    else setForm(emptyTrip());
   }
  },[open,trip]);
  const set=(key,value)=>{
   setForm(current=>({...current,[key]:value}));
   setErrors(current=>{
    const next={...current};
    if(key==='vehicleNumber'||key==='loadPlants'||key==='billToParty'||key==='shipToParty'||key==='cnNumber'||key==='assignOdometer'||key==='loadQuantity'||key==='loadWeight')delete next[key];
    if(key==='loadQuantity'||key==='loadWeight'){delete next.loadQuantity;delete next.loadWeight;}
    if(key==='vehicleNumber'&&validateTripVehicle(value)==='')delete next.vehicleNumber;
    return next;
   });
  };
  const selectCustomer=(key,c)=>{
   if(typeof c==='object'&&c){
    setForm(current=>({...current,[key]:c.customerName,city:c.city||current.city,postalCode:c.postalCode||current.postalCode}));
   }else set(key,c);
  };
  const save=async e=>{
   e.preventDefault();
    const nextErrors={};
    const vehicleError=validateTripVehicle(form.vehicleNumber);
    if(vehicleError)nextErrors.vehicleNumber=vehicleError;
    if(!form.loadPlants.length)nextErrors.loadPlants='Load Plant is required';
    if(blankTripValue(form.billToParty))nextErrors.billToParty='Bill to Party is required';
    if(blankTripValue(form.shipToParty))nextErrors.shipToParty='Ship to Party is required';
    form.deliveryOrders.forEach((delivery,index)=>{
     if(blankTripValue(delivery.number))nextErrors[`deliveryOrderNumber${index}`]='DO Number is required';
     if(blankTripValue(delivery.dateTime))nextErrors[`deliveryOrderDateTime${index}`]='DO Date Time is required';
    });
    if(blankTripValue(form.cnNumber))nextErrors.cnNumber='CN Number is required';
    if(blankTripValue(form.assignOdometer))nextErrors.assignOdometer='Odometer KM is required';
    else{
     const odometer=Number(form.assignOdometer);
     if(!Number.isFinite(odometer)||odometer<0)nextErrors.assignOdometer='Odometer KM must be 0 or more';
    }
    const cvFilled=!blankTripValue(form.loadQuantity);
    const mtFilled=!blankTripValue(form.loadWeight);
    if(!cvFilled&&!mtFilled){
     nextErrors.loadQuantity='Load Quantity CV or Loading Weight MT is required';
     nextErrors.loadWeight='Load Quantity CV or Loading Weight MT is required';
    }else{
     if(cvFilled&&(!Number.isFinite(Number(form.loadQuantity))||Number(form.loadQuantity)<=0))nextErrors.loadQuantity='Load Quantity CV must be greater than 0';
     if(mtFilled&&(!Number.isFinite(Number(form.loadWeight))||Number(form.loadWeight)<=0))nextErrors.loadWeight='Loading Weight MT must be greater than 0';
    }
    setErrors(nextErrors);
    if(Object.keys(nextErrors).length){
     const labels={
      vehicleNumber:'Vehicle Number',loadPlants:'Load Plant',billToParty:'Bill to Party',shipToParty:'Ship to Party',
      cnNumber:'CN Number',assignOdometer:'Odometer KM',loadQuantity:'Load Quantity CV / Loading Weight MT',loadWeight:'Load Quantity CV / Loading Weight MT',
      deliveryOrderNumber:'DO Number',deliveryOrderDateTime:'DO Date Time'
     };
     const names=[...new Set(Object.keys(nextErrors).map(key=>{
      if(key.startsWith('deliveryOrderNumber'))return labels.deliveryOrderNumber;
      if(key.startsWith('deliveryOrderDateTime'))return labels.deliveryOrderDateTime;
      return labels[key]||key;
     }))];
     showToast(`Please fill: ${names.join(', ')}`,'error');
     window.requestAnimationFrame(()=>{
      const firstKey=Object.keys(nextErrors)[0];
      const field=document.querySelector(`[data-trip-field="${firstKey}"], [data-trip-field^="${firstKey}"]`);
      field?.scrollIntoView({behavior:'smooth',block:'center'});
      field?.querySelector('input,select,textarea')?.focus?.();
     });
     return;
    }
   try{
    const body={
     ...form,
     tripDateTime:form.tripDateTime?`${form.tripDateTime}:00+05:30`:form.tripDateTime,
     deliveryOrders:form.deliveryOrders.map(d=>({...d,number:d.number.trim(),dateTime:d.dateTime?`${d.dateTime}:00+05:30`:d.dateTime}))
    };
    if(trip?._id)await axios.put(`/trips/${trip._id}`,body);else await axios.post('/trips',body);
    showToast(trip?'Trip updated':'Trip saved');
    onSaved();onClose();
   }catch(error){showToast(error.response?.data?.error||'Trip could not be saved','error')}
  };
  return <Modal open={open} title={trip?'Edit Trip':'Assign Trip'} onClose={onClose} size="lg">
   <form onSubmit={save}>
    <div className="fleet-form-grid">
     <label>Trip ID<input value={form.tripId} placeholder="System generated" readOnly/></label>
     <label>Trip Date time<input type="datetime-local" value={form.tripDateTime} onChange={e=>set('tripDateTime',e.target.value)}/></label>
     <label data-trip-field="loadPlants">Load Plant<select className={errors.loadPlants?'fleet-field-invalid':''} value={form.loadPlants?.[0]||''} onChange={e=>set('loadPlants',e.target.value?[e.target.value]:[])}><option value="">Select Plant</option>{plants.map(p=>{const code=plantCodeFor(p);return <option key={p._id||code} value={code}>{p.name||code}</option>})}</select>{errors.loadPlants&&<small className="fleet-field-error">{errors.loadPlants}</small>}</label>
     <label data-trip-field="billToParty">Bill to Party<div className={errors.billToParty?'fleet-field-invalid':''}><CustomerTypeahead customers={customers} fieldName="Bill to Party" value={form.billToParty} onChange={v=>selectCustomer('billToParty',v)}/></div>{errors.billToParty&&<small className="fleet-field-error">{errors.billToParty}</small>}</label>
     <label data-trip-field="shipToParty">Ship to Party<div className={`fleet-same-row ${errors.shipToParty?'fleet-field-invalid':''}`}><CustomerTypeahead customers={customers} fieldName="Ship to Party" value={form.shipToParty} onChange={v=>selectCustomer('shipToParty',v)}/><label className="fleet-same"><input type="checkbox" onChange={e=>{if(e.target.checked){setForm(c=>({...c,shipToParty:c.billToParty}));setErrors(c=>({...c,shipToParty:''}))}}}/> Same</label></div>{errors.shipToParty&&<small className="fleet-field-error">{errors.shipToParty}</small>}</label>
     <label>City<input value={form.city} onChange={e=>set('city',e.target.value)} readOnly/></label>
     <label>Postal code<input value={form.postalCode} onChange={e=>set('postalCode',e.target.value)} readOnly/></label>
     <label data-trip-field="vehicleNumber">Vehicle Number<div className={errors.vehicleNumber?'fleet-field-invalid':''}><VehicleTypeahead vehicles={vehicles} value={form.vehicleNumber} onChange={v=>set('vehicleNumber',v)}/></div>{errors.vehicleNumber&&<small className="fleet-field-error">{errors.vehicleNumber}</small>}</label>
     <label>Driver Name<input value={form.driverName} onChange={e=>set('driverName',e.target.value)}/></label>
     <label>Mobile<input value={form.mobile} onChange={e=>set('mobile',e.target.value)}/></label>
     <label data-trip-field="cnNumber">CN Number<input className={errors.cnNumber?'fleet-field-invalid':''} value={form.cnNumber} onChange={e=>set('cnNumber',e.target.value)}/>{errors.cnNumber&&<small className="fleet-field-error">{errors.cnNumber}</small>}</label>
     <label>CN Date<input type="date" value={form.cnDate} onChange={e=>set('cnDate',e.target.value)}/></label>
     <label data-trip-field="loadQuantity">Load Quantity CV<input type="number" min="0.0001" step="any" className={errors.loadQuantity?'fleet-field-invalid':''} value={form.loadQuantity} onChange={e=>set('loadQuantity',e.target.value)}/>{errors.loadQuantity&&<small className="fleet-field-error">{errors.loadQuantity}</small>}</label>
     <label data-trip-field="loadWeight">Loading Weight MT<input type="number" min="0.0001" step="any" className={errors.loadWeight?'fleet-field-invalid':''} value={form.loadWeight} onChange={e=>set('loadWeight',e.target.value)}/>{errors.loadWeight&&<small className="fleet-field-error">{errors.loadWeight}</small>}</label>
     <label>Invoice Number<input value={form.invoiceNumber} onChange={e=>set('invoiceNumber',e.target.value)}/></label>
     <label>Invoice Date<input type="date" value={form.invoiceDate} onChange={e=>set('invoiceDate',e.target.value)}/></label>
     <label>Ewaybill Number<input value={form.ewaybillNumber} onChange={e=>set('ewaybillNumber',e.target.value)}/></label>
     <label>Ewaybill Expiry Date<input type="date" value={form.ewaybillExpiry} onChange={e=>set('ewaybillExpiry',e.target.value)}/></label>
     <label data-trip-field="assignOdometer">Odometer KM<input type="number" min="0" step="any" className={errors.assignOdometer?'fleet-field-invalid':''} value={form.assignOdometer} onChange={e=>set('assignOdometer',e.target.value)}/>{errors.assignOdometer&&<small className="fleet-field-error">{errors.assignOdometer}</small>}</label>
    </div>
    <div className="fleet-do-list">
     <div className="fleet-section-title"><b>Delivery Orders</b><Button variant="blue" onClick={()=>set('deliveryOrders',[...form.deliveryOrders,{number:'',dateTime:toIstDateTime(Date.now())}])}><Plus size={15}/> Add More</Button></div>
     {form.deliveryOrders.map((delivery,index)=><div className="fleet-do-row" key={index}>
      <label data-trip-field={`deliveryOrderNumber${index}`}>DO Number<input className={errors[`deliveryOrderNumber${index}`]?'fleet-field-invalid':''} value={delivery.number} onChange={e=>setDelivery(index,'number',e.target.value)}/>{errors[`deliveryOrderNumber${index}`]&&<small className="fleet-field-error">{errors[`deliveryOrderNumber${index}`]}</small>}</label>
      <label data-trip-field={`deliveryOrderDateTime${index}`}>DO Date time<input className={errors[`deliveryOrderDateTime${index}`]?'fleet-field-invalid':''} type="datetime-local" value={delivery.dateTime} onChange={e=>setDelivery(index,'dateTime',e.target.value)}/>{errors[`deliveryOrderDateTime${index}`]&&<small className="fleet-field-error">{errors[`deliveryOrderDateTime${index}`]}</small>}</label>
      {form.deliveryOrders.length>1&&<Button variant="red" onClick={()=>set('deliveryOrders',form.deliveryOrders.filter((_,itemIndex)=>itemIndex!==index))}><Trash2 size={15}/></Button>}
     </div>)}
    </div>
    <div className="fleet-modal-actions"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="green">Save</Button></div>
   </form>
  </Modal>
}

function ConfirmPopup({open,title,trip,onClose,onConfirm,field,label,extraFields=[]}){
  const [value,setValue]=useState(toLocal(Date.now()));
  useEffect(()=>{if(open)setValue(toLocal(Date.now()))},[open]);
  if(!trip)return null;
  return <Modal open={open} title={title} onClose={onClose}>
   <div className="fleet-popup-summary"><div><small>Vehicle Number</small><b>{trip.vehicleNumber||'-'}</b></div><div><small>Ship to Party</small><b>{trip.shipToParty||'-'}</b></div><div><small>City</small><b>{trip.city||'-'}</b></div><div><small>Load Qty CV</small><b>{trip.loadQuantity||'-'}</b></div><div><small>Load Weight MT</small><b>{trip.loadWeight||'-'}</b></div></div>
   {field&&<label className="fleet-popup-field">{label}<input type="datetime-local" value={value} onChange={e=>setValue(e.target.value)}/></label>}
   {extraFields.map(extra=><label className="fleet-popup-field" key={extra.key}>{extra.label}<input type={extra.type||'text'} value={extra.value||''} onChange={e=>extra.onChange(e.target.value)}/></label>)}
   <div className="fleet-modal-actions"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="green" onClick={()=>onConfirm(value)}>Confirm</Button></div>
  </Modal>
}

function TripBoard({isAdmin,plants,customers,vehicles,user}){
  const [trips,setTrips]=useState([]);
  const [tab,setTab]=useState(()=>isAdmin||!user||user.permissions?.tripBoard?.tabs?.['Trip Board']?.view?'Load Status':'');
  const [formOpen,setFormOpen]=useState(false);
  const [editTrip,setEditTrip]=useState(null);
  const [popup,setPopup]=useState(null);
  const [popupTrip,setPopupTrip]=useState(null);
  const [deleteTrip,setDeleteTrip]=useState(null);
  const [deleteText,setDeleteText]=useState('');
  const [extendTrip,setExtendTrip]=useState(null);
  const [extendDate,setExtendDate]=useState('');
  const [podQty,setPodQty]=useState('');
  const [podReason,setPodReason]=useState('');
  const [plantEndOdometer,setPlantEndOdometer]=useState('');
  const [fromDate,setFromDate]=useState(()=>{
   const today=istDateKey(new Date());
   return `${today.slice(0,7)}-01`;
  });
  const [toDate,setToDate]=useState(()=>istDateKey(new Date()));
  const [tripSearch,setTripSearch]=useState('');
  const authorizedTripTabs=isAdmin||!user||user.permissions?.tripBoard?.tabs?.['Trip Board']?.view===true?tripTabs:[];
  const load=async()=>{try{setTrips((await axios.get('/trips')).data)}catch(error){showToast(error.response?.data?.error||'Trips could not be loaded','error')}};
  useEffect(()=>{load()},[]);
  useEffect(()=>{if(!isAdmin&&authorizedTripTabs.length&&!authorizedTripTabs.includes(tab))setTab(authorizedTripTabs[0])},[isAdmin,tab,user]);
  const openEdit=trip=>{setEditTrip(trip);setFormOpen(true)};
  const updateTrip=async(trip,body)=>{
   try{await axios.put(`/trips/${trip._id}`,body);showToast('Trip updated');await load();return true}catch(error){showToast(error.response?.data?.error||'Trip could not be updated','error');return false}
  };
  const openPopup=(kind,trip)=>{setPopup(kind);setPopupTrip(trip);setPodQty(trip.loadQuantity||'');setPodReason('');setPlantEndOdometer('')};
  const confirmPopup=async value=>{
   if(!popupTrip||!popup)return;
   let body={};
   if(popup==='load')body={status:'Load Status',loadCompleteDateTime:value};
   if(popup==='out')body={status:'Transit Status',outDateTime:value};
   if(popup==='customer')body={status:'Delivery Status',customerReportDateTime:value};
   if(popup==='delivered')body={status:'Return Plant',deliveredDateTime:value};
   if(popup==='plant')body={status:'e-POD',plantReportDateTime:value,tripEndOdometer:Number(plantEndOdometer)||undefined};
   if(popup==='pod')body={status:'Closed Trip',deliveredQuantity:Number(podQty)||0,podShortExcess:(Number(podQty)||0)-Number(popupTrip.loadQuantity||0),podReason};
   if(await updateTrip(popupTrip,body)){setPopup(null);setPopupTrip(null)}
  };
  const confirmDelete=async()=>{
   if(deleteText!=='DELETE'||!deleteTrip)return;
   try{await axios.delete(`/trips/${deleteTrip._id}`,{data:{confirmation:'DELETE'}});showToast('Trip deleted');setDeleteTrip(null);setDeleteText('');await load()}catch(error){showToast(error.response?.data?.error||'Trip could not be deleted','error')}
  };
  const confirmExtend=async()=>{
   if(!extendTrip||!extendDate)return;
   const today=new Date();today.setHours(0,0,0,0);
   if(new Date(`${extendDate}T00:00:00`)<=today)return showToast('Select a future date','error');
   if(await updateTrip(extendTrip,{ewaybillExpiry:extendDate}))setExtendTrip(null);
  };
  const statusRows=trips.filter(trip=>trip.status===tab);
  const matchesTripSearch=(trip,search)=>{
   const query=String(search||'').trim().toLowerCase();
   if(!query)return true;
   const values=[
    trip.tripId,trip.tripDateTime,trip.shipToParty,trip.city,
    ...((trip.deliveryOrders||[]).map(order=>[order.number,order.dateTime]).flat()),
    trip.vehicleNumber,trip.driverName,trip.mobile,trip.invoiceNumber,
    trip.invoiceDate,trip.cnNumber,trip.cnDate,trip.ewaybillNumber,
    trip.ewaybillExpiry,trip.loadQuantity,trip.loadWeight,
    trip.assignOdometer,trip.tripEndOdometer,trip.loadCompleteDateTime,
    trip.outDateTime,trip.customerReportDateTime,trip.deliveredDateTime,
    trip.plantReportDateTime,trip.billToParty,
    plantNamesFor(trip.loadPlants,plants),
    trip.deliveredQuantity,trip.returnQuantity,trip.podShortExcess,trip.podReason,
    trip.status
   ];
   return values.some(value=>{
    if(value===null||value===undefined)return false;
    if(typeof value==='string'||typeof value==='number')return String(value).toLowerCase().includes(query);
    return String(new Date(value)).toLowerCase().includes(query);
   });
  };
  const rows=statusRows.filter(trip=>{
   const tripDate=istDateKey(trip.tripDateTime);
   const inRange=(!fromDate||tripDate>=fromDate)&&(!toDate||tripDate<=toDate);
   return inRange&&matchesTripSearch(trip,tripSearch);
  });
  const doText=trip=>trip.deliveryOrders?.map(d=>d.number).filter(Boolean).join(', ')||'-';
  const doDateText=trip=>trip.deliveryOrders?.map(d=>d.dateTime?new Date(d.dateTime).toLocaleString('en-IN'):'-').join(', ')||'-';
  const today=istDateKey(new Date());
  const expired=(trip)=>trip.ewaybillExpiry&&String(trip.ewaybillExpiry).slice(0,10)<=today;
  const actionButtons=(trip,actions)=>{
   return <div className="fleet-row-actions">{actions.map(action=><Button key={action.label} variant={action.variant||'blue'} disabled={action.disabled?action.disabled(trip):false} onClick={()=>action.run(trip)}>{action.label}</Button>)}</div>
  };
  const downloadClosed=()=>{
   const closed=rows.filter(t=>t.status==='Closed Trip');
   if(!closed.length)return showToast('No closed trips to export','error');
   const headers=['Trip ID','Trip Date time','Load Plant','Bill to Party','Ship to Party','City','DO Number','DO Date time','Vehicle Number','Driver Name','Invoice No','CN No','CN Date','E-waybill No','Qty-CV','Weight MT','Assign Odometer KM','Trip end odometer','Distance','Load complete Date time','Out Date time','Customer Report Date time','Delivered Date time','Plant Report Date time','POD Hour','TAT Hour','Trip Hour','Actual Delivered Qty-CV','Return Qty'];
   const rowsClosed=closed.map(t=>{
    const diff=(end,start)=>{if(!end||!start)return '';const mins=Math.max(0,Math.round((new Date(end)-new Date(start))/60000));return `${String(Math.floor(mins/60)).padStart(2,'0')}:${String(mins%60).padStart(2,'0')}`};
    const distance=t.tripEndOdometer&&t.assignOdometer?Number(t.tripEndOdometer)-Number(t.assignOdometer):'';
    const returnQty=distance<0?'':Math.max(0,Number(t.loadQuantity||0)-Number(t.deliveredQuantity||0));
    return [t.tripId,t.tripDateTime,plantNamesFor(t.loadPlants,plants),t.billToParty,t.shipToParty,t.city,doText(t),doDateText(t),t.vehicleNumber,t.driverName,t.invoiceNumber,t.cnNumber,t.cnDate,t.ewaybillNumber,t.loadQuantity,t.loadWeight,t.assignOdometer,t.tripEndOdometer,distance,t.loadCompleteDateTime,t.outDateTime,t.customerReportDateTime,t.deliveredDateTime,t.plantReportDateTime,diff(t.customerReportDateTime,t.deliveryOrders?.[0]?.dateTime),diff(t.deliveredDateTime,t.deliveryOrders?.[0]?.dateTime),diff(t.plantReportDateTime,t.loadCompleteDateTime),t.deliveredQuantity,returnQty];
   });
   const wb=XLSX.utils.book_new();const ws=XLSX.utils.aoa_to_sheet([headers,...rowsClosed]);XLSX.utils.book_append_sheet(wb,ws,'Closed Trips');XLSX.writeFile(wb,`Closed_Trips_${today}.xls`,{bookType:'biff8'});
  };
  const baseHeaders=['Trip ID/Date time','Ship to Party/ City','DO Number','DO Date time','Vehicle Number','Invoice No','CN No/CN Date','Ewaybill No','Ewaybill Expiry Date','Qty-CV','Weight MT','Action'];
  let headers=baseHeaders,tableRows=[];
  if(tab==='Assign Trip'){
   tableRows=[];
  }else if(tab==='Closed Trip'){
   headers=['Trip ID','Trip Date time','Load Plant','Bill to Party','Ship to Party/ City','DO Number','DO Date time','Vehicle Number','Driver Name','Invoice No','CN No/CN Date','E-waybill No','Qty-CV','Weight MT','Assign Odometer KM','Trip end odometer','Distance','Load complete','Out','Customer Report','Delivered','Plant Report','POD Hour','TAT Hour','Trip Hour','Actual Delivered Qty-CV','Return Qty','Action'];
   tableRows=rows.map(t=>{
    const mins=(end,start)=>{if(!end||!start)return '';const m=Math.max(0,Math.round((new Date(end)-new Date(start))/60000));return `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`};
    const distance=t.tripEndOdometer&&t.assignOdometer?Number(t.tripEndOdometer)-Number(t.assignOdometer):'';
    return [t.tripId,t.tripDateTime,plantNamesFor(t.loadPlants,plants),t.billToParty,`${t.shipToParty||'-'} / ${t.city||'-'}`,doText(t),doDateText(t),t.vehicleNumber,t.driverName,t.invoiceNumber,`${t.cnNumber||'-'} / ${t.cnDate?new Date(t.cnDate).toLocaleDateString('en-IN'):'-'}`,t.ewaybillNumber,t.loadQuantity,t.loadWeight,t.assignOdometer,t.tripEndOdometer,distance,t.loadCompleteDateTime?t.loadCompleteDateTime:'-',t.outDateTime?t.outDateTime:'-',t.customerReportDateTime?t.customerReportDateTime:'-',t.deliveredDateTime?t.deliveredDateTime:'-',t.plantReportDateTime?t.plantReportDateTime:'-',mins(t.customerReportDateTime,t.deliveryOrders?.[0]?.dateTime),mins(t.deliveredDateTime,t.deliveryOrders?.[0]?.dateTime),mins(t.plantReportDateTime,t.loadCompleteDateTime),t.deliveredQuantity,Math.max(0,Number(t.loadQuantity||0)-Number(t.deliveredQuantity||0)),isAdmin?actionButtons(t,[{label:'Edit',variant:'blue',run:openEdit},{label:'Delete',variant:'red',run:t=>{setDeleteTrip(t);setDeleteText('')}}]):null];
   });
  }else{
   tableRows=rows.map(t=>{
    const expiry=<span className={expired(t)?'fleet-expired':''}>{t.ewaybillExpiry?new Date(t.ewaybillExpiry).toLocaleDateString('en-IN'):'-'} {expired(t)&&<Button variant="orange" onClick={()=>{setExtendTrip(t);setExtendDate('')}}>Extend</Button>}</span>;
    const base=[`${t.tripId||'-'} / ${t.tripDateTime?new Date(t.tripDateTime).toLocaleString('en-IN'):'-'}`,`${t.shipToParty||'-'} / ${t.city||'-'}`,doText(t),doDateText(t),t.vehicleNumber||'-',t.invoiceNumber||'-',`${t.cnNumber||'-'} / ${t.cnDate?new Date(t.cnDate).toLocaleDateString('en-IN'):'-'}`,t.ewaybillNumber||'-',expiry,t.loadQuantity||'-',t.loadWeight||'-'];
    let actions=[];
    if(tab==='Load Status')actions=[{label:'Load Complete',variant:'green',disabled:t=>Boolean(t.loadCompleteDateTime),run:t=>openPopup('load',t)},{label:'Out',variant:'blue',disabled:t=>!t.loadCompleteDateTime,run:t=>openPopup('out',t)},{label:'Edit',variant:'blue',run:openEdit},...(isAdmin?[{label:'Delete',variant:'red',run:t=>{setDeleteTrip(t);setDeleteText('')}}]:[])];
    if(tab==='Transit Status')actions=[{label:'Out',variant:'green',run:t=>openPopup('out',t)},{label:'Edit',variant:'blue',run:openEdit},...(isAdmin?[{label:'Delete',variant:'red',run:t=>{setDeleteTrip(t);setDeleteText('')}}]:[])];
    if(tab==='Delivery Status')actions=[{label:'Customer Report',variant:'green',disabled:t=>!t.outDateTime,run:t=>openPopup('customer',t)},{label:'Delivered',variant:'orange',disabled:t=>!t.customerReportDateTime,run:t=>openPopup('delivered',t)},...(isAdmin?[{label:'Edit',variant:'blue',run:openEdit},{label:'Delete',variant:'red',run:t=>{setDeleteTrip(t);setDeleteText('')}}]:[])];
    if(tab==='Return Plant')actions=[{label:'Plant Report',variant:'green',disabled:t=>!t.deliveredDateTime,run:t=>openPopup('plant',t)},...(isAdmin?[{label:'Edit',variant:'blue',run:openEdit},{label:'Delete',variant:'red',run:t=>{setDeleteTrip(t);setDeleteText('')}}]:[])];
    if(tab==='e-POD')actions=[{label:'POD Status',variant:'green',disabled:t=>!t.plantReportDateTime,run:t=>openPopup('pod',t)},...(isAdmin?[{label:'Edit',variant:'blue',run:openEdit},{label:'Delete',variant:'red',run:t=>{setDeleteTrip(t);setDeleteText('')}}]:[])];
    base.push(actionButtons(t,actions));return base;
   });
  }
  return <>
   <div className="fleet-page-head"><div><p className="fleet-eyebrow">Operations</p><h1>Trip Board</h1></div>{tab==='Closed Trip'?<Button variant="ghost" onClick={downloadClosed}><Download size={16}/> Download Excel</Button>:tab==='Assign Trip'?<Button variant="green" onClick={()=>{setEditTrip(null);setFormOpen(true)}}><Plus size={16}/> Assign Trip</Button>:null}</div>
   <div className="fleet-tabs fleet-scroll-tabs">{authorizedTripTabs.map(t=><Button key={t} variant={tab===t?'blue':'ghost'} onClick={()=>setTab(t)}>{t}</Button>)}</div>
   <div className="fleet-trip-filters">
    <label>From Date<input type="date" value={fromDate} max={toDate||undefined} onChange={e=>{const value=e.target.value;setFromDate(value);if(toDate&&value&&value>toDate)setToDate(value)}}/></label>
    <label>To Date<input type="date" value={toDate} min={fromDate||undefined} onChange={e=>setToDate(e.target.value)}/></label>
    <label className="fleet-trip-search">Search<input type="search" value={tripSearch} onChange={e=>setTripSearch(e.target.value)} placeholder="Search any text..."/></label>
    <Button variant="ghost" onClick={()=>{const today=istDateKey(new Date());setFromDate(`${today.slice(0,7)}-01`);setToDate(today);setTripSearch('')}}>Reset</Button>
   </div>
   {tab==='Assign Trip'?<div className="fleet-empty-state"><TruckIcon/><h2>Assign a new trip</h2><p>Use the Assign Trip button to create a trip. Saved trips move to Load Status.</p></div>:<div className="fleet-table-wrap"><table><thead><tr>{headers.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{tableRows.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j}>{cell}</td>)}</tr>)}</tbody></table>{!tableRows.length&&<div className="fleet-empty">No trips found</div>}</div>}
   <TripForm open={formOpen} trip={editTrip} plants={plants} customers={customers} vehicles={vehicles} onClose={()=>setFormOpen(false)} onSaved={async()=>{await load();if(!editTrip)setTab('Load Status')}}/>
   <ConfirmPopup open={popup==='load'||popup==='out'||popup==='customer'||popup==='delivered'||popup==='plant'} title={popup==='load'?'Load Complete':popup==='out'?'Out':popup==='customer'?'Customer Report':popup==='delivered'?'Delivered':'Plant Report'} trip={popupTrip} onClose={()=>setPopup(null)} onConfirm={confirmPopup} field label={popup==='load'?'Load Complete Date time':popup==='out'?'Out Date time':popup==='customer'?'Customer Reporting Date time':popup==='delivered'?'Delivered Date time':'Plant Report Date time'} extraFields={popup==='plant'?[{key:'endOdometer',label:'Trip End Odometer',type:'number',value:plantEndOdometer,onChange:setPlantEndOdometer},{key:'distance',label:'Distance KM',value:plantEndOdometer&&popupTrip?.assignOdometer?String(Number(plantEndOdometer)-Number(popupTrip.assignOdometer)):'' ,onChange:()=>{}}]:[]} />
   <Modal open={popup==='pod'} title="POD Status" onClose={()=>setPopup(null)}>
    {popupTrip&&<div className="fleet-popup-summary"><div><small>Ship to Party / City</small><b>{popupTrip.shipToParty} / {popupTrip.city}</b></div><div><small>Vehicle Number</small><b>{popupTrip.vehicleNumber}</b></div><div><small>Invoice Qty CV</small><b>{popupTrip.loadQuantity}</b></div><div><small>Weight MT</small><b>{popupTrip.loadWeight}</b></div></div>}
    <div className="fleet-form-grid"><label>Delivered Qty-CV<input type="number" step="any" value={podQty} onChange={e=>setPodQty(e.target.value)}/></label><label>Short/Excess CV<input value={(Number(podQty)||0)-Number(popupTrip?.loadQuantity||0)} readOnly/></label><label className="fleet-span-2">Reason of Rejection<textarea value={podReason} onChange={e=>setPodReason(e.target.value)}/></label></div>
    <div className="fleet-modal-actions"><Button variant="ghost" onClick={()=>setPopup(null)}>Cancel</Button><Button variant="green" onClick={()=>confirmPopup()}>Confirm</Button></div>
   </Modal>
   <Modal open={Boolean(extendTrip)} title="Extend Ewaybill Date" onClose={()=>setExtendTrip(null)}><label className="fleet-popup-field">Future expiry date<input type="date" min={new Date(Date.now()+86400000).toISOString().slice(0,10)} value={extendDate} onChange={e=>setExtendDate(e.target.value)}/></label><div className="fleet-modal-actions"><Button variant="ghost" onClick={()=>setExtendTrip(null)}>Cancel</Button><Button variant="green" onClick={confirmExtend}>Confirm</Button></div></Modal>
   <Modal open={Boolean(deleteTrip)} title="Confirm Trip Deletion" onClose={()=>setDeleteTrip(null)}><div className="fleet-danger">Warning: this permanently deletes the trip record.</div><p>Type <b>DELETE</b> to confirm.</p><input className="fleet-confirm-input" value={deleteText} onChange={e=>setDeleteText(e.target.value)}/><div className="fleet-modal-actions"><Button variant="red" disabled={deleteText!=='DELETE'} onClick={confirmDelete}>Delete</Button><Button variant="ghost" onClick={()=>setDeleteTrip(null)}>Cancel</Button></div></Modal>
  </>
}

function TruckIcon(){return <div className="fleet-truck-icon">T</div>}
export default function FleetOperationsPage({initialPage='data',isAdmin=false,plants=[],user=null}){
  const [customers,setCustomers]=useState([]);
  const [plantOptions,setPlantOptions]=useState(plants);
  const [vehicles,setVehicles]=useState([]);
  useEffect(()=>{axios.get('/customers').then(r=>setCustomers(r.data)).catch(()=>setCustomers([]))},[]);
  useEffect(()=>{if(!plantOptions.length)axios.get('/plants').then(r=>setPlantOptions(r.data)).catch(()=>setPlantOptions([]))},[]);
  useEffect(()=>{axios.get('/vehicles/suggestions').then(r=>setVehicles(Array.isArray(r.data?.vehicles)?r.data.vehicles.map(vehicleNumber=>({vehicleNumber})) :[])).catch(()=>setVehicles([]))},[]);
  return initialPage==='data'?<DataPage isAdmin={isAdmin} plants={plantOptions}/>:<TripBoard isAdmin={isAdmin} plants={plantOptions} customers={customers} vehicles={vehicles} user={user}/>;
}
