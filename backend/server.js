const {getCronJobOrgConfig,getCronSecret}=require('./config/env');
const cronJobConfig=getCronJobOrgConfig();
const startupEnvConfigured=name=>Boolean(String(process.env[name]||'').trim().replace(/^['"]+|['"]+$/g,'').trim());
console.info('[startup] Scheduler configuration',{
 cronJobOrgApiKeyConfigured:Boolean(cronJobConfig.apiKey),
 cronJobOrgApiBaseConfigured:Boolean(cronJobConfig.apiBase),
 cronJobOrgJobIdConfigured:Boolean(cronJobConfig.jobId),
 cronSecretConfigured:Boolean(getCronSecret()),
 mode:process.env.VERCEL?'external':'persistent'
});
const wheelseyeUrlConfigured=startupEnvConfigured('WHEELSEYE_API_URL');
const wheelseyeTokenConfigured=startupEnvConfigured('WHEELSEYE_API_TOKEN');
console.info('[startup] WheelsEye configuration',{
 apiUrlConfigured:wheelseyeUrlConfigured,apiTokenConfigured:wheelseyeTokenConfigured
});
if(!wheelseyeUrlConfigured||!wheelseyeTokenConfigured){
 console.warn('[startup] WheelsEye sync requires WHEELSEYE_API_URL and WHEELSEYE_API_TOKEN');
}
const fleetxMissingConfig=[];
for(const name of [
 'FLEETX_LOGIN_URL','FLEETX_LIVE_URL','FLEETX_HISTORY_URL',
 'FLEETX_CLIENT_ID','FLEETX_USERNAME','FLEETX_PASSWORD'
]){
 if(!startupEnvConfigured(name))fleetxMissingConfig.push(name);
}
const fleetxAuthValue=String(process.env.FLEETX_AUTH_HEADER||'')
 .trim().replace(/^['"]+|['"]+$/g,'').trim()
 .replace(/^(?:Basic\s+)+/i,'').trim();
const fleetxAuthConfigured=Boolean(
 fleetxAuthValue&&!/^<YOUR_BASIC_AUTH_IF_NEEDED>$/i.test(fleetxAuthValue)
);
if(!fleetxAuthConfigured){
 fleetxMissingConfig.push('FLEETX_AUTH_HEADER');
}
console.info(fleetxMissingConfig.length
 ?`FleetX config: MISSING ${fleetxMissingConfig.join(', ')}`
 :'FleetX config: loaded (URLs set, client ID set, username set, password set, Authorization header set)');
if(!cronJobConfig.apiKey||!cronJobConfig.apiBase||!cronJobConfig.jobId){
 console.warn('[startup] External cron-job.org status is unlinked; GPS sync remains available via CRON_SECRET or the internal scheduler');
}
if(getCronSecret().length<32){
 console.warn('[startup] Protected external GPS sync triggers require a CRON_SECRET of at least 32 characters');
}
const express=require('express');
const mongoose=require('mongoose');
const bcrypt=require('bcryptjs');
const jwt=require('jsonwebtoken');
const cookieParser=require('cookie-parser');
const cors=require('cors');
const helmet=require('helmet');
const rateLimit=require('express-rate-limit');
const {body,validationResult}=require('express-validator');
const axios=require('axios');
const cron=require('node-cron');
const multer=require('multer');
const crypto=require('crypto');
const {waitUntil}=require('@vercel/functions');
const path=require('path');
const fs=require('fs');
const M=require('./models');
const {normalizePermissions,hasPermission,hasTabPermission,canAccessNotificationSettings}=require('./permissions');
const createSchedulerRouter=require('./routes/schedulerRoutes');
const reverseGeocoding=require('./services/reverseGeocodingService');
const wheelseyeService=require('./services/wheelseyeService');
const fleetxService=require('./services/fleetxService');
const fleetxCctvService=require('./services/fleetxCctvService');
const {mapProviderPayload}=require('./services/gpsProviderData');
const {describeProviderFailure,publicProviderStatuses}=require('./services/gpsProviderStatus');
const {
 GPS_PROVIDERS,vehicleGpsProviders,primaryGpsProvider
}=require('./services/gpsProviders');
const {
 persistMatchedRecords,partitionProviderRecords,aggregateSyncOutcome
}=require('./services/gpsSyncOutcome');
const fleetSnapshotService=require('./services/fleetSnapshotService');
const sikkaAiService=require('./services/sikkaAiService');
const liveHistoryService=require('./services/liveHistoryService');
const {aiChatRequestValidators,getAiChatValidationError}=require('./services/aiChatValidation');
const historyRetention=require('./jobs/historyRetention');
const {backfillPlanActors}=require('./services/planActorBackfill');
const {normalizeCustomerCode,normalizeGstin,validateGstin}=require('./services/customerValidation');
const {normalizeVehicleNumber,validateTripPayload}=require('./services/tripValidation');
const {getActivePlanExpiryFilter,setPlanExpiryAfterPlantExit}=require('./services/planExpiry');
const {getPlantRadiusMeters}=require('./services/plantGeofence');
const createVehicleRegistryRouter=require('./routes/vehicleRegistryRoutes');
const createNotificationRouter=require('./routes/notificationRoutes');
const notificationService=require('./services/notificationService');
const {
 GPS_SYNC_INTERVAL_MS,isGpsSchedulerSecretValid,getNextScheduledSyncAt,
 isLastSuccessfulSyncRecent,shouldSelfHealSync,isGpsSyncDelayed,
 isGpsSyncStale,getGpsRetryAt
}=require('./services/gpsSyncSchedule');
let localGpsSchedulerTimer=null;
let localGpsSchedulerNextAt=null;
const {
 normalizeVehicleNumber:normalizeNumber,groupByVehicleNumber,vehicleNumberRegex
}=require('./services/vehicleIdentity');
const {validateVehicleRegistration,VEHICLE_REGISTRATION_ERROR}=require('./services/vehicleRegistration');

const app=express();
app.set('trust proxy',1);
app.use(helmet({crossOriginResourcePolicy:false}));

const allowedOrigins=[
 'https://fleet.sikkaind.com',
 'https://sikka-fleet.vercel.app',
 'http://localhost:5173',
 'http://127.0.0.1:5173',
 'http://localhost:5000',
 ...(process.env.ALLOWED_ORIGINS?process.env.ALLOWED_ORIGINS.split(',').map(s=>s.trim()).filter(origin=>origin&&origin!=='*'):[])
];
app.use(cors({
 origin:(origin,callback)=>{
  if(!origin)return callback(null,true);
  if(allowedOrigins.includes(origin)||/^https:\/\/sikka-fleet(?:-[a-z0-9-]+)?\.vercel\.app$/.test(origin)){
   return callback(null,true);
  }
  return callback(null,false);
 },
 credentials:true
}));

app.use(express.json({limit:'1mb'}));
app.use(cookieParser());
app.get('/',(_req,res)=>res.json({ok:true,service:'Sikka Fleet API'}));
app.get('/api/health',(_req,res)=>res.json({ok:true}));
const cronSyncHandler=async(req,res)=>{
 const configuredSecret=getCronSecret();
 if(configuredSecret.length<32)return res.status(401).json({error:'Unauthorized'});
 const match=String(req.get('authorization')||'').match(/^Bearer\s+(.+)$/i);
 const candidate=match?.[1]||req.get('x-cron-secret')||'';
 if(!isGpsSchedulerSecretValid(candidate,configuredSecret)){
  return res.status(401).json({error:'Unauthorized'});
 }
 const requestedAt=new Date();
 const requestedSource=String(req.get('x-sync-source')||'').trim().toLowerCase();
 const triggerSource=['cron-job.org','github-actions'].includes(requestedSource)
  ?requestedSource:'external-scheduler';
 let resolveResponseStatus;
 const responseStatus=new Promise(resolve=>{resolveResponseStatus=resolve});
 const task=(async()=>{
  try{
   await ensureInitialized();
   const latestSuccess=await M.SyncLog.findOne({success:true,finishedAt:{$exists:true}})
    .sort({finishedAt:-1}).select('finishedAt').lean();
   if(isLastSuccessfulSyncRecent(latestSuccess?.finishedAt)){
    await logCronSyncSkip(requestedAt,'recently synced');
    console.info('[gps-sync] Cron sync skipped: recently synced',{lastSuccessfulSyncAt:latestSuccess.finishedAt});
    resolveResponseStatus('recently synced');
    return;
   }
   const startedAt=new Date();
   const result=await runSync('AUTO',{
    triggerSource,onStarted:()=>resolveResponseStatus('started')
   });
   if(!result.started){
    resolveResponseStatus('already running');
    await logCronSyncSkip(requestedAt,'already running');
    console.info('[gps-sync] Cron sync skipped: already running',{reason:result.reason});
    return;
   }
   const finishedAt=new Date();
   const durationMs=finishedAt.getTime()-startedAt.getTime();
   const vehiclesFetched=Number(result.result?.Wheelseye?.returnedVehicles)||0;
   const vehiclesSynced=Number(result.totalVehiclesSynced)||0;
   const success=Boolean(result.success);
   const errorMessage=success?'':String(result.error||result.message||'GPS sync failed');
   const errorStack=success?'':Object.values(result.result||{})
    .flatMap(providerResult=>Array.isArray(providerResult?.errors)?providerResult.errors:[])
    .find(error=>error.stack)?.stack||'';
   await M.CronSyncLog.create({
    startedAt,finishedAt,success,status:success?'success':'failed',
    vehiclesFetched,vehiclesSynced,durationMs,errorMessage,errorStack
   });
   const logFields={
    startedAt:startedAt.toISOString(),finishedAt:finishedAt.toISOString(),durationMs,
    vehiclesFetched,vehiclesSynced,status:success?'success':'failed',
    ...(errorMessage?{error:errorMessage,stack:errorStack||'No stack available'}:{})
   };
   if(success)console.info('[gps-sync] Cron sync finished',logFields);
   else console.error('[gps-sync] Cron sync failed',logFields);
  }catch(error){
   resolveResponseStatus('started');
   const finishedAt=new Date();
   const durationMs=finishedAt.getTime()-requestedAt.getTime();
   const message=String(error.message||error);
   console.error('[gps-sync] Cron sync failed',{
    startedAt:requestedAt.toISOString(),finishedAt:finishedAt.toISOString(),durationMs,
    vehiclesFetched:0,vehiclesSynced:0,error:message,stack:error.stack||'No stack available'
   });
   try{
    await M.CronSyncLog.create({
     startedAt:requestedAt,finishedAt,success:false,status:'failed',
     vehiclesFetched:0,vehiclesSynced:0,durationMs,errorMessage:message,
     errorStack:error.stack||''
    });
   }catch(logError){
    console.error('[gps-sync] Could not save cron failure log',{
     message:logError.message,stack:logError.stack
    });
   }
  }
 })();
 deferBackgroundTask(task,'cron sync');
 let responseTimer;
 const status=await Promise.race([
  responseStatus,
  new Promise(resolve=>{
   responseTimer=setTimeout(()=>resolve('started'),2000);
  })
 ]);
 clearTimeout(responseTimer);
 return res.status(200).json({status});
};
app.get('/api/sync/cron',cronSyncHandler);
app.use('/uploads',express.static(path.join(__dirname,'uploads')));
app.use('/api/document-registry',createVehicleRegistryRouter({models:M,auth,permission,requireAdmin,audit,hasTabPermission}));
app.get('/api/notification-settings/run-daily',async(req,res)=>{
 const configuredSecret=String(process.env.CRON_SECRET||'');
 if(configuredSecret.length<32)return res.status(401).json({error:'Unauthorized'});
 const authorization=String(req.get('authorization')||'');
 const secret=authorization.replace(/^Bearer\s+/i,'')||String(req.get('x-cron-secret')||'');
 if(secret!==configuredSecret)return res.status(401).json({error:'Unauthorized'});
 try{
  const dateKey=notificationService.indiaToday();
  const daily=await notificationService.runSchedulerEvent(M,`daily:${dateKey}`,'Auto - Daily',dateKey,()=>notificationService.runDailyEmail(M));
  console.info('[notifications] scheduled daily run',{
   date:dateKey,
   ist:new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',dateStyle:'short',timeStyle:'medium'}).format(new Date()),
   recipients:daily.recipients||[],
   recipientCount:daily.recipientCount||0,
   status:daily.failedEmail?'failed':daily.skipped?'skipped':'success',
   sent:daily.sentEmail||0,
   failed:daily.failedEmail||0,
   documents:daily.documents||0,
   error:daily.error||''
  });
  res.json({daily});
 }catch(error){
  console.error('[notifications] Protected daily alert failed',error);
  res.status(500).json({error:'Notification run failed'});
 }
});
app.get('/api/notification-settings/run-daily/preview',async(req,res)=>{
 const configuredSecret=String(process.env.CRON_SECRET||'');
 if(configuredSecret.length<32)return res.status(401).json({error:'Unauthorized'});
 const authorization=String(req.get('authorization')||'');
 const secret=authorization.replace(/^Bearer\s+/i,'')||String(req.get('x-cron-secret')||'');
 if(secret!==configuredSecret)return res.status(401).json({error:'Unauthorized'});
 const now=new Date();
 const documents=await notificationService.collectDailyEmailDocuments(M,now);
 res.json({dryRun:true,documents,count:documents.length,scheduledDate:notificationService.indiaToday(now)});
});
app.use('/api/notification-settings',createNotificationRouter({models:M,auth,requireNotificationSettings,audit}));
async function logCronSyncSkip(at,reason){
 try{
  await Promise.all([
   M.CronSyncLog.create({
    startedAt:at,finishedAt:new Date(),success:true,status:'skipped',
    vehiclesFetched:0,vehiclesSynced:0,durationMs:Date.now()-at.getTime(),
    errorMessage:reason
   }),
   M.SyncStatus.updateOne({
    key:SYNC_STATUS_KEY,isSyncing:{$ne:true}
   },{$set:{lastAttemptAt:at,lastStatus:'skipped',lastError:''}})
  ]);
 }catch(error){
  console.error('[gps-sync] Could not save skipped cron log',{
   message:error.message,stack:error.stack
  });
 }
}

function deferBackgroundTask(task,label){
 try{waitUntil(task)}
 catch(error){
  console.error(`[gps-sync] Could not register ${label} with waitUntil`,{
   message:error.message,stack:error.stack||'No stack available'
  });
  task.catch(taskError=>console.error(`[gps-sync] Background ${label} failed`,{
   message:taskError.message,stack:taskError.stack||'No stack available'
  }));
 }
}

function scheduleSelfHealingSync(status){
 if(status?.isSyncing||!shouldSelfHealSync(status?.lastSuccessfulSyncAt))return;
 const task=(async()=>{
  await ensureInitialized();
  const result=await runSync('AUTO',{triggerSource:'self-healing'});
  console.info('[gps-sync] Self-healing sync finished',{
   started:result.started,success:result.success,
   totalVehiclesSynced:result.totalVehiclesSynced||0,
   ...(result.reason?{reason:result.reason}:{})
  });
 })().catch(error=>{
  console.error('[gps-sync] Self-healing sync failed',{
   message:error.message,stack:error.stack||'No stack available'
  });
 });
 deferBackgroundTask(task,'self-healing sync');
}

const isCoordinateText=value=>typeof value==='string'&&/^\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*$/.test(value);
const readableAddress=record=>{
 if(record?.addressIsCurrent===false)return null;
 const value=record?.readableLocation||record?.address;
 return typeof value==='string'&&value.trim()&&!isCoordinateText(value)&&
  !/^(?:address|location)\s+unavailable$/i.test(value.trim())&&
  !/\b(?:undefined|null)\b/i.test(value)?value.trim():null;
};
const coordinatesText=record=>reverseGeocoding.validCoordinates(record?.lat,record?.lng)
 ?`${Number(record.lat).toFixed(6)}, ${Number(record.lng).toFixed(6)}`:null;
const displayLocation=record=>readableAddress(record)||coordinatesText(record)||'Location unavailable';
const addressFields=location=>location?{
 readableLocation:location.readableLocation,address:location.readableLocation,
 street:location.street||'',plotNumber:location.plotNumber||location.houseNumber||'',
 houseNumber:location.houseNumber||location.plotNumber||'',galiNumber:location.galiNumber||'',
 road:location.road||'',building:location.building||'',sector:location.sector||'',
 nearby:location.nearby||'',nearestLocation:location.nearestLocation||'',
 nearestLocationCategory:location.nearestLocationCategory||'',
 nearestLocationDistanceMeters:location.nearestLocationDistanceMeters??null,
 nearbyProvider:location.nearbyProvider||'',locality:location.locality||'',city:location.city||'',
 cityOrVillage:location.cityOrVillage||location.city||'',
 district:location.district||'',division:location.division||'',state:location.state||'',pincode:location.pincode||'',
 country:location.country||'',geocodedAt:location.geocodedAt||null,
 addressDistanceKm:location.addressDistanceKm??null,
 geocodingProvider:location.provider||'Provider',
 addressLat:location.addressLat??null,addressLng:location.addressLng??null,
 addressIsCurrent:location.addressIsCurrent!==false
}:{
 readableLocation:null,address:null,street:'',plotNumber:'',houseNumber:'',galiNumber:'',road:'',
 building:'',sector:'',nearby:'',nearestLocation:'',nearestLocationCategory:'',
 nearestLocationDistanceMeters:null,nearbyProvider:'',locality:'',city:'',cityOrVillage:'',
 district:'',division:'',state:'',pincode:'',country:'',
 geocodedAt:null,addressDistanceKm:null,geocodingProvider:null,addressLat:null,addressLng:null,
 addressIsCurrent:false
};
function queueVehicleAddressLookups(rows){
 if(!rows.length)return;
 const startedAt=Date.now();
 const task=(async()=>{
  const byCoordinate=new Map();
  for(const row of rows){
   const key=reverseGeocoding.coordinateKey(row.lat,row.lng);
   if(!byCoordinate.has(key))byCoordinate.set(key,[]);
   byCoordinate.get(key).push(row);
  }
  const coordinates=[...byCoordinate.entries()];
  const liveOperations=[],historyOperations=[];
  for(let offset=0;offset<coordinates.length;offset+=5){
   const batch=coordinates.slice(offset,offset+5);
   const batchStartedAt=Date.now();
   const results=await Promise.all(batch.map(async([key,records])=>{
    try{return {records,location:await reverseGeocoding.enqueue(records[0].lat,records[0].lng)}}
    catch(error){
     console.warn('[gps-sync] Address lookup failed',{
      coordinates:key,error:error.message,stack:error.stack||'No stack available'
     });
     return {records,location:null};
    }
   }));
   console.info('[gps-sync] step completed',{
    step:'address lookup batch',durationMs:Date.now()-batchStartedAt,
    batch:Math.floor(offset/5)+1,coordinates:batch.length
   });
   for(const {records,location} of results){
    for(const row of records){
     const resolved=location?{
      ...location,addressLat:row.lat,addressLng:row.lng,
      addressIsCurrent:location.addressIsCurrent!==false
     }:null;
     const fields=addressFields(resolved);
     liveOperations.push({updateOne:{
      filter:{vehicleNumber:row.vehicleNumber,provider:row.provider,lat:row.lat,lng:row.lng,gpsTime:row.gpsTime},
      update:{$set:fields}
     }});
     historyOperations.push({updateOne:{
      filter:{vehicleNumber:row.vehicleNumber,gpsTime:row.gpsTime,provider:row.provider},
      update:{$set:fields}
     }});
    }
   }
  }
  if(liveOperations.length){
   await Promise.all([
    M.VehicleLiveStatus.bulkWrite(liveOperations,{ordered:false}),
    M.VehicleLocationHistory.bulkWrite(historyOperations,{ordered:false})
   ]);
  }
  console.info('[gps-sync] step completed',{
   step:'address lookups and writes',durationMs:Date.now()-startedAt,
   uniqueCoordinates:coordinates.length,vehicles:rows.length
  });
 })().catch(error=>{
  console.error('[gps-sync] Address lookup batch failed',{
   durationMs:Date.now()-startedAt,error:error.message,stack:error.stack||'No stack available'
  });
 });
 deferBackgroundTask(task,'address lookups');
}
async function resolveStoredVehicleAddress(record){
  if(!record||!reverseGeocoding.validCoordinates(record.lat,record.lng))return record;
  let location;
  try{location=await reverseGeocoding.resolve(record.lat,record.lng,{previous:record})}
  catch(error){
   console.warn(`Reverse geocoding failed for ${record.vehicleNumber}: ${error.message}`);
   return record;
  }
  if(!location){
   const fields=addressFields(null);
   await Promise.all([
    M.VehicleLiveStatus.updateOne({
     vehicleNumber:record.vehicleNumber,provider:record.provider||'Wheelseye',lat:record.lat,lng:record.lng,gpsTime:record.gpsTime
    },{$set:fields}),
    M.VehicleLocationHistory.updateOne({
     vehicleNumber:record.vehicleNumber,provider:record.provider||'Wheelseye',gpsTime:record.gpsTime
    },{$set:fields})
   ]);
   return {...record,...fields,addressEnrichmentPending:false};
  }
  const fields=addressFields({
   ...location,addressLat:location.addressLat??record.lat,addressLng:location.addressLng??record.lng,
   addressIsCurrent:location.addressIsCurrent!==false
  });
  await Promise.all([
   M.VehicleLiveStatus.updateOne({
    vehicleNumber:record.vehicleNumber,provider:record.provider||'Wheelseye',lat:record.lat,lng:record.lng,gpsTime:record.gpsTime
   },{$set:fields}),
   M.VehicleLocationHistory.updateOne({
    vehicleNumber:record.vehicleNumber,provider:record.provider||'Wheelseye',gpsTime:record.gpsTime
   },{$set:fields})
  ]);
  return {
   ...record,...fields,
   addressEnrichmentPending:Boolean(location.addressEnrichmentPending)
  };
}
const haversine=(a,b)=>{const R=6371000,toRad=x=>x*Math.PI/180;const dLat=toRad(b.lat-a.lat),dLng=toRad(b.lng-a.lng);const x=Math.sin(dLat/2)**2+Math.cos(toRad(a.lat))*Math.cos(toRad(b.lat))*Math.sin(dLng/2)**2;return R*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x));};
function vehicleLocationPayload(record){
 if(!record)return null;
 const hasCoordinates=reverseGeocoding.validCoordinates(record.lat,record.lng);
 return {
  location:displayLocation(record),
  addressIsCurrent:Boolean(record.addressIsCurrent&&readableAddress(record)),
  street:record.street||'',plotNumber:record.plotNumber||record.houseNumber||'',
  houseNumber:record.houseNumber||record.plotNumber||'',galiNumber:record.galiNumber||'',
  road:record.road||'',building:record.building||'',sector:record.sector||'',
  nearby:record.nearby||'',nearestLocation:record.nearestLocation||'',
  nearestLocationCategory:record.nearestLocationCategory||'',
  nearestLocationDistanceMeters:record.nearestLocationDistanceMeters??null,
  nearbyProvider:record.nearbyProvider||'',geocodingProvider:record.geocodingProvider||null,
  city:record.city||'',
  cityOrVillage:record.cityOrVillage||record.city||'',
  district:record.district||'',division:record.division||'',state:record.state||'',pincode:record.pincode||'',
  addressDistanceKm:record.addressDistanceKm??null,
  addressEnrichmentPending:Boolean(record.addressEnrichmentPending),
  street:record.street||'',plotNumber:record.plotNumber||record.houseNumber||'',
  houseNumber:record.houseNumber||record.plotNumber||'',sector:record.sector||'',
  nearestLocation:record.nearestLocation||'',
  nearestLocationCategory:record.nearestLocationCategory||'',
  nearestLocationDistanceMeters:record.nearestLocationDistanceMeters??null,
  nearbyProvider:record.nearbyProvider||'',
  division:record.division||'',pincode:record.pincode||'',country:record.country||'',
  geocodingProvider:record.geocodingProvider||null,
  lat:hasCoordinates?Number(record.lat):null,
  lng:hasCoordinates?Number(record.lng):null,
  map:hasCoordinates?`https://www.google.com/maps?q=${record.lat},${record.lng}`:null
 };
}
const GPS_SYNC_LOCK_KEY='gps-sync';
const GPS_SYNC_CONFIG_KEY='global';
const GPS_SYNC_LOCK_TTL_MS=5*60*1000;
const SYNC_STATUS_KEY='gps-sync';
const GPS_PROVIDER_DEFAULTS={
 Wheelseye:{credentialsReference:'WHEELSEYE_API_URL,WHEELSEYE_API_TOKEN'},
 FleetX:{credentialsReference:'FLEETX_LOGIN_URL,FLEETX_LIVE_URL,FLEETX_HISTORY_URL,FLEETX_CLIENT_ID,FLEETX_AUTH_HEADER,FLEETX_USERNAME,FLEETX_PASSWORD'}
};
let fleetxLiveShapeLogged=false;
const ADMIN_USERNAME=String(process.env.ADMIN_USERNAME||'').trim().toLowerCase();
const ACTIVITY_WRITE_INTERVAL_MS=30*1000;
const lastSeenWrites=new Map();
function isAdminAccount(user){return Boolean(user?.isAdmin||user?.username?.toLowerCase()===ADMIN_USERNAME);}
function signAccess(user,sessionId){const isAdmin=isAdminAccount(user);return jwt.sign({sub:user._id,perms:normalizePermissions(user.permissions,isAdmin),isAdmin,sid:sessionId},process.env.JWT_SECRET,{expiresIn:'15m'});}
function signRefresh(user,sessionId){return jwt.sign({sub:user._id,tokenVersion:1,sid:sessionId},process.env.JWT_SECRET,{expiresIn:'30d'});}
function cookieOpts(){return {httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:process.env.NODE_ENV==='production'?'none':'lax',path:'/'};}
async function audit(action,user,details={},req){await M.AuditLog.create({action,user,details,ip:req?.ip}).catch(()=>{});}
function auth(req,res,next){
 const authHeader=req.headers.authorization;
 const bearerToken=authHeader&&authHeader.startsWith('Bearer ')?authHeader.slice(7).trim():null;
 const token=req.cookies.accessToken||bearerToken;
 if(!token)return res.status(401).json({error:'Unauthorized'});
 try{
  const claims=jwt.verify(token,process.env.JWT_SECRET);
  Promise.all([
   M.Session.findOne({sessionId:claims.sid,revoked:false,expiresAt:{$gt:new Date()}}),
   M.User.findById(claims.sub).select('fullName username active isAdmin permissions notificationSettingsAccess')
  ]).then(async ([session,user])=>{
   if(!session||!user||!user.active)return res.status(401).json({error:'Unauthorized'});
   const isAdmin=isAdminAccount(user);
   req.user={...claims,fullName:user.fullName,username:user.username,isAdmin,notificationSettingsAccess:user.notificationSettingsAccess===true,perms:normalizePermissions(user.permissions,isAdmin)};
   const userId=String(user._id);
   const now=Date.now();
   if(now-(lastSeenWrites.get(userId)||0)>=ACTIVITY_WRITE_INTERVAL_MS){
    lastSeenWrites.set(userId,now);
    try{
     await M.User.updateOne({_id:user._id},{$set:{lastSeenAt:new Date(now)}});
    }catch(error){
     if(lastSeenWrites.get(userId)===now)lastSeenWrites.delete(userId);
     console.error('[activity tracking] Failed to update last seen time',error.message);
    }
   }
   next();
  }).catch(next);
 }catch{return res.status(401).json({error:'Unauthorized'});}
}
function permission(name,level='view'){return (req,res,next)=>{
 const accessLevel=String(level).toLowerCase();
 if(hasPermission(req.user.perms,name,accessLevel,req.user.isAdmin))return next();
 return res.status(403).json({error:name==='Sikka AI'?'Aapko Sikka AI ka access nahi hai.':'No access'});
};}
function requireAdmin(req,res,next){
 if(!isAdminAccount(req.user))return res.status(403).json({error:'Admin access required'});
 next();
}
function requireNotificationSettings(req,res,next){
 if(canAccessNotificationSettings(req.user)||isAdminAccount(req.user))return next();
 return res.status(403).json({error:'Notification Settings access required'});
}

function vehicleHasProvider(vehicle,provider){
 return primaryGpsProvider(vehicle)===provider;
}

function providerCode(provider){
 return provider==='FleetX'?'Fleetx':provider==='Wheelseye'?'Wheelseye':null;
}

async function recordVehicleRegistrationError(provider,message){
 if(!GPS_PROVIDERS.includes(provider))return;
 await M.GpsProviderStatus.findOneAndUpdate({provider},{$set:{
  lastRegistrationError:message
 }},{upsert:true,setDefaultsOnInsert:true});
}

function uniqueRegistryVehicles(records){
 return [...groupByVehicleNumber(Array.isArray(records)?records:[]).values()].map(group=>
  group.sort((a,b)=>
   Number(b.status==='Active')-Number(a.status==='Active')||
   new Date(b.updatedAt||0)-new Date(a.updatedAt||0)||
   new Date(a.createdAt||0)-new Date(b.createdAt||0)
  )[0]
 );
}

async function seedGpsSettings(){
 await M.GpsSetting.collection.updateMany({baseUrl:{$exists:true}},{$unset:{baseUrl:''}});
 for(const [provider,defaults] of Object.entries(GPS_PROVIDER_DEFAULTS)){
  await M.GpsSetting.findOneAndUpdate({provider},{$setOnInsert:{
   provider,enabled:true,credentialsReference:defaults.credentialsReference,
   lastSyncStatus:'Disconnected',lastSyncError:''
  }},{upsert:true,returnDocument:'after'});
 }
}

function getProviderVehicleId(vehicle,provider){
 return (vehicle.gpsProviders||[]).find(link=>link.name===provider)?.vehicleId||
  (vehicle.gpsLink===provider?vehicle.providerVehicleId||vehicle.vehicleId:null);
}

function fleetxIdentity(value){
 return String(value??'').trim().toUpperCase();
}

function createFleetxVehicleNumberResolver(vehicles){
 const vehiclesByNumber=new Map(vehicles.map(vehicle=>[
  normalizeNumber(vehicle.vehicleNumber),vehicle
 ]));
 const vehicleByIdentity=new Map();
 const ambiguousIdentities=new Set();
 for(const vehicle of vehicles){
  const identities=[
   vehicle.vehicleId,vehicle.deviceId,vehicle.imei,vehicle.providerVehicleId,
   getProviderVehicleId(vehicle,'FleetX')
  ].map(fleetxIdentity).filter(Boolean);
  for(const identity of identities){
   if(vehicleByIdentity.has(identity)&&
    normalizeNumber(vehicleByIdentity.get(identity).vehicleNumber)!==normalizeNumber(vehicle.vehicleNumber)){
    ambiguousIdentities.add(identity);
   }else vehicleByIdentity.set(identity,vehicle);
  }
 }
 return record=>{
  const registeredNumber=normalizeNumber(record.vehicleNumber);
  if(vehiclesByNumber.has(registeredNumber)){
   return vehiclesByNumber.get(registeredNumber).vehicleNumber;
  }
  const identities=[record.vehicleId,record.deviceId,record.imei,record.providerVehicleId]
   .map(fleetxIdentity).filter(Boolean);
  const matches=[...new Set(identities
   .filter(identity=>!ambiguousIdentities.has(identity))
   .map(identity=>vehicleByIdentity.get(identity))
   .filter(Boolean))];
  return matches.length===1?matches[0].vehicleNumber:null;
 };
}

function resolveFleetxVehicleNumbers(records,vehicles){
 const resolveVehicleNumber=createFleetxVehicleNumberResolver(vehicles);
 return records.map(record=>{
  const vehicleNumber=resolveVehicleNumber(record);
  return vehicleNumber?{...record,vehicleNumber}:record;
 });
}

async function seedAdmin(){
 const adminUser=String(process.env.ADMIN_USERNAME||'').trim();
 if(!adminUser||!process.env.ADMIN_PASSWORD)return;
 const username=adminUser.toLowerCase();
 const existing=await M.User.findOne({username});
 if(!existing){
  await M.User.create({fullName:'Administrator',username:adminUser,passwordHash:await bcrypt.hash(process.env.ADMIN_PASSWORD,12),isAdmin:true,active:true,permissions:normalizePermissions({},true)});
 }else{
  existing.isAdmin=true;existing.active=true;
  existing.permissions=normalizePermissions({},true);
  await existing.save();
 }
}

let initPromise=null;
async function migrateNotificationRecipientIndexes(){
 const collection=M.NotificationRecipient.collection;
 const records=await M.NotificationRecipient.find({}).lean();
 const normalized=new Map();
 for(const record of records){
  let value='';
   if(record.type==='email'){
   value=String(record.value||'').replace(/\s/g,'').toLowerCase();
  }
  if(!value)continue;
  const key=`${record.type}:${value}`;
  if(!normalized.has(key))normalized.set(key,[]);
  normalized.get(key).push({record,value});
 }
 const duplicateGroups=[...normalized.values()].filter(rows=>rows.length>1);
 if(!duplicateGroups.length){
  for(const rows of normalized.values()){
   for(const row of rows){
    if(String(row.record.value)!==row.value){
     await M.NotificationRecipient.updateOne({_id:row.record._id},{$set:{value:row.value}});
    }
   }
  }
 }
 await M.NotificationRecipient.createIndexes();
 const indexes=await collection.indexes();
 const oldIndex=indexes.find(index=>index.name==='type_1_value_1'&&!index.partialFilterExpression);
 if(oldIndex&&!duplicateGroups.length){
  await collection.dropIndex('type_1_value_1');
  console.info('[notifications] Replaced recipient compound index with partial unique index');
 }
 if(duplicateGroups.length){
  console.warn(`[notifications] ${duplicateGroups.length} duplicate recipient group(s) found; saved records were not deleted`);
 }
}
async function migrateCustomerCodeIndexes(){
 const customers=await M.Customer.find({}).lean();
 const groups=new Map();
 for(const customer of customers){
  const code=normalizeCustomerCode(customer.customerCode);
  if(!code)continue;
  const key=code.toLowerCase();
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(customer);
  if(customer.customerCode!==code||customer.customerCodeNormalized!==key){
   await M.Customer.updateOne({_id:customer._id},{$set:{customerCode:code,customerCodeNormalized:key}});
  }
 }
 const duplicates=[...groups.values()].filter(rows=>rows.length>1);
 if(duplicates.length){
  console.warn(`[customers] ${duplicates.length} duplicate customer code group(s) found; saved records were not deleted`);
 }
 await M.Customer.createIndexes();
}
async function ensureInitialized(){
 if(mongoose.connection.readyState===1)return;
 if(!initPromise){
  initPromise=(async()=>{
   const mongoUri=process.env.MONGO_URI||process.env.MONGODB_URI;
   if(!mongoUri){
    console.warn('[DB] Warning: MONGO_URI or MONGODB_URI is not set');
    return;
   }
   await mongoose.connect(mongoUri,{dbName:process.env.MONGODB_DB_NAME});
   console.log('MongoDB Atlas connected successfully');
   await migrateNotificationRecipientIndexes().catch(error=>{
    console.error('[notifications] Recipient index migration failed',error.message);
   });
   await migrateCustomerCodeIndexes().catch(error=>{
    console.error('[customers] Customer code index migration failed',error.message);
   });
   await M.SikkaAiChat.createIndexes().catch(()=>{});
   await M.NotificationDelivery.createIndexes().catch(()=>{});
   await M.NotificationRecipient.createIndexes().catch(()=>{});
   await M.NotificationSchedulerRun.createIndexes().catch(()=>{});
   await M.GpsSyncLock.createIndexes().catch(()=>{});
   await M.CronSyncLog.createIndexes();
   await M.SyncStatus.createIndexes();
   await M.GpsSyncRun.createIndexes();
   await recoverStaleGpsSyncRuns();
   await M.SyncStatus.updateOne({key:SYNC_STATUS_KEY},{$setOnInsert:{isSyncing:false,lastError:''}},{upsert:true});
   await M.GeocodeRequestSlot.createIndexes();
   await M.GpsSyncConfiguration.createIndexes();
   await M.VehiclePlan.createIndexes();
   await seedGpsSettings().catch(()=>{});
   await seedAdmin().catch(()=>{});
   try{
    const updatedPlans=await backfillPlanActors(M);
    if(updatedPlans)console.info(`[plans] Backfilled creator/updater details for ${updatedPlans} plan(s)`);
   }catch(error){
    console.error('[plans] Creator/updater backfill failed',error);
   }
  })().catch(err=>{
   initPromise=null;
   throw err;
  });
 }
 return initPromise;
}

app.use(async(req,res,next)=>{
 try{
  await ensureInitialized();
 }catch(err){
  console.error('[DB init error]',err.message);
  if(req.path.startsWith('/api/')||req.path.startsWith('/uploads/')||req.path.startsWith('/share/')){
   return res.status(503).json({error:'Database temporarily unavailable'});
  }
 }
 next();
});

async function getGpsSyncStatus(now=new Date()){
 const [lastCycle,lastSuccessfulSync,lastSuccessfulAutoSync,lastManualSync,lastAutoSync,activeLock,gpsData,syncConfig,persistedStatus]=await Promise.all([
  M.SyncLog.findOne({finishedAt:{$exists:true}}).sort({finishedAt:-1}).lean(),
  M.SyncLog.findOne({success:true,finishedAt:{$exists:true}}).sort({finishedAt:-1}).lean(),
  M.SyncLog.findOne({type:'auto',success:true}).sort({finishedAt:-1}).lean(),
  M.SyncLog.findOne({type:'manual'}).sort({finishedAt:-1}).lean(),
  M.SyncLog.findOne({type:'auto',finishedAt:{$exists:true}}).sort({finishedAt:-1}).lean(),
  M.GpsSyncLock.findOne({
   key:GPS_SYNC_LOCK_KEY,lockUntil:{$gt:now},
   $or:[
    {startedAt:{$gt:new Date(now.getTime()-GPS_SYNC_LOCK_TTL_MS)}},
    {startedAt:{$exists:false},acquiredAt:{$gt:new Date(now.getTime()-GPS_SYNC_LOCK_TTL_MS)}}
   ]
  }).lean(),
  M.VehicleLiveStatus.findOne({provider:{$in:GPS_PROVIDERS},syncedAt:{$exists:true}}).sort({syncedAt:-1}).select('syncedAt').lean(),
  M.GpsSyncConfiguration.findOne({key:GPS_SYNC_CONFIG_KEY}).lean(),
  M.SyncStatus.findOne({key:SYNC_STATUS_KEY}).lean()
 ]);
 const startedAt=new Date(persistedStatus?.syncStartedAt||0).getTime();
 const staleSync=isGpsSyncStale(persistedStatus?.syncStartedAt,now);
 const active=!staleSync&&(
  Boolean(persistedStatus?.isSyncing&&startedAt<=now.getTime())||Boolean(activeLock)
 );
 const lastCycleErrors=Object.entries(lastCycle?.result||{})
  .filter(([provider,entry])=>GPS_PROVIDERS.includes(provider)&&Array.isArray(entry?.errors))
  .flatMap(([provider,entry])=>entry.errors.map(error=>({provider,...error})));
 const failureMessage=persistedStatus?.lastError||lastCycle?.result?.message||
  lastCycle?.result?.error||'';
 const status=active?'Sync In Progress':lastCycle?.status==='Skipped'?'Sync Skipped':lastCycle
  ?lastCycle.success?'Sync Successful':'Sync Failed'
  :autoSyncActive?'Scheduler Active':'Scheduler Inactive';
 const persistedLastSyncStatus=['Successful','Failed','Token error'].includes(persistedStatus?.lastSyncStatus)
  ?persistedStatus.lastSyncStatus:null;
 return {
  serverTime:now,
  autoSyncActive:syncConfig?.enabled!==false,isSyncing:active,status,
  schedulerStatus:syncConfig?.enabled===false?'disabled':'external',
  schedulerMode:syncConfig?.schedulerMode||null,
  schedulerHeartbeatAt:syncConfig?.schedulerHeartbeatAt||null,
  lastAutoExecutionAt:syncConfig?.lastExecutionAt||lastAutoSync?.finishedAt||null,
  syncIntervalMinutes:15,
  nextAutoSyncAt:!process.env.VERCEL&&localGpsSchedulerNextAt
   ?localGpsSchedulerNextAt
   :(persistedStatus?.lastSuccessfulSyncAt||lastSuccessfulSync?.finishedAt)
    ?new Date(new Date(persistedStatus?.lastSuccessfulSyncAt||lastSuccessfulSync.finishedAt).getTime()+GPS_SYNC_INTERVAL_MS)
    :getNextScheduledSyncAt(now),
  lastSuccessfulSyncAt:persistedStatus?.lastSuccessfulSyncAt||lastSuccessfulSync?.finishedAt||null,
  lastSuccessfulAutoSyncAt:syncConfig?.lastSuccessfulAt||lastSuccessfulAutoSync?.finishedAt||null,
  lastManualSyncAt:lastManualSync?.finishedAt||lastManualSync?.startedAt||null,
  lastSyncAt:persistedStatus?.lastSyncAt||lastCycle?.finishedAt||lastCycle?.startedAt||null,
  lastSyncType:persistedStatus?.lastSyncType||lastCycle?.type?.toUpperCase()||null,
  lastSyncStatus:persistedLastSyncStatus||
   (lastCycle&&lastCycle.status!=='Skipped'
    ?lastCycle.success?'Successful':'Failed'
    :null),
  lastSyncSuccess:typeof lastCycle?.success==='boolean'?lastCycle.success:null,
  lastSyncStartedAt:lastCycle?.startedAt||null,
  lastSyncFinishedAt:lastCycle?.finishedAt||null,
  lastSyncTotalVehicles:lastCycle?.totalRegisteredVehicles||0,
  lastSyncSuccessfulVehicles:lastCycle?.successfulVehicles||0,
  lastSyncFailedVehicles:lastCycle?.failedVehicles||0,
  lastError:failureMessage,
  totalVehiclesSynced:lastCycle?.result?.totalVehiclesSynced||0,
  failedVehicleCount:lastCycle?.result?.failedVehicleCount||0,
  lastSyncSummary:lastCycle?.result?.syncSummary||null,
  gpsDataLastUpdated:gpsData?.syncedAt||null,
  lastCycleErrors:lastCycleErrors.slice(0,20),
  lastCycleGeofenceError:lastCycle?.result?.geofenceError||null,
  lastCycleSuccess:lastCycle?.success??null,
  lastCycleType:lastCycle?.type||null
 };
}

function publicGpsSyncStatus(status,now=new Date()){
 const intervalMs=GPS_SYNC_INTERVAL_MS;
 const lastSyncAt=status?.lastSyncAt||null;
 const lastSuccessfulSyncAt=status?.lastSuccessfulSyncAt||null;
 const nextSyncAt=status?.nextAutoSyncAt||(
  lastSuccessfulSyncAt
   ?new Date(new Date(lastSuccessfulSyncAt).getTime()+intervalMs)
   :getNextScheduledSyncAt(now)
 );
 const summary=status?.lastSyncSummary||{};
 return {
  isSyncing:Boolean(status?.isSyncing),
  lastSyncAt,
  lastSyncStatus:status?.lastSyncStatus==='Token error'
   ?'Failed':status?.lastSyncStatus||null,
  lastSuccessfulSyncAt,
  lastAttemptAt:status?.lastAttemptAt||null,
  lastError:status?.lastError
   ?'GPS sync failed. Check the provider status on GPS Track.':'',
  syncDelayed:isGpsSyncDelayed(lastSuccessfulSyncAt,now),
  lastManualSyncAt:status?.lastManualSyncAt||null,
  totalVehiclesSynced:Number(status?.totalVehiclesSynced)||0,
  failedVehicleCount:Number(status?.failedVehicleCount)||0,
  gpsDataLastUpdated:status?.gpsDataLastUpdated||null,
  nextSyncAt,
  syncSummary:{
   activeRegisteredVehicles:Number(summary.activeRegisteredVehicles)||0,
   successfullySyncedVehicles:Number(summary.successfullySyncedVehicles)||0,
   activeVehiclesWithoutGpsData:Number(summary.activeVehiclesWithoutGpsData)||0,
   inactiveVehiclesSkipped:Number(summary.inactiveVehiclesSkipped)||0,
   unregisteredGpsRecordsIgnored:Number(summary.unregisteredGpsRecordsIgnored)||0,
   actualErrors:Number(summary.actualErrors)||0
  },
  serverTime:now
 };
}

function publicSyncResponse(result){
 const summary=result?.result?.syncSummary||{};
 return {
  started:result?.started!==false,
  success:Boolean(result?.success),
  finishedAt:result?.finishedAt||null,
  totalVehiclesSynced:Number(result?.totalVehiclesSynced)||0,
  failedVehicleCount:Number(result?.failedVehicleCount)||0,
  syncSummary:{
   activeRegisteredVehicles:Number(summary.activeRegisteredVehicles)||0,
   successfullySyncedVehicles:Number(summary.successfullySyncedVehicles)||0,
   activeVehiclesWithoutGpsData:Number(summary.activeVehiclesWithoutGpsData)||0,
   inactiveVehiclesSkipped:Number(summary.inactiveVehiclesSkipped)||0,
   unregisteredGpsRecordsIgnored:Number(summary.unregisteredGpsRecordsIgnored)||0,
   actualErrors:Number(summary.actualErrors)||0
  },
  message:result?.started===false
   ?'A GPS synchronization is already running'
   :result?.success?'GPS synchronization completed':'GPS synchronization did not complete'
 };
}

async function recoverStaleGpsSyncRuns(now=new Date()){
 const staleBefore=new Date(now.getTime()-GPS_SYNC_LOCK_TTL_MS);
 const recoveryMessage='GPS sync run timed out; stale run recovered';
 await Promise.all([
  M.GpsSyncRun.updateMany({
   status:'running',startedAt:{$lt:staleBefore}
  },{$set:{
   status:'failed',finishedAt:now,lastError:recoveryMessage,errorCount:1
  }}),
  M.SyncStatus.updateOne({
   key:SYNC_STATUS_KEY,isSyncing:true,syncStartedAt:{$lt:staleBefore}
  },{$set:{
   isSyncing:false,lastSyncAt:now,lastSyncStatus:'Failed',lastError:recoveryMessage,
   lastStatus:'failed',lastErrorMessage:recoveryMessage,errorCount:1
  }})
 ]);
}

async function acquireGpsSyncLock(owner,now,type){
 try{
  const lock=await M.GpsSyncLock.findOneAndUpdate({
   key:GPS_SYNC_LOCK_KEY,
   $or:[
    {lockUntil:{$lte:now}},
    {lockUntil:{$exists:false}},
    {startedAt:{$lte:new Date(now.getTime()-GPS_SYNC_LOCK_TTL_MS)}},
    {startedAt:{$exists:false},acquiredAt:{$lte:new Date(now.getTime()-GPS_SYNC_LOCK_TTL_MS)}}
   ]
  },{$set:{owner,type,startedAt:now,acquiredAt:now,lockUntil:new Date(now.getTime()+GPS_SYNC_LOCK_TTL_MS)}},
  {upsert:true,returnDocument:'after'});
  return lock?.owner===owner;
 }catch(error){
  if(error.code===11000)return false;
  throw error;
 }
}

async function logSkippedSync(type,reason,at=new Date(),triggerSource='internal-scheduler'){
 const finishedAt=new Date();
 await Promise.all([
  M.SyncLog.create({
   type,startedAt:at,finishedAt,result:{reason},success:false,status:'Skipped',
   errorDetails:[{message:reason}]
  }),
  M.GpsSyncRun.create({
   startedAt:at,finishedAt,status:'skipped',lastError:reason,
   syncedCount:0,skippedCount:1,errorCount:0,triggerSource
  }),
  M.SyncStatus.updateOne({key:SYNC_STATUS_KEY},{$set:{lastAttemptAt:at}})
 ]);
 return {started:false,reason,finishedAt};
}

async function runSync(type='manual',options={}){
 const attemptedAt=new Date();
 const normalizedType=String(type).toLowerCase()==='auto'?'auto':'manual';
 const statusType=normalizedType.toUpperCase();
 const triggerSource=String(options.triggerSource||(
  normalizedType==='auto'?'internal-scheduler':'manual'
 )).trim();
 const owner=crypto.randomUUID();
 let lockAcquired=false,statusAcquired=false;
 let runRecord=null;
 let cycleStartedAt=attemptedAt,cycleFinishedAt=null,cycleSucceeded=false;
 let cycleFailureMessage='';
 let finalProviderResults={};
 const gpsPersistences={};
 let registeredVehicleCount=0,synchronizedVehicleCount=0,failedVehicleCountForLog=0;
 const activeRegistryNumbers=new Set();
 const reportedActiveNumbers=new Set();
 const inactiveVehicleNumbersSkipped=new Set();
 const unregisteredGpsNumbersIgnored=new Set();
 let unidentifiedGpsRecordsIgnored=0;
 let actualSyncErrorCount=0;
 try{
  const existingStatus=await M.SyncStatus.findOne({key:SYNC_STATUS_KEY}).lean();
  if(existingStatus?.isSyncing&&isGpsSyncStale(existingStatus.syncStartedAt,attemptedAt)){
   const staleMessage='Previous GPS synchronization exceeded the maximum run time';
   await M.SyncStatus.updateOne({
    key:SYNC_STATUS_KEY,isSyncing:true,syncStartedAt:existingStatus.syncStartedAt
   },{$set:{
    isSyncing:false,lastSyncAt:attemptedAt,lastSyncStatus:'Failed',lastError:staleMessage
   }});
   await M.GpsSyncLock.deleteOne({
    key:GPS_SYNC_LOCK_KEY,
    $or:[
     {lockUntil:{$lte:attemptedAt}},
     {startedAt:{$lte:new Date(attemptedAt.getTime()-GPS_SYNC_LOCK_TTL_MS)}},
     {startedAt:{$exists:false},acquiredAt:{$lte:new Date(attemptedAt.getTime()-GPS_SYNC_LOCK_TTL_MS)}}
    ]
   });
   console.error('[gps-sync] Stale sync lock cleared',{startedAt:existingStatus.syncStartedAt});
  }
  const statusLock=await M.SyncStatus.findOneAndUpdate({
   key:SYNC_STATUS_KEY,
   $or:[
    {isSyncing:{$ne:true}},
    {syncStartedAt:{$lte:new Date(attemptedAt.getTime()-GPS_SYNC_LOCK_TTL_MS)}}
   ]
  },{$set:{
   isSyncing:true,syncStartedAt:attemptedAt,lastAttemptAt:attemptedAt,
   lastSyncType:statusType,lastError:''
  }},
  {returnDocument:'after'});
  if(!statusLock)return await logSkippedSync(normalizedType,'Sync already running',attemptedAt,triggerSource);
  statusAcquired=true;
  lockAcquired=await acquireGpsSyncLock(owner,attemptedAt,normalizedType);
  if(!lockAcquired){
   await M.SyncStatus.updateOne({key:SYNC_STATUS_KEY,syncStartedAt:attemptedAt},{$set:{isSyncing:false}});
   statusAcquired=false;
   return await logSkippedSync(normalizedType,'Another backend instance is running GPS sync',attemptedAt,triggerSource);
  }
  if(typeof options.onStarted==='function')options.onStarted();
  console.info('[gps-sync] Cron sync started',{
   startedAt:attemptedAt.toISOString(),triggerSource
  });
  await M.SyncStatus.updateOne({key:SYNC_STATUS_KEY,syncStartedAt:attemptedAt},{$set:{
  lastRunAt:attemptedAt,lastStatus:'running',lastErrorMessage:'',syncedCount:0,
  skippedCount:0,errorCount:0,triggerSource
  }});
  runRecord=await M.GpsSyncRun.create({
  startedAt:attemptedAt,status:'running',lastError:'',syncedCount:0,
  skippedCount:0,errorCount:0,triggerSource
  });
  const startedAt=new Date();
  cycleStartedAt=startedAt;
  const registryReadStartedAt=Date.now();
  let registryRows=await M.Vehicle.find({})
   .select('vehicleNumber normalizedVehicleNumber gpsLink gpsProviders status updatedAt createdAt providerVehicleId vehicleId deviceId imei').lean();
  let registryVehicles=uniqueRegistryVehicles(registryRows);
  let activeVehicles=registryVehicles.filter(vehicle=>vehicle.status==='Active');
  registeredVehicleCount=activeVehicles.length;
  const savedProviderSettings=await M.GpsSetting.find({provider:{$in:GPS_PROVIDERS}}).lean();
  const providerSettingsByName=new Map(savedProviderSettings.map(setting=>[setting.provider,setting]));
  console.info('[gps-sync] step completed',{
   step:'registry and provider settings reads',durationMs:Date.now()-registryReadStartedAt,
   registeredVehicles:activeVehicles.length
  });
  const synchronizedRegisteredNumbers=new Set();
  const synchronizedNumbersByProvider=new Map();
  const result={};
  const providers=[
   {name:'Wheelseye',fetch:()=>wheelseyeService.fetchLive()},
   {name:'FleetX',fetch:()=>fleetxService.fetchLive({timeoutMs:3500})}
  ];
  const eligibleRegistryNumbersByProvider=new Map();
  for(const provider of providers){
   if(providerSettingsByName.get(provider.name)?.enabled===false)continue;
   console.info('[gps-sync] request started',{type:normalizedType,provider:provider.name});
  }
  const providerSettlements=await Promise.allSettled(providers.map(async provider=>{
   const settings=providerSettingsByName.get(provider.name);
   if(settings?.enabled===false)return {skipped:true};
   const stepStartedAt=Date.now();
   try{
    const response=await provider.fetch();
    console.info('[gps-sync] step completed',{
     step:`${provider.name} fetch`,durationMs:Date.now()-stepStartedAt
    });
    return {response};
   }catch(error){
    console.error('[gps-sync] step failed',{
     step:`${provider.name} fetch`,durationMs:Date.now()-stepStartedAt,
     error:error.message,stack:error.stack||'No stack available'
    });
    throw error;
   }
  }));
  const providerResponsesByName=new Map(providers.map((provider,index)=>{
   const settled=providerSettlements[index];
   return [provider.name,settled.status==='fulfilled'
    ?settled.value
    :{error:settled.reason}];
  }));
  const registryRefreshStartedAt=Date.now();
  registryRows=await M.Vehicle.find({})
   .select('vehicleNumber normalizedVehicleNumber gpsLink gpsProviders status updatedAt createdAt providerVehicleId vehicleId deviceId imei').lean();
  registryVehicles=uniqueRegistryVehicles(registryRows);
  activeVehicles=registryVehicles.filter(vehicle=>vehicle.status==='Active');
  activeRegistryNumbers.clear();
  for(const vehicle of activeVehicles){
   const number=normalizeNumber(vehicle.vehicleNumber);
   if(number)activeRegistryNumbers.add(number);
  }
  registeredVehicleCount=activeRegistryNumbers.size;
  console.info('[gps-sync] step completed',{
   step:'registry refresh',durationMs:Date.now()-registryRefreshStartedAt,
   registeredVehicles:activeRegistryNumbers.size
  });
  for(const p of providers){
   if(Date.now()-attemptedAt.getTime()>GPS_SYNC_LOCK_TTL_MS){
    throw new Error('GPS sync exceeded the 5-minute lock lifetime');
   }
   const providerSettings=providerSettingsByName.get(p.name);
   const registered=activeVehicles.filter(vehicle=>vehicleHasProvider(vehicle,p.name));
   const vehiclesByNumber=new Map(registered.map(vehicle=>[normalizeNumber(vehicle.vehicleNumber),vehicle]));
   const registeredNumbers=registered.map(vehicle=>normalizeNumber(vehicle.vehicleNumber));
   const providerActiveNumbers=new Set(registeredNumbers);
   const providerSynchronizedNumbers=new Set();
   synchronizedNumbersByProvider.set(p.name,providerSynchronizedNumbers);
   const eligibleRegistryNumbers=new Set(registeredNumbers);
   eligibleRegistryNumbersByProvider.set(p.name,eligibleRegistryNumbers);
   const liveReadStartedAt=Date.now();
   const existingLiveRows=registeredNumbers.length
    ?await M.VehicleLiveStatus.find({
     vehicleNumber:{$in:registeredNumbers.map(vehicleNumberRegex)}
    }).lean()
    :[];
   const existingLiveByNumber=new Map(existingLiveRows.map(record=>[
    normalizeNumber(record.normalizedVehicleNumber||record.vehicleNumber),record
   ]));
   console.info('[gps-sync] step completed',{
    step:`${p.name} existing GPS read`,durationMs:Date.now()-liveReadStartedAt,
    vehicles:existingLiveRows.length
   });
   const liveOperations=[],historyOperations=[],vehicleOperations=[],addressLookupRows=[];
   const errorDetails=[];
   let receivedActiveCount=0,syncedActiveCount=0,unavailableActiveCount=registered.length;
   let apiVehiclesReceived=0,matchedCount=0,updatedCount=0;
   let inactiveSkippedCount=0,unregisteredIgnoredCount=0;
   const providerResult={enabled:providerSettings?.enabled!==false,ok:false,status:'failed',
    returnedVehicles:0,validRecords:0,rejected:{},reason:'',actualErrorCount:0};
   if(providerSettings?.enabled===false){
    const disabledAt=new Date();
    await M.GpsProviderStatus.findOneAndUpdate({provider:p.name},{$set:{
     status:'Disabled',lastAttemptTime:disabledAt,vehicleCount:registered.length,
     vehiclesReceived:0,vehiclesNotResponding:registered.length,syncErrors:0,
     inactiveVehiclesSkipped:0,unregisteredRecordsIgnored:0,
     lastErrorMessage:'',lastErrorCode:null,lastErrorTime:null
    }},{upsert:true});
    await M.GpsSetting.updateOne({provider:p.name},{$set:{
     lastSyncStatus:'Disabled',lastSyncError:'',lastSyncedAt:disabledAt
    }});
    providerResult.ok=true;
    providerResult.status='disabled';
    providerResult.reason='provider disabled';
    providerResult.syncSummary={
     activeRegisteredVehicles:registered.length,successfullySyncedVehicles:0,
     activeVehiclesWithoutGpsData:registered.length,inactiveVehiclesSkipped:0,
     unregisteredGpsRecordsIgnored:0,actualErrors:0
    };
    result[p.name]={
     status:'Disabled',count:0,syncedCount:0,failedCount:registered.length,
     actualErrorCount:0,syncSummary:providerResult.syncSummary,message:'Provider is disabled'
    };
    console.info(`${p.name==='FleetX'?'FleetX':'WheelsEye'}: sync disabled`);
    finalProviderResults[p.name]=providerResult;
    continue;
   }
   try{
    const fetched=providerResponsesByName.get(p.name);
    if(fetched?.error)throw fetched.error;
    const response=fetched?.response;
    const mapped=mapProviderPayload(response.data,p.name,{
     now:startedAt,
     ...(p.name==='FleetX'
      ?{resolveVehicleNumber:createFleetxVehicleNumberResolver(registryVehicles)}
      :{})
    });
    if(p.name==='FleetX'&&!fleetxLiveShapeLogged&&mapped.sampleRecord){
     console.info('[FleetX] live record shape',{
      fields:Object.fromEntries(Object.entries(mapped.sampleRecord).map(([key,value])=>[
       key,value===null?'null':Array.isArray(value)?'array':typeof value
      ]))
     });
     fleetxLiveShapeLogged=true;
    }
    if(!mapped.validResponse)throw new Error(`${p.name} response did not contain a vehicle records list`);
    apiVehiclesReceived=mapped.received;
    const rows=p.name==='FleetX'
     ?resolveFleetxVehicleNumbers(mapped.records,registryVehicles)
     :mapped.records;
    providerResult.ok=true;
    providerResult.returnedVehicles=mapped.received;
    providerResult.validRecords=rows.length;
    providerResult.rejected=mapped.rejected;
    console.error('[gps-sync] records received',{
     provider:p.name,received:mapped.received,valid:rows.length,rejected:mapped.rejected
    });
    const currentRows=rows.filter(row=>{
     const gpsTime=new Date(row.gpsTime);
     return Number.isFinite(gpsTime.getTime())&&gpsTime<=startedAt;
    });
    const partition=partitionProviderRecords({
     records:currentRows,vehicles:registryVehicles,providerName:p.name,
     isLinked:vehicle=>vehicleHasProvider(vehicle,p.name)
    });
    for(const number of partition.inactiveVehicleNumbers)inactiveVehicleNumbersSkipped.add(number);
    for(const number of partition.unregisteredVehicleNumbers)unregisteredGpsNumbersIgnored.add(number);
    for(const number of partition.eligibleRecords.map(row=>normalizeNumber(row.vehicleNumber))){
     reportedActiveNumbers.add(number);
    }
    unidentifiedGpsRecordsIgnored+=partition.unidentifiedRecordCount;
    const providerNotLinkedNumbers=new Set(partition.providerNotLinkedVehicleNumbers);
    if(partition.inactiveVehicleNumbers.size||partition.unregisteredVehicleNumbers.size||
     partition.providerNotLinkedVehicleNumbers.size||partition.duplicateRecordCount||
     partition.unidentifiedRecordCount){
     console.warn('[gps-sync] classified provider GPS records',{
      provider:p.name,
      inactiveVehiclesSkipped:partition.inactiveVehicleNumbers.size,
      unregisteredRecordsIgnored:partition.unregisteredVehicleNumbers.size,
      providerNotLinkedRecords:partition.providerNotLinkedVehicleNumbers.size,
      duplicateRecordsIgnored:partition.duplicateRecordCount,
      unidentifiedRecordsIgnored:partition.unidentifiedRecordCount,
      unregisteredVehicleNumbers:[...partition.unregisteredVehicleNumbers].slice(0,10)
     });
    }
    if(p.name==='FleetX'&&partition.unregisteredVehicleNumbers.size){
     const latestUnregisteredByNumber=new Map();
     for(const row of currentRows){
      const number=normalizeNumber(row.vehicleNumber);
      if(!partition.unregisteredVehicleNumbers.has(number))continue;
      const previous=latestUnregisteredByNumber.get(number);
      if(!previous||new Date(row.gpsTime)>new Date(previous.gpsTime)){
       latestUnregisteredByNumber.set(number,row);
      }
     }
     const unregisteredNumbers=[...latestUnregisteredByNumber.keys()];
     const existingUnregisteredRows=await M.VehicleLiveStatus.find({
      normalizedVehicleNumber:{$in:unregisteredNumbers}
     }).lean();
     const existingUnregisteredByNumber=new Map(existingUnregisteredRows.map(record=>[
      normalizeNumber(record.normalizedVehicleNumber||record.vehicleNumber),record
     ]));
     for(const row of latestUnregisteredByNumber.values()){
      const number=normalizeNumber(row.vehicleNumber);
      const existing=existingUnregisteredByNumber.get(number)||null;
      if(existing&&existing.provider!=='FleetX')continue;
      if(existing?.gpsTime&&new Date(existing.gpsTime)>row.gpsTime)continue;
      const coordinatesChanged=!existing||
       Number(existing.lat)!==Number(row.lat)||Number(existing.lng)!==Number(row.lng);
      const providerLocation=coordinatesChanged?{
       ...(row.providerFields||{}),readableLocation:row.providerAddress||null,
       provider:'Provider',addressLat:row.lat,addressLng:row.lng,
       addressIsCurrent:Boolean(row.providerAddress)
      }:existing;
      const doc={...row,...addressFields(providerLocation),
       normalizedVehicleNumber:number,unregistered:true,stale:false,
       lastGoodTime:row.gpsTime,syncedAt:new Date()};
      delete doc.providerAddress;
      delete doc.providerFields;
      liveOperations.push({updateOne:{
       filter:existing?{_id:existing._id}:{normalizedVehicleNumber:number},
       update:{$set:doc},upsert:!existing
      }});
     }
    }
    const saved=await persistMatchedRecords({
     records:partition.eligibleRecords,vehiclesByNumber,providerName:p.name,
     isLinked:vehicle=>vehicleHasProvider(vehicle,p.name),
     persistRecord:async(row,vehicle)=>{
      if(Date.now()-attemptedAt.getTime()>GPS_SYNC_LOCK_TTL_MS){
       throw new Error('GPS sync exceeded the 5-minute lock lifetime');
      }
      const rowNumber=normalizeNumber(row.vehicleNumber);
      const existing=existingLiveByNumber.get(rowNumber)||null;
     const previous=existing?.provider===p.name?existing:null;
     const current=vehicle;
     const currentNumber=normalizeNumber(current?.vehicleNumber);
     if(!current){
      providerActiveNumbers.delete(rowNumber);
      activeRegistryNumbers.delete(rowNumber);
      eligibleRegistryNumbers.delete(rowNumber);
      unregisteredGpsNumbersIgnored.add(rowNumber);
      reportedActiveNumbers.delete(rowNumber);
      registeredVehicleCount=activeRegistryNumbers.size;
      return false;
     }
     if(current.status!=='Active'){
      providerActiveNumbers.delete(rowNumber);
      activeRegistryNumbers.delete(rowNumber);
      eligibleRegistryNumbers.delete(rowNumber);
      inactiveVehicleNumbersSkipped.add(rowNumber);
      reportedActiveNumbers.delete(rowNumber);
      registeredVehicleCount=activeRegistryNumbers.size;
      return false;
     }
     if(currentNumber!==rowNumber){
      providerActiveNumbers.delete(rowNumber);
      activeRegistryNumbers.delete(rowNumber);
      eligibleRegistryNumbers.delete(rowNumber);
      if(vehicleHasProvider(current,p.name)){
       providerActiveNumbers.add(currentNumber);
       eligibleRegistryNumbers.add(currentNumber);
      }
      activeRegistryNumbers.add(currentNumber);
      unregisteredGpsNumbersIgnored.add(rowNumber);
      reportedActiveNumbers.delete(rowNumber);
      registeredVehicleCount=activeRegistryNumbers.size;
      return false;
     }
     if(!vehicleHasProvider(current,p.name)){
      providerActiveNumbers.delete(rowNumber);
      eligibleRegistryNumbers.delete(rowNumber);
      providerNotLinkedNumbers.add(rowNumber);
      reportedActiveNumbers.delete(rowNumber);
      return false;
     }
     const previousGpsTime=previous?.gpsTime?new Date(previous.gpsTime):null;
     if(previousGpsTime&&previousGpsTime>row.gpsTime){
      errorDetails.push({message:'Newer stored GPS data was kept'});
      throw new Error('Newer stored GPS data was kept');
     }
     const coordinatesChanged=!previous||
      Number(previous.lat)!==Number(row.lat)||Number(previous.lng)!==Number(row.lng);
     const syncedAt=new Date();
     const providerLocation=coordinatesChanged?{
       ...(row.providerFields||{}),
       readableLocation:row.providerAddress||null,
       provider:'Provider',addressLat:row.lat,addressLng:row.lng,
       addressIsCurrent:Boolean(row.providerAddress)
      }:previous;
     const doc={...row,...addressFields(providerLocation),
       normalizedVehicleNumber:rowNumber,unregistered:false,stale:false,
      lastGoodTime:row.gpsTime,syncedAt};
     delete doc.providerAddress;
     delete doc.providerFields;
     liveOperations.push({updateOne:{
      filter:existing?{_id:existing._id}:{normalizedVehicleNumber:rowNumber},
      update:{$set:doc},upsert:!existing
     }});
     if(current._id){
      const metadata={
       providerCode:row.providerCode||providerCode(p.name),
       ...(p.name==='FleetX'?{
       providerVehicleId:row.providerVehicleId||undefined,
       vehicleId:row.vehicleId??undefined,
       deviceId:row.deviceId?String(row.deviceId):undefined,
       imei:row.imei?String(row.imei):undefined,
       vehicleName:row.vehicleName||undefined,
       vehicleMake:row.vehicleMake||undefined,
       vehicleModel:row.vehicleModel||undefined,
       fuelType:row.fuelType||undefined
       }:{})
      };
      for(const key of Object.keys(metadata)){
       if(metadata[key]===undefined)delete metadata[key];
      }
      if(Object.keys(metadata).length){
       vehicleOperations.push({updateOne:{
        filter:{_id:current._id,status:'Active'},update:{$set:metadata}
       }});
      }
     }
     historyOperations.push({updateOne:{
      filter:{vehicleNumber:row.vehicleNumber,gpsTime:row.gpsTime,provider:row.provider},
      update:{$setOnInsert:{vehicle:row.vehicleNumber,vehicleNumber:row.vehicleNumber,lat:row.lat,lng:row.lng,
       ...addressFields(providerLocation),providerVehicleId:row.providerVehicleId||undefined,
       vehicleId:row.vehicleId??undefined,vehicleName:row.vehicleName,
       vehicleMake:row.vehicleMake,vehicleModel:row.vehicleModel,fuelType:row.fuelType,
       deviceId:row.deviceId,imei:row.imei,driverName:row.driverName,driverNumber:row.driverNumber,
       totalOdometer:row.totalOdometer,fuel:row.fuel,currentStatus:row.currentStatus,
       lastUpdatedAt:row.lastUpdatedAt,lastStatusTime:row.lastStatusTime,
       providerCode:row.providerCode,providerAttributes:row.providerAttributes,
       vehicleStatus:row.vehicleStatus,
       speed:row.speed,ignition:row.ignition,ignitionStatus:row.ignitionStatus,
       gpsTime:row.gpsTime,provider:row.provider,syncedAt}},upsert:true
     }});
     if(coordinatesChanged)addressLookupRows.push(row);
     synchronizedRegisteredNumbers.add(rowNumber);
     providerSynchronizedNumbers.add(rowNumber);
     synchronizedVehicleCount=synchronizedRegisteredNumbers.size;
     }
    });
    gpsPersistences[p.name]=saved;
    const writeStartedAt=Date.now();
    try{
     if(liveOperations.length){
      await Promise.all([
       M.VehicleLiveStatus.bulkWrite(liveOperations,{ordered:false}),
       M.VehicleLocationHistory.bulkWrite(historyOperations,{ordered:false}),
       ...(vehicleOperations.length?[M.Vehicle.bulkWrite(vehicleOperations,{ordered:false})]:[])
      ]);
     }
     console.info('[gps-sync] step completed',{
      step:`${p.name} bulk writes`,durationMs:Date.now()-writeStartedAt,
      liveOperations:liveOperations.length,historyOperations:historyOperations.length
     });
    }catch(error){
     console.error('[gps-sync] step failed',{
      step:`${p.name} bulk writes`,durationMs:Date.now()-writeStartedAt,
      operations:liveOperations.length,error:error.message,
      stack:error.stack||'No stack available'
     });
     throw error;
    }
    queueVehicleAddressLookups(addressLookupRows);
    errorDetails.push(...saved.errors);
    matchedCount=saved.receivedNumbers.size;
    updatedCount=saved.savedNumbers.size;
    console.error('[gps-sync] matched records',{
     provider:p.name,matched:saved.receivedNumbers.size,mismatches:saved.vehicleNumberMismatches
    });
    console.error('[gps-sync] saved records',{
     provider:p.name,saved:saved.savedNumbers.size,errors:saved.saveErrors
    });
    if(Date.now()-attemptedAt.getTime()>GPS_SYNC_LOCK_TTL_MS){
     throw new Error('GPS sync exceeded the 5-minute lock lifetime');
    }
    if(saved.vehicleNumberMismatches){
     providerResult.rejected['vehicle number mismatch']=saved.vehicleNumberMismatches;
    }
    for(const number of saved.skippedNumbers){
     if(!reportedActiveNumbers.has(number))continue;
     reportedActiveNumbers.delete(number);
    }
    const syncedNumbers=saved.savedNumbers;
    const receivedRegistered=saved.receivedNumbers;
    const receivedAssignedNumbers=registeredNumbers.filter(number=>receivedRegistered.has(number));
    receivedActiveCount=receivedAssignedNumbers.length;
    syncedActiveCount=syncedNumbers.size;
    unavailableActiveCount=Math.max(
     0,[...providerActiveNumbers].filter(number=>!receivedRegistered.has(number)).length
    );
    inactiveSkippedCount=inactiveVehicleNumbersSkipped.size;
    unregisteredIgnoredCount=unregisteredGpsNumbersIgnored.size;
    for(const number of receivedAssignedNumbers)reportedActiveNumbers.add(number);
    const updatedNumbers=[...syncedNumbers];
    if(updatedNumbers.length){
     await M.VehicleLiveStatus.updateMany({vehicleNumber:{$in:updatedNumbers},provider:p.name},{$set:{stale:false}});
    }
    const completedAt=new Date();
    const failedCount=unavailableActiveCount;
    providerResult.ok=true;
    providerResult.status=saved.saveErrors?'partial':'ok';
    providerResult.actualErrorCount=saved.saveErrors;
    providerResult.reason=saved.saveErrors
     ?`${saved.saveErrors} GPS record(s) could not be saved`:'';
    providerResult.syncSummary={
     activeRegisteredVehicles:providerActiveNumbers.size,
     successfullySyncedVehicles:syncedNumbers.size,
     activeVehiclesWithoutGpsData:unavailableActiveCount,
     inactiveVehiclesSkipped:inactiveSkippedCount,
     unregisteredGpsRecordsIgnored:unregisteredIgnoredCount,
     providerNotLinkedRecordsIgnored:providerNotLinkedNumbers.size,
     duplicateProviderRecordsIgnored:partition.duplicateRecordCount,
     actualErrors:saved.saveErrors
    };
    await M.GpsProviderStatus.findOneAndUpdate({provider:p.name},{$set:{
     status:'Connected',lastAttemptTime:completedAt,lastSuccessTime:completedAt,
     lastErrorMessage:'',lastErrorCode:null,lastErrorTime:null,vehicleCount:providerActiveNumbers.size,
     vehiclesReceived:apiVehiclesReceived,vehiclesNotResponding:failedCount,
     syncErrors:saved.saveErrors,inactiveVehiclesSkipped:inactiveSkippedCount,
     unregisteredRecordsIgnored:unregisteredIgnoredCount,
     apiResponseStatus:response.status||200
    }}, {upsert:true});
    await M.GpsSetting.updateOne({provider:p.name},{$set:{
     lastSyncStatus:'Connected',lastSyncError:'',lastSyncedAt:completedAt
    }});
    console.info(`${p.name==='FleetX'?'FleetX':'WheelsEye'}: ${p.name==='FleetX'?'login OK':'sync OK'}, ${apiVehiclesReceived} vehicles received, ${matchedCount} matched, ${updatedCount} updated`);
    result[p.name]={
     status:'Connected',count:syncedNumbers.size,syncedCount:syncedNumbers.size,
     failedCount,vehiclesReceived:apiVehiclesReceived,
     inactiveVehiclesSkipped:inactiveSkippedCount,
     unregisteredRecordsIgnored:unregisteredIgnoredCount,
     actualErrorCount:saved.saveErrors,syncSummary:providerResult.syncSummary,
     message:providerResult.reason,errors:errorDetails.slice(0,30)
    };
   }catch(e){
    const code=Number(e.response?.status||e.statusCode||0);
    const reason=e.message||e.reason||String(e);
    const message=reason;
    console.error(describeProviderFailure(p.name,message));
    console.error('[gps-sync] Provider synchronization failed',{
     provider:p.name,error:message,stack:e.stack||'No stack available'
    });
    providerResult.ok=false;
    providerResult.status='failed';
    providerResult.reason=reason;
    providerResult.message=message;
    providerResult.actualErrorCount=(providerResult.actualErrorCount||0)+1;
    providerResult.syncSummary={
     activeRegisteredVehicles:providerActiveNumbers.size,
     successfullySyncedVehicles:syncedActiveCount,
     activeVehiclesWithoutGpsData:unavailableActiveCount,
     inactiveVehiclesSkipped:inactiveSkippedCount,
     unregisteredGpsRecordsIgnored:unregisteredIgnoredCount,
     actualErrors:providerResult.actualErrorCount
    };
    try{
     await M.GpsProviderStatus.findOneAndUpdate({provider:p.name},{$set:{
      status:'Error',lastAttemptTime:new Date(),lastErrorMessage:message,
      lastErrorCode:code,lastErrorTime:new Date(),vehicleCount:providerActiveNumbers.size,
      vehiclesReceived:receivedActiveCount,vehiclesNotResponding:unavailableActiveCount,
      syncErrors:providerResult.actualErrorCount,
      inactiveVehiclesSkipped:inactiveSkippedCount,
      unregisteredRecordsIgnored:unregisteredIgnoredCount
     }},{upsert:true});
     await M.GpsSetting.updateOne({provider:p.name},{$set:{
      lastSyncStatus:'Error',lastSyncError:message,lastSyncedAt:new Date()
     }});
     if(p.name==='FleetX'){
      console.warn('[GPS sync] FleetX connection failed',{
       status:'Error',httpStatus:code||null,error:message
      });
     }
    }catch(statusError){
     console.error(`[GPS sync] Could not persist ${p.name} failure status`,{
      message:statusError.message,stack:statusError.stack
     });
    }
    result[p.name]={
     status:'Error',count:syncedActiveCount,syncedCount:syncedActiveCount,
     failedCount:unavailableActiveCount,vehiclesReceived:receivedActiveCount,
     actualErrorCount:providerResult.actualErrorCount,
     inactiveVehiclesSkipped:inactiveSkippedCount,
     unregisteredRecordsIgnored:unregisteredIgnoredCount,
     syncSummary:providerResult.syncSummary,
      message,code,errors:[...errorDetails,{provider:p.name,message,code,stack:e.stack||''}].slice(0,30)
    };
   }finally{
    finalProviderResults[p.name]=providerResult;
   }
  }
  for(const [provider,eligibleNumbers] of eligibleRegistryNumbersByProvider){
   const syncedNumbers=synchronizedNumbersByProvider.get(provider)||new Set();
   const failedVehicleNumbers=[...eligibleNumbers].filter(number=>!syncedNumbers.has(number));
   if(failedVehicleNumbers.length){
    await M.VehicleLiveStatus.updateMany(
    {provider,$or:[
     {normalizedVehicleNumber:{$in:failedVehicleNumbers}},
     {vehicleNumber:{$in:failedVehicleNumbers.map(vehicleNumberRegex)}}
    ]},{$set:{stale:true}}
    );
   }
  }
  const finishedAt=new Date();
  const totalVehiclesSynced=synchronizedRegisteredNumbers.size;
  actualSyncErrorCount=Object.values(finalProviderResults).reduce((total,providerResult)=>
   total+(Number(providerResult?.actualErrorCount)||0),0
  );
  const failedVehicleCount=actualSyncErrorCount;
  const activeVehiclesWithoutGpsData=[...activeRegistryNumbers]
   .filter(number=>!reportedActiveNumbers.has(number)).length;
  const syncSummary={
   activeRegisteredVehicles:activeRegistryNumbers.size,
   successfullySyncedVehicles:totalVehiclesSynced,
   activeVehiclesWithoutGpsData,
   inactiveVehiclesSkipped:inactiveVehicleNumbersSkipped.size,
   unregisteredGpsRecordsIgnored:unregisteredGpsNumbersIgnored.size+unidentifiedGpsRecordsIgnored,
   actualErrors:actualSyncErrorCount
  };
  const aggregateCycleOutcome=(geofenceError=null)=>{
   const entries=Object.entries(finalProviderResults)
    .filter(([,providerResult])=>providerResult?.status!=='skipped')
    .map(([provider,providerResult])=>({
     provider,
     outcome:aggregateSyncOutcome(providerResult,{persistence:gpsPersistences[provider]})
    }));
   const successful=entries.filter(entry=>entry.outcome.success);
   const success=entries.length===0||successful.length>0;
   const errors=entries.filter(entry=>!entry.outcome.success)
    .map(entry=>`${entry.provider}: ${entry.outcome.error||'GPS sync failed'}`);
   const warnings=entries.flatMap(entry=>entry.outcome.warnings
    .map(warning=>`${entry.provider}: ${warning}`));
   if(geofenceError)warnings.push(`Plant/geofence update failed: ${geofenceError}`);
   const error=success?null:errors.join('; ');
   return {
    success,status:success?'Successful':'Failed',error,warnings,
    message:error||(warnings.length?warnings.join('; '):'GPS sync completed')
   };
  };
  const outcome=aggregateCycleOutcome();
  const success=outcome.success;
  cycleFailureMessage=outcome.error||outcome.warnings.join('; ');
  cycleFinishedAt=finishedAt;
  cycleSucceeded=success;
  synchronizedVehicleCount=totalVehiclesSynced;
  failedVehicleCountForLog=failedVehicleCount;
  const summary={
   ...result,totalVehiclesSynced,failedVehicleCount,syncSummary,geofenceError:null,
   status:outcome.status,message:outcome.message,warnings:outcome.warnings
  };
  const errorDetails=Object.entries(result).flatMap(([provider,providerResult])=>
   (Array.isArray(providerResult?.errors)?providerResult.errors:[])
    .map(error=>({provider,...error}))
  );
  const syncLog=await M.SyncLog.create({
   type:normalizedType,startedAt,finishedAt,result:summary,success,
   totalRegisteredVehicles:registeredVehicleCount,
   successfulVehicles:totalVehiclesSynced,failedVehicles:failedVehicleCount,
   status:outcome.status==='Successful'?'Success':outcome.status,
   errorDetails
  });
  const recalculateGeofence=async()=>{
   const geofenceStartedAt=Date.now();
   console.error('[gps-sync] geofence recalculation started',{type:normalizedType});
   let geofenceError=null;
   try{
    await updateGeofence();
   }catch(error){
    geofenceError=error.message||String(error);
    console.error('[gps-sync] geofence recalculation failed',{
     message:geofenceError,stack:error.stack
    });
   }
   const finalOutcome=aggregateCycleOutcome(geofenceError);
   await M.SyncLog.updateOne({_id:syncLog._id},{$set:{
    'result.geofenceError':geofenceError,
    'result.message':finalOutcome.message,
    'result.warnings':finalOutcome.warnings,
    'result.status':finalOutcome.status
   }});
   if(geofenceError){
    await M.SyncStatus.updateOne({
     key:SYNC_STATUS_KEY,lastSyncAt:finishedAt
    },{$set:{lastError:finalOutcome.message}});
   }
   console.error('[gps-sync] geofence recalculation finished',{
    durationMs:Date.now()-geofenceStartedAt,
    warning:Boolean(geofenceError),message:finalOutcome.message
   });
  };
  if(process.env.VERCEL){
   const task=recalculateGeofence().catch(error=>{
    console.error('[gps-sync] deferred geofence task failed',{
     message:error.message,stack:error.stack
    });
   });
   try{waitUntil(task)}
   catch(error){
    console.error('[gps-sync] could not defer geofence recalculation; waiting for completion',{
     message:error.message
    });
    await task;
   }
  }else{
   await recalculateGeofence();
  }
  const skippedCount=syncSummary.inactiveVehiclesSkipped+
   syncSummary.unregisteredGpsRecordsIgnored;
  await M.GpsSyncRun.updateOne({_id:runRecord._id},{$set:{
   finishedAt,status:success?'success':'failed',
   lastError:success?'':outcome.error||outcome.message||'GPS sync failed',
   syncedCount:totalVehiclesSynced,skippedCount,errorCount:failedVehicleCount
  }});
  console.error('[gps-sync] finish',{
   type:normalizedType,durationMs:finishedAt.getTime()-startedAt.getTime(),
   success,totalVehiclesSynced,failedVehicleCount,
   message:outcome.message,warnings:outcome.warnings
  });
  return {
   started:true,startedAt,finishedAt,result:summary,success,
   totalVehiclesSynced,failedVehicleCount,nextAutoSyncAt:success
    ?getNextScheduledSyncAt(finishedAt):getGpsRetryAt(finishedAt),
   message:outcome.message,warnings:outcome.warnings,error:outcome.error
  };
 }catch(error){
  const finishedAt=new Date();
  cycleFinishedAt=finishedAt;
  cycleFailureMessage=error.message||String(error);
  console.error('[gps-sync] synchronization cycle failed',{
   type:normalizedType,owner,message:error.message,stack:error.stack
  });
  try{
   await M.SyncLog.create({
    type:normalizedType,startedAt:attemptedAt,finishedAt,
    result:{error:cycleFailureMessage,message:cycleFailureMessage,warnings:[]},success:false,
    totalRegisteredVehicles:registeredVehicleCount,
    successfulVehicles:synchronizedVehicleCount,
    failedVehicles:Math.max(1,failedVehicleCountForLog),
    status:'Failed',
    errorDetails:[{message:cycleFailureMessage}]
   });
  }catch(logError){
   console.error('[gps-sync] Could not save failed synchronization log',{
    type,message:logError.message,stack:logError.stack
   });
  }
  const failedRunUpdate={
   finishedAt,status:'failed',lastError:cycleFailureMessage||'GPS sync failed',
   syncedCount:synchronizedVehicleCount,
   skippedCount:inactiveVehicleNumbersSkipped.size+
    unregisteredGpsNumbersIgnored.size+unidentifiedGpsRecordsIgnored,
   errorCount:Math.max(1,failedVehicleCountForLog,actualSyncErrorCount)
  };
  try{
   if(runRecord){
    await M.GpsSyncRun.updateOne({_id:runRecord._id},{$set:failedRunUpdate});
   }else{
    await M.GpsSyncRun.create({
     startedAt:attemptedAt,triggerSource,...failedRunUpdate
    });
   }
  }catch(logError){
   console.error('[gps-sync] Could not save failed run history',{
    type,message:logError.message,stack:logError.stack
   });
  }
  throw error;
 }finally{
  if(statusAcquired){
   try{
    const finishedAt=cycleFinishedAt||new Date();
    const tokenError=!cycleSucceeded&&/WheelsEye returned HTTP (401|403)|access token.*(?:invalid|expired)|WHEELSEYE_API_TOKEN/i
     .test(`${finalProviderResults.Wheelseye?.reason||''} ${cycleFailureMessage}`);
    const finalStatus=cycleSucceeded?'Successful':tokenError?'Token error':'Failed';
    await M.SyncStatus.updateOne({key:SYNC_STATUS_KEY,syncStartedAt:attemptedAt},{$set:{
     isSyncing:false,lastSyncAt:finishedAt,lastSyncType:statusType,lastSyncStatus:finalStatus,
     lastError:cycleFailureMessage,
     lastRunAt:cycleStartedAt,lastStatus:cycleSucceeded?'success':tokenError?'token_error':'failed',
     lastErrorMessage:cycleFailureMessage,
     ...(cycleSucceeded?{lastSuccessfulSyncAt:finishedAt}:{}),
     syncedCount:synchronizedVehicleCount,
     skippedCount:inactiveVehicleNumbersSkipped.size+
      unregisteredGpsNumbersIgnored.size+unidentifiedGpsRecordsIgnored,
     errorCount:Math.max(failedVehicleCountForLog,actualSyncErrorCount),
     triggerSource,
     ...(normalizedType==='auto'?{lastAutoSyncAt:finishedAt}:{})
    }});
    await M.SyncStatus.collection.updateOne(
     {key:SYNC_STATUS_KEY,syncStartedAt:attemptedAt},{$unset:{providerResults:''}}
    );
   }catch(error){
    console.error('[GPS sync] Could not persist final sync status',{
     type:normalizedType,message:error.message,stack:error.stack
    });
   }
  }
  if(lockAcquired){
   try{
    const released=await M.GpsSyncLock.deleteOne({key:GPS_SYNC_LOCK_KEY,owner});
    if(released.deletedCount!==1)console.warn('[GPS sync] Lock was not owned at release time',{owner,type});
   }catch(error){
    console.error('[GPS sync] Could not release distributed lock',{
     owner,type,message:error.message,stack:error.stack
    });
   }
  }
 }
}

async function updateGeofence(){
 const [active,rawLive,plants,openStays]=await Promise.all([
  M.Vehicle.find({status:'Active'}).select('vehicleNumber gpsLink gpsProviders updatedAt createdAt').lean(),
  M.VehicleLiveStatus.find({provider:{$in:GPS_PROVIDERS},stale:{$ne:true}}).lean(),
  M.Plant.find({status:'Active'}).lean(),
  M.VehiclePlantStay.find({exitTime:null}).lean()
 ]);
 const registered=new Set(groupByVehicleNumber(active.filter(vehicle=>vehicleGpsProviders(vehicle).length>0)).keys());
 const livesByVehicle=groupByVehicleNumber(rawLive.filter(record=>record.unregistered!==true));
 const staysByVehicle=groupByVehicleNumber(openStays,stay=>stay.vehicle);
 for(const [vehicleNumber,records] of livesByVehicle){
  if(!registered.has(vehicleNumber))continue;
  records.sort((a,b)=>new Date(b.gpsTime||0)-new Date(a.gpsTime||0));
  const live=records[0];
  if(!reverseGeocoding.validCoordinates(live.lat,live.lng))continue;
  let nearest=null,nearestDistance=Infinity;
  for(const plant of plants){
   const distance=haversine({lat:live.lat,lng:live.lng},{lat:plant.lat,lng:plant.lng});
   if(distance<=getPlantRadiusMeters(plant)&&distance<nearestDistance){nearest=plant;nearestDistance=distance}
  }
  const stays=staysByVehicle.get(vehicleNumber)||[];
  const matching=nearest
   ?stays.filter(stay=>String(stay.plant)===String(nearest._id)).sort((a,b)=>new Date(a.entryTime)-new Date(b.entryTime))
   :[];
  const keep=matching[0]||null;
  const close=stays.filter(stay=>!keep||String(stay._id)!==String(keep._id));
  for(const stay of close){
   const gpsTime=new Date(live.gpsTime||Date.now());
   const closeAt=new Date(Math.max(gpsTime.getTime(),new Date(stay.entryTime).getTime()+1));
   await setPlanExpiryAfterPlantExit(M,{
    vehicle:stay.vehicle,plant:stay.plant,exitTime:closeAt
   });
   await M.VehiclePlantStay.updateOne({_id:stay._id,exitTime:null},{$set:{exitTime:closeAt}});
  }
  if(nearest&&!keep){
   await M.VehiclePlantStay.create({
    vehicle:vehicleNumber,normalizedVehicleNumber:vehicleNumber,
    plant:nearest._id,entryTime:live.gpsTime||new Date()
   });
  }
 }
}

const {ipKeyGenerator}=rateLimit;
const loginLimiter=rateLimit({
 windowMs:15*60*1000,max:5,standardHeaders:true,legacyHeaders:false,
 keyGenerator:(req)=>`${ipKeyGenerator(req.ip)}:${String(req.body?.username||'')}`,
 handler:(_req,res)=>res.status(429).json({error:'Too many login attempts. Please wait 15 minutes before trying again.'})
});
const aiChatLimiter=rateLimit({
 windowMs:60*1000,max:20,standardHeaders:true,legacyHeaders:false,
 keyGenerator:req=>String(req.user.sub),
 handler:(req,res)=>res.status(429).json({error:'Aap ek minute mein 20 sawal pooch sakte hain. Thodi der baad dobara koshish karein.'})
});
const aiReadLimiter=rateLimit({windowMs:60*1000,max:60,standardHeaders:true,legacyHeaders:false,keyGenerator:req=>String(req.user.sub)});

app.post('/api/auth/login',loginLimiter,[body('username').trim().notEmpty(),body('password').isLength({min:1})],async(req,res)=>{
 const errors=validationResult(req);if(!errors.isEmpty())return res.status(400).json({error:'Invalid username or password'});
 const user=await M.User.findOne({username:req.body.username.toLowerCase()}).select('+passwordHash');
 if(!user||!user.active||user.lockedUntil&&user.lockedUntil>Date.now())return res.status(401).json({error:'Invalid username or password'});
 if(!await bcrypt.compare(req.body.password,user.passwordHash)){
  user.failedAttempts=(user.failedAttempts||0)+1;if(user.failedAttempts>=5){user.lockedUntil=new Date(Date.now()+30*60*1000);}await user.save();return res.status(401).json({error:'Invalid username or password'});
 }
 user.failedAttempts=0;user.lockedUntil=undefined;user.lastLogin=new Date();await user.save();
 const sessionId=crypto.randomBytes(32).toString('hex');
 await M.Session.create({sessionId,user:user._id,expiresAt:new Date(Date.now()+30*24*60*60*1000),lastSeenAt:new Date(),userAgent:req.get('user-agent')||'',ip:req.ip});
 res.cookie('accessToken',signAccess(user,sessionId),{...cookieOpts(),maxAge:30*24*60*60*1000});
 res.cookie('refreshToken',signRefresh(user,sessionId),{...cookieOpts(),maxAge:30*24*60*60*1000});
 await audit('login',user.username,{},req);
 const isAdmin=isAdminAccount(user);
 res.json({user:{fullName:user.fullName,username:user.username,isAdmin,notificationSettingsAccess:isAdmin||user.notificationSettingsAccess===true,permissions:normalizePermissions(user.permissions,isAdmin)}});
});
app.post('/api/auth/logout',auth,async(req,res)=>{
 await M.Session.updateOne({sessionId:req.user.sid},{$set:{revoked:true}});
 res.clearCookie('accessToken',cookieOpts());res.clearCookie('refreshToken',cookieOpts());
 await audit('logout',req.user.sub,{},req);res.json({ok:true});
});
app.post('/api/auth/refresh',async(req,res)=>{
 try{
  const p=jwt.verify(req.cookies.refreshToken,process.env.JWT_SECRET);
  const session=await M.Session.findOne({sessionId:p.sid,revoked:false,expiresAt:{$gt:new Date()}});
  if(!session)return res.status(401).json({error:'Unauthorized'});
  const u=await M.User.findById(p.sub);
  if(!u||!u.active)return res.status(401).json({error:'Unauthorized'});
  session.lastSeenAt=new Date();await session.save();
  res.cookie('accessToken',signAccess(u,p.sid),{...cookieOpts(),maxAge:30*24*60*60*1000});
  res.json({ok:true});
 }catch{res.status(401).json({error:'Unauthorized'});}
});
app.get('/api/auth/me',auth,async(req,res)=>{
 const u=await M.User.findById(req.user.sub);
 if(!u||!u.active)return res.status(401).json({error:'Unauthorized'});
 const isAdmin=isAdminAccount(u);
 res.json({user:{fullName:u.fullName,username:u.username,isAdmin,notificationSettingsAccess:isAdmin||u.notificationSettingsAccess===true,permissions:normalizePermissions(u.permissions,isAdmin)}});
});

app.get('/api/dashboard',auth,permission('Dashboard','view'),async(req,res)=>{
 const [snapshot,syncStatus]=await Promise.all([
  fleetSnapshotService.getOperationalSnapshot(M),
  getGpsSyncStatus().catch(error=>{
   console.error('[dashboard] GPS sync status unavailable',{
    message:error.message,stack:error.stack
   });
   return null;
  })
 ]);
 scheduleSelfHealingSync(syncStatus);
 res.json({
  plants:snapshot.dashboard.plants,transit:snapshot.dashboard.transit,
  registeredCount:snapshot.activeRegisteredCount,
  lastSync:syncStatus?.lastSyncAt||null
 });
});
function allowedNumber(n){return /^[A-Z0-9]+$/.test(n)}
function _nameSafe(p){return p.name}
function registrationNumber(value,provider){
 const text=String(value||'').normalize('NFKC').trim();
 return provider==='FleetX'?text.toUpperCase():normalizeNumber(text);
}

function syncPermission(req,res,next){
 if(hasPermission(req.user.perms,'Dashboard','edit',req.user.isAdmin)||
  hasPermission(req.user.perms,'GPS Track','edit',req.user.isAdmin))return next();
 return res.status(403).json({error:'GPS Sync permission required'});
}
app.use('/api/scheduler',createSchedulerRouter({
 auth,requireAdmin,models:M,recoverStale:recoverStaleGpsSyncRuns
}));
app.post('/api/sync',auth,syncPermission,async(req,res)=>{
 try{
  const result=await runSync('MANUAL');
  return res.status(result.started?200:409).json(publicSyncResponse(result));
 }catch(error){
  const referenceCode=`GPS-${crypto.randomInt(1000,10000)}`;
  console.error('[gps-sync] manual request failed',{
   referenceCode,message:error.message||String(error),stack:error.stack||'No stack available'
  });
  return res.status(500).json({
   error:'GPS synchronization could not be completed. Please try again.',
   referenceCode
  });
 }
});
app.get('/api/sync/status',auth,permission('Dashboard','view'),async(_req,res)=>{
 const now=new Date();
 await recoverStaleGpsSyncRuns(now);
 const status=await getGpsSyncStatus(now);
 res.json(publicGpsSyncStatus(status,now));
});

app.get('/api/vehicles',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Vehicle Registry','Vehicle Registry','view',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},async(req,res)=>{
 const q={};
 if(req.query.search){
  const search=normalizeNumber(req.query.search);
  if(search)q.vehicleNumber=vehicleNumberRegex(search);
 }
 if(req.query.status)q.status=req.query.status;
 if(req.query.fleetType)q.fleetType=req.query.fleetType;
 if(req.query.provider){
  if(!GPS_PROVIDERS.includes(req.query.provider))return res.status(400).json({error:'Invalid GPS provider'});
  q.$or=[{gpsLink:req.query.provider},{gpsProviders:{$elemMatch:{name:req.query.provider}}}];
 }
 const page=Math.max(1,+req.query.page||1),limit=Math.max(1,Math.min(100,+req.query.limit||20));
 const found=await M.Vehicle.find(q).sort({vehicleNumber:1,status:1,updatedAt:-1,createdAt:1}).lean();
 const unique=[...groupByVehicleNumber(found).values()].map(records=>records[0]);
 const total=unique.length,items=unique.slice((page-1)*limit,page*limit);
 const live=await M.VehicleLiveStatus.find({provider:{$in:GPS_PROVIDERS}}).select('vehicleNumber gpsTime provider').lean();
 const liveByNumber=new Map();
 for(const [vehicleNumber,records] of groupByVehicleNumber(live).entries()){
  records.sort((a,b)=>new Date(b.gpsTime||0)-new Date(a.gpsTime||0));
  liveByNumber.set(vehicleNumber,records[0]);
 }
 res.json({items:items.map(vehicle=>({
  ...vehicle,
  gpsProviderDisplay:primaryGpsProvider(vehicle)||'No GPS provider',
  lastGps:liveByNumber.get(normalizeNumber(vehicle.vehicleNumber))?.gpsTime||null
 })),total,page,pages:Math.ceil(total/limit)});
});
app.get('/api/vehicles/suggestions',auth,async(req,res)=>{
const search=String(req.query.search||'').trim().toUpperCase();
const vehicles=await M.Vehicle.find({status:'Active'}).select('vehicleNumber').sort({vehicleNumber:1}).lean();
const normalized=normalizeVehicleNumber(search);
const matches=vehicles.map(v=>normalizeVehicleNumber(v.vehicleNumber)).filter(Boolean)
 .filter(v=>!normalized||v.includes(normalized))
 .slice(0,20);
res.json({vehicles:matches});
});
app.get('/api/vehicles/consistency',auth,requireAdmin,async(_req,res)=>{
 const snapshot=await fleetSnapshotService.getOperationalSnapshot(M);
 res.json(fleetSnapshotService.getVehicleConsistency(snapshot));
});
app.post('/api/vehicles',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Vehicle Registry','Vehicle Registry','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},[body('vehicleNumber').trim().notEmpty(),body('fleetType').isIn(['Own Fleet','Contract Fleet']),body('gpsLink').isIn(GPS_PROVIDERS),body('status').isIn(['Active','Inactive'])],async(req,res)=>{
 if(!validationResult(req).isEmpty())return res.status(400).json({error:'Invalid vehicle details'});
 const registrationCheck=validateVehicleRegistration(req.body.vehicleNumber);
 if(!registrationCheck.valid)return res.status(400).json({error:VEHICLE_REGISTRATION_ERROR});
 req.body.vehicleNumber=registrationCheck.normalized;
 const vehicleNumber=registrationNumber(req.body.vehicleNumber,req.body.gpsLink);
 const normalizedVehicleNumber=normalizeNumber(vehicleNumber);
 const match=vehicleNumberRegex(normalizedVehicleNumber);
 if(!normalizedVehicleNumber)return res.status(400).json({error:'Enter a valid vehicle number'});
 if(await M.Vehicle.exists({vehicleNumber:match})){
  await recordVehicleRegistrationError(req.body.gpsLink,
   `Vehicle ${vehicleNumber} is already registered. Check the Vehicle Registry for duplicates.`);
  return res.status(409).json({error:'Duplicate vehicle number'});
 }
 try{
  const v=await M.Vehicle.create({
   vehicleNumber,normalizedVehicleNumber,
   fleetType:req.body.fleetType,gpsLink:req.body.gpsLink,status:req.body.status,
   providerCode:providerCode(req.body.gpsLink),
   driver:String(req.body.driver||'').trim(),mobile:String(req.body.mobile||'').trim(),
   plant:String(req.body.plant||'').trim(),createdBy:req.user.sub,updatedBy:req.user.sub
  });
  await M.VehicleLiveStatus.updateMany({vehicleNumber:match},{$set:{unregistered:false}});
  await M.GpsProviderStatus.updateOne({provider:req.body.gpsLink},{$set:{lastRegistrationError:''}});
  await audit('create_vehicle',req.user.sub,{vehicleNumber},req);
  res.status(201).json(v);
 }catch(error){
  if(error.code===11000){
   await recordVehicleRegistrationError(req.body.gpsLink,
    `Vehicle ${vehicleNumber} is already registered. Check the Vehicle Registry for duplicates.`);
   return res.status(409).json({error:'Duplicate vehicle number'});
  }
  throw error;
 }
});
app.put('/api/vehicles/:id',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Vehicle Registry','Vehicle Registry','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},async(req,res)=>{
 const allowedFields=['vehicleNumber','fleetType','gpsLink','status','driver','mobile','plant'];
 const d=Object.fromEntries(allowedFields.filter(key=>Object.prototype.hasOwnProperty.call(req.body,key)).map(key=>[key,req.body[key]]));
 if(d.gpsLink!==undefined&&!GPS_PROVIDERS.includes(d.gpsLink))return res.status(400).json({error:'Invalid GPS provider'});
 if(d.gpsLink!==undefined)d.providerCode=providerCode(d.gpsLink);
 const existingVehicle=await M.Vehicle.findById(req.params.id).select('vehicleNumber gpsLink gpsProviders').lean();
 if(!existingVehicle)return res.status(404).json({error:'Vehicle not found'});
 for(const key of ['driver','mobile','plant'])if(d[key]!==undefined)d[key]=String(d[key]||'').trim();
 d.updatedBy=req.user.sub;
 if(d.vehicleNumber!==undefined){
  if(normalizeNumber(d.vehicleNumber)!==normalizeNumber(existingVehicle.vehicleNumber)){
   const registrationCheck=validateVehicleRegistration(d.vehicleNumber);
   if(!registrationCheck.valid)return res.status(400).json({error:VEHICLE_REGISTRATION_ERROR});
   d.vehicleNumber=registrationCheck.normalized;
  }
  const provider=d.gpsLink||existingVehicle.gpsLink;
  d.vehicleNumber=registrationNumber(d.vehicleNumber,provider);
  d.normalizedVehicleNumber=normalizeNumber(d.vehicleNumber);
  if(!d.normalizedVehicleNumber)return res.status(400).json({error:'Enter a valid vehicle number'});
  const duplicate=await M.Vehicle.exists({
   vehicleNumber:vehicleNumberRegex(d.normalizedVehicleNumber),_id:{$ne:req.params.id}
  });
  if(duplicate){
   await recordVehicleRegistrationError(d.gpsLink||primaryGpsProvider(existingVehicle),
    `Vehicle ${d.vehicleNumber} is already registered. Check the Vehicle Registry for duplicates.`);
   return res.status(409).json({error:'Duplicate vehicle number'});
  }
 }
 try{
  const v=await M.Vehicle.findByIdAndUpdate(req.params.id,d,{returnDocument:'after',runValidators:true});
  if(!v)return res.status(404).json({error:'Vehicle not found'});
  await M.GpsProviderStatus.updateOne({provider:primaryGpsProvider(v)},{$set:{lastRegistrationError:''}});
  await audit('edit_vehicle',req.user.sub,{vehicleNumber:v.vehicleNumber},req);
  res.json(v);
 }catch(error){
  if(error.code===11000){
   await recordVehicleRegistrationError(d.gpsLink||primaryGpsProvider(existingVehicle),
    `Vehicle ${d.vehicleNumber||'This vehicle'} is already registered. Check the Vehicle Registry for duplicates.`);
   return res.status(409).json({error:'Duplicate vehicle number'});
  }
  throw error;
 }
});
app.delete('/api/vehicles/:id',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Vehicle Registry','Vehicle Registry','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},async(req,res)=>{const v=await M.Vehicle.findByIdAndDelete(req.params.id);if(!v)return res.status(404).json({error:'Vehicle not found'});await audit('delete_vehicle',req.user.sub,{vehicleNumber:v.vehicleNumber},req);res.json({ok:true});});
app.post('/api/vehicles/:id/sync',auth,syncPermission,async(req,res)=>{
 const vehicle=await M.Vehicle.findById(req.params.id).select('vehicleNumber status');
 if(!vehicle)return res.status(404).json({error:'Vehicle not found'});
 if(vehicle.status!=='Active')return res.status(409).json({error:'Inactive vehicles are not synchronized'});
 const result=await runSync('manual');
 return res.status(result.started?200:409).json(publicSyncResponse(result));
});
app.get('/api/unregistered',auth,permission('Vehicle Registry','view'),async(req,res)=>{
 const [vehicles,records]=await Promise.all([
  M.Vehicle.find({}).select('vehicleNumber').lean(),
  M.VehicleLiveStatus.find({unregistered:true,provider:{$in:GPS_PROVIDERS}}).sort({vehicleNumber:1,gpsTime:-1}).lean()
 ]);
 const registered=new Set(groupByVehicleNumber(vehicles).keys());
 const unique=[...groupByVehicleNumber(records).entries()]
  .filter(([vehicleNumber])=>!registered.has(vehicleNumber))
  .map(([,duplicates])=>duplicates[0]).slice(0,500);
 res.json(unique);
});

