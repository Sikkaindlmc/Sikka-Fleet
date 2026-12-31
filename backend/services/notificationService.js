'use strict';

const axios=require('axios');
const nodemailer=require('nodemailer');

const VEHICLE_FIELDS={
 registration:'Registration',insurance:'Insurance',fitness:'Fitness',
 statePermit:'State Permit',nationalPermit:'National Permit',tax:'Tax',puc:'PUC'
};
const DRIVER_FIELDS={transport:'Transport Licence',nonTransport:'Non-Transport Licence'};

function indiaToday(now=new Date()){
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(now);
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return `${values.year}-${values.month}-${values.day}`;
}

function indiaDateLabel(value){
 if(!value)return '';
 return new Intl.DateTimeFormat('en-GB',{
  timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric'
 }).format(new Date(value)).replace(/ /g,'-');
}

function remainingDays(validTo,now=new Date()){
 if(!validTo)return null;
 const today=indiaToday(now).split('-').map(Number);
 const dateParts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(new Date(validTo));
 const values=Object.fromEntries(dateParts.filter(part=>part.type!=='literal').map(part=>[part.type,Number(part.value)]));
 const todayUtc=Date.UTC(today[0],today[1]-1,today[2]);
 const toUtc=Date.UTC(values.year,values.month-1,values.day);
 return Math.round((toUtc-todayUtc)/86400000);
}

function normalizeMobile(value){
 let mobile=String(value||'').trim().replace(/[^\d+]/g,'');
 if(mobile.startsWith('+'))return mobile;
 const digits=mobile.replace(/\D/g,'');
 if(digits.length===10)return `+91${digits}`;
 if(digits.length===12&&digits.startsWith('91'))return `+${digits}`;
 return mobile;
}

function normalizeRecipientMobile(value){
 let digits=String(value||'').replace(/\D/g,'');
 if(digits.startsWith('91')&&digits.length===12)digits=digits.slice(2);
 else if(digits.startsWith('0')&&digits.length===11)digits=digits.slice(1);
 return /^[6-9]\d{9}$/.test(digits)?`+91${digits}`:null;
}

function normalizeRecipientEmail(value){
 return String(value||'').replace(/\s/g,'').trim().toLowerCase();
}

async function collectDocuments(models,now=new Date()){
 const [vehicles,drivers]=await Promise.all([
  models.VehicleDocument.find({}).lean(),
  models.DriverRegister.find({}).lean()
 ]);
 const documents=[];
 for(const vehicle of vehicles){
  for(const [field,label] of Object.entries(VEHICLE_FIELDS)){
   const validTo=vehicle[field]?.validTo;
   const remaining=remainingDays(validTo,now);
   if(remaining!==null&&remaining>=0&&remaining<=30){
    documents.push({
     documentKey:`vehicle:${vehicle._id}:${field}:${String(validTo)}`,
     targetType:'vehicle',targetName:vehicle.vehicleNumber,
     targetId:String(vehicle._id),certificateType:field,
     documentType:label,validTo,remaining,
     status:remaining<0?'EXPIRED':remaining===0?'TODAY':'EXPIRING'
    });
   }
  }
 }
 for(const driver of drivers){
  for(const [field,label] of Object.entries(DRIVER_FIELDS)){
   const validTo=driver[field]?.validTo;
   const remaining=remainingDays(validTo,now);
   if(remaining!==null&&remaining>=0&&remaining<=30){
    documents.push({
     documentKey:`driver:${driver._id}:${field}:${String(validTo)}`,
     targetType:'driver',targetName:driver.fullName,
     targetId:String(driver._id),certificateType:field,licenceType:label.replace(' Licence',''),
     documentType:label,validTo,remaining,
     status:remaining<0?'EXPIRED':remaining===0?'TODAY':'EXPIRING'
    });
   }
  }
 }
 return documents;
}

function notificationLine(item){
 const date=indiaDateLabel(item.validTo);
 if(item.status==='TODAY'||item.remaining===0)return `${item.targetType==='vehicle'?'Vehicle':'Driver'} ${item.targetName} - ${item.documentType} expires TODAY on ${date}.`;
 return `${item.targetType==='vehicle'?'Vehicle':'Driver'} ${item.targetName} - ${item.documentType} is expiring on ${date}. Remaining: ${item.remaining} days.`;
}

