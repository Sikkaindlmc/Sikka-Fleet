'use strict';

const reverseGeocoding=require('./reverseGeocodingService');
const {getPlantRadiusMeters}=require('./plantGeofence');
const {GPS_SYNC_INTERVAL_MS}=require('./gpsSyncSchedule');
const {normalizeVehicleNumber,vehicleNumberRegex}=require('./vehicleIdentity');

const IST_OFFSET_MS=5.5*60*60*1000;

function localDayUtcParts(date) {
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(date);
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
 return {year:Number(values.year),month:Number(values.month),day:Number(values.day)};
}

function istDayStart(date) {
 const {year,month,day}=localDayUtcParts(date);
 return new Date(Date.UTC(year,month-1,day)-IST_OFFSET_MS);
}

function addIstDays(date,count) {
 const {year,month,day}=localDayUtcParts(date);
 return new Date(Date.UTC(year,month-1,day+count)-IST_OFFSET_MS);
}

function formatDay(date) {
 const {year,month,day}=localDayUtcParts(date);
 return `${String(day).padStart(2,'0')}-${String(month).padStart(2,'0')}-${year}`;
}

function haversine(a,b) {
 const toRad=value=>value*Math.PI/180;
 const dLat=toRad(b.lat-a.lat),dLng=toRad(b.lng-a.lng);
 const value=Math.sin(dLat/2)**2+Math.cos(toRad(a.lat))*Math.cos(toRad(b.lat))*Math.sin(dLng/2)**2;
 return 6371000*2*Math.atan2(Math.sqrt(value),Math.sqrt(1-value));
}

function nearestPlant(record,plants) {
 if(!reverseGeocoding.validCoordinates(record?.lat,record?.lng))return null;
 let nearest=null,distance=Infinity;
 for(const plant of plants){
  const next=haversine({lat:Number(record.lat),lng:Number(record.lng)},{lat:Number(plant.lat),lng:Number(plant.lng)});
  if(next<=getPlantRadiusMeters(plant)&&next<distance){nearest=plant;distance=next}
 }
 return nearest;
}

function locationName(record) {
 const candidates=[
  record?.nearestLocation,record?.readableLocation,record?.address,record?.locality,
  record?.nearby,record?.road,record?.cityOrVillage,record?.city,record?.district
 ];
 for(const value of candidates){
  if(typeof value==='string'&&value.trim()&&
   !/^\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*$/.test(value)&&
   !/^(?:address|location)\s+unavailable$/i.test(value.trim())&&
   !/\b(?:undefined|null)\b/i.test(value)){
   return value.trim();
  }
 }
 return '';
}

function formatDuration(milliseconds) {
 const minutes=Math.max(0,Math.floor(milliseconds/60000));
 return formatMinutes(minutes);
}

function formatMinutes(minutes) {
 const whole=Math.max(0,Math.round(minutes));
 return `${String(Math.floor(whole/60)).padStart(2,'0')}:${String(whole%60).padStart(2,'0')}`;
}

function overlapMs(start,end,dayStart,dayEnd) {
 return Math.max(0,Math.min(end,dayEnd)-Math.max(start,dayStart));
}

function statusAt(record,plants,stays,atMs) {
 const stay=(stays||[]).find(item=>{
  const entry=new Date(item.entryTime).getTime();
  const exit=item.exitTime?new Date(item.exitTime).getTime():Infinity;
  return atMs>=entry&&atMs<exit;
 });
 if(stay?.plant?.name)return {kind:'plant',name:stay.plant.name};
 if(!record||record.stale===true||!reverseGeocoding.validCoordinates(record.lat,record.lng))return null;
 const plant=nearestPlant(record,plants);
 if(plant)return {kind:'plant',name:plant.name};
 return {kind:'outside',location:locationName(record)};
}

function addAllocation(plantTotals,outsideLocations,milliseconds,status) {
 if(milliseconds<=0||!status)return 0;
 if(status.kind==='plant'){
  plantTotals.set(status.name,(plantTotals.get(status.name)||0)+milliseconds);
  return 0;
 }
 if(status.location){
  outsideLocations.set(status.location,(outsideLocations.get(status.location)||0)+milliseconds);
 }
 return milliseconds;
}