app.get('/api/plants',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Registry Hub','Plant','view',req.user.isAdmin)&&!hasPermission(req.user.perms,'Plant','view',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},async(req,res)=>{
 const [plants,snapshot]=await Promise.all([
  M.Plant.find().sort({name:1}),
  fleetSnapshotService.getOperationalSnapshot(M)
 ]);
 const availability=new Map(snapshot.plants.map(plant=>[String(plant._id),plant.rows]));
 res.json(plants.map(plant=>({...plant.toObject(),vehicles:availability.get(String(plant._id))||[]})));
});
const validatePlant=()=>[
 body('plantId').trim().notEmpty().withMessage('Plant ID is required'),
 body('name').trim().notEmpty().withMessage('Plant Name is required'),
 body('address').trim().notEmpty().withMessage('Address is required'),
 body('lng').isFloat({min:-180,max:180}).withMessage('Longitude must be between -180 and 180'),
 body('lat').isFloat({min:-90,max:90}).withMessage('Latitude must be between -90 and 90'),
 body('radius').isFloat().custom(value=>Number(value)>0).withMessage('Radius must be a positive number')
];
function plantValidationError(req,res){
 const result=validationResult(req);
 if(result.isEmpty())return false;
 res.status(400).json({error:result.array()[0].msg});
 return true;
}
app.post('/api/plants',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Registry Hub','Plant','edit',req.user.isAdmin)&&!hasPermission(req.user.perms,'Plant','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},validatePlant(),async(req,res)=>{
 if(plantValidationError(req,res))return;
 const plantId=req.body.plantId.trim();
 if(await M.Plant.exists({plantId}))return res.status(409).json({error:'Plant ID already exists'});
 const data={plantId,name:req.body.name.trim(),address:req.body.address.trim(),lng:Number(req.body.lng),lat:Number(req.body.lat),radius:Number(req.body.radius)};
 try{
  const plant=await M.Plant.create(data);
  await audit('create_plant',req.user.sub,{plantId:plant.plantId,name:plant.name},req);
  res.status(201).json(plant);
 }catch(error){
  if(error.code===11000)return res.status(409).json({error:'Plant ID already exists'});
  throw error;
 }
});
app.put('/api/plants/:id',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Registry Hub','Plant','edit',req.user.isAdmin)&&!hasPermission(req.user.perms,'Plant','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},validatePlant(),async(req,res)=>{
 if(plantValidationError(req,res))return;
 const plantId=req.body.plantId.trim();
 if(await M.Plant.exists({plantId,_id:{$ne:req.params.id}}))return res.status(409).json({error:'Plant ID already exists'});
 const data={plantId,name:req.body.name.trim(),address:req.body.address.trim(),lng:Number(req.body.lng),lat:Number(req.body.lat),radius:Number(req.body.radius)};
 try{
  const plant=await M.Plant.findByIdAndUpdate(req.params.id,{$set:data},{returnDocument:'after',runValidators:true});
  if(!plant)return res.status(404).json({error:'Plant not found'});
  await audit('edit_plant',req.user.sub,{plantId:plant.plantId,name:plant.name},req);
  res.json(plant);
 }catch(error){
  if(error.code===11000)return res.status(409).json({error:'Plant ID already exists'});
  throw error;
 }
});
app.delete('/api/plants/:id',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Registry Hub','Plant','edit',req.user.isAdmin)&&!hasPermission(req.user.perms,'Plant','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},async(req,res)=>{
 if(req.body.confirmation!=='DELETE')return res.status(400).json({error:'Type DELETE to confirm plant deletion'});
 const inUse=await M.VehiclePlantStay.exists({plant:req.params.id});
 const planned=await M.VehiclePlan.exists({plant:req.params.id});
 if(inUse||planned)return res.status(409).json({error:'Plant cannot be deleted because it has historical stays or plans'});
 const p=await M.Plant.findByIdAndDelete(req.params.id);if(!p)return res.status(404).json({error:'Plant not found'});await audit('delete_plant',req.user.sub,{plantId:p.plantId,name:p.name},req);res.json({ok:true});
});