async function collectBellNotifications(models,now=new Date(),seenBy=null){
 const documents=await collectDocuments(models,now);
 const items=documents
  .filter(doc=>doc.remaining<=30)
  .map(doc=>({
   kind:doc.status==='EXPIRED'||doc.status==='TODAY'?'expired':'expiring',
   targetType:doc.targetType,
   targetId:doc.targetId,
   targetName:doc.targetName,
   certificateType:doc.certificateType,
   licenceType:doc.licenceType||'',
   documentType:doc.documentType,
   validTo:doc.validTo,
   documentKey:doc.documentKey,
   message:notificationLine(doc),
   displayMessage:notificationLine(doc),
   remaining:doc.remaining,
   expired:doc.remaining<0,
   expiring:doc.remaining>=0
  }));
 if(seenBy){
  const extended=await models.NotificationEvent.find({kind:'extended',seenBy:{$ne:seenBy}}).sort({createdAt:-1}).lean();
  for(const event of extended)items.push({...event,kind:'extended',remaining:999,displayMessage:event.message});
 }
 items.sort((a,b)=>{
  if(a.kind==='extended'&&b.kind==='extended')return 0;
  if(a.kind==='extended')return 1;
  if(b.kind==='extended')return -1;
  const ar=Number(a.remaining),br=Number(b.remaining);
  if(ar>=1&&ar<=15&&!(br>=1&&br<=15))return -1;
  if(br>=1&&br<=15&&!(ar>=1&&ar<=15))return 1;
  if(ar>=16&&ar<=30&&!(br>=16&&br<=30))return -1;
  if(br>=16&&br<=30&&!(ar>=16&&ar<=30))return 1;
  if(ar<=0&&br>0)return 1;
  if(br<=0&&ar>0)return -1;
  return ar-br;
 });
 return items;
}

function createSmtpTransport(){
 if(!process.env.SMTP_HOST||!process.env.SMTP_USER||!process.env.SMTP_PASS)return null;
 return nodemailer.createTransport({
  host:process.env.SMTP_HOST,
  port:Number(process.env.SMTP_PORT||587),
  secure:Number(process.env.SMTP_PORT||587)===465,
  auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS}
 });
}

async function sendTextBeeSms(recipient,message){
 const apiKey=String(process.env.TEXTBEE_API_KEY||'').trim();
 if(!apiKey)throw new Error('TEXTBEE_API_KEY is missing');
 const baseUrl=String(process.env.TEXTBEE_BASE_URL||'https://api.textbee.dev/api/v1').replace(/\/+$/,'');
 const body={recipients:[normalizeMobile(recipient)],message};
 if(process.env.TEXTBEE_DEVICE_ID)body.deviceId=process.env.TEXTBEE_DEVICE_ID.trim();
 const response=await axios.post(`${baseUrl}/gateway/send-sms`,body,{
  headers:{'x-api-key':apiKey,'Content-Type':'application/json','User-Agent':'Sikka-Fleet-Backend'}
 });
 return response.data?.data?.smsBatchId||response.data?.smsBatchId||'';
}

function smsSummary(documents){
 const start=Number(arguments[1])||1;
 const lines=documents.map((doc,index)=>{
  const text=doc.displayMessage||notificationLine(doc);
  return `${start+index}. ${text}`;
 });
 return `Sikka Fleet Document Alert\n${lines.join('\n')}`;
}

function splitSmsDocuments(documents){
 const chunks=[];let chunk=[];
 let length=0;
 for(let index=0;index<documents.length;index++){
  const doc=documents[index];
  const line=`${index+1}. ${doc.displayMessage||notificationLine(doc)}`;
  const header='Sikka Fleet Document Alert\n';
  const projected=header+(chunk.length?chunk.map((item,itemIndex)=>{
    const globalIndex=documents.indexOf(item)+1;
    return `${globalIndex}. ${item.displayMessage||notificationLine(item)}`;
   }).join('\n')+'\n':'')+line;
  if(chunk.length&&projected.length>160){
   chunks.push(chunk);chunk=[];length=0;
  }
  chunk.push(doc);length+=line.length;
 }
 if(chunk.length)chunks.push(chunk);
 return chunks;
}