function allocateInterval(plantTotals,outsideLocations,start,end,s1,s2,dayStartMs,dayEndMs) {
 const totalMs=overlapMs(start,end,dayStartMs,dayEndMs);
 if(totalMs<=0)return 0;
 const isGap=end-start>GPS_SYNC_INTERVAL_MS*2;
 if(!isGap){
  return addAllocation(plantTotals,outsideLocations,totalMs,s1);
 }
 if(s1.kind==='plant'&&s2.kind==='plant'){
  if(s1.name===s2.name){
   return addAllocation(plantTotals,outsideLocations,totalMs,s1);
  }
  const mid=start+(end-start)/2;
  addAllocation(plantTotals,outsideLocations,overlapMs(start,mid,dayStartMs,dayEndMs),s1);
  addAllocation(plantTotals,outsideLocations,overlapMs(mid,end,dayStartMs,dayEndMs),s2);
  return 0;
 }
 if(s1.kind==='outside'&&s2.kind==='outside'){
  if(s1.location===s2.location){
   return addAllocation(plantTotals,outsideLocations,totalMs,s1);
  }
  const mid=start+(end-start)/2;
  addAllocation(plantTotals,outsideLocations,overlapMs(start,mid,dayStartMs,dayEndMs),s1);
  addAllocation(plantTotals,outsideLocations,overlapMs(mid,end,dayStartMs,dayEndMs),s2);
  return totalMs;
 }
 const mid=start+(end-start)/2;
 let outMs=0;
 outMs+=addAllocation(plantTotals,outsideLocations,overlapMs(start,mid,dayStartMs,dayEndMs),s1);
 outMs+=addAllocation(plantTotals,outsideLocations,overlapMs(mid,end,dayStartMs,dayEndMs),s2);
 return outMs;
}

function balanceDayMinutes(plantTotals,outsideMs,elapsedMs) {
 const targetMinutes=Math.max(0,Math.floor(elapsedMs/60000));
 const buckets=[];
 for(const [name,ms] of plantTotals.entries()){
  const exact=ms/60000;
  const floored=Math.floor(exact);
  buckets.push({type:'plant',name,floored,remainder:exact-floored});
 }
 const outExact=outsideMs/60000;
 const outFloored=Math.floor(outExact);
 buckets.push({type:'outside',name:'__outside__',floored:outFloored,remainder:outExact-outFloored});

 const sumFloored=buckets.reduce((sum,b)=>sum+b.floored,0);
 let deficit=targetMinutes-sumFloored;
 if(deficit>0){
  const ranked=[...buckets].sort((a,b)=>b.remainder-a.remainder);
  for(let i=0;i<deficit&&i<ranked.length;i++){
   ranked[i].floored+=1;
  }
 }
 const balancedPlants=[];
 let balancedOutside=0;
 for(const bucket of buckets){
  if(bucket.type==='outside'){
   balancedOutside=bucket.floored;
  }else if(bucket.floored>0){
   balancedPlants.push([bucket.name,bucket.floored]);
  }
 }
 return {balancedPlants,balancedOutside};
}