app.get('/api/customers',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Registry Hub','Customers','view',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},async(req,res)=>{
 const customers=await M.Customer.find({active:true}).sort({customerName:1}).lean();
 res.json(customers.map(customer=>({
  ...customer,
  plantCodes:Array.isArray(customer.plantCodes)&&customer.plantCodes.length
   ?customer.plantCodes
   :(customer.plantCode?[String(customer.plantCode).split(',').map(code=>code.trim()).filter(Boolean)]:[])
 })));
});
app.post('/api/customers',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Registry Hub','Customers','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},async(req,res)=>{
 const body=req.body||{};
 const plantCodes=[...(Array.isArray(body.plantCodes)?body.plantCodes:(body.plantCodes?String(body.plantCodes).split(','):[... (body.plantCode?[body.plantCode]:[])]))].map(code=>String(code||'').trim().toUpperCase()).filter(Boolean);
 const customerCode=normalizeCustomerCode(body.customerCode);
 const gstValidation=validateGstin(body.gstin);
 if(!plantCodes.length||!customerCode||!String(body.customerName||'').trim()||!String(body.city||'').trim()||!gstValidation.valid){
  return res.status(400).json({error:!plantCodes.length?'Plant is required':!customerCode?'Customer Code is required':!String(body.customerName||'').trim()?'Customer Name is required':!String(body.city||'').trim()?'City is required':gstValidation.reason});
 }
 const validPlants=await M.Plant.find({$or:[{plantId:{$in:plantCodes}},{code:{$in:plantCodes}}]}).lean();
 const validCodes=new Set(validPlants.flatMap(plant=>[plant.plantId,plant.code].filter(Boolean).map(code=>String(code).toUpperCase())));
 const invalidPlant=plantCodes.find(code=>!validCodes.has(code));
 if(invalidPlant)return res.status(400).json({error:`Invalid plant code: ${invalidPlant}`});
 const existingCustomers=await M.Customer.find({}, {customerCode:1,customerCodeNormalized:1,_id:0}).lean();
 if(existingCustomers.some(customer=>normalizeCustomerCode(customer.customerCode||customer.customerCodeNormalized).toLowerCase()===customerCode.toLowerCase())){
  return res.status(409).json({error:'Customer code already exists'});
 }
 const gstin=normalizeGstin(gstValidation.gstin);
 const pan=gstin.length>=12?gstin.slice(2,12):(String(body.pan||'').trim().toUpperCase());
 const stateMap=gstin.length>=2?gstin.slice(0,2):'';
 const gstStates={'01':'Jammu and Kashmir','02':'Himachal Pradesh','03':'Punjab','04':'Chandigarh','05':'Uttarakhand','06':'Haryana','07':'Delhi','08':'Rajasthan','09':'Uttar Pradesh','10':'Bihar','11':'Sikkim','12':'Arunachal Pradesh','13':'Nagaland','14':'Manipur','15':'Mizoram','16':'Tripura','17':'Meghalaya','18':'Assam','19':'West Bengal','20':'Jharkhand','21':'Odisha','22':'Chhattisgarh','23':'Madhya Pradesh','24':'Gujarat','25':'Daman and Diu','26':'Dadra and Nagar Haveli','27':'Maharashtra','28':'Andhra Pradesh','29':'Karnataka','30':'Goa','31':'Lakshadweep','32':'Kerala','33':'Tamil Nadu','34':'Puducherry','35':'Andaman and Nicobar Islands','36':'Telangana','37':'Andhra Pradesh','38':'Ladakh','97':'Other Territory','99':'Centre Jurisdiction'};
 try{
  const customer=await M.Customer.create({...body,plantCodes:[...new Set(plantCodes)],customerCode,customerCodeNormalized:customerCode.toLowerCase(),gstin,pan,state:gstStates[stateMap]||String(body.state||'').trim(),active:true,createdBy:req.user.sub,updatedBy:req.user.sub});
  await audit('create_customer',req.user.sub,{customerCode:customer.customerCode,customerName:customer.customerName},req);
  res.status(201).json(customer);
 }catch(error){
  if(error.code===11000)return res.status(409).json({error:'Customer code already exists'});
  throw error;
 }
});
app.put('/api/customers/:id',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Registry Hub','Customers','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},async(req,res)=>{
 const body=req.body||{};
 const plantCodes=[...(Array.isArray(body.plantCodes)?body.plantCodes:(body.plantCodes?String(body.plantCodes).split(','):(body.plantCode?[body.plantCode]:[])))].map(code=>String(code||'').trim().toUpperCase()).filter(Boolean);
 const customerCode=normalizeCustomerCode(body.customerCode);
 const gstValidation=validateGstin(body.gstin);
 if(!plantCodes.length||!customerCode||!String(body.customerName||'').trim()||!String(body.city||'').trim()||!gstValidation.valid){
  return res.status(400).json({error:!plantCodes.length?'Plant is required':!customerCode?'Customer Code is required':!String(body.customerName||'').trim()?'Customer Name is required':!String(body.city||'').trim()?'City is required':gstValidation.reason});
 }
 const validPlants=await M.Plant.find({$or:[{plantId:{$in:plantCodes}},{code:{$in:plantCodes}}]}).lean();
 const validCodes=new Set(validPlants.flatMap(plant=>[plant.plantId,plant.code].filter(Boolean).map(code=>String(code).toUpperCase())));
 const invalidPlant=plantCodes.find(code=>!validCodes.has(code));
 if(invalidPlant)return res.status(400).json({error:`Invalid plant code: ${invalidPlant}`});
 const existingCustomers=await M.Customer.find({_id:{$ne:req.params.id}}, {customerCode:1,customerCodeNormalized:1,_id:0}).lean();
 if(existingCustomers.some(customer=>normalizeCustomerCode(customer.customerCode||customer.customerCodeNormalized).toLowerCase()===customerCode.toLowerCase()))return res.status(409).json({error:'Customer code already exists'});
 const gstin=normalizeGstin(gstValidation.gstin);
 const pan=gstin.length>=12?gstin.slice(2,12):(String(body.pan||'').trim().toUpperCase());
 const stateMap=gstin.length>=2?gstin.slice(0,2):'';
 const gstStates={'01':'Jammu and Kashmir','02':'Himachal Pradesh','03':'Punjab','04':'Chandigarh','05':'Uttarakhand','06':'Haryana','07':'Delhi','08':'Rajasthan','09':'Uttar Pradesh','10':'Bihar','11':'Sikkim','12':'Arunachal Pradesh','13':'Nagaland','14':'Manipur','15':'Mizoram','16':'Tripura','17':'Meghalaya','18':'Assam','19':'West Bengal','20':'Jharkhand','21':'Odisha','22':'Chhattisgarh','23':'Madhya Pradesh','24':'Gujarat','25':'Daman and Diu','26':'Dadra and Nagar Haveli','27':'Maharashtra','28':'Andhra Pradesh','29':'Karnataka','30':'Goa','31':'Lakshadweep','32':'Kerala','33':'Tamil Nadu','34':'Puducherry','35':'Andaman and Nicobar Islands','36':'Telangana','37':'Andhra Pradesh','38':'Ladakh','97':'Other Territory','99':'Centre Jurisdiction'};
 const customer=await M.Customer.findByIdAndUpdate(req.params.id,{$set:{...body,plantCodes:[...new Set(plantCodes)],customerCode,customerCodeNormalized:customerCode.toLowerCase(),gstin,pan,state:gstStates[stateMap]||String(body.state||'').trim(),updatedBy:req.user.sub}}, {returnDocument:'after',runValidators:true});
 if(!customer)return res.status(404).json({error:'Customer not found'});
 await audit('edit_customer',req.user.sub,{customerCode:customer.customerCode,customerName:customer.customerName},req);
 res.json(customer);
});
app.delete('/api/customers/:id',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Registry Hub','Customers','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},async(req,res)=>{
 if(!req.user.isAdmin)return res.status(403).json({error:'Only admin can delete customers'});
 if(req.body?.confirmation!=='DELETE')return res.status(400).json({error:'Type DELETE to confirm customer deletion'});
 const customer=await M.Customer.findByIdAndUpdate(req.params.id,{$set:{active:false,updatedBy:req.user.sub}}, {returnDocument:'after'});
 if(!customer)return res.status(404).json({error:'Customer not found'});
 await audit('delete_customer',req.user.sub,{customerCode:customer.customerCode,customerName:customer.customerName},req);
 res.json({ok:true});
});
app.post('/api/customers/bulk',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Registry Hub','Customers','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},async(req,res)=>{
 const rows=Array.isArray(req.body?.rows)?req.body.rows:[];
 let inserted=0;
 const errors=[];
 const existingCodes=new Set((await M.Customer.find({}, {customerCode:1,customerCodeNormalized:1,_id:0}).lean()).map(row=>normalizeCustomerCode(row.customerCode||row.customerCodeNormalized).toLowerCase()).filter(Boolean));
 const plants=await M.Plant.find({}, {plantId:1,code:1,_id:0}).lean();
 const validPlantCodes=new Set(plants.flatMap(plant=>[plant.plantId,plant.code].filter(Boolean).map(code=>String(code).trim().toUpperCase())));
 const gstStates={'01':'Jammu and Kashmir','02':'Himachal Pradesh','03':'Punjab','04':'Chandigarh','05':'Uttarakhand','06':'Haryana','07':'Delhi','08':'Rajasthan','09':'Uttar Pradesh','10':'Bihar','11':'Sikkim','12':'Arunachal Pradesh','13':'Nagaland','14':'Manipur','15':'Mizoram','16':'Tripura','17':'Meghalaya','18':'Assam','19':'West Bengal','20':'Jharkhand','21':'Odisha','22':'Chhattisgarh','23':'Madhya Pradesh','24':'Gujarat','25':'Daman and Diu','26':'Dadra and Nagar Haveli','27':'Maharashtra','28':'Andhra Pradesh','29':'Karnataka','30':'Goa','31':'Lakshadweep','32':'Kerala','33':'Tamil Nadu','34':'Puducherry','35':'Andaman and Nicobar Islands','36':'Telangana','37':'Andhra Pradesh','38':'Ladakh','97':'Other Territory','99':'Centre Jurisdiction'};
 for(const row of rows){
  const rowNumber=rows.indexOf(row)+2;
  const plantCodes=[...(Array.isArray(row.plantCodes)?row.plantCodes:String(row.plantCodes||row.plantCode||'').split(','))].map(code=>String(code||'').trim().toUpperCase()).filter(Boolean);
  const customerCode=String(row.customerCode||'').trim().toUpperCase();
  const customerName=String(row.customerName||'').trim();
  const city=String(row.city||'').trim();
  const postalCode=String(row.postalCode||'').trim();
  const gstValidation=validateGstin(row.gstin);
  if(!plantCodes.length||!customerCode||!customerName||!city||!gstValidation.valid){
   const reason=!plantCodes.length?'Plant is required':!customerCode?'Customer Code is required':!customerName?'Customer Name is required':!city?'City is required':gstValidation.reason;
   errors.push({row:rowNumber,customerCode,reason});
   continue;
  }
  const invalidPlant=plantCodes.find(code=>!validPlantCodes.has(code));
  if(invalidPlant){
    errors.push({row:rowNumber,customerCode,reason:`Invalid plant code: ${invalidPlant}`});
   continue;
  }
   const normalizedCode=customerCode.toLowerCase();
   if(existingCodes.has(normalizedCode)){
    errors.push({row:rowNumber,customerCode,reason:'Customer Code already exists'});
   continue;
  }
   const gstin=normalizeGstin(gstValidation.gstin);
  const pan=gstin.length>=12?gstin.slice(2,12):String(row.pan||'').trim().toUpperCase();
  const state=gstin.length>=2?(gstStates[gstin.slice(0,2)]||String(row.state||'').trim()):String(row.state||'').trim();
  await M.Customer.create({...row,plantCodes:[...new Set(plantCodes)],customerCode,customerCodeNormalized:normalizedCode,customerName,city,postalCode,gstin,pan,state,active:true,createdBy:req.user.sub});
  existingCodes.add(normalizedCode);
  inserted++;
 }
 res.status(201).json({inserted,skipped:errors.length,errors});
});

