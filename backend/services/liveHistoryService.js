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
 return `${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`;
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
 if(milliseconds<=0||!status)return;
 if(status.kind==='plant'){
  plantTotals.set(status.name,(plantTotals.get(status.name)||0)+milliseconds);
 }else if(status.location){
  outsideLocations.set(status.location,(outsideLocations.get(status.location)||0)+milliseconds);
 }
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
 const [history,stays]=await Promise.all([
  models.VehicleLocationHistory.find({
   gpsTime:{$gte:queryStart,$lte:rangeEnd},
   $or:[{vehicleNumber:{$in:matchers}},{vehicle:{$in:matchers}}]
  }).sort({gpsTime:1}).lean(),
  models.VehiclePlantStay.find({
   normalizedVehicleNumber:{$in:vehicleNumbers},
   entryTime:{$lt:rangeEnd},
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
   const plantTotals=new Map();
   const vehicleStays=(staysByVehicle.get(number)||[]).filter(Boolean);
   for(const stay of vehicleStays){
    const entry=new Date(stay.entryTime).getTime();
    const exit=stay.exitTime?new Date(stay.exitTime).getTime():dayEnd.getTime();
    const milliseconds=overlapMs(entry,exit,dayStart.getTime(),dayEnd.getTime());
    if(milliseconds<=0)continue;
    const plantName=stay.plant?.name||'Unknown Plant';
    plantTotals.set(plantName,(plantTotals.get(plantName)||0)+milliseconds);
   }
   const outsideLocations=new Map();
   let outsideMs=0;
   const records=(historyByVehicle.get(number)||[])
    .map(record=>({...record,gpsTime:new Date(record.gpsTime)}))
    .filter(record=>Number.isFinite(record.gpsTime.getTime()))
    .sort((a,b)=>a.gpsTime-b.gpsTime);
   for(let index=0;index<records.length-1;index++){
    const current=records[index],next=records[index+1];
    const start=current.gpsTime.getTime(),end=next.gpsTime.getTime();
    const clippedStart=Math.max(start,dayStart.getTime()),clippedEnd=Math.min(end,dayEnd.getTime());
    if(clippedEnd<=clippedStart||clippedStart>=naturalEnd.getTime()||clippedEnd<=dayStart.getTime())continue;
    if(end-start>GPS_SYNC_INTERVAL_MS*2)continue;
    if(current.stale===true||!reverseGeocoding.validCoordinates(current.lat,current.lng))continue;
    if(nearestPlant(current,plants))continue;
    const insidePlant=vehicleStays.some(stay=>{
     const entry=new Date(stay.entryTime).getTime();
     const exit=stay.exitTime?new Date(stay.exitTime).getTime():dayEnd.getTime();
     return clippedStart>=entry&&clippedStart<exit;
    });
    if(insidePlant)continue;
    const milliseconds=clippedEnd-clippedStart;
    outsideMs+=milliseconds;
    const name=locationName(current);
    if(name)outsideLocations.set(name,(outsideLocations.get(name)||0)+milliseconds);
   }
   const plantMs=[...plantTotals.values()].reduce((sum,value)=>sum+value,0);
   const signalLossMs=Math.max(0,elapsedMs-plantMs-outsideMs);
   const locations=[...outsideLocations.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
   rows.push({
    date:formatDay(dayNumber),
    vehicleNumber:number,
    plantStayHour:plantTotals.size?[...plantTotals.entries()].map(([name,milliseconds])=>`${name} – ${formatDuration(milliseconds)} Hrs`).join(', '):'',
    outsideStayHour:outsideMs>0?formatDuration(outsideMs):'',
    outsideLocation1:outsideMs>0?(locations[0]?.[0]||''):'',
    outsideLocation2:outsideMs>0?(locations[1]?.[0]||''):'',
    gpsSignalLoss:formatDuration(signalLossMs)
   });
  }
 }
 return {rows};
}

module.exports={buildLiveHistory,formatDay,formatDuration,istDayStart};
