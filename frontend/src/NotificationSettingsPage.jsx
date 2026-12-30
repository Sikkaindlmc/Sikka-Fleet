import React,{useEffect,useRef,useState} from 'react';
import axios from 'axios';
import {Edit3,Plus,Trash2} from 'lucide-react';
import './notificationSettings.css';

function showToast(text,type='success'){
 window.dispatchEvent(new CustomEvent('toast',{detail:{text,type}}));
}

export default function NotificationSettingsPage({Modal,AnimatedButton,Table}){
 const [recipients,setRecipients]=useState([]);
 const [history,setHistory]=useState([]);
 const [historyPage,setHistoryPage]=useState(1);
 const [historyPages,setHistoryPages]=useState(1);
 const [historyTotal,setHistoryTotal]=useState(0);
 const [historyFrom,setHistoryFrom]=useState(0);
 const [historyTo,setHistoryTo]=useState(0);
 const [historySearch,setHistorySearch]=useState('');
 const [historySearchInput,setHistorySearchInput]=useState('');
 const [historyJump,setHistoryJump]=useState('1');
 const [historyLoading,setHistoryLoading]=useState(false);
 const historyLoadRef=useRef(null);
 const [modal,setModal]=useState(false);
 const [editing,setEditing]=useState(null);
 const [form,setForm]=useState({name:'',type:'sms',value:'',enabled:true});
 const [saving,setSaving]=useState(false);
 const [deleteTarget,setDeleteTarget]=useState(null);
 const [deleting,setDeleting]=useState(false);
 const [sendingAll,setSendingAll]=useState(false);
 const [previewOpen,setPreviewOpen]=useState(false);
 const [preview,setPreview]=useState(null);
 const [previewLoading,setPreviewLoading]=useState(false);
 const [duplicates,setDuplicates]=useState([]);
 const [duplicateModal,setDuplicateModal]=useState(false);
 const [manualRecipients,setManualRecipients]=useState([]);
 const [manualChannels,setManualChannels]=useState(['sms','email']);
 const [manualRecipientScope,setManualRecipientScope]=useState('all');
 const [manualNotificationScope,setManualNotificationScope]=useState('all');
 const [manualNotificationKeys,setManualNotificationKeys]=useState([]);
 const [manualPreview,setManualPreview]=useState(null);
 const [manualPreviewOpen,setManualPreviewOpen]=useState(false);
 const [eligibleNotificationCount,setEligibleNotificationCount]=useState(0);

 const load=async()=>{
  try{
   const recipientResponse=await axios.get('/notification-settings/recipients');
   setRecipients(Array.isArray(recipientResponse.data?.items)?recipientResponse.data.items:[]);
   try{
    const previewResponse=await axios.get('/notification-settings/preview');
    setPreview(previewResponse.data||{groups:[],sms:[],bellLines:[]});
    setEligibleNotificationCount(Number(previewResponse.data?.bellLines?.length)||0);
   }catch{setEligibleNotificationCount(0)}
   try{
    const duplicateResponse=await axios.get('/notification-settings/duplicates');
    setDuplicates(Array.isArray(duplicateResponse.data?.items)?duplicateResponse.data.items:[]);
   }catch{setDuplicates([])}
  }catch(error){
   showToast(error.response?.data?.error||'Notification settings could not be loaded','error');
  }
 };
 useEffect(()=>{load()},[]);

 const loadHistory=async(page=historyPage,search=historySearch)=>{
  if(historyLoadRef.current)historyLoadRef.current.abort();
  const controller=new AbortController();
  historyLoadRef.current=controller;
  setHistoryLoading(true);
  try{
   const response=await axios.get('/notification-settings/history',{
    params:{page,search},
    signal:controller.signal
   });
   const data=response.data||{};
   setHistory(Array.isArray(data.items)?data.items:[]);
   setHistoryPage(Number(data.page)||1);
   setHistoryPages(Number(data.pages)||1);
   setHistoryTotal(Number(data.total)||0);
   setHistoryFrom(Number(data.from)||0);
   setHistoryTo(Number(data.to)||0);
   setHistoryJump(String(Number(data.page)||1));
  }catch(error){
   if(error.code!=='ERR_CANCELED')showToast(error.response?.data?.error||'Send history could not be loaded','error');
  }finally{
   if(historyLoadRef.current===controller)historyLoadRef.current=null;
   setHistoryLoading(false);
  }
 };
 useEffect(()=>{loadHistory(1,historySearch)},[historySearch]);
 useEffect(()=>{
  const timer=setTimeout(()=>setHistorySearch(historySearchInput.trim()),350);
  return()=>clearTimeout(timer);
 },[historySearchInput]);

  const mobileDigits=value=>{
   let digits=String(value||'').replace(/\D/g,'');
   if(digits.startsWith('91')&&digits.length===12)digits=digits.slice(2);
   else if(digits.startsWith('0')&&digits.length===11)digits=digits.slice(1);
   return digits.slice(0,10);
  };
  const mobileValid=value=>/^[6-9]\d{9}$/.test(mobileDigits(value));

 const openAdd=type=>{
  setEditing(null);setForm({name:'',type,value:'',enabled:true});setModal(true);
 };
 const openEdit=item=>{
   setEditing(item);setForm({name:item.name,type:item.type,value:item.type==='sms'?mobileDigits(item.value):item.value,enabled:item.enabled!==false});setModal(true);
 };
 const save=async()=>{
  if(!form.name.trim()||!form.value.trim()){
   showToast('Name and number/email are required','error');return;
  }
   if(form.type==='sms'&&!mobileValid(form.value)){
    showToast('Mobile number must be exactly 10 digits and start with 6, 7, 8 or 9','error');return;
   }
   if(form.type==='email'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.value.trim().replace(/\s/g,''))){
    showToast('Enter a valid email address','error');return;
   }
  setSaving(true);
  try{
    const payload={...form,value:form.type==='sms'?`+91${mobileDigits(form.value)}`:form.value.trim().replace(/\s/g,'').toLowerCase()};
    if(editing)await axios.put(`/notification-settings/recipients/${editing._id}`,payload);
    else await axios.post('/notification-settings/recipients',payload);
   showToast(editing?'Recipient updated':'Recipient added');
   setModal(false);await load();
  }catch(error){
    showToast(error.response?.data?.error||error.message||'Could not save recipient','error');
  }finally{setSaving(false)}
 };
 const toggle=async item=>{
  try{
   await axios.put(`/notification-settings/recipients/${item._id}`,{enabled:item.enabled!==true});
   await load();
  }catch(error){showToast(error.response?.data?.error||'Could not update recipient','error')}
 };
 const confirmDelete=async()=>{
  if(!deleteTarget||deleting)return;
  setDeleting(true);
  try{
   await axios.delete(`/notification-settings/recipients/${deleteTarget._id}`);
   showToast('Recipient deleted');setDeleteTarget(null);await load();
  }catch(error){showToast(error.response?.data?.error||'Could not delete recipient','error')}
  finally{setDeleting(false)}
 };
 const openPreview=async()=>{
  setPreviewLoading(true);
  try{
   const response=await axios.get('/notification-settings/preview');
   setPreview(response.data||{groups:[],bellLines:[],sms:[]});
   setPreviewOpen(true);
  }catch(error){
   showToast(error.response?.data?.error||'Preview could not be loaded','error');
  }finally{setPreviewLoading(false)}
 };
 const removeDuplicates=async()=>{
  if(!window.confirm('Remove duplicate recipient records and keep one entry for each number/email?'))return;
  try{
   const keepIds=duplicates.map(group=>group.ids[0]);
   const response=await axios.post('/notification-settings/duplicates/remove',{confirm:true,keepIds});
   showToast(`${response.data?.removed||0} duplicate entries removed`);
   setDuplicateModal(false);await load();
  }catch(error){
   showToast(error.response?.data?.error||error.message||'Could not remove duplicate entries','error');
  }
 };
 const sendAll=async()=>{
  try{
   const recipientIds=manualRecipientScope==='all'?[]:manualRecipients;
   const notificationKeys=manualNotificationScope==='all'?[]:manualNotificationKeys;
   const response=await axios.post('/notification-settings/send/preview',{
    recipientIds,channels:manualChannels,notificationKeys
   });
   setManualPreview(response.data||null);
   setManualPreviewOpen(true);
  }catch(error){
   showToast(error.response?.data?.error||error.message||'Could not preview manual send','error');
  }
 };
 const confirmManualSend=async()=>{
  if(!manualPreview)return;
  if(!window.confirm('Send this vehicle document expiry notification now?'))return;
  setSendingAll(true);
  try{
   const recipientIds=manualRecipientScope==='all'?[]:manualRecipients;
   const notificationKeys=manualNotificationScope==='all'?[]:manualNotificationKeys;
   const response=await axios.post('/notification-settings/send',{
    confirm:true,recipientIds,channels:manualChannels,notificationKeys
   });
   showToast(`Sent: SMS ${response.data?.sentSms||0}, Email ${response.data?.sentEmail||0}. Failed: SMS ${response.data?.failedSms||0}, Email ${response.data?.failedEmail||0}`);
   setManualPreviewOpen(false);await load();
  }catch(error){
   showToast(error.response?.data?.error||error.message||'Manual send failed','error');
  }finally{setSendingAll(false)}
 };

 const sms=recipients.filter(item=>item.type==='sms');
 const email=recipients.filter(item=>item.type==='email');
 return <div className="notification-settings-page">
  <div className="notification-settings-head">
   <div><h1>Notification Settings</h1><p>SMS numbers and email recipients</p></div>
   <div className="notification-settings-head-actions"><AnimatedButton variant="ghost" loading={previewLoading} onClick={openPreview}>Preview Bell / SMS</AnimatedButton><AnimatedButton variant="blue" loading={sendingAll} disabled={eligibleNotificationCount===0} onClick={sendAll}>{eligibleNotificationCount===0?'No expiry notifications':'Preview & Send'}</AnimatedButton></div>
  </div>
   {duplicates.length>0&&<div className="duplicate-warning"><span>{duplicates.length} duplicate recipient group(s) found. No record was removed.</span><AnimatedButton variant="orange" onClick={()=>setDuplicateModal(true)}>View duplicates</AnimatedButton></div>}
  <div className="notification-settings-actions">
   <AnimatedButton variant="green" onClick={()=>openAdd('sms')}><Plus size={16}/> Add SMS Number</AnimatedButton>
   <AnimatedButton variant="green" onClick={()=>openAdd('email')}><Plus size={16}/> Add Email ID</AnimatedButton>
  </div>
  <section className="notification-manual-controls">
   <h2>Manual Send</h2>
   <div className="notification-manual-grid">
    <fieldset><legend>Recipients</legend>
     <label><input type="checkbox" checked={manualRecipientScope==='all'} onChange={e=>setManualRecipientScope(e.target.checked?'all':'selected')}/> All added and ON recipients</label>
     {manualRecipientScope==='selected'&&[...sms,...email].map(recipient=><label key={recipient._id}><input type="checkbox" checked={manualRecipients.includes(recipient._id)} onChange={e=>setManualRecipients(current=>e.target.checked?[...current,recipient._id]:current.filter(id=>id!==recipient._id))}/> {recipient.name} — {recipient.type==='sms'?mobileDigits(recipient.value):recipient.value}</label>)}
    </fieldset>
    <fieldset><legend>Channel</legend>
     {['sms','email'].map(channel=><label key={channel}><input type="checkbox" checked={manualChannels.includes(channel)} onChange={e=>setManualChannels(current=>e.target.checked?[...current,channel]:current.filter(value=>value!==channel))}/> {channel==='sms'?'SMS':'Email'}</label>)}
    </fieldset>
    <fieldset><legend>Notifications</legend>
     <label><input type="radio" name="manual-notification-scope" checked={manualNotificationScope==='all'} onChange={()=>setManualNotificationScope('all')}/> All eligible notifications</label>
     <label><input type="radio" name="manual-notification-scope" checked={manualNotificationScope==='selected'} onChange={()=>setManualNotificationScope('selected')}/> One or selected notifications</label>
     {manualNotificationScope==='selected'&&preview?.groups?.flatMap(group=>group.items||[]).map(item=><label key={item.documentKey}><input type="checkbox" checked={manualNotificationKeys.includes(item.documentKey)} onChange={e=>setManualNotificationKeys(current=>e.target.checked?[...current,item.documentKey]:current.filter(key=>key!==item.documentKey))}/> {item.displayMessage}</label>)}
    </fieldset>
   </div>
  </section>
  <section className="notification-settings-section">
   <h2>SMS Numbers</h2>
   {sms.length?<Table headers={['Name','Mobile','Status','Actions']} rows={sms.map(item=>[
    item.name,mobileDigits(item.value),<button type="button" className={`recipient-toggle ${item.enabled?'on':''}`} onClick={()=>toggle(item)}>{item.enabled?'ON':'OFF'}</button>,
    <div className="row-actions" key={item._id}><AnimatedButton variant="blue" onClick={()=>openEdit(item)}><Edit3 size={15}/></AnimatedButton><AnimatedButton variant="red" onClick={()=>setDeleteTarget(item)}><Trash2 size={15}/></AnimatedButton></div>
   ])}/>:<p className="notification-empty">No SMS numbers saved.</p>}
  </section>
  <section className="notification-settings-section">
   <h2>Email IDs</h2>
   {email.length?<Table headers={['Name','Email','Status','Actions']} rows={email.map(item=>[
    item.name,item.value,<button type="button" className={`recipient-toggle ${item.enabled?'on':''}`} onClick={()=>toggle(item)}>{item.enabled?'ON':'OFF'}</button>,
    <div className="row-actions" key={item._id}><AnimatedButton variant="blue" onClick={()=>openEdit(item)}><Edit3 size={15}/></AnimatedButton><AnimatedButton variant="red" onClick={()=>setDeleteTarget(item)}><Trash2 size={15}/></AnimatedButton></div>
   ])}/>:<p className="notification-empty">No email IDs saved.</p>}
  </section>
  <section className="notification-settings-section">
   <h2>Send History</h2>
   <div className="history-search-row">
    <input
     type="search"
     value={historySearchInput}
     onChange={event=>setHistorySearchInput(event.target.value)}
     placeholder="Search time, name, number, email, kind, status or result"
     aria-label="Search send history"
    />
    {historySearchInput&&<button type="button" className="history-search-clear" aria-label="Clear search" onClick={()=>setHistorySearchInput('')}>×</button>}
   </div>
   {historyLoading?<p className="notification-empty">Loading history...</p>:history.length?<Table headers={['Time','Channel','Recipient','Kind','Status','Result']} rows={history.map(item=>[
    item.createdAt?new Date(item.createdAt).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}):'-',
    item.channel?.toUpperCase(),`${item.recipientName||''} ${item.recipientValue||''}`.trim(),
    item.kind==='manual'||item.kind==='alert'?'Manual':item.kind==='weekly'||item.kind==='Auto - Weekly'?'Auto - Weekly':item.kind==='same-day'||item.kind==='Auto - Same Day'?'Auto - Same Day':item.kind||'-',
    item.status==='failed'?'Failed':'Sent',item.status==='failed'?item.error||'Failed':item.createdByName?`Sent — ${item.createdByName}`:'Sent'
   ])}/>:<p className="notification-empty">{historySearch?'No records found':'No send history yet.'}</p>}
   {historyTotal>0&&<>
    <div className="history-pagination-summary">Showing {historyFrom}-{historyTo} of {historyTotal} entries | Page {historyPage} of {historyPages}</div>
    <div className="history-pagination">
     <AnimatedButton variant="ghost" disabled={historyPage<=1||historyLoading} onClick={()=>loadHistory(1,historySearch)}>First</AnimatedButton>
     <AnimatedButton variant="ghost" disabled={historyPage<=1||historyLoading} onClick={()=>loadHistory(historyPage-1,historySearch)}>Previous</AnimatedButton>
     {Array.from({length:historyPages},(_,index)=>index+1).filter(page=>page===1||page===historyPages||Math.abs(page-historyPage)<=2).map(page=><AnimatedButton key={page} variant={page===historyPage?'blue':'ghost'} disabled={historyLoading} onClick={()=>loadHistory(page,historySearch)}>{page}</AnimatedButton>)}
     <AnimatedButton variant="ghost" disabled={historyPage>=historyPages||historyLoading} onClick={()=>loadHistory(historyPage+1,historySearch)}>Next</AnimatedButton>
     <AnimatedButton variant="ghost" disabled={historyPage>=historyPages||historyLoading} onClick={()=>loadHistory(historyPages,historySearch)}>Last</AnimatedButton>
     <form className="history-page-jump" onSubmit={event=>{
      event.preventDefault();
      const requested=Number.parseInt(historyJump,10);
      if(!Number.isFinite(requested)||requested<1||requested>historyPages){setHistoryJump(String(historyPage));showToast(`Enter a page number from 1 to ${historyPages}`,'error');return;}
      loadHistory(requested,historySearch);
     }}>
      <input inputMode="numeric" value={historyJump} onChange={event=>setHistoryJump(event.target.value.replace(/\D/g,''))} aria-label="Page number"/>
      <button type="submit" disabled={historyLoading}>Go</button>
     </form>
    </div>
   </>}
  </section>

  <Modal open={modal} onClose={()=>setModal(false)} title={editing?'Edit recipient':'Add recipient'} disableClose={saving}>
   <div className="form-grid">
    <label>Type<select disabled={Boolean(editing)} value={form.type} onChange={e=>setForm({...form,type:e.target.value})}><option value="sms">SMS Number</option><option value="email">Email ID</option></select></label>
    <label>Name<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
     {form.type==='sms'
      ?<label>Mobile Number<div className="mobile-prefix-input"><span>+91</span><input inputMode="numeric" maxLength={10} value={form.value} onChange={e=>setForm({...form,value:mobileDigits(e.target.value)})}/></div></label>
      :<label>Email<input value={form.value} onChange={e=>setForm({...form,value:e.target.value})}/></label>}
    <label>Status<select value={form.enabled?'true':'false'} onChange={e=>setForm({...form,enabled:e.target.value==='true'})}><option value="true">ON</option><option value="false">OFF</option></select></label>
   </div>
   <div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setModal(false)} disabled={saving}>Cancel</AnimatedButton><AnimatedButton variant="green" loading={saving} onClick={save}>Save</AnimatedButton></div>
  </Modal>
  <Modal open={manualPreviewOpen} onClose={()=>setManualPreviewOpen(false)} title="Manual Send Preview" size="lg" disableClose={sendingAll}>
   {manualPreview&&<div className="notification-preview-grid">
    <section><h3>Recipients</h3><p>{manualPreview.smsRecipients?.length||0} SMS, {manualPreview.emailRecipients?.length||0} Email</p></section>
    <section><h3>Vehicle document notifications</h3>{manualPreview.records?.map((record,index)=><p key={index}>{record.displayMessage}</p>)}</section>
   </div>}
   <div className="modal-actions"><AnimatedButton variant="ghost" onClick={()=>setManualPreviewOpen(false)} disabled={sendingAll}>Cancel</AnimatedButton><AnimatedButton variant="blue" loading={sendingAll} onClick={confirmManualSend}>Confirm Send</AnimatedButton></div>
  </Modal>
   <Modal open={previewOpen} onClose={()=>setPreviewOpen(false)} title="Bell and Message Preview" size="lg">
    <div className="notification-preview-grid">
     <section><h3>Bell popup records</h3>{preview?.groups?.length?preview.groups.map(group=><div key={group.label}><h4>{group.label}</h4>{group.items.map((item,index)=><p key={index}>{item.displayMessage}</p>)}</div>):<p>No records.</p>}</section>
     <section><h3>SMS preview</h3>{preview?.sms?.length?preview.sms.map((message,index)=><pre key={index}>{message}</pre>):<p>No SMS records.</p>}</section>
    </div>
    <div className="modal-actions"><AnimatedButton variant="ghost" onClick={()=>setPreviewOpen(false)}>Close</AnimatedButton></div>
   </Modal>
  <Modal open={duplicateModal} onClose={()=>setDuplicateModal(false)} title="Duplicate recipients" size="lg">
    <div className="duplicate-list">{duplicates.map((group,index)=><div className="duplicate-group" key={`${group.type}-${group.value}-${index}`}><strong>{group.type==='sms'?'Mobile':'Email'}:</strong> {group.value}<br/><span>{group.names.join(', ')}</span></div>)}</div>
    <p>Removal will keep the first record and remove the others in each duplicate group.</p>
    <div className="modal-actions"><AnimatedButton variant="ghost" onClick={()=>setDuplicateModal(false)}>Cancel</AnimatedButton><AnimatedButton variant="red" onClick={removeDuplicates}>Remove duplicates</AnimatedButton></div>
  </Modal>
  <Modal open={Boolean(deleteTarget)} onClose={()=>setDeleteTarget(null)} title="Delete recipient" disableClose={deleting}>
   <p>Delete <b>{deleteTarget?.name}</b> ({deleteTarget?.value})?</p>
   <div className="modal-actions"><AnimatedButton variant="red" onClick={()=>setDeleteTarget(null)} disabled={deleting}>Cancel</AnimatedButton><AnimatedButton variant="red" loading={deleting} onClick={confirmDelete}>Delete</AnimatedButton></div>
  </Modal>
 </div>;
}