app.get('/api/trips',auth,async(req,res)=>{
 if(!req.user.isAdmin&&!hasPermission(req.user.perms,'Trip Board','view',req.user.isAdmin))return res.status(403).json({error:'No access'});
 res.json(await M.Trip.find().sort({createdAt:-1}).lean());
});
app.post('/api/trips',auth,async(req,res)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Trip Board','Assign Trip','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 const tripErrors=validateTripPayload(req.body||{});
 if(Object.keys(tripErrors).length){
  return res.status(400).json({error:Object.values(tripErrors)[0],fields:tripErrors});
 }
 const normalizedVehicle=normalizeVehicleNumber(req.body.vehicleNumber);
 const registeredVehicle=await M.Vehicle.findOne({
  $or:[{vehicleNumber:normalizedVehicle},{normalizedVehicleNumber:normalizedVehicle}]
 }).select('_id vehicleNumber').lean();
 if(!registeredVehicle)return res.status(400).json({error:'No registered vehicle found. Please check Vehicle Registry.',fields:{vehicleNumber:'No registered vehicle found. Please check Vehicle Registry.'}});
 let tripId=String(req.body?.tripId||'').trim().toUpperCase();
 if(!tripId){
  let unique=false;
  while(!unique){
   const candidate=`S${String(Date.now()).slice(-10).padStart(10,'0')}`;
   unique=!await M.Trip.exists({tripId:candidate});
   tripId=candidate;
  }
 }
 if(await M.Trip.exists({tripId}))return res.status(409).json({error:'Trip ID already exists'});
 const trip=await M.Trip.create({...req.body,vehicleNumber:normalizeVehicleNumber(req.body.vehicleNumber),tripId,status:'Load Status',createdBy:req.user.sub,updatedBy:req.user.sub});
 await audit('create_trip',req.user.sub,{tripId:trip.tripId},req);
 res.status(201).json(trip);
});
app.put('/api/trips/:id',auth,async(req,res)=>{
 if(!req.user.isAdmin&&!hasPermission(req.user.perms,'Trip Board','edit',req.user.isAdmin))return res.status(403).json({error:'No access'});
 const tripErrors=Object.prototype.hasOwnProperty.call(req.body||{},'vehicleNumber')?validateTripPayload(req.body||{}):{};
  if(Object.keys(tripErrors).length){
  return res.status(400).json({error:Object.values(tripErrors)[0],fields:tripErrors});
 }
 if(Object.prototype.hasOwnProperty.call(req.body||{},'vehicleNumber')){
  const normalizedVehicle=normalizeVehicleNumber(req.body.vehicleNumber);
  const registeredVehicle=await M.Vehicle.findOne({
   $or:[{vehicleNumber:normalizedVehicle},{normalizedVehicleNumber:normalizedVehicle}]
  }).select('_id').lean();
  if(!registeredVehicle)return res.status(400).json({error:'No registered vehicle found. Please check Vehicle Registry.',fields:{vehicleNumber:'No registered vehicle found. Please check Vehicle Registry.'}});
 }
 const tripUpdates={...req.body,updatedBy:req.user.sub};
 if(Object.prototype.hasOwnProperty.call(req.body||{},'vehicleNumber'))tripUpdates.vehicleNumber=normalizeVehicleNumber(req.body.vehicleNumber);
 const trip=await M.Trip.findByIdAndUpdate(req.params.id,{$set:tripUpdates}, {returnDocument:'after',runValidators:true});
 if(!trip)return res.status(404).json({error:'Trip not found'});
 await audit('edit_trip',req.user.sub,{tripId:trip.tripId,status:trip.status},req);
 res.json(trip);
});
app.get('/api/trip-report',auth,async(req,res)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Report','Trip Report','view',req.user.isAdmin))return res.status(403).json({error:'No access'});
 const parseDate=value=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||'')))return null;
  const date=new Date(`${value}T00:00:00+05:30`);
  return Number.isFinite(date.getTime())?date:null;
 };
 const from=parseDate(req.query.from),to=parseDate(req.query.to);
 if(from&&to&&from>to)return res.status(400).json({error:'To Date must not be earlier than From Date'});
 const query={};
 if(from||to){
  query.tripDateTime={};
  if(from)query.tripDateTime.$gte=from;
  if(to)query.tripDateTime.$lt=new Date(to.getTime()+24*60*60*1000);
 }
 const splitValues=value=>String(value||'').split(',').map(v=>v.trim()).filter(Boolean);
 const vehicles=splitValues(req.query.vehicles),parties=splitValues(req.query.shipToParty);
 if(vehicles.length)query.vehicleNumber={$in:vehicles.map(normalizeVehicleNumber)};
 if(parties.length)query.shipToParty={$in:parties};
 const [trips,plants]=await Promise.all([
  M.Trip.find(query).sort({tripDateTime:-1}).lean(),
  M.Plant.find({}).select('plantId code name').lean()
 ]);
 const plantNameByCode=new Map(plants.map(plant=>[
  String(plant.plantId||plant.code||plant.name||'').trim(),plant.name||String(plant.plantId||plant.code||plant.name||'').trim()
 ]));
 const plantNameList=codes=> (Array.isArray(codes)?codes:[codes]).filter(Boolean).map(code=>{
  const key=String(code||'').trim();
  return plantNameByCode.get(key)||key;
 }).join(', ');
 const search=String(req.query.search||'').trim().toLowerCase();
 const formatDuration=(end,start)=>{
  if(!end||!start)return '';
  const millis=new Date(end).getTime()-new Date(start).getTime();
  if(!Number.isFinite(millis)||millis<0)return '';
  const mins=Math.floor(millis/60000);
  return `${Math.floor(mins/1440)}D ${String(Math.floor((mins%1440)/60)).padStart(2,'0')}H ${String(mins%60).padStart(2,'0')}M`;
 };
 const rows=trips.map(trip=>{
  const doNumbers=(trip.deliveryOrders||[]).map(d=>d.number).filter(Boolean).join(', ');
  const doDateTimes=(trip.deliveryOrders||[]).map(d=>d.dateTime?new Date(d.dateTime).toISOString():'').filter(Boolean).join(', ');
  const endOdometer=Number(trip.tripEndOdometer),assignOdometer=Number(trip.assignOdometer);
  const distance=Number.isFinite(endOdometer)&&Number.isFinite(assignOdometer)&&endOdometer>=assignOdometer?endOdometer-assignOdometer:'';
  const delivered=trip.deliveredQuantity,invoice=trip.loadQuantity,returned=Number(trip.returnQuantity??trip.podReturnQuantity??0);
  const quantityDifference=Number.isFinite(Number(invoice))&&Number.isFinite(Number(delivered))&&Number.isFinite(returned)
   ?Number(invoice)-Number(delivered)+returned:'';
  const row={
   tripIdDateTime:trip.tripDateTime?new Date(trip.tripDateTime).toISOString():`${trip.tripId||''}`,
   tripId:trip.tripId||'',tripDateTime:trip.tripDateTime||null,
   plantName:plantNameList(trip.loadPlants),billToParty:trip.billToParty||'',shipToParty:trip.shipToParty||'',city:trip.city||'',
   doNumber:doNumbers,doDateTime:doDateTimes,vehicleNumber:trip.vehicleNumber||'',driverName:trip.driverName||'',driverMobile:trip.mobile||'',
   invoiceNo:trip.invoiceNumber||'',cnNo:trip.cnNumber||'',cnDate:trip.cnDate||null,ewaybillNo:trip.ewaybillNumber||'',
   qtyCv:trip.loadQuantity??'',weightMt:trip.loadWeight??'',assignOdometer:trip.assignOdometer??'',tripEndOdometer:trip.tripEndOdometer??'',
   distance,loadCompleteDateTime:trip.loadCompleteDateTime||null,outDateTime:trip.outDateTime||null,
   customerReportDateTime:trip.customerReportDateTime||null,deliveredDateTime:trip.deliveredDateTime||null,
   returnPlantName:trip.returnPlantName||trip.returnPlant||'',returnPlantDateTime:trip.plantReportDateTime||null,podTime:trip.podTime||trip.plantReportDateTime||null,
   tatTime:formatDuration(trip.deliveredDateTime,(trip.deliveryOrders||[])[0]?.dateTime),
   tripTime:formatDuration(trip.deliveredDateTime,trip.tripDateTime),
   actualDeliveredQty:trip.deliveredQuantity??'',returnQty:Number.isFinite(Number(trip.returnQuantity))?trip.returnQuantity:'',
   quantityDifference
  };
  if(!search)return row;
  const haystack=Object.values(row).join(' ').toLowerCase();
  return haystack.includes(search)?row:null;
 }).filter(Boolean);
 res.json({rows});
});
app.delete('/api/trips/:id',auth,async(req,res)=>{
 if(!req.user.isAdmin)return res.status(403).json({error:'Only admin can delete trips'});
 if(req.body?.confirmation!=='DELETE')return res.status(400).json({error:'Type DELETE to confirm trip deletion'});
 const trip=await M.Trip.findByIdAndDelete(req.params.id);
 if(!trip)return res.status(404).json({error:'Trip not found'});
 await audit('delete_trip',req.user.sub,{tripId:trip.tripId},req);
 res.json({ok:true});
});