function emailRows(documents){
 return documents.map(doc=>`<tr><td colspan="4">${escapeHtml(doc.displayMessage||notificationLine(doc))}</td></tr>`).join('');
}

function escapeHtml(value){
 return String(value||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#039;');
}

async function countMonthlySms(models){
 const now=new Date();
 const start=new Date(now.getFullYear(),now.getMonth(),1);
 const deliveries=await models.NotificationDelivery.find({
  channel:'sms',status:'sent',createdAt:{$gte:start}
 }).select('smsCount').lean();
 return deliveries.reduce((sum,row)=>sum+Math.max(1,Number(row.smsCount)||0),0);
}

async function deliverySentToday(models,channel,recipientValue,deduceKey,dateKey){
 return models.NotificationDelivery.exists({
  channel,recipientValue,dedupeKey:deduceKey,dateKey,status:'sent'
 });
}

async function record(models,row){
 return models.NotificationDelivery.create(row);
}

async function sendSmsForDocuments(){
 return {skipped:true,sent:0,failed:0,smsCount:0,disabled:true};
}

async function sendEmailForDocuments(models,recipient,documents,kind='alert',dedupeSuffix='',createdBy=null,createdByName=''){
 const dateKey=indiaToday();
 if(kind!=='Auto - Renewed'){
  const latest=await collectBellNotifications(models,new Date());
  const latestMatches=latest.filter(item=>item.kind!=='extended'&&item.remaining>=0&&item.remaining<=30);
  documents=documents.filter(doc=>latestMatches.some(item=>item.targetId===doc.targetId&&item.certificateType===doc.certificateType));
  if(!documents.length)return {skipped:true,sent:0,failed:0};
 }
 const notificationType=kind==='Auto - Weekly'?'weekly':kind==='Auto - Same Day'?'same-day':kind==='renewed'?'renewed':'manual';
 const dedupeKey=`${kind}:${dateKey}:${documents.map(doc=>doc.documentKey).sort().join('|')}`;
 if(await deliverySentToday(models,'email',recipient.value,dedupeKey,dateKey))return {skipped:true,sent:0,failed:0};
 const transport=createSmtpTransport();
 if(!transport)return {sent:0,failed:1,error:'SMTP is not configured'};
 const title='Vehicle Document Expiry Alert';
 const subject=`Sikka Fleet - ${title} (${documents.length} document${documents.length===1?'':'s'})`;
 const groups=[
  {label:'Within 15 days',items:documents.filter(doc=>doc.remaining>=1&&doc.remaining<=15)},
  {label:'16 to 30 days',items:documents.filter(doc=>doc.remaining>=16&&doc.remaining<=30)},
  {label:'Expired / Today',items:documents.filter(doc=>doc.remaining<=0)}
 ].filter(group=>group.items.length);
 const html=`<h2>${title}</h2>${groups.map(group=>`<h3>${group.label}</h3><table border="1" cellpadding="8" cellspacing="0"><tbody>${emailRows(group.items)}</tbody></table>`).join('')}`;
 try{
  const result=await transport.sendMail({from:process.env.SMTP_USER,to:recipient.value,subject,html});
  await record(models,{
   channel:'email',recipientId:recipient._id,recipientName:recipient.name,recipientValue:recipient.value,
   kind,dateKey,scheduledDate:dateKey,notificationType,dedupeKey,documentKeys:documents.map(doc=>doc.documentKey),status:'sent',
   message:subject,providerMessageId:String(result.messageId||''),smsCount:0,sentAt:new Date(),createdBy,createdByName
  });
  return {sent:1,failed:0};
 }catch(error){
  await record(models,{
   channel:'email',recipientId:recipient._id,recipientName:recipient.name,recipientValue:recipient.value,
   kind,dateKey,scheduledDate:dateKey,notificationType,dedupeKey,documentKeys:documents.map(doc=>doc.documentKey),status:'failed',
   message:subject,error:String(error.message||error),smsCount:0,createdBy,createdByName
  });
  return {sent:0,failed:1,error:String(error.message||error)};
 }
}

async function getPreviousDailyEmailTime(models,now=new Date()){
 if(models.NotificationSchedulerRun?.findOne){
  const prevRun=await models.NotificationSchedulerRun.findOne({kind:'Auto - Daily',status:'completed'}).sort({completedAt:-1}).lean();
  if(prevRun?.completedAt)return new Date(prevRun.completedAt);
 }
 if(models.NotificationDelivery?.findOne){
  const prevDelivery=await models.NotificationDelivery.findOne({channel:'email',kind:'Auto - Daily',status:'sent'}).sort({sentAt:-1,createdAt:-1}).lean();
  if(prevDelivery?.sentAt||prevDelivery?.createdAt)return new Date(prevDelivery.sentAt||prevDelivery.createdAt);
 }
 return new Date(now.getTime()-24*60*60*1000);
}

async function collectDailyEmailDocuments(models,now=new Date(),since=null){
 const cutoff=since||await getPreviousDailyEmailTime(models,now);
 const [vehicles,drivers,extendedEvents,versions]=await Promise.all([
  models.VehicleDocument.find({}).lean(),
  models.DriverRegister.find({}).lean(),
  models.NotificationEvent?.find?models.NotificationEvent.find({kind:'extended',createdAt:{$gt:cutoff}}).lean():[],
  models.DocumentVersion?.find?models.DocumentVersion.find({createdAt:{$gt:cutoff}}).lean():[]
 ]);
 const updatedKeys=new Set();
 for(const event of extendedEvents||[]){
  if(event?.targetType&&event?.targetId&&event?.certificateType){
   updatedKeys.add(`${event.targetType}:${String(event.targetId)}:${event.certificateType}`);
  }
 }
 for(const version of versions||[]){
  if(version?.ownerType&&version?.ownerId&&version?.certificateType){
   updatedKeys.add(`${version.ownerType}:${String(version.ownerId)}:${version.certificateType}`);
  }
 }
 const documents=[];
 for(const vehicle of vehicles){
  for(const [field,label] of Object.entries(VEHICLE_FIELDS)){
   const validTo=vehicle[field]?.validTo;
   const remaining=remainingDays(validTo,now);
   const isUpdated=updatedKeys.has(`vehicle:${String(vehicle._id)}:${field}`)&&Boolean(validTo);
   let status='';
   if(isUpdated)status='Updated';
   else if(remaining!==null&&remaining<0)status='Expired';
   else if(remaining!==null&&remaining>=0&&remaining<=30)status='Expiring';
   if(!status)continue;
   documents.push({
    documentKey:`vehicle:${vehicle._id}:${field}:${String(validTo)}`,
    targetType:'vehicle',targetName:vehicle.vehicleNumber,
    targetId:String(vehicle._id),certificateType:field,
    documentType:label,validTo,remaining,status
   });
  }
 }
 for(const driver of drivers){
  for(const [field,label] of Object.entries(DRIVER_FIELDS)){
   const validTo=driver[field]?.validTo;
   const remaining=remainingDays(validTo,now);
   const isUpdated=updatedKeys.has(`driver:${String(driver._id)}:${field}`)&&Boolean(validTo);
   let status='';
   if(isUpdated)status='Updated';
   else if(remaining!==null&&remaining<0)status='Expired';
   else if(remaining!==null&&remaining>=0&&remaining<=30)status='Expiring';
   if(!status)continue;
   documents.push({
    documentKey:`driver:${driver._id}:${field}:${String(validTo)}`,
    targetType:'driver',targetName:driver.fullName,
    targetId:String(driver._id),certificateType:field,
    documentType:label,validTo,remaining,status
   });
  }
 }
 const order={Expired:0,Expiring:1,Updated:2};
 documents.sort((a,b)=>(order[a.status]-order[b.status])||(Number(a.remaining||0)-Number(b.remaining||0))||String(a.targetName).localeCompare(String(b.targetName)));
 return documents;
}

function buildDailyEmailHtml(documents){
 const rows=documents.map(doc=>`<tr><td>${escapeHtml(doc.targetName)}</td><td>${escapeHtml(doc.documentType)}</td><td>${escapeHtml(indiaDateLabel(doc.validTo))}</td><td>${escapeHtml(doc.status)}</td></tr>`).join('');
 return `<h2>Sikka Fleet - Daily Document Notification</h2><table border="1" cellpadding="8" cellspacing="0"><thead><tr><th>Vehicle Number</th><th>Document Type</th><th>Expiry Date</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>`;
}

async function runDailyEmail(models,options={}){
 const now=options.now||new Date();
 const documents=await collectDailyEmailDocuments(models,now,options.since||null);
 if(!documents.length){
  return {sentSms:0,failedSms:0,sentEmail:0,failedEmail:0,documents:0,skipped:true};
 }
 const recipients=await models.NotificationRecipient.find({enabled:true,type:'email'}).lean();
 if(!recipients.length){
  return {sentSms:0,failedSms:0,sentEmail:0,failedEmail:0,documents:documents.length};
 }
 const dateKey=indiaToday(now);
 const transport=createSmtpTransport();
 const subject=`Sikka Fleet - Daily Document Notification (${documents.length} document${documents.length===1?'':'s'})`;
 const html=buildDailyEmailHtml(documents);
 const dedupeKey=`Auto - Daily:${dateKey}:${documents.map(doc=>`${doc.documentKey}:${doc.status}`).sort().join('|')}`;
 let sentEmail=0,failedEmail=0;
 for(const recipient of recipients){
  if(await deliverySentToday(models,'email',recipient.value,dedupeKey,dateKey))continue;
  if(!transport){
   failedEmail++;
   await record(models,{
    channel:'email',recipientId:recipient._id,recipientName:recipient.name,recipientValue:recipient.value,
    kind:'Auto - Daily',dateKey,scheduledDate:dateKey,notificationType:'daily',
    dedupeKey,documentKeys:documents.map(doc=>doc.documentKey),status:'failed',
    message:subject,error:'SMTP is not configured',smsCount:0
   });
   continue;
  }
  try{
   const result=await transport.sendMail({from:process.env.SMTP_USER,to:recipient.value,subject,html});
   await record(models,{
    channel:'email',recipientId:recipient._id,recipientName:recipient.name,recipientValue:recipient.value,
    kind:'Auto - Daily',dateKey,scheduledDate:dateKey,notificationType:'daily',
    dedupeKey,documentKeys:documents.map(doc=>doc.documentKey),status:'sent',
    message:subject,providerMessageId:String(result.messageId||''),smsCount:0,sentAt:now
   });
   sentEmail++;
  }catch(error){
   await record(models,{
    channel:'email',recipientId:recipient._id,recipientName:recipient.name,recipientValue:recipient.value,
    kind:'Auto - Daily',dateKey,scheduledDate:dateKey,notificationType:'daily',
    dedupeKey,documentKeys:documents.map(doc=>doc.documentKey),status:'failed',
    message:subject,error:String(error.message||error),smsCount:0
   });
   failedEmail++;
  }
 }
 return {sentSms:0,failedSms:0,sentEmail,failedEmail,documents:documents.length};
}

async function runDaily(models,options={}){
 return runDailyEmail(models,options);
}

async function runSameDay(models,now=new Date(),options={}){
 const bellItems=await collectBellNotifications(models,now);
 const documents=bellItems.filter(item=>item.kind!=='extended'&&item.remaining===0).map(item=>({
  documentKey:item.documentKey,
  targetId:item.targetId,
  targetType:item.targetType,
  targetName:item.targetName,
  certificateType:item.certificateType,
  licenceType:item.licenceType,
  documentType:item.documentType,
  validTo:item.validTo,
  remaining:item.remaining,
  status:item.expired?'EXPIRED':item.remaining===0?'TODAY':'EXPIRING',
  displayMessage:item.displayMessage
 }));
 if(!documents.length)return {sentSms:0,failedSms:0,sentEmail:0,failedEmail:0,documents:0};
 const recipients=await models.NotificationRecipient.find({enabled:true,type:'email'}).lean();
 let sentEmail=0,failedEmail=0;
 for(const recipient of recipients){
  const result=await sendEmailForDocuments(models,recipient,documents,'Auto - Same Day',options.dedupeSuffix||'same-day');
  sentEmail+=result.sent||0;failedEmail+=result.failed||0;
 }
 return {sentSms:0,failedSms:0,sentEmail,failedEmail,documents:documents.length};
}

async function runWeekly(models,now=new Date(),options={}){
 const monday=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kolkata',weekday:'long'}).format(now)==='Monday';
 if(!monday)return {sentSms:0,failedSms:0,sentEmail:0,failedEmail:0,documents:0,notMonday:true};
 const bellItems=await collectBellNotifications(models,now);
 const documents=bellItems.filter(item=>item.kind!=='extended'&&item.remaining!==0&&item.remaining<=30).map(item=>({
  documentKey:item.documentKey,targetId:item.targetId,targetType:item.targetType,
  targetName:item.targetName,certificateType:item.certificateType,licenceType:item.licenceType,
  documentType:item.documentType,validTo:item.validTo,remaining:item.remaining,
  status:item.expired?'EXPIRED':'EXPIRING',displayMessage:item.displayMessage
 }));
 if(!documents.length)return {sentSms:0,failedSms:0,sentEmail:0,failedEmail:0,documents:0};
 const recipients=await models.NotificationRecipient.find({enabled:true,type:'email'}).lean();
 let sentEmail=0,failedEmail=0;
 for(const recipient of recipients){
  const result=await sendEmailForDocuments(models,recipient,documents,'Auto - Weekly',options.dedupeSuffix||'weekly');
  sentEmail+=result.sent||0;failedEmail+=result.failed||0;
 }
 return {sentSms:0,failedSms:0,sentEmail,failedEmail,documents:documents.length};
}

 async function runSchedulerEvent(models,eventKey,kind,scheduledDate,runner){
  if(!models.NotificationSchedulerRun)return runner();
  const existing=await models.NotificationSchedulerRun.findOne({eventKey}).lean();
  if(existing?.status==='completed')return {skipped:true,reason:'already completed'};
  if(existing?.status==='running')return {skipped:true,reason:'already running'};
  const locked=await models.NotificationSchedulerRun.findOneAndUpdate(
   {eventKey},
   {$setOnInsert:{eventKey,kind,scheduledDate,status:'running'},$set:{status:'running',error:'',completedAt:null}},
   {upsert:true,new:true}
  );
  if(!locked)throw new Error('Could not acquire notification scheduler lock');
  try{
   const result=await runner();
   await models.NotificationSchedulerRun.updateOne({_id:locked._id},{$set:{status:'completed',result,error:'',completedAt:new Date()}});
   return result;
  }catch(error){
   await models.NotificationSchedulerRun.updateOne({_id:locked._id},{$set:{status:'failed',error:String(error.message||error),completedAt:new Date()}});
   throw error;
  }
 }

 function buildRenewalPreview(rows){
  const validRows=(Array.isArray(rows)?rows:[rows]).filter(row=>row&&row.targetName&&row.documentType&&row.validTo);
  if(!validRows.length)return {error:'Missing vehicle number, document name or new expiry date',subject:'',html:''};
  const vehicleNumbers=[...new Set(validRows.map(row=>row.targetName).filter(Boolean))];
  const documentNames=[...new Set(validRows.map(row=>row.documentType).filter(Boolean))];
  const subject=vehicleNumbers.length===1
   ?`Sikka Fleet - Document Renewed - ${vehicleNumbers[0]} - ${documentNames.length===1?documentNames[0]:documentNames.join(', ')}`
   :'Sikka Fleet - Document Renewed - Multiple Vehicles';
  const bodyRows=validRows.map(row=>`
   <tr><td>${escapeHtml(row.targetName)}</td><td>${escapeHtml(row.documentType)}</td><td>${indiaDateLabel(row.validTo)}</td><td>${row.oldValidTo?indiaDateLabel(row.oldValidTo):'-'}</td><td>${escapeHtml(row.updatedByName||'')}</td></tr>`).join('');
  const html=`<h2>Document Renewed</h2><table border="1" cellpadding="8" cellspacing="0"><thead><tr><th>Vehicle Number</th><th>Document Name</th><th>New Expiry Date</th><th>Old Expiry Date</th><th>Updated By</th></tr></thead><tbody>${bodyRows}</tbody></table>`;
  return {subject,html,error:''};
 }

 async function sendRenewed(models,document,kind='renewed',createdBy=null){
 const rows=Array.isArray(document)?document:[document];
 const validRows=rows.filter(row=>row&&row.targetName&&row.documentType&&row.validTo);
 if(validRows.length!==rows.length||!validRows.length){
  if(models.NotificationDelivery)await models.NotificationDelivery.create({
   channel:'email',recipientName:'',recipientValue:'',kind:'Auto - Renewed',
   dateKey:indiaToday(),scheduledDate:indiaToday(),notificationType:'renewed',
   dedupeKey:`renewed:missing-details:${Date.now()}`,documentKeys:[],
   status:'failed',message:'Document Renewed',error:'Missing vehicle number, document name or new expiry date',createdBy
  });
  return {sentSms:0,failedSms:0,sentEmail:0,failedEmail:rows.length?1:0};
 }
 const recipients=await models.NotificationRecipient.find({enabled:true,type:'email'}).lean();
 let sentEmail=0,failedEmail=0;
 const dateKey=indiaToday();
 const transport=createSmtpTransport();
 if(!transport){
  for(const recipient of recipients)await record(models,{
   channel:'email',recipientId:recipient._id,recipientName:recipient.name,recipientValue:recipient.value,
   kind:'Auto - Renewed',dateKey,scheduledDate:dateKey,notificationType:'renewed',
   dedupeKey:`renewed:${dateKey}:${validRows.map(row=>row.documentKey).sort().join('|')}`,
   documentKeys:validRows.map(row=>row.documentKey),status:'failed',message:'Document Renewed',
   error:'SMTP is not configured',createdBy,createdByName:typeof createdBy==='object'?createdBy.name:''
  });
  return {sentSms:0,failedSms:0,sentEmail:0,failedEmail:recipients.length};
 }
 for(const recipient of recipients){
  const dedupeKey=`renewed:${dateKey}:${validRows.map(row=>row.documentKey).sort().join('|')}`;
  if(await deliverySentToday(models,'email',recipient.value,dedupeKey,dateKey))continue;
   const preview=buildRenewalPreview(validRows);
   const {subject,html}=preview;
  try{
   const result=await transport.sendMail({from:process.env.SMTP_USER,to:recipient.value,subject,html});
   await record(models,{
    channel:'email',recipientId:recipient._id,recipientName:recipient.name,recipientValue:recipient.value,
    kind:'Auto - Renewed',dateKey,scheduledDate:dateKey,notificationType:'renewed',
    dedupeKey,documentKeys:validRows.map(row=>row.documentKey),status:'sent',
    message:subject,providerMessageId:String(result.messageId||''),smsCount:0,sentAt:new Date(),
    createdBy,createdByName:typeof createdBy==='object'?createdBy.name:''
   });
   sentEmail++;
  }catch(error){
   await record(models,{
    channel:'email',recipientId:recipient._id,recipientName:recipient.name,recipientValue:recipient.value,
    kind:'Auto - Renewed',dateKey,scheduledDate:dateKey,notificationType:'renewed',
    dedupeKey,documentKeys:validRows.map(row=>row.documentKey),status:'failed',
    message:subject,error:String(error.message||error),smsCount:0,createdBy,
    createdByName:typeof createdBy==='object'?createdBy.name:''
   });
   failedEmail++;
  }
 }
 return {sentSms:0,failedSms:0,sentEmail,failedEmail};
}

module.exports={
 collectDocuments,collectDailyEmailDocuments,buildDailyEmailHtml,indiaToday,remainingDays,normalizeMobile,normalizeRecipientMobile,normalizeRecipientEmail,
 runDaily,runDailyEmail,runSameDay,runWeekly,runSchedulerEvent,sendRenewed,sendSmsForDocuments,sendEmailForDocuments,
 collectBellNotifications,splitSmsDocuments,
 smsSummary,emailRows,buildRenewalPreview,sendTextBeeSms,createSmtpTransport
};
