'use strict';

const express=require('express');
const {
 collectDocuments,collectDailyEmailDocuments,collectBellNotifications,indiaToday,remainingDays,
 normalizeRecipientEmail,runDailyEmail,runSchedulerEvent,buildRenewalPreview,sendEmailForDocuments,createSmtpTransport,
 buildDailyEmailHtml
}=require('../services/notificationService');

function validEmail(value){
 return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value||'').trim());
}

function createNotificationRouter({models,auth,requireNotificationSettings,audit}){
 const router=express.Router();

 router.use(auth,requireNotificationSettings);

 router.get('/recipients',async(_req,res)=>{
  const items=await models.NotificationRecipient.find({}).sort({type:1,name:1}).lean();
  res.json({items});
 });

 router.get('/duplicates',async(_req,res)=>{
  const items=await models.NotificationRecipient.find({}).sort({type:1,value:1,createdAt:1}).lean();
  const groups={email:new Map()};
  for(const item of items){
   if(item.type!=='email')continue;
   const value=normalizeRecipientEmail(item.value);
   if(!value)continue;
   if(!groups.email.has(value))groups.email.set(value,[]);
   groups.email.get(value).push(item);
  }
  const duplicates=[
   ...[...groups.email.entries()].filter(([,rows])=>rows.length>1).map(([value,rows])=>({type:'email',value,ids:rows.map(row=>row._id),names:rows.map(row=>row.name)}))
  ];
  res.json({items:duplicates});
 });

 router.post('/duplicates/remove',async(req,res)=>{
  if(req.body.confirm!==true)return res.status(400).json({error:'Confirmation required'});
  if(!Array.isArray(req.body.keepIds))return res.status(400).json({error:'keepIds is required'});
  const keepIds=new Set(req.body.keepIds.map(String));
  const duplicates=await models.NotificationRecipient.find({}).lean();
  const groups=new Map();
  for(const item of duplicates){
    if(item.type!=='email')continue;
    const value=normalizeRecipientEmail(item.value);
   if(!value)continue;
   const key=`${item.type}:${value}`;
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push(item);
  }
  let removed=0;
  for(const rows of groups.values()){
   if(rows.length<2)continue;
   const keep=rows.find(row=>keepIds.has(String(row._id)))||rows[0];
   for(const row of rows){
    if(String(row._id)!==String(keep._id)){
     await models.NotificationRecipient.deleteOne({_id:row._id});
     removed++;
    }
   }
  }
  await audit('remove_duplicate_notification_recipients',req.user.sub,{removed},req);
  res.json({removed});
 });

 router.post('/recipients',async(req,res)=>{
  const type=String(req.body.type||'');
  const name=String(req.body.name||'').trim();
  let value=String(req.body.value||'').trim();
  if(!name)return res.status(400).json({error:'Name is required'});
   if(type!=='email')return res.status(400).json({error:'Only email recipients are supported'});
   value=normalizeRecipientEmail(value);
   if(!validEmail(value))return res.status(400).json({error:'Enter a valid email address'});
  const duplicate=await models.NotificationRecipient.findOne({type,value}).lean();
  if(duplicate)return res.status(409).json({error:'This email is already added'});
  try{
   const item=await models.NotificationRecipient.create({name,type,value,enabled:req.body.enabled!==false});
   await audit('add_notification_recipient',req.user.sub,{type,name,value},req);
   res.status(201).json(item);
  }catch(error){
   console.error('[notification recipient] Add failed',{
    code:error?.code,name:error?.name,message:error?.message
   });
   if(error?.code===11000)return res.status(409).json({error:'This email is already added'});
   if(error?.name==='ValidationError')return res.status(400).json({error:error.message});
   return res.status(500).json({error:`Could not save recipient: ${error?.message||'Database error'}`});
  }
 });

 router.put('/recipients/:id',async(req,res)=>{
  const item=await models.NotificationRecipient.findById(req.params.id);
  if(!item)return res.status(404).json({error:'Recipient not found'});
  if(item.type!=='email')return res.status(400).json({error:'Only email recipients are supported'});
  if(req.body.name!==undefined){
   const name=String(req.body.name||'').trim();
   if(!name)return res.status(400).json({error:'Name is required'});
   item.name=name;
  }
  if(req.body.value!==undefined){
   let value=String(req.body.value||'').trim();
   value=normalizeRecipientEmail(value);
   if(!validEmail(value))return res.status(400).json({error:'Enter a valid email address'});
   const duplicate=await models.NotificationRecipient.findOne({type:item.type,value,_id:{$ne:item._id}}).lean();
   if(duplicate)return res.status(409).json({error:'This email is already added'});
   item.value=value;
  }
  if(req.body.enabled!==undefined)item.enabled=Boolean(req.body.enabled);
  try{
   await item.save();
   await audit('edit_notification_recipient',req.user.sub,{recipientId:item._id,type:item.type},req);
   res.json(item);
  }catch(error){
   console.error('[notification recipient] Edit failed',{
    code:error?.code,name:error?.name,message:error?.message
   });
   if(error?.code===11000)return res.status(409).json({error:'This email is already added'});
   if(error?.name==='ValidationError')return res.status(400).json({error:error.message});
   return res.status(500).json({error:`Could not save recipient: ${error?.message||'Database error'}`});
  }
 });

 router.delete('/recipients/:id',async(req,res)=>{
  const item=await models.NotificationRecipient.findByIdAndDelete(req.params.id);
  if(!item)return res.status(404).json({error:'Recipient not found'});
  await audit('delete_notification_recipient',req.user.sub,{recipientId:item._id,type:item.type},req);
  res.json({ok:true});
 });

 router.get('/history',async(req,res)=>{
  const limit=15;
  const pageRaw=Number.parseInt(String(req.query.page||'1'),10);
  const page=Number.isFinite(pageRaw)&&pageRaw>0?pageRaw:1;
  const search=String(req.query.search||'').trim();
  const filter={};
  if(search){
   const escaped=search.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
   const regex=new RegExp(escaped,'i');
   filter.$or=[
    {channel:regex},{recipientName:regex},{recipientValue:regex},
    {kind:regex},{status:regex},{message:regex},{error:regex},
    {providerMessageId:regex},{createdByName:regex}
   ];
   const dateMatch=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(search);
   if(dateMatch){
    const day=Number(dateMatch[1]),month=Number(dateMatch[2])-1,year=Number(dateMatch[3]);
    const start=new Date(`${year}-${String(month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}T00:00:00+05:30`);
    const end=new Date(start.getTime()+24*60*60*1000);
    if(Number.isFinite(start.getTime())&&Number.isFinite(end.getTime())){
      filter.createdAt={$gte:start,$lt:end};
      delete filter.$or;
    }
   }
  }
  const total=await models.NotificationDelivery.countDocuments(filter);
  const pages=Math.max(1,Math.ceil(total/limit));
  const safePage=Math.min(page,pages);
  const items=await models.NotificationDelivery.find(filter)
   .sort({createdAt:-1})
   .skip((safePage-1)*limit)
   .limit(limit)
   .lean();
  res.json({items,total,page:safePage,pages,limit,
   from:total?((safePage-1)*limit+1):0,
   to:total?Math.min(safePage*limit,total):0
  });
 });

 router.post('/test-daily',async(req,res)=>{
  if(!req.user.isAdmin)return res.status(403).json({error:'Admin access required'});
  const recipients=await models.NotificationRecipient.find({enabled:true,type:'email'}).lean();
  const documents=await collectDocuments(models,new Date());
  const dateKey=indiaToday();
  const subject=`Sikka Fleet - Document Notifications - ${new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric'}).format(new Date()).replace(/ /g,'-')} (Total: ${documents.length})`;
  const html=buildDailyEmailHtml(documents);
  const transport=createSmtpTransport();
  let sentEmail=0,failedEmail=0;
  if(!transport){
   for(const recipient of recipients){
    await models.NotificationDelivery.create({
     channel:'email',recipientId:recipient._id,recipientName:recipient.name,recipientValue:recipient.value,
     kind:'Manual',dateKey,scheduledDate:dateKey,notificationType:'daily',
     dedupeKey:`test-daily:${dateKey}:${recipient.value}:${Date.now()}`,
     documentKeys:documents.map(doc=>doc.documentKey),status:'failed',message:subject,error:'SMTP is not configured',
     createdBy:req.user.sub,createdByName:req.user.fullName
    });
   }
   failedEmail=recipients.length;
  }else{
   for(const recipient of recipients){
    try{
     const result=await transport.sendMail({from:process.env.SMTP_USER,to:recipient.value,subject,html});
     await models.NotificationDelivery.create({
      channel:'email',recipientId:recipient._id,recipientName:recipient.name,recipientValue:recipient.value,
      kind:'Manual',dateKey,scheduledDate:dateKey,notificationType:'daily',
      dedupeKey:`test-daily:${dateKey}:${recipient.value}:${Date.now()}`,
      documentKeys:documents.map(doc=>doc.documentKey),status:'sent',message:subject,
      providerMessageId:String(result.messageId||''),sentAt:new Date(),createdBy:req.user.sub,createdByName:req.user.fullName
     });
     sentEmail++;
    }catch(error){
     await models.NotificationDelivery.create({
      channel:'email',recipientId:recipient._id,recipientName:recipient.name,recipientValue:recipient.value,
      kind:'Manual',dateKey,scheduledDate:dateKey,notificationType:'daily',
      dedupeKey:`test-daily:${dateKey}:${recipient.value}:${Date.now()}`,
      documentKeys:documents.map(doc=>doc.documentKey),status:'failed',message:subject,error:String(error.message||error),
      createdBy:req.user.sub,createdByName:req.user.fullName
     });
     failedEmail++;
    }
   }
  }
  await audit('send_test_daily_document_notification',req.user.sub,{recipientCount:recipients.length,sentEmail,failedEmail,documentCount:documents.length},req);
  res.json({sentEmail,failedEmail,recipientCount:recipients.length,documentCount:documents.length});
 });

 router.get('/preview',async(_req,res)=>{
  const bellItems=await collectBellNotifications(models);
  const documents=bellItems.filter(item=>item.kind!=='extended');
  const groups=[
   {label:'Within 15 days',items:documents.filter(item=>item.remaining>=1&&item.remaining<=15)},
   {label:'16 to 30 days',items:documents.filter(item=>item.remaining>=16&&item.remaining<=30)},
   {label:'Expired / Today',items:documents.filter(item=>item.remaining<=0)}
  ].filter(group=>group.items.length);
  res.json({
   groups,
   bellLines:documents.map(item=>item.displayMessage),
   emailHtml:''
  });
 });

  router.post('/renewal-preview',async(req,res)=>{
   if(!req.user.isAdmin)return res.status(403).json({error:'Admin access required'});
   const preview=buildRenewalPreview(req.body.rows||[]);
   if(preview.error)return res.status(400).json({error:preview.error});
   res.json(preview);
  });

 router.post('/send/preview',async(req,res)=>{
  if(!req.user.isAdmin)return res.status(403).json({error:'Admin access required'});
  const bellItems=await collectBellNotifications(models);
  const documents=bellItems.filter(item=>item.kind!=='extended');
  const recipientIds=Array.isArray(req.body.recipientIds)?req.body.recipientIds.map(String):[];
  const channels=Array.isArray(req.body.channels)?req.body.channels.filter(channel=>channel==='email'):[];
  const notificationKeys=Array.isArray(req.body.notificationKeys)?req.body.notificationKeys.map(String):[];
  if(!documents.length)return res.status(400).json({error:'No expiry notifications'});
  if(!channels.length)return res.status(400).json({error:'Select at least one channel'});
  let selectedDocuments=notificationKeys.length
   ?documents.filter(item=>notificationKeys.includes(String(item.documentKey)))
   :documents;
  if(!selectedDocuments.length)return res.status(400).json({error:'No expiry notifications'});
   const recipientFilter={enabled:true,type:'email'};
  if(recipientIds.length)recipientFilter._id={$in:recipientIds};
  const recipients=await models.NotificationRecipient.find(recipientFilter).sort({type:1,name:1}).lean();
  const emailRecipients=recipients.filter(recipient=>recipient.type==='email');
  res.json({
   records:selectedDocuments,
   emailRecipients,
   channelCount:channels.length
  });
 });

 router.post('/send',async(req,res)=>{
  if(!req.user.isAdmin)return res.status(403).json({error:'Admin access required'});
  if(req.body.confirm!==true)return res.status(400).json({error:'Confirmation required'});
  const bellItems=await collectBellNotifications(models);
  const documents=bellItems.filter(item=>item.kind!=='extended');
  const recipientIds=Array.isArray(req.body.recipientIds)?req.body.recipientIds.map(String):[];
  const channels=Array.isArray(req.body.channels)?req.body.channels.filter(channel=>channel==='email'):[];
  const notificationKeys=Array.isArray(req.body.notificationKeys)?req.body.notificationKeys.map(String):[];
  if(!documents.length)return res.status(400).json({error:'No expiry notifications'});
  if(!channels.length)return res.status(400).json({error:'Select at least one channel'});
  const selectedDocuments=notificationKeys.length
   ?documents.filter(item=>notificationKeys.includes(String(item.documentKey)))
   :documents;
  if(!selectedDocuments.length)return res.status(400).json({error:'No expiry notifications'});
  const recipientFilter={enabled:true,type:'email'};
  if(recipientIds.length)recipientFilter._id={$in:recipientIds};
  const recipients=await models.NotificationRecipient.find(recipientFilter).sort({type:1,name:1}).lean();
  let sentEmail=0,failedEmail=0;
  for(const recipient of recipients){
   if(recipient.type==='email'&&channels.includes('email')){
    const result=await sendEmailForDocuments(models,recipient,selectedDocuments,'Manual','manual',req.user.sub,req.user.fullName);
    sentEmail+=result.sent||0;failedEmail+=result.failed||0;
   }
  }
  await audit('send_manual_notification',req.user.sub,{adminName:req.user.fullName,channels:['email'],recipientCount:recipients.length,documentCount:selectedDocuments.length,sentEmail,failedEmail},req);
  res.json({sentEmail,failedEmail,emails:recipients.length});
 });

 router.post('/run-daily',async(req,res)=>{
  const configuredSecret=String(process.env.CRON_SECRET||'');
  if(configuredSecret.length<32)return res.status(401).json({error:'Unauthorized'});
  const authorization=String(req.get('authorization')||'');
  const secret=authorization.replace(/^Bearer\s+/i,'')||String(req.get('x-cron-secret')||'');
  if(secret!==configuredSecret)return res.status(401).json({error:'Unauthorized'});
  const dateKey=indiaToday();
   const daily=await runDailyEmail(models);
  res.json({daily});
 });

 return router;
}

module.exports=createNotificationRouter;