app.get('/api/tracking',auth,permission('GPS Track','view'),async(req,res)=>{
 const [snapshot,syncStatus,providerStatuses]=await Promise.all([
  fleetSnapshotService.getOperationalSnapshot(M),
  getGpsSyncStatus(),
  M.GpsProviderStatus.find({provider:{$in:GPS_PROVIDERS}}).lean()
 ]);
 scheduleSelfHealingSync(syncStatus);
 res.json({
  live:snapshot.live,registeredVehicles:snapshot.registeredVehicles,
  registeredCount:snapshot.registeredCount,summary:snapshot.summary,
  syncStatus:publicGpsSyncStatus(syncStatus),
  providerStatuses:publicProviderStatuses(providerStatuses)
 });
});
app.get('/api/tracking/vehicles/:vehicleId',auth,permission('GPS Track','view'),async(req,res)=>{
 if(!mongoose.Types.ObjectId.isValid(req.params.vehicleId))return res.status(400).json({error:'Invalid vehicle ID'});
 const vehicle=await M.Vehicle.findById(req.params.vehicleId).select('vehicleNumber status gpsLink gpsProviders').lean();
 if(!vehicle)return res.status(404).json({error:'Registered vehicle not found'});
 const provider=primaryGpsProvider(vehicle);
 const matcher=vehicleNumberRegex(vehicle.vehicleNumber);
 const [allRecords,syncStatus]=await Promise.all([
  M.VehicleLiveStatus.find({vehicleNumber:matcher,provider:{$in:GPS_PROVIDERS}})
   .sort({gpsTime:-1,syncedAt:-1}).lean(),
  getGpsSyncStatus()
 ]);
 const providerRecords=provider?allRecords.filter(item=>item.provider===provider):[];
 const records=providerRecords.length?providerRecords:allRecords;
 const now=new Date();
 let record=records.find(item=>{
  const timestamp=new Date(item.gpsTime||NaN).getTime();
  return reverseGeocoding.validCoordinates(item.lat,item.lng)&&Number.isFinite(timestamp)&&timestamp<=now.getTime();
 })||records[0]||null;
 if(record){
  try{record=await resolveStoredVehicleAddress(record)}
  catch(error){console.warn(`Reverse geocoding failed for ${record.vehicleNumber}: ${error.message}`)}
 }
 const gpsTime=record?.gpsTime?new Date(record.gpsTime):null;
 const hasCoordinates=Boolean(record&&reverseGeocoding.validCoordinates(record.lat,record.lng)&&gpsTime&&
  Number.isFinite(gpsTime.getTime())&&gpsTime<=now);
 const isFresh=Boolean(hasCoordinates&&!record.stale&&gpsTime&&Number.isFinite(gpsTime.getTime())&&
  gpsTime<=now&&now.getTime()-gpsTime.getTime()<=GPS_SYNC_INTERVAL_MS*2);
 res.json({
  vehicle:{id:String(vehicle._id),vehicleNumber:vehicle.vehicleNumber},
  gps:record?{
   lat:hasCoordinates?Number(record.lat):null,
   lng:hasCoordinates?Number(record.lng):null,
   location:displayLocation(record),
   addressIsCurrent:Boolean(record.addressIsCurrent),
   street:record.street||'',plotNumber:record.plotNumber||record.houseNumber||'',
   houseNumber:record.houseNumber||record.plotNumber||'',galiNumber:record.galiNumber||'',
   road:record.road||'',building:record.building||'',sector:record.sector||'',
   nearby:record.nearby||'',nearestLocation:record.nearestLocation||'',
   nearestLocationCategory:record.nearestLocationCategory||'',
   nearestLocationDistanceMeters:record.nearestLocationDistanceMeters??null,
   nearbyProvider:record.nearbyProvider||'',geocodingProvider:record.geocodingProvider||null,
   city:record.city||'',
   cityOrVillage:record.cityOrVillage||record.city||'',district:record.district||'',
   division:record.division||'',state:record.state||'',pincode:record.pincode||'',
   country:record.country||'',
   addressDistanceKm:record.addressDistanceKm??null,
   addressEnrichmentPending:Boolean(record.addressEnrichmentPending),
   speed:record.speed??null,ignition:record.ignition??null,
   ignitionStatus:record.ignitionStatus||'UNKNOWN',
   runningStatus:record.runningStatus||'Unknown',
   gpsTime:record.gpsTime||null,
   heading:record.heading==null||record.heading===''||!Number.isFinite(Number(record.heading))?null:Number(record.heading),
   provider:record.provider||null,stale:!isFresh
  }:null,
  syncStatus:publicGpsSyncStatus(syncStatus)
 });
});
app.post('/api/locations/vehicles/batch',auth,async(req,res)=>{
 if(!hasPermission(req.user.perms,'Dashboard','view',req.user.isAdmin)&&
  !hasPermission(req.user.perms,'GPS Track','view',req.user.isAdmin)){
  return res.status(403).json({error:'No access'});
 }
 const ids=req.body?.vehicleIds;
 if(!Array.isArray(ids)||ids.length>25||
  ids.some(id=>typeof id!=='string'||!mongoose.Types.ObjectId.isValid(id))){
  return res.status(400).json({error:'Invalid vehicle list'});
 }
 if(!ids.length)return res.json({items:[]});
 const vehicles=await M.Vehicle.find({
  _id:{$in:[...new Set(ids)]}
 }).select('_id vehicleNumber gpsLink gpsProviders').lean();
 const eligible=vehicles;
 if(!eligible.length)return res.json({items:[]});
 const numbers=eligible.map(vehicle=>vehicleNumberRegex(vehicle.vehicleNumber));
 const liveRecords=await M.VehicleLiveStatus.find({
  vehicleNumber:{$in:numbers},provider:{$in:GPS_PROVIDERS}
 }).sort({gpsTime:-1,syncedAt:-1}).lean();
 const liveByNumber=new Map();
 for(const record of liveRecords){
  const number=normalizeNumber(record.vehicleNumber);
  if(!liveByNumber.has(number))liveByNumber.set(number,record);
 }
 const items=await Promise.all(eligible.map(async vehicle=>{
  let record=liveByNumber.get(normalizeNumber(vehicle.vehicleNumber));
  if(record&&reverseGeocoding.validCoordinates(record.lat,record.lng)){
   try{record=await resolveStoredVehicleAddress(record)}
   catch(error){
    console.warn('[Geocoding] Batched location resolution failed',{
     code:error.code||'request failed'
    });
   }
  }
  return {vehicleId:String(vehicle._id),...vehicleLocationPayload(record)};
 }));
 res.json({items});
});
app.get('/api/locations/vehicles/:vehicleId',auth,async(req,res)=>{
 if(!hasPermission(req.user.perms,'Dashboard','view',req.user.isAdmin)&&
  !hasPermission(req.user.perms,'GPS Track','view',req.user.isAdmin)){
  return res.status(403).json({error:'No access'});
 }
 if(!mongoose.Types.ObjectId.isValid(req.params.vehicleId))return res.status(400).json({error:'Invalid vehicle ID'});
 const vehicle=await M.Vehicle.findById(req.params.vehicleId).select('vehicleNumber status gpsLink gpsProviders').lean();
 if(!vehicle)return res.status(404).json({error:'Registered vehicle not found'});
 const matcher=vehicleNumberRegex(vehicle.vehicleNumber);
 let record=await M.VehicleLiveStatus.findOne({
  vehicleNumber:matcher,provider:{$in:GPS_PROVIDERS}
 })
  .sort({gpsTime:-1,syncedAt:-1}).lean();
 if(record){
  try{record=await resolveStoredVehicleAddress(record)}
  catch(error){console.warn(`Reverse geocoding failed for ${record.vehicleNumber}: ${error.message}`)}
 }
 res.json(vehicleLocationPayload(record));
});