async function buildLiveHistory(models,fromDate,toDate,now=new Date()) {
 const fromStart=istDayStart(fromDate);
 const toStart=istDayStart(toDate);
 if(!Number.isFinite(fromStart.getTime())||!Number.isFinite(toStart.getTime())||fromStart>toStart){
  return {rows:[]};
 }
 const nowMs=now.getTime();
 const [vehicles,plants]=await Promise.all([
  models.Vehicle.find({status:'Active'}).select('vehicleNumber').lean(),
  models.Plant.find({status:'Active'}).lean()
 ]);
 const activeVehicles=[...new Map(vehicles.map(vehicle=>{
  const number=normalizeVehicleNumber(vehicle.vehicleNumber);
  return [number,{...vehicle,vehicleNumber:number}];
 }).filter(([number])=>number)).values()].sort((a,b)=>a.vehicleNumber.localeCompare(b.vehicleNumber));
 const vehicleNumbers=activeVehicles.map(vehicle=>vehicle.vehicleNumber);
 const matchers=vehicleNumbers.map(vehicleNumberRegex).filter(Boolean);
 if(!matchers.length)return {rows:[]};

 const rangeEnd=addIstDays(toStart,1);
 const queryStart=fromStart.getTime()>nowMs?fromStart:new Date(fromStart.getTime()-24*60*60*1000);
 const queryEnd=addIstDays(toStart,2);
 const [history,stays]=await Promise.all([
  models.VehicleLocationHistory.find({
   gpsTime:{$gte:queryStart,$lte:queryEnd},
   $or:[{vehicleNumber:{$in:matchers}},{vehicle:{$in:matchers}}]
  }).sort({gpsTime:1}).lean(),
  models.VehiclePlantStay.find({
   normalizedVehicleNumber:{$in:vehicleNumbers},
   entryTime:{$lt:queryEnd},
   $or:[{exitTime:null},{exitTime:{$gt:queryStart}}]
  }).populate('plant').lean()
 ]);
 const historyByVehicle=new Map();
 for(const record of history){
  const number=normalizeVehicleNumber(record.vehicleNumber||record.vehicle);
  if(!number)continue;
  if(!historyByVehicle.has(number))historyByVehicle.set(number,[]);
  historyByVehicle.get(number).push(record);
 }
 const staysByVehicle=new Map();
 for(const stay of stays){
  const number=normalizeVehicleNumber(stay.normalizedVehicleNumber||stay.vehicle);
  if(!number)continue;
  if(!staysByVehicle.has(number))staysByVehicle.set(number,[]);
  staysByVehicle.get(number).push(stay);
 }

 const rows=[];
 for(let dayStart=fromStart;dayStart<=toStart;dayStart=addIstDays(dayStart,1)){
  const dayNumber=istDayStart(dayStart);
  const naturalEnd=new Date(dayNumber.getTime()+24*60*60*1000);
  const dayEnd=new Date(Math.min(naturalEnd.getTime(),nowMs));
  const elapsedMs=dayEnd>dayStart?dayEnd-dayStart:0;
  for(const vehicle of activeVehicles){
   const number=vehicle.vehicleNumber;
   const vehicleStays=(staysByVehicle.get(number)||[]).filter(Boolean);
   const validRecords=(historyByVehicle.get(number)||[])
    .map(record=>({...record,gpsTime:new Date(record.gpsTime)}))
    .filter(record=>Number.isFinite(record.gpsTime.getTime())&&record.stale!==true&&reverseGeocoding.validCoordinates(record.lat,record.lng))
    .sort((a,b)=>a.gpsTime-b.gpsTime)
    .map(record=>{
     const time=record.gpsTime.getTime();
     return {time,status:statusAt(record,plants,vehicleStays,time)};
    });

   const dayStartMs=dayStart.getTime();
   const dayEndMs=dayEnd.getTime();
   const naturalEndMs=naturalEnd.getTime();
   const hasSignalOnDay=validRecords.some(record=>record.time>=dayStartMs&&record.time<naturalEndMs&&record.time<=dayEndMs);

   if(!hasSignalOnDay){
    rows.push({
     date:formatDay(dayNumber),
     vehicleNumber:number,
     plantStayHour:'',
     outsideStayHour:'',
     outsideLocation1:'',
     outsideLocation2:'',
     gpsSignalLoss:elapsedMs>0?formatDuration(elapsedMs):''
    });
    continue;
   }

   const plantTotals=new Map();
   const outsideLocations=new Map();
   let outsideMs=0;

   const firstRecord=validRecords[0];
   if(firstRecord.time>dayStartMs){
    const leadMs=overlapMs(dayStartMs,firstRecord.time,dayStartMs,dayEndMs);
    outsideMs+=addAllocation(plantTotals,outsideLocations,leadMs,firstRecord.status);
   }

   for(let index=0;index<validRecords.length-1;index++){
    const current=validRecords[index],next=validRecords[index+1];
    outsideMs+=allocateInterval(plantTotals,outsideLocations,current.time,next.time,current.status,next.status,dayStartMs,dayEndMs);
   }

   const lastRecord=validRecords[validRecords.length-1];
   if(lastRecord.time<dayEndMs){
    const tailMs=overlapMs(lastRecord.time,dayEndMs,dayStartMs,dayEndMs);
    outsideMs+=addAllocation(plantTotals,outsideLocations,tailMs,lastRecord.status);
   }

   const {balancedPlants,balancedOutside}=balanceDayMinutes(plantTotals,outsideMs,elapsedMs);
   const locations=[...outsideLocations.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
   rows.push({
    date:formatDay(dayNumber),
    vehicleNumber:number,
    plantStayHour:balancedPlants.length?balancedPlants.map(([name,minutes])=>`${name} – ${formatMinutes(minutes)} Hrs`).join(', '):'',
    outsideStayHour:balancedOutside>0?formatMinutes(balancedOutside):'',
    outsideLocation1:balancedOutside>0?(locations[0]?.[0]||''):'',
    outsideLocation2:balancedOutside>0?(locations[1]?.[0]||''):'',
    gpsSignalLoss:''
   });
  }
 }
 return {rows};
}

module.exports={buildLiveHistory,formatDay,formatDuration,istDayStart};