function splitHistoryRangeByUtcDay(from,to){
 const ranges=[];
 let day=Date.UTC(from.getUTCFullYear(),from.getUTCMonth(),from.getUTCDate());
 while(day<=to.getTime()){
  const nextDay=day+24*60*60*1000;
  ranges.push({
   from:new Date(Math.max(from.getTime(),day)),
   to:new Date(Math.min(to.getTime(),nextDay-1))
  });
  day=nextDay;
 }
 return ranges;
}

async function fetchFleetxHistory(vehicle,vehicleNumber,vehicleId,from,to){
 const ranges=splitHistoryRangeByUtcDay(from,to);
 const results=new Array(ranges.length);
 let nextRange=0;
 async function worker(){
  while(nextRange<ranges.length){
   const index=nextRange++;
   const range=ranges[index];
   const response=await fleetxService.fetchHistory({
    from:range.from.getTime(),to:range.to.getTime(),vehicleId:String(vehicleId),skipOBD:true
   },{timeoutMs:7000});
   const mapped=mapProviderPayload(response.data,'FleetX',{
    now:new Date(),resolveVehicleNumber:createFleetxVehicleNumberResolver([vehicle])
   });
   if(!mapped.validResponse)throw new Error('FleetX history response did not contain a points list');
   results[index]=mapped.records.filter(record=>
    normalizeNumber(record.vehicleNumber)===vehicleNumber&&record.gpsTime>=range.from&&record.gpsTime<=range.to
   );
  }
 }
 await Promise.all(Array.from({length:Math.min(4,ranges.length)},worker));
 const combined=new Map();
 for(const record of results.flat()){
  const key=`${normalizeNumber(record.vehicleNumber)}:${record.gpsTime.getTime()}`;
  combined.set(key,record);
 }
 const records=[...combined.values()].sort((a,b)=>a.gpsTime-b.gpsTime);
 if(records.length){
  await M.VehicleLocationHistory.bulkWrite(records.map(record=>({
   updateOne:{
    filter:{vehicleNumber:record.vehicleNumber,gpsTime:record.gpsTime,provider:'FleetX'},
    update:{$setOnInsert:{
     vehicle:record.vehicleNumber,vehicleNumber:record.vehicleNumber,lat:record.lat,lng:record.lng,
     providerVehicleId:record.providerVehicleId,vehicleId:record.vehicleId,
     vehicleName:record.vehicleName,deviceId:record.deviceId,driverName:record.driverName,
     totalOdometer:record.totalOdometer,currentStatus:record.currentStatus,
     vehicleStatus:record.vehicleStatus,speed:record.speed,ignition:record.ignition,
     ignitionStatus:record.ignitionStatus,gpsTime:record.gpsTime,provider:'FleetX',syncedAt:new Date()
    }},
    upsert:true
   }
  })),{ordered:false});
 }
 return records;
}

app.get('/api/live-history',auth,(req,res,next)=>{
 if(!req.user.isAdmin&&!hasTabPermission(req.user.perms,'Report','Live History','view',req.user.isAdmin)&&!hasPermission(req.user.perms,'GPS Track','view',req.user.isAdmin))return res.status(403).json({error:'No access'});
 next();
},async(req,res)=>{
 const parseIstDate=value=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||'')))return null;
  const date=new Date(`${value}T00:00:00+05:30`);
  return Number.isFinite(date.getTime())?date:null;
 };
 const from=parseIstDate(req.query.from);
 const to=parseIstDate(req.query.to);
 if(!from||!to||from>to||to>Date.now())return res.status(400).json({error:'Select a valid date range'});
 try{
  const result=await liveHistoryService.buildLiveHistory(M,from,to,new Date());
  res.json(result);
 }catch(error){
  console.error('[live-history] report generation failed',error);
  res.status(500).json({error:'Live History report could not be generated'});
 }
});
app.get('/api/history/search',auth,permission('GPS Track','view'),async(req,res)=>{
 const vehicleNumber=normalizeNumber(req.query.vehicleNumber);
 const provider=String(req.query.provider||'');
 const from=new Date(String(req.query.from||''));
 const to=new Date(String(req.query.to||''));
 if(!vehicleNumber||!GPS_PROVIDERS.includes(provider)||!Number.isFinite(from.getTime())||!Number.isFinite(to.getTime())||from>to||to>Date.now()){
  return res.status(400).json({error:'Select a valid provider, vehicle and past date range'});
 }
 const matcher=vehicleNumberRegex(vehicleNumber);
 const vehicle=await M.Vehicle.findOne({vehicleNumber:matcher,status:'Active'})
  .select('vehicleNumber gpsLink gpsProviders providerVehicleId vehicleId deviceId imei').lean();
 const live=await M.VehicleLiveStatus.findOne({vehicleNumber:matcher,provider}).sort({gpsTime:-1}).lean();
 if(!vehicle||!vehicleHasProvider(vehicle,provider))return res.status(404).json({error:'Registered vehicle not found for the selected provider'});
 let rows=await M.VehicleLocationHistory.find({
  provider,gpsTime:{$gte:from,$lte:to},
  $or:[{vehicleNumber:matcher},{vehicle:matcher}]
 }).sort({gpsTime:1}).lean();
 if(provider==='FleetX'){
  const providerVehicleId=getProviderVehicleId(vehicle,provider)||
   live?.providerVehicleId||live?.vehicleId;
  if(!/^\d+$/.test(String(providerVehicleId??'').trim())){
   if(!rows.length)return res.status(502).json({error:'FleetX vehicle ID is unavailable. Run Sync Now and retry.'});
  }else{
   try{
    const fetched=await fetchFleetxHistory(vehicle,vehicleNumber,providerVehicleId,from,to);
    const byTimestamp=new Map(rows.map(row=>[
     `${normalizeNumber(row.vehicleNumber||row.vehicle)}:${new Date(row.gpsTime).getTime()}`,row
    ]));
    for(const row of fetched){
     byTimestamp.set(`${normalizeNumber(row.vehicleNumber)}:${row.gpsTime.getTime()}`,row);
    }
    rows=[...byTimestamp.values()].sort((a,b)=>new Date(a.gpsTime)-new Date(b.gpsTime));
   }catch(error){
    console.error('[gps-sync] FleetX history request failed',{
     vehicleNumber,statusCode:error.statusCode||null,code:error.code||null
    });
    return res.status(502).json({error:describeProviderFailure('FleetX',error.message)});
   }
  }
 }
 res.json(rows.map(row=>({...row,location:displayLocation(row)})));
});
app.get('/api/history/:vehicle',auth,permission('GPS Track','view'),async(req,res)=>{
 const vehicle=normalizeNumber(req.params.vehicle);const limit=Math.min(500,+req.query.limit||200);
 const matcher=vehicleNumberRegex(vehicle);
 if(req.query.provider&&!GPS_PROVIDERS.includes(req.query.provider)){
  return res.status(400).json({error:'Invalid GPS provider'});
 }
 let provider=req.query.provider;
 if(!provider){
  const registered=await M.Vehicle.findOne({vehicleNumber:matcher,status:'Active'})
   .select('gpsLink gpsProviders').lean();
  provider=primaryGpsProvider(registered)||'Wheelseye';
 }
 const rows=await M.VehicleLocationHistory.find({provider,$or:[{vehicleNumber:matcher},{vehicle:matcher}]})
  .sort({gpsTime:-1}).limit(limit).lean();
 res.json(rows.map(r=>({...r,location:displayLocation(r)})));
});

app.post('/api/plans',auth,permission('Dashboard','edit'),[body('vehicle').trim().notEmpty(),body('planType').isIn(['Loading','Unloading','Maintenance','Waiting','Other']),body('expectedDeparture').optional({checkFalsy:true}).isISO8601()],async(req,res)=>{if(!validationResult(req).isEmpty())return res.status(400).json({error:'Invalid plan'});const plan=await M.VehiclePlan.create({vehicle:req.body.vehicle,plant:req.body.plant,planType:req.body.planType,remarks:req.body.remarks,expectedDeparture:req.body.expectedDeparture,createdBy:req.user.sub,createdByUserId:req.user.sub,createdByName:req.user.fullName});await audit('create_plan',req.user.sub,{vehicle:plan.vehicle,plant:plan.plant},req);res.status(201).json(plan)});
app.put('/api/plans/:id',auth,permission('Dashboard','edit'),[
 body('planType').optional().isIn(['Loading','Unloading','Maintenance','Waiting','Other']),
 body('remarks').optional({nullable:true}).isString(),
 body('expectedDeparture').optional({checkFalsy:true}).isISO8601()
],async(req,res)=>{
 if(!mongoose.Types.ObjectId.isValid(req.params.id))return res.status(404).json({error:'Plan not found'});
 if(!validationResult(req).isEmpty())return res.status(400).json({error:'Invalid plan'});
 const updates={};
 for(const key of ['planType','remarks','expectedDeparture']){
  if(Object.prototype.hasOwnProperty.call(req.body,key))updates[key]=req.body[key];
 }
 if(!Object.keys(updates).length)return res.status(400).json({error:'No plan changes provided'});
 updates.updatedByUserId=req.user.sub;
 updates.updatedByName=req.user.fullName;
 const plan=await M.VehiclePlan.findByIdAndUpdate(req.params.id,{$set:updates},{returnDocument:'after',runValidators:true});
 if(!plan)return res.status(404).json({error:'Plan not found'});
 await audit('edit_plan',req.user.sub,{vehicle:plan.vehicle,plant:plan.plant},req);
 res.json(plan);
});
app.get('/api/plans/:vehicle',auth,permission('Dashboard','view'),async(req,res)=>{
 const filter={
  vehicle:normalizeNumber(req.params.vehicle),
  $and:[getActivePlanExpiryFilter()]
 };
 if(req.query.plant){
  if(!mongoose.Types.ObjectId.isValid(req.query.plant))return res.status(400).json({error:'Invalid plant'});
  filter.plant=req.query.plant;
 }
 const plans=await M.VehiclePlan.find(filter).sort({updatedAt:-1,createdAt:-1,_id:-1}).limit(20).lean();
 const profileIds=[...new Set(plans.flatMap(plan=>[
  plan.createdByUserId,plan.createdBy,plan.updatedByUserId
 ]).map(id=>String(id||'')).filter(id=>mongoose.Types.ObjectId.isValid(id)))];
 const profiles=profileIds.length?await M.User.find({_id:{$in:profileIds}}).select('_id fullName').lean():[];
 const profileNames=new Map(profiles.map(profile=>[String(profile._id),profile.fullName]));
 res.json(plans.map(plan=>{
  const creatorId=String(plan.createdByUserId||plan.createdBy||'');
  const updaterId=String(plan.updatedByUserId||'');
  const createdByName=plan.createdByName||profileNames.get(creatorId)||null;
  const updatedByName=plan.updatedByName||profileNames.get(updaterId)||null;
  return {
   ...plan,createdByName,updatedByName,
    createdByDisplayName:createdByName
  };
 }));
});

app.get('/api/users',auth,permission('Users','view'),async(req,res)=>{
 const users=await M.User.find().sort({fullName:1}).select('-passwordHash');
 res.json(users.map(user=>({...user.toObject(),isAdmin:isAdminAccount(user),notificationSettingsAccess:isAdminAccount(user)||user.notificationSettingsAccess===true,permissions:normalizePermissions(user.permissions,isAdminAccount(user))})));
});
const cctvErrorResponse=(res,error)=>{
 const status=Number(error?.statusCode)||500;
 const message=error?.message&&status<500
  ?error.message
  :status===401||error?.code==='FLEETX_LOGIN_FAILED'
   ?'FleetX login failed. Please check the FleetX API key / username / password in the settings.'
   :status===403
    ?'Camera access is not enabled for this FleetX account. Please contact FleetX support.'
    :status===404
     ?'No recording found for this time. Old footage is overwritten by the camera, try a recent time.'
     :status===504
      ?'FleetX is taking too long, please try again.'
      :'FleetX could not complete this request. Please try again.';
 console.warn('[CCTV] request failed',{code:error?.code||'CCTV_REQUEST_FAILED',status});
 return res.status(status>=400?status:500).json({error:message});
};
app.get('/api/cctv/cameras',auth,permission('CCTV','view'),async(req,res)=>{
 try{
  const vehicles=await M.Vehicle.find().select('vehicleNumber normalizedVehicleNumber').lean();
  const cameras=await fleetxCctvService.getCameras(String(req.query.date||''),vehicles);
  return res.json({cameras});
 }catch(error){
  return cctvErrorResponse(res,error);
 }
});
app.get('/api/cctv/playback',auth,permission('CCTV','view'),async(req,res)=>{
 try{
  const result=await fleetxCctvService.getPlayback(req.query.deviceId,req.query.from,req.query.to);
  return res.json(result);
 }catch(error){
  return cctvErrorResponse(res,error);
 }
});
app.post('/api/users',auth,permission('Users','edit'),[body('fullName').trim().notEmpty(),body('username').trim().notEmpty(),body('password').isLength({min:8}).matches(/[!@#$%^&*(),.?":{}|<>]/)],async(req,res)=>{if(!validationResult(req).isEmpty())return res.status(400).json({error:'Password must have 8 characters and a special character'});if(await M.User.exists({username:req.body.username.toLowerCase()}))return res.status(409).json({error:'Username already exists'});if(req.body.permissions!=null&&(typeof req.body.permissions!=='object'||Array.isArray(req.body.permissions)))return res.status(400).json({error:'Invalid permissions'});const u=await M.User.create({fullName:req.body.fullName,username:req.body.username.toLowerCase(),passwordHash:await bcrypt.hash(req.body.password,12),permissions:normalizePermissions(req.body.permissions)});await audit('create_user',req.user.sub,{username:u.username},req);res.status(201).json(u)});
app.put('/api/users/:id',auth,permission('Users','edit'),async(req,res)=>{
 const u=await M.User.findById(req.params.id);if(!u)return res.status(404).json({error:'User not found'});
 const changesPermissions=Object.prototype.hasOwnProperty.call(req.body,'permissions');
 const changesNotificationAccess=Object.prototype.hasOwnProperty.call(req.body,'notificationSettingsAccess');
 if(changesNotificationAccess&&!isAdminAccount(req.user))return res.status(403).json({error:'Only administrators can change Notification Settings access'});
 if(changesPermissions&&(typeof req.body.permissions!=='object'||req.body.permissions===null||Array.isArray(req.body.permissions)))return res.status(400).json({error:'Invalid permissions'});
 if(changesPermissions&&String(u._id)===String(req.user.sub))return res.status(403).json({error:'You cannot change your own permissions'});
 const targetIsAdmin=isAdminAccount(u);
 if(changesPermissions&&targetIsAdmin)return res.status(403).json({error:'Administrator permissions are locked'});
 if(targetIsAdmin&&req.body.active===false)return res.status(400).json({error:'Admin cannot be deactivated'});
 if(String(u._id)===String(req.user.sub)&&req.body.active===false)return res.status(400).json({error:'You cannot deactivate your own account'});
 if(req.body.fullName)u.fullName=req.body.fullName;
 if(changesPermissions)u.permissions=normalizePermissions(req.body.permissions);
 if(changesNotificationAccess&&!isAdminAccount(u))u.notificationSettingsAccess=req.body.notificationSettingsAccess===true;
 if(typeof req.body.active==='boolean'&&!u.isAdmin)u.active=req.body.active;
 if(req.body.password&&req.body.password.length>=8)u.passwordHash=await bcrypt.hash(req.body.password,12);
 await u.save();await audit('edit_user',req.user.sub,{username:u.username},req);
 res.json({...u.toObject(),isAdmin:isAdminAccount(u),notificationSettingsAccess:isAdminAccount(u)||u.notificationSettingsAccess===true,permissions:normalizePermissions(u.permissions,isAdminAccount(u))});
});
app.delete('/api/users/:id',auth,permission('Users','edit'),async(req,res)=>{
 const u=await M.User.findById(req.params.id);
 if(!u)return res.status(404).json({error:'User not found'});
 if(isAdminAccount(u))return res.status(400).json({error:'Admin cannot be deleted'});
 if(String(u._id)===String(req.user.sub))return res.status(400).json({error:'You cannot delete your own account'});
 if(req.body.confirmText!=='Delete')return res.status(400).json({error:'Type Delete to confirm user deletion'});
 await u.deleteOne();
 await M.AuditLog.create({action:'delete_user',user:req.user.sub,details:{username:u.username},ip:req.ip});
 res.json({ok:true});
});

const uploadDirectory=path.join(__dirname,'uploads');
if(process.env.VERCEL!=='1')fs.mkdirSync(uploadDirectory,{recursive:true});
const uploadStorage=process.env.VERCEL==='1'
 ?multer.memoryStorage()
 :multer.diskStorage({destination:(q,f,c)=>c(null,uploadDirectory),filename:(q,f,c)=>c(null,Date.now()+'-'+f.originalname.replace(/[^a-z0-9._-]/gi,'_'))});
const upload=multer({storage:uploadStorage,limits:{fileSize:1024*1024},fileFilter:(q,f,c)=>['image/png','image/svg+xml','image/webp'].includes(f.mimetype)?c(null,true):c(new Error('Invalid icon type'))});
app.get('/api/gps/settings',auth,permission('GPS Track','view'),async(req,res)=>{
 const saved=await M.GpsSetting.find({provider:{$in:GPS_PROVIDERS}}).lean();
 const settingsByProvider=new Map(saved.map(setting=>[setting.provider,setting]));
 res.json(Object.entries(GPS_PROVIDER_DEFAULTS).map(([provider])=>{
  const setting=settingsByProvider.get(provider);
  return {
   provider,enabled:setting?.enabled!==false
  };
 }));
});
app.put('/api/gps/settings/:provider',auth,permission('GPS Track','edit'),async(req,res)=>{
 const provider=req.params.provider;
 if(!Object.prototype.hasOwnProperty.call(GPS_PROVIDER_DEFAULTS,provider))return res.status(404).json({error:'GPS provider not found'});
 if(typeof req.body.enabled!=='boolean')return res.status(400).json({error:'Provider enabled must be true or false'});
 const setting=await M.GpsSetting.findOneAndUpdate({provider},{$set:{
  enabled:req.body.enabled,credentialsReference:GPS_PROVIDER_DEFAULTS[provider].credentialsReference
 }},{upsert:true,returnDocument:'after',runValidators:true});
 await audit('edit_gps_provider_settings',req.user.sub,{provider,enabled:setting.enabled},req);
 res.json({provider:setting.provider,enabled:setting.enabled});
});
app.post('/api/settings/icons',auth,permission('GPS Track','edit'),upload.fields([{name:'running',maxCount:1},{name:'stopped',maxCount:1}]),async(req,res)=>{
 for(const key of ['running','stopped'])if(req.files[key]){
  const file=req.files[key][0];
  const value=file.buffer
   ?`data:${file.mimetype};base64,${file.buffer.toString('base64')}`
   :'/uploads/'+file.filename;
  await M.AppSetting.findOneAndUpdate({key:`${key}Icon`},{$set:{value}}, {upsert:true});
 }
 await audit('edit_icons',req.user.sub,{},req);res.json(await M.AppSetting.find({key:/Icon$/}));
});
app.get('/api/settings',auth,permission('GPS Track','view'),(req,res)=>M.AppSetting.find().then(x=>res.json(Object.fromEntries(x.map(v=>[v.key,v.value])))));

async function createLocationShare(vehicleNumber,userId){
 const token=crypto.randomBytes(24).toString('hex');
 const link=await M.ShareLink.create({
  vehicleNumber,token,expiresAt:new Date(Date.now()+24*60*60*1000),createdBy:userId
 });
 return {url:`/share/${link.token}`,token,expiresAt:link.expiresAt};
}
app.post('/api/share',auth,permission('GPS Track','edit'),async(req,res)=>{
 const vehicleNumber=normalizeNumber(req.body.vehicleNumber);
 if(!await M.VehicleLiveStatus.exists({vehicleNumber,provider:{$in:GPS_PROVIDERS}}))return res.status(404).json({error:'Vehicle not found'});
 res.status(201).json(await createLocationShare(vehicleNumber,req.user.sub));
});
app.post('/api/tracking/vehicles/:vehicleId/share',auth,permission('GPS Track','edit'),async(req,res)=>{
 if(!mongoose.Types.ObjectId.isValid(req.params.vehicleId))return res.status(400).json({error:'Invalid vehicle ID'});
 const vehicle=await M.Vehicle.findById(req.params.vehicleId).select('vehicleNumber status gpsLink gpsProviders').lean();
 if(!vehicle||vehicle.status!=='Active')return res.status(404).json({error:'Registered vehicle not found'});
 const provider=primaryGpsProvider(vehicle);
 if(!provider)return res.status(404).json({error:'No GPS provider is configured for this vehicle'});
 const vehicleMatcher=vehicleNumberRegex(vehicle.vehicleNumber);
 const records=await M.VehicleLiveStatus.find({vehicleNumber:vehicleMatcher,provider}).sort({gpsTime:-1,syncedAt:-1}).select('lat lng').lean();
 if(!records.some(record=>reverseGeocoding.validCoordinates(record.lat,record.lng)))return res.status(404).json({error:'GPS coordinates are unavailable'});
 res.status(201).json(await createLocationShare(vehicle.vehicleNumber,req.user.sub));
});
app.post('/api/share/:token/revoke',auth,permission('GPS Track','edit'),async(req,res)=>{await M.ShareLink.findOneAndUpdate({token:req.params.token},{$set:{revoked:true}});res.json({ok:true})});
app.get('/share/:token',async(req,res)=>{const l=await M.ShareLink.findOne({token:req.params.token,revoked:false,expiresAt:{$gt:new Date()}});if(!l)return res.status(404).send('This location link is invalid or expired');const live=await M.VehicleLiveStatus.findOne({vehicleNumber:l.vehicleNumber,provider:{$in:GPS_PROVIDERS}});const speed=live?.speed==null?'N/A':String(live.speed);const location=live?displayLocation(live):'No data';const map=live&&reverseGeocoding.validCoordinates(live.lat,live.lng)?`<a href="https://www.google.com/maps?q=${live.lat},${live.lng}" target="_blank" rel="noreferrer">Open map</a>`:'';res.type('html').send(`<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>${l.vehicleNumber} - Sikka Fleet</title></head><body style="margin:0;font-family:Arial;background:#eef2ff"><h2 style="padding:16px;margin:0">${l.vehicleNumber}</h2><div style="padding:16px"><b>Location:</b> ${location} ${map}<br><b>GPS time:</b> ${live?.gpsTime?.toLocaleString('en-IN')||'No data'}<br><b>Speed:</b> ${speed}<br><b>IGN:</b> ${live?.ignition==null?'N/A':String(live.ignition)}${live?.stale?'<br><b>GPS data:</b> Stale':''}</div></body></html>`)});

function escapeRegex(value){return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}
app.post('/api/ai/chat',auth,permission('Sikka AI','view'),aiChatLimiter,
 ...aiChatRequestValidators,
 async(req,res)=>{
  const validationError=getAiChatValidationError(req);
  if(validationError)return res.status(400).json({error:validationError});
  const question=sikkaAiService.cleanChatQuestion(req.body.message);
  if(!question.trim())return res.status(400).json({error:'Sawal khaali nahi ho sakta.'});
  const containsSensitiveInput=sikkaAiService.containsSensitiveInput(question);
  const savedQuestion=containsSensitiveInput?'[Sensitive content omitted]':question;
  const sessionId=String(req.body.sessionId||'').trim()||crypto.randomUUID();
  const askedAt=new Date();
  let answer;
  let queryFailed=false;
  let referenceCode=null;
  let responseLanguage=sikkaAiService.detectLanguage(question);
  try{
   const previousChat=await M.SikkaAiChat.findOne({
    userId:req.user.sub,sessionId,expireAt:{$gt:askedAt}
   }).sort({askedAt:-1}).select('language').lean();
   const authorizedPages={
    dashboard:hasPermission(req.user.perms,'Dashboard','view',req.user.isAdmin),
    plant:hasPermission(req.user.perms,'Plant','view',req.user.isAdmin),
    vehicleRegistry:hasPermission(req.user.perms,'Vehicle Registry','view',req.user.isAdmin),
     gpsTrack:hasPermission(req.user.perms,'GPS Track','view',req.user.isAdmin),
     tripBoard:hasPermission(req.user.perms,'Trip Board','view',req.user.isAdmin),
     report:hasPermission(req.user.perms,'Report','view',req.user.isAdmin),
     registryHub:hasPermission(req.user.perms,'Registry Hub','view',req.user.isAdmin)
   };
   const language=sikkaAiService.detectLanguage(question,previousChat?.language);
   responseLanguage=language;
   answer=containsSensitiveInput
    ?{type:'text',language,text:language==='hi'
     ?'कृपया पासवर्ड, टोकन या API key चैट में साझा न करें। संवेदनशील टेक्स्ट हिस्ट्री में सेव नहीं किया गया।'
     :'Please do not share passwords, tokens, or API keys in chat. Sensitive text was not saved to chat history.'}
    :await sikkaAiService.answerQuestion(question,{
     models:M,now:askedAt,previousLanguage:previousChat?.language,permissions:authorizedPages,
     resolveLocation:async record=>{
      try{return await resolveStoredVehicleAddress(record)}
      catch(error){
       console.warn(`Reverse geocoding failed for ${record.vehicleNumber}: ${error.message}`);
       return record;
      }
     }
    });
  }
  catch(error){
    queryFailed=true;
    referenceCode=`SAI-${crypto.randomInt(1000,10000)}`;
    console.error('[Sikka AI] answer generation failed', {
     referenceCode,userId:String(req.user.sub),message:error?.message||String(error),stack:error?.stack||'No stack available'
    });
    answer={type:'text',language:responseLanguage,text:responseLanguage==='hi'
     ?`कुछ गड़बड़ हुई। Reference: ${referenceCode}. Sikka AI अभी डेटाबेस से डेटा नहीं पढ़ पा रहा; कृपया थोड़ी देर बाद कोशिश करें।`
     :`Something went wrong. Reference: ${referenceCode}. Sikka AI could not read fleet data right now; please try again shortly.`};
  }
  if(!answer||typeof answer.text!=='string'||!answer.text.trim()){
    queryFailed=true;
    referenceCode=referenceCode||`SAI-${crypto.randomInt(1000,10000)}`;
    console.error('[Sikka AI] answer generation returned an empty reply', {referenceCode,userId:String(req.user.sub)});
    answer={type:'text',language:responseLanguage,text:responseLanguage==='hi'
     ?`कुछ गड़बड़ हुई। Reference: ${referenceCode}. Sikka AI को वैध जवाब नहीं मिला; कृपया फिर कोशिश करें।`
     :`Something went wrong. Reference: ${referenceCode}. Sikka AI could not prepare a valid answer; please try again.`};
  }
  const answeredAt=new Date();
  const responseData={
   ...answer,userFullName:req.user.fullName,sessionId,askedAt,answeredAt,
   ...(referenceCode?{referenceCode}:{}),historySaved:true
  };
  try{
   await M.SikkaAiChat.create({
    userId:req.user.sub,username:req.user.username,userFullName:req.user.fullName,fullName:req.user.fullName,
    role:isAdminAccount(req.user)?'admin':'user',sessionId,question:savedQuestion,answer,
    askedAt,answeredAt,language:answer.language||'en',createdAt:askedAt,
    expireAt:sikkaAiService.getChatExpiry(askedAt)
   });
    return res.status(queryFailed?503:200).json(responseData);
  }catch(error){
    const historyReferenceCode=`SAI-${crypto.randomInt(1000,10000)}`;
    console.error('[Sikka AI] chat history save failed', {
     referenceCode:historyReferenceCode,userId:String(req.user.sub),
     message:error?.message||String(error),stack:error?.stack||'No stack available'
    });
    return res.status(queryFailed?503:200).json({
     ...responseData,historySaved:false,
     historyError:`Chat history save nahi hui. Reference: ${historyReferenceCode}.`
    });
  }
 });

app.get('/api/ai/latest',auth,permission('Sikka AI','view'),async(req,res)=>{
 const now=new Date();
 const filter={userId:req.user.sub,expireAt:{$gt:now},createdAt:{$gte:new Date(now.getTime()-7*24*60*60*1000),$lte:now}};
 const latest=await M.SikkaAiChat.findOne(filter).sort({createdAt:-1}).select('sessionId').lean();
 if(!latest)return res.json({sessionId:null,items:[]});
 const items=await M.SikkaAiChat.find({...filter,sessionId:latest.sessionId})
  .select('username userFullName fullName role sessionId question answer askedAt answeredAt language createdAt')
  .sort({askedAt:1,createdAt:1}).limit(100).lean();
 res.json({sessionId:latest.sessionId,items});
});

app.get('/api/ai/history',auth,permission('Sikka AI','view'),async(req,res)=>{
 const now=new Date(),limit=Math.max(1,Math.min(50,Number(req.query.limit)||20));
 const page=Math.max(1,Number(req.query.page)||1);
 const search=String(req.query.search||'').trim().slice(0,100);
 const filter={userId:req.user.sub,expireAt:{$gt:now},createdAt:{$gte:new Date(now.getTime()-7*24*60*60*1000),$lte:now}};
 if(search){
  const regex=new RegExp(escapeRegex(search),'i');
  filter.$or=[{question:regex},{'answer.text':regex}];
 }
 const [items,total]=await Promise.all([
  M.SikkaAiChat.find(filter).select('username userFullName fullName role sessionId question answer askedAt answeredAt language createdAt').sort({createdAt:-1}).skip((page-1)*limit).limit(limit).lean(),
  M.SikkaAiChat.countDocuments(filter)
 ]);
 res.json({items,total,page,limit,pages:Math.ceil(total/limit)});
});

app.get('/api/ai/history/records',auth,permission('Sikka AI','view'),permission('GPS Track','view'),aiReadLimiter,async(req,res)=>{
 const vehicleNumber=normalizeNumber(req.query.vehicleNumber);
 const allVehicles=req.query.allVehicles==='true';
 const from=new Date(String(req.query.from||''));
 const to=new Date(String(req.query.to||''));
 const now=new Date();
 const offset=Number(req.query.offset??0);
 const limit=Math.max(1,Math.min(20,Number(req.query.limit)||20));
 if((!allVehicles&&vehicleNumber.length<7)||!Number.isFinite(from.getTime())||!Number.isFinite(to.getTime())||
  !Number.isInteger(offset)||offset<0||offset>50000||from>to){
  return res.status(400).json({error:'Invalid history range'});
 }
 if(to>now)return res.status(400).json({error:sikkaAiService.FUTURE_HISTORY_REPLY});
 const cutoff=sikkaAiService.getHistoryCutoff(now);
 if(from<cutoff)return res.status(400).json({error:sikkaAiService.HISTORY_LIMIT_REPLY});
 let filter;
 if(allVehicles){
  const registered=await M.Vehicle.find({status:'Active'})
   .select('vehicleNumber gpsLink gpsProviders').lean();
  const vehicleNumbers=[...new Set(registered
   .filter(sikkaAiService.hasGpsConfiguration)
   .map(vehicle=>normalizeNumber(vehicle.vehicleNumber))
   .filter(Boolean))];
  if(!vehicleNumbers.length)return res.json({rows:[],total:0,offset,limit});
  const vehicleMatchers=vehicleNumbers.map(vehicleNumberRegex).filter(Boolean);
  filter={
   $or:[{vehicleNumber:{$in:vehicleMatchers}},{vehicle:{$in:vehicleMatchers}}],
   provider:{$in:GPS_PROVIDERS},
   gpsTime:{$gte:from,$lte:to}
  };
 }else{
  const matcher=vehicleNumberRegex(vehicleNumber);
  const vehicle=await M.Vehicle.findOne({vehicleNumber:matcher,status:'Active'})
   .select('vehicleNumber gpsLink gpsProviders').lean();
  if(!vehicle){
   return res.status(404).json({error:'Vehicle number was not found in the active registry.'});
  }
  const provider=primaryGpsProvider(vehicle);
  if(!provider)return res.status(404).json({error:'Vehicle has no configured GPS provider.'});
  filter={$or:[{vehicleNumber:matcher},{vehicle:matcher}],provider,gpsTime:{$gte:from,$lte:to}};
 }
 const [records,total]=await Promise.all([
  M.VehicleLocationHistory.find(filter).sort({gpsTime:1}).skip(offset).limit(limit).lean(),
  M.VehicleLocationHistory.countDocuments(filter)
 ]);
 res.json({rows:records.map(sikkaAiService.mapHistoryRecord),total,offset,limit});
});

app.get('/api/ai/admin/chats',auth,permission('Sikka AI','view'),requireAdmin,async(req,res)=>{
 const now=new Date(),sevenDaysAgo=new Date(now.getTime()-7*24*60*60*1000);
 const limit=Math.max(1,Math.min(50,Number(req.query.limit)||20));
 const page=Math.max(1,Number(req.query.page)||1);
 const filter={expireAt:{$gt:now},createdAt:{$gte:sevenDaysAgo,$lte:now}};
 const username=String(req.query.username||'').trim().slice(0,100);
 const search=String(req.query.search||'').trim().slice(0,100);
 const from=String(req.query.from||'').trim();
 const to=String(req.query.to||'').trim();
 if(username)filter.username=username;
 if(from){
  const start=sikkaAiService.parseAdminDate(from);
  if(!start||start>now)return res.status(400).json({error:'Invalid or future start date'});
  filter.createdAt.$gte=new Date(Math.max(filter.createdAt.$gte.getTime(),start.getTime()));
 }
 if(to){
  const end=sikkaAiService.parseAdminDate(to,true);
  if(!end)return res.status(400).json({error:'Invalid end date'});
  filter.createdAt.$lte=new Date(Math.min(filter.createdAt.$lte.getTime(),end.getTime(),now.getTime()));
 }
 if(filter.createdAt.$gte>filter.createdAt.$lte)return res.status(400).json({error:'Start date must be on or before end date'});
 if(search){
  const regex=new RegExp(escapeRegex(search),'i');
  filter.$or=[{question:regex},{'answer.text':regex},{username:regex},{fullName:regex},{userFullName:regex}];
 }
 const [items,total,usernames]=await Promise.all([
  M.SikkaAiChat.find(filter).select('username userFullName fullName role sessionId question answer askedAt answeredAt language createdAt').sort({createdAt:-1}).skip((page-1)*limit).limit(limit).lean(),
  M.SikkaAiChat.countDocuments(filter),
  M.SikkaAiChat.distinct('username',{expireAt:{$gt:now},createdAt:{$gte:sevenDaysAgo,$lte:now}})
 ]);
 res.json({items,total,page,limit,pages:Math.ceil(total/limit),usernames:usernames.sort((a,b)=>a.localeCompare(b))});
});

function startDailyJobs(){
 cron.schedule('0 0 * * *',async()=>{
  try{
   const result=await M.SikkaAiChat.deleteMany({expireAt:{$lte:new Date()}});
   if(result.deletedCount)console.info(`Sikka AI daily cleanup removed ${result.deletedCount} expired chat(s).`);
  }catch(error){console.error('Sikka AI daily chat cleanup failed:',error)}
 },{timezone:'Asia/Kolkata'});
 cron.schedule('0 2 * * *',()=>historyRetention.cleanupHistory(M),{timezone:'Asia/Kolkata'});
 cron.schedule('0 11 * * *',async()=>{
  try{
   const dateKey=notificationService.indiaToday();
   await notificationService.runSchedulerEvent(M,`daily:${dateKey}`,'Auto - Daily',dateKey,()=>notificationService.runDailyEmail(M));
  }catch(error){
   console.error('[notifications] 11 AM IST backend scheduler failed',error);
  }
 },{timezone:'Asia/Kolkata'});
 try{
  const dateKey=notificationService.indiaToday();
  const istHour=Number(new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kolkata',hour:'2-digit',hourCycle:'h23'}).format(new Date()).split(':')[0]);
  if(istHour>=11){
   notificationService.runSchedulerEvent(M,`daily:${dateKey}`,'Auto - Daily',dateKey,()=>notificationService.runDailyEmail(M))
    .then(daily=>console.info('[notifications] startup catch-up run',{date:dateKey,status:daily.skipped?'skipped':'success',sent:daily.sentEmail||0,failed:daily.failedEmail||0,recipients:daily.recipients||[]}))
    .catch(error=>console.error('[notifications] startup catch-up failed',error));
  }
 }catch(error){
  console.error('[notifications] startup catch-up could not be queued',error);
 }
}

function startLocalGpsScheduler(){
 if(process.env.VERCEL||localGpsSchedulerTimer)return;
 localGpsSchedulerNextAt=new Date(Date.now()+GPS_SYNC_INTERVAL_MS);
 localGpsSchedulerTimer=setInterval(()=>{
  localGpsSchedulerNextAt=new Date(Date.now()+GPS_SYNC_INTERVAL_MS);
  runSync('AUTO',{triggerSource:'local-scheduler'}).catch(error=>{
   console.error('[gps-sync] Local scheduled sync failed',{
    errorType:error.name||'Error',
    message:'The sync cycle ended before provider results were available.'
   });
  });
 },GPS_SYNC_INTERVAL_MS);
 console.info(`[gps-sync] Local auto-sync enabled; next run at ${localGpsSchedulerNextAt.toISOString()}`);
 runSync('AUTO',{triggerSource:'local-scheduler-startup'}).catch(error=>{
  console.error('[gps-sync] Local startup sync failed',{
   errorType:error.name||'Error',
   message:'The sync cycle ended before provider results were available.'
  });
 });
}

app.post('/api/internal/gps-sync',async(req,res,next)=>{
 const configuredSecret=getCronSecret();
 if(configuredSecret.length<32){
  return res.status(503).json({error:'CRON_SECRET must be configured to trigger GPS sync'});
 }
 const authorization=String(req.get('authorization')||'');
 const match=authorization.match(/^Bearer\s+(.+)$/i);
 const candidate=match?.[1]||req.get('x-cron-secret')||'';
 if(!isGpsSchedulerSecretValid(candidate,configuredSecret)){
  return res.status(401).json({error:'Unauthorized'});
 }
 try{
  const requestedSource=String(req.get('x-sync-source')||'').trim().toLowerCase();
  const triggerSource=['github-actions','internal'].includes(requestedSource)
   ?requestedSource:'internal';
  const result=await runSync('AUTO',{triggerSource});
  return res.status(result.started?200:409).json({
   ok:true,...publicSyncResponse(result)
  });
 }catch(error){
  console.error('[gps-sync] internal request failed',{
   message:error.message||'GPS synchronization did not complete'
  });
  return res.status(500).json({ok:false,error:'GPS synchronization did not complete'});
 }
});

app.use('/api',(req,res)=>res.status(404).json({error:'API endpoint not found'}));
app.use('/api',(error,req,res,next)=>{
 const isSikkaAi=req.originalUrl.startsWith('/api/ai/');
 const referenceCode=isSikkaAi?`SAI-${crypto.randomInt(1000,10000)}`:null;
 console.error(`[${isSikkaAi?'Sikka AI':'API'}] request failed`,{
  method:req.method,path:req.path,...(referenceCode?{referenceCode}:{}),
  message:error?.message||String(error),stack:error?.stack||'No stack available'
 });
 if(res.headersSent)return next(error);
 const status=Number(error.statusCode||error.status)||500;
 const language=isSikkaAi?sikkaAiService.detectLanguage(req.body?.message):'en';
 const message=isSikkaAi
  ?language==='hi'
   ?`कुछ गड़बड़ हुई। Reference: ${referenceCode}. Sikka AI अनुरोध अभी पूरा नहीं हो सका।`
   :`Something went wrong. Reference: ${referenceCode}. The Sikka AI request could not be completed.`
  :'Request complete nahi ho saki.';
 return res.status(status>=400?status:500).json({error:message,...(referenceCode?{referenceCode}:{})});
});

async function start(){
 const missing=[];
 if(!String(process.env.MONGO_URI||process.env.MONGODB_URI||'').trim())missing.push('MONGO_URI or MONGODB_URI');
 for(const name of ['JWT_SECRET','ADMIN_USERNAME','ADMIN_PASSWORD']){
  if(!String(process.env[name]||'').trim())missing.push(name);
 }
 if(missing.length){
  console.warn(`[startup] Missing environment variables: ${missing.join(', ')}`);
 }
 if(!getCronSecret()){
  console.warn('[startup] CRON_SECRET is missing; protected external GPS sync triggers are disabled');
 }
 try{
  await ensureInitialized();
  if(!process.env.VERCEL){
   startDailyJobs();
   startLocalGpsScheduler();
  }
  const dist=path.join(__dirname,'../frontend/dist');
  if(process.env.NODE_ENV==='production'&&fs.existsSync(dist)){
   app.use(express.static(dist));
   app.use((req,res,next)=>{if(req.method==='GET'&&!req.path.startsWith('/api/')&&!req.path.startsWith('/share/'))return res.sendFile(path.join(dist,'index.html'));return next();});
  }
  const port=Number(process.env.PORT)||5000;
  app.listen(port,'0.0.0.0',()=>console.log(`SIKKA FLEET API running on 0.0.0.0:${port}`));
 }catch(e){console.error('Failed to start:',e.message);}
}

if(require.main===module){
 start();
}

module.exports=app;
