const M=require('../models');
const fleetSnapshotService=require('./fleetSnapshotService');
const {
 normalizeVehicleNumber,groupByVehicleNumber,vehicleNumberRegex
}=require('./vehicleIdentity');
const {GPS_SYNC_INTERVAL_MS}=require('./gpsSyncSchedule');
const {getActivePlanExpiryFilter}=require('./planExpiry');
const {getPlantRadiusMeters}=require('./plantGeofence');
const {GPS_PROVIDERS,vehicleGpsProviders,primaryGpsProvider}=require('./gpsProviders');
const {normalizeIgnitionStatus}=require('./gpsProviderData');
const {normalizeVehicleRegistration,validateVehicleRegistration}=require('./vehicleRegistration');
const liveHistoryService=require('./liveHistoryService');

const DAY_MS=24*60*60*1000;
const CHAT_TTL_MS=7*DAY_MS;
const HISTORY_ACCESS_DAYS=45;
const HISTORY_LIMIT_REPLY='Requested date is outside the permitted 45-day GPS history period.';
const FUTURE_HISTORY_REPLY='Future GPS history is not available. Sikka AI can only provide current GPS information and actual historical records from the last 45 days.';
const TIME_ZONE='Asia/Kolkata';
const GPS_PROVIDER='Wheelseye';
const UNKNOWN_REPLY='I could not match that question to available fleet records.';
const SENSITIVE_INPUT=/\b(password|passwd|passcode|secret|api[\s_-]?key|token|authorization|bearer|jwt)\b/i;
const MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const MONTH_PATTERN='january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';
const HINDI_WORDS=[
 [/गाड़ियों|गाड़ियां|गाड़ियाँ|गाड़ी|गाड़ी|गाड़ियां/gu,' gaadi '],
 [/वाहनों|वाहन/gu,' vehicle '],
 [/दस्तावेज़|दस्तावेज/gu,' documents '],
 [/बीमा/gu,' insurance '],
 [/फिटनेस/gu,' fitness '],
 [/परमिट/gu,' permit '],
 [/लाइसेंस|लाइसेन्स/gu,' licence '],
 [/समाप्त|एक्सपायर/gu,' expire '],
 [/प्लांट|संयंत्र|कारखाना/gu,' plant '],
 [/आज/gu,' aaj '],
 [/परसों|परसो/gu,' parso '],
 [/कल/gu,' kal '],
 [/बाहर/gu,' bahar '],
 [/गईं|गई|गए|गया|निकली|निकले/gu,' left '],
 [/कितनी/gu,' kitni '],
 [/कितने/gu,' kitne '],
 [/कौन/gu,' kaun '],
 [/कहाँ|कहां/gu,' kahan '],
 [/अभी/gu,' abhi '],
 [/उपलब्ध/gu,' available '],
 [/सूची/gu,' list '],
 [/इतिहास/gu,' history '],
 [/स्थान|लोकेशन/gu,' location '],
 [/पिछले|पिछली/gu,' pichle '],
 [/सभी|सब/gu,' sabhi '],
 [/चल रही|चल रहा|चलते|चलती|चालू/gu,' running '],
 [/खड़ी|खड़ा|खड़ा|रुकी|रुका/gu,' parked '],
 [/निष्क्रिय/gu,' idle '],
 [/से/gu,' se '],
 [/तक/gu,' tak '],
 [/हैं|है/gu,' hai '],
 [/थी|था|थे/gu,' tha '],
 [/आजतक/gu,' today ']
];

function normalizeText(value){
 let text=String(value||'');
 for(const [pattern,replacement] of HINDI_WORDS)text=text.replace(pattern,replacement);
 return text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
}

function detectLanguage(value,previousLanguage){
 const text=String(value||'');
 if(/[\u0900-\u097f]/u.test(text))return 'hi';
 const query=normalizeText(text);
 if(/\b(aaj|kal|parso|gadi|gaadi|kahan|kitni|kitne|kaun|hai|hain|mein|bahar|gaya|gayi|gaye|pichle|pichhli|tha|thi|sabhi|se|tak|kab|hogi|hoga|kya)\b/.test(query))return 'hi';
 if(/\b(how|what|where|when|who|vehicles?|available|availability|location|history|outside|today|yesterday|show|list|count|plant)\b/.test(query))return 'en';
 return previousLanguage==='hi'?'hi':'en';
}

function isOlderThanAccessLimit(date,now){
 return date instanceof Date&&date.getTime()<getHistoryCutoff(now).getTime();
}

function localized(language,english,hindi){
 return language==='hi'?hindi:english;
}

function hasPageAccess(permissions,page){
 return !permissions||permissions[page]===true;
}

function containsSensitiveInput(value){
 return SENSITIVE_INPUT.test(String(value||''));
}

function getChatExpiry(createdAt){
 return new Date(new Date(createdAt).getTime()+CHAT_TTL_MS);
}

function istParts(date){
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(date);
 return Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,Number(part.value)]));
}

function istDateKey(date){
 const {year,month,day}=istParts(date);
 return `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
}

function fromIstParts(year,month,day,hour=0,minute=0,second=0,millisecond=0){
 const date=new Date(Date.UTC(year,month-1,day,hour,minute,second,millisecond)-330*60*1000);
 const parts=istParts(date);
 if(parts.year!==year||parts.month!==month||parts.day!==day)return null;
 return date;
}

function parseDateValue(match){
 let year,month,day;
 if(match[4]){
  year=Number(match[4]);month=Number(match[5]);day=Number(match[6]);
 }else{
  day=Number(match[1]);month=Number(match[2]);year=Number(match[3]);
 }
 const start=fromIstParts(year,month,day);
 return start?{year,month,day,start}:null;
}

function parseClock(text){
 const twelveHour=/\b(?:at\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(text);
 if(twelveHour){
  let hour=Number(twelveHour[1]);
  const minute=Number(twelveHour[2]||0);
  if(hour<1||hour>12||minute>59)return null;
  const suffix=twelveHour[3].toLowerCase();
  if(suffix==='pm'&&hour<12)hour+=12;
  if(suffix==='am'&&hour===12)hour=0;
  return {hour,minute};
 }
 const twentyFourHour=/\b(?:at\s*)?([01]?\d|2[0-3]):([0-5]\d)\b/i.exec(text);
 return twentyFourHour?{hour:Number(twentyFourHour[1]),minute:Number(twentyFourHour[2])}:null;
}

function parseDateRequest(text,now=new Date()){
 const query=normalizeText(text);
 const explicit=[];
 const datePattern=/\b(\d{1,2})[-/](\d{1,2})[-/](\d{4})\b|\b(\d{4})-(\d{2})-(\d{2})\b/g;
 for(const match of text.matchAll(datePattern)){
  const parsed=parseDateValue(match);
  if(parsed&&!explicit.some(item=>item.start.getTime()===parsed.start.getTime()))explicit.push(parsed);
 }
 const {year:currentYear}=istParts(now);
 const monthNumber=value=>{
  const month=value.toLowerCase().slice(0,3);
  return month==='sep'?9:MONTHS.indexOf(month)+1;
 };
 const addMonthDate=(dayValue,monthValue,yearValue)=>{
  const year=Number(yearValue)||currentYear;
  const month=monthNumber(monthValue);
  const day=Number(dayValue);
  const start=fromIstParts(year,month,day);
  if(start&&!explicit.some(item=>item.start.getTime()===start.getTime()))explicit.push({year,month,day,start});
 };
 for(const match of text.matchAll(new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_PATTERN})(?:\\s+(\\d{4}))?\\b`,'gi'))){
  addMonthDate(match[1],match[2],match[3]);
 }
 for(const match of text.matchAll(new RegExp(`\\b(${MONTH_PATTERN})\\s+(\\d{1,2})(?:,?\\s+(\\d{4}))?\\b`,'gi'))){
  addMonthDate(match[2],match[1],match[3]);
 }
 const historyContext=/\b(history|route|past|back|yesterday|kal|pichle|pichhli|tha|thi|the|se|tak)\b/.test(query);
 let relativeOffset=null;
 let relativeFuture=false;
 if(/\b(day before yesterday|parso)\b/.test(query)&&historyContext){
  relativeOffset=-2;
 }else if(/\b(yesterday|yesterday ki|kal)\b/.test(query)&&historyContext){
  relativeOffset=-1;
 }else if(/\b(today|aaj)\b/.test(query)){
  relativeOffset=0;
 }else if(/\b(day after tomorrow|after tomorrow|parso)\b/.test(query)){
  relativeOffset=historyContext?-2:2;
  relativeFuture=!historyContext;
 }else if(/\b(tomorrow|kal)\b/.test(query)){
  relativeOffset=1;
  relativeFuture=true;
 }
 if(!explicit.length&&relativeOffset===null)return {found:false,future:false};

 const clock=parseClock(text);
 const {year:todayYear,month:todayMonth,day:todayDay}=istParts(now);
 const todayStart=fromIstParts(todayYear,todayMonth,todayDay);
 const dates=explicit.length?explicit:[(()=>{
  const date=new Date(todayStart.getTime()+relativeOffset*DAY_MS);
  return {...istParts(date),start:date};
 })()];
 const first=dates[0];
 const last=dates.length>1?dates[dates.length-1]:first;
 const hasTime=Boolean(clock&&dates.length===1);
 const instant=hasTime?fromIstParts(first.year,first.month,first.day,clock.hour,clock.minute):null;
 const start=first.start;
 const end=fromIstParts(last.year,last.month,last.day,23,59,59,999);
 const todayKey=istDateKey(now);
 const future=relativeFuture||
  (istDateKey(last.start)>todayKey)||
  Boolean(instant&&instant>now);
 return {found:true,start,end,instant,hasTime,future,from:first.start,to:last.start};
}

function levenshtein(left,right){
 const previous=Array.from({length:right.length+1},(_,index)=>index);
 for(let i=1;i<=left.length;i++){
  let diagonal=previous[0];
  previous[0]=i;
  for(let j=1;j<=right.length;j++){
   const above=previous[j];
   previous[j]=Math.min(previous[j]+1,previous[j-1]+1,diagonal+(left[i-1]===right[j-1]?0:1));
   diagonal=above;
  }
 }
 return previous[right.length];
}

function matchPlant(query,plants){
 const normalizedQuery=normalizeText(query);
 const queryWords=normalizedQuery.split(' ');
 let best=null;
 let bestScore=0;
 let tied=false;
 for(const plant of plants){
  const names=[plant.name,plant.code,plant.plantId].filter(Boolean);
  let score=0;
  for(const name of names){
   const normalizedName=normalizeText(name);
   if(normalizedName.length>2&&normalizedQuery.includes(normalizedName)){
    score=Math.max(score,100+normalizedName.length);
    continue;
   }
   const words=normalizedName.split(' ').filter(word=>word!=='plant'&&word.length>2&&!/^\d+$/.test(word));
   if(!words.length)continue;
   const matches=words.map(word=>{
    const maxDistance=word.length>7?2:1;
    return queryWords.some(queryWord=>queryWord.length>2&&levenshtein(word,queryWord)<=maxDistance);
   });
   const ratio=matches.filter(Boolean).length/words.length;
   if(ratio>=0.5)score=Math.max(score,ratio*10+words.filter(Boolean).join('').length/100);
  }
  if(score>bestScore){best=plant;bestScore=score;tied=false}
  else if(score&&score===bestScore)tied=true;
 }
 return tied?null:best;
}

function extractVehicleNumber(text){
 const matches=String(text||'').toUpperCase().match(/[A-Z]{2}[\s.-]*\d{1,2}[\s.-]*[A-Z]{0,3}[\s.-]*\d{1,4}/g)||[];
 return matches.map(normalizeVehicleNumber).find(value=>value.length>=7)||null;
}

function extractPartialVehicleFragment(text){
 const normalized=String(text||'').toUpperCase().replace(/[^A-Z0-9]/gi,'');
 const candidates=normalized.match(/\d{3,4}/g)||[];
 return candidates.find(value=>value.length>=3)||null;
}

function durationAt(start,end){
 const milliseconds=Math.max(0,end.getTime()-new Date(start).getTime());
 return {hours:Math.floor(milliseconds/3600000),minutes:Math.floor(milliseconds%3600000/60000)};
}

function formatDuration(value){
 return `${value.hours} h ${value.minutes} m`;
}

function readableLocation(record){
 if(record?.addressIsCurrent===false&&validCoordinates(record?.lat,record?.lng)){
  return `${record.lat}, ${record.lng}`;
 }
 const value=record?.readableLocation||record?.address;
 if(typeof value==='string'&&value.trim()&&
  !/^\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*$/.test(value)&&
  !/^(?:address|location)\s+unavailable$/i.test(value.trim())&&
  !/\b(?:undefined|null)\b/i.test(value)){
  return value;
 }
 return validCoordinates(record?.lat,record?.lng)?`${record.lat}, ${record.lng}`:'Location unavailable';
}

function validCoordinates(lat,lng){
 return lat!=null&&lng!=null&&String(lat).trim()!==''&&String(lng).trim()!==''&&
  Number.isFinite(Number(lat))&&Number.isFinite(Number(lng))&&
  Number(lat)>=-90&&Number(lat)<=90&&Number(lng)>=-180&&Number(lng)<=180;
}

function hasGpsConfiguration(vehicle){
 return vehicleGpsProviders(vehicle).length>0;
}

function isSupportedGpsRecord(record){
 return GPS_PROVIDERS.includes(record?.provider);
}

function isCurrentGpsRecord(record,now){
 const gpsTime=new Date(record?.gpsTime).getTime();
 return Boolean(record&&!record.stale&&validCoordinates(record.lat,record.lng)&&
  Number.isFinite(gpsTime)&&gpsTime<=now.getTime()&&
  now.getTime()-gpsTime<=GPS_SYNC_INTERVAL_MS*3);
}

function latestGpsRecord(records,now){
 return [...records].filter(record=>{
  const gpsTime=new Date(record?.gpsTime).getTime();
  return Number.isFinite(gpsTime)&&gpsTime<=now.getTime();
 }).sort((a,b)=>
  Number(validCoordinates(b.lat,b.lng))-Number(validCoordinates(a.lat,a.lng))||
  new Date(b.gpsTime)-new Date(a.gpsTime)||
  new Date(b.syncedAt||b.updatedAt||0)-new Date(a.syncedAt||a.updatedAt||0)
 )[0]||null;
}

function distanceMeters(first,second){
 const radians=value=>value*Math.PI/180;
 const latDelta=radians(Number(second.lat)-Number(first.lat));
 const lngDelta=radians(Number(second.lng)-Number(first.lng));
 const value=Math.sin(latDelta/2)**2+
  Math.cos(radians(Number(first.lat)))*Math.cos(radians(Number(second.lat)))*Math.sin(lngDelta/2)**2;
 return 6371000*2*Math.atan2(Math.sqrt(value),Math.sqrt(1-value));
}

async function getAiGpsVehicleRows(models,now){
 const [registered,liveRecords,plants,openStays]=await Promise.all([
  models.Vehicle.find({status:'Active'})
   .select('vehicleNumber gpsLink gpsProviders status vehicleName vehicleMake vehicleModel fuelType vehicleId deviceId imei providerVehicleId driver mobile').lean(),
  models.VehicleLiveStatus.find({provider:{$in:GPS_PROVIDERS}})
   .select('vehicleNumber lat lng address readableLocation street galiNumber road nearby locality city cityOrVillage district state pincode addressIsCurrent gpsTime syncedAt updatedAt stale provider speed ignition ignitionStatus runningStatus vehicleStatus currentStatus vehicleName vehicleMake vehicleModel fuelType vehicleId deviceId imei driverName driverNumber totalOdometer fuel lastUpdatedAt lastStatusTime providerCode').lean(),
  models.Plant.find({status:'Active'}).lean(),
  models.VehiclePlantStay.find({exitTime:null}).populate('plant').lean()
 ]);
 const registeredByNumber=groupByVehicleNumber(registered);
 const liveByNumber=groupByVehicleNumber(liveRecords,record=>record.vehicleNumber);
 const staysByNumber=groupByVehicleNumber(openStays,stay=>stay.vehicle);
 const cutoff=getHistoryCutoff(now);
 const rows=[];
 for(const [vehicleNumber,vehicles] of registeredByNumber){
  const vehicle=vehicles[0];
  if(!hasGpsConfiguration(vehicle))continue;
  const provider=primaryGpsProvider(vehicle);
  const records=(liveByNumber.get(vehicleNumber)||[])
   .filter(record=>isSupportedGpsRecord(record)&&record.provider===provider);
  const lastGps=latestGpsRecord(records,now);
  const current=isCurrentGpsRecord(lastGps,now);
  const currentStays=staysByNumber.get(vehicleNumber)||[];
  const candidatePlants=[];
  let confirmedPlant=null;
  if(current){
   for(const plant of plants){
    if(!validCoordinates(plant.lat,plant.lng)||!Number.isFinite(Number(plant.radius)))continue;
    const insideGeofence=distanceMeters(lastGps,plant)<=getPlantRadiusMeters(plant);
    if(!insideGeofence)continue;
    const recordedStay=currentStays.find(stay=>String(stay.plant?._id||stay.plant)===String(plant._id));
    if(recordedStay){
     confirmedPlant=plant;
     candidatePlants.push({plant,stay:recordedStay,confirmed:true});
    }else candidatePlants.push({plant,stay:null,confirmed:false});
   }
  }
  for(const stay of currentStays){
   const plant=plants.find(item=>String(item._id)===String(stay.plant?._id||stay.plant));
   if(plant&&!candidatePlants.some(item=>String(item.plant._id)===String(plant._id))){
    candidatePlants.push({plant,stay,confirmed:false});
   }
  }
  const providerName=lastGps?.provider||provider||GPS_PROVIDER;
  const status=current
   ?lastGps.runningStatus||'GPS current'
   :lastGps?'Stale':'GPS data unavailable';
  const base={
   vehicleId:String(vehicle._id||''),vehicleNumber,provider:providerName,lat:lastGps?.lat??null,lng:lastGps?.lng??null,
   fleetxVehicleId:lastGps?.vehicleId||vehicle.vehicleId||vehicle.providerVehicleId||null,
   vehicleName:lastGps?.vehicleName||vehicle.vehicleName||null,
   vehicleMake:lastGps?.vehicleMake||vehicle.vehicleMake||null,
   vehicleModel:lastGps?.vehicleModel||vehicle.vehicleModel||null,
   fuelType:lastGps?.fuelType||vehicle.fuelType||null,
   deviceId:lastGps?.deviceId||vehicle.deviceId||null,
   imei:lastGps?.imei||vehicle.imei||null,
   driverName:lastGps?.driverName||vehicle.driver||null,
   driverNumber:lastGps?.driverNumber||vehicle.mobile||null,
   totalOdometer:lastGps?.totalOdometer??null,fuel:lastGps?.fuel??null,
   currentStatus:lastGps?.currentStatus||lastGps?.vehicleStatus||null,
   ignition:lastGps?.ignition??null,ignitionStatus:normalizeIgnitionStatus(lastGps?.ignitionStatus??lastGps?.ignition),
   speed:lastGps?.speed??null,lastStatusTime:lastGps?.lastStatusTime||null,
   location:lastGps?readableLocation(lastGps):'Location unavailable',
   street:lastGps?.street||'',galiNumber:lastGps?.galiNumber||'',road:lastGps?.road||'',
   nearby:lastGps?.nearby||'',city:lastGps?.city||'',
   cityOrVillage:lastGps?.cityOrVillage||lastGps?.city||'',district:lastGps?.district||'',
   state:lastGps?.state||'',pincode:lastGps?.pincode||'',
   addressIsCurrent:Boolean(lastGps?.addressIsCurrent),
   map:lastGps&&validCoordinates(lastGps.lat,lastGps.lng)
    ?`https://www.google.com/maps?q=${lastGps.lat},${lastGps.lng}`:null,
   gpsTime:lastGps?.gpsTime||null,lastUpdate:lastGps?.lastUpdatedAt||lastGps?.syncedAt||lastGps?.updatedAt||null,
   status,stale:Boolean(lastGps&&!current),currentGps:current,
   plantName:confirmedPlant?.name||null,
   availabilityStatus:confirmedPlant?'Available (confirmed)':candidatePlants.length?'Availability not confirmed':'Not confirmed at a plant'
  };
  rows.push({...base,candidatePlants:candidatePlants.map(item=>({
   plantName:item.plant.name,
   entryTime:item.stay&&new Date(item.stay.entryTime)>=cutoff?item.stay.entryTime:null,
   confirmed:item.confirmed
  }))});
 }
 return rows.sort((a,b)=>a.vehicleNumber.localeCompare(b.vehicleNumber));
}

function mapHistoryRecord(record){
 return {
  vehicleNumber:record.vehicleNumber||record.vehicle,
  time:record.gpsTime,
  lastUpdate:record.syncedAt||null,
  address:readableLocation(record),
  street:record.street||'',galiNumber:record.galiNumber||'',road:record.road||'',
  nearby:record.nearby||'',city:record.city||'',
  cityOrVillage:record.cityOrVillage||record.city||'',district:record.district||'',
  state:record.state||'',pincode:record.pincode||'',
  addressIsCurrent:Boolean(record.addressIsCurrent),
  lat:record.lat??null,
  lng:record.lng??null,
  provider:record.provider||GPS_PROVIDER,
  status:record.vehicleStatus||'N/A',
  speed:record.speed??'N/A',
  ignition:record.ignition??'N/A',
  lat:record.lat,
  lng:record.lng,
  map:validCoordinates(record.lat,record.lng)
   ?`https://www.google.com/maps?q=${record.lat},${record.lng}`:null
 };
}

function isAvailabilityQuestion(text){
 return /\b(available|availability|vehicle|vehicles|list|gadi|gaadi|gaadiyan|kaun|how many|currently|now|plant mein|mein kaun|kitni|kitne|left)\b/.test(normalizeText(text));
}

function asksAllPlants(text){
 const query=normalizeText(text);
 return /\b(all|every|sabhi|sab|saare|har)\s+plants?\b/.test(query)||
  /\b(each|every|har)\s+plants?\b/.test(query)||
  /\bplantwise\b|\bplant wise\b/.test(query)||
  /\b(inside|within)\s+(?:a\s+)?plant geofence\b/.test(query);
}

function isHistoryQuestion(text){
 const query=normalizeText(text);
 return /\b(history|past|back date|pichhli|pichle|kahan tha|kahan thi|location history)\b/.test(query)||
  /\b(route history|history route)\b/.test(query);
}

function isLocationQuestion(text){
 const query=normalizeText(text);
 if(/\b(where|kahan|location|position|track)\b/.test(query))return true;
 return /\b(current|currently|now|live|abhi)\b/.test(query)&&
  /\b(vehicle|vehicles|gadi|gaadi|gaadiyan)\b/.test(query)&&
  !/\b(available|availability|plant|how many|list)\b/.test(query);
}

function isOutsideQuestion(text){
 return /\b(outside|transit|bahar)\b/.test(normalizeText(text));
}

function isGpsVehicleListQuestion(text){
 const query=normalizeText(text);
 return /\b(all|every|show|list|registered|give me|sabhi|sab|saare)\b/.test(query)&&
  /\b(vehicle|vehicles|gadi|gaadi|gps)\b/.test(query)&&
  !/\bplant\b/.test(query);
}

function isFleetStatusQuestion(text){
 const query=normalizeText(text);
 const asksStatus=/\b(running|idle|parked|moving|stopped|offline|stale|status|summary)\b/.test(query)||
  /\b(total vehicles|how many vehicles|fleet count|fleet summary|kitne vehicle|kitni gaadi)\b/.test(query);
 return asksStatus&&
  /\b(vehicle|vehicles|gadi|gaadi|gps|fleet|running|idle|parked|moving|stopped|offline|stale)\b/.test(query)&&
  !/\bplant\b/.test(query);
}

function operationalStatus(vehicle){
 const status=normalizeText(vehicle?.currentStatus||vehicle?.status||'');
 if(/\b(running|moving|in motion)\b/.test(status))return 'RUNNING';
 if(/\bidle\b/.test(status))return 'IDLE';
 if(/\b(parked|stopped|stop)\b/.test(status))return 'PARKED';
 const speed=Number(vehicle?.speed);
 if(Number.isFinite(speed)&&speed>0)return 'RUNNING';
 const ignition=normalizeIgnitionStatus(vehicle?.ignitionStatus??vehicle?.ignition);
 if(ignition==='ON')return 'IDLE';
 if(ignition==='OFF')return 'PARKED';
 return 'UNKNOWN';
}

function matchVehicleName(question,vehicles){
 const query=normalizeText(question);
 const matches=vehicles.filter(vehicle=>{
  const name=normalizeText(vehicle.vehicleName);
  return name.length>2&&query.includes(name);
 });
 return matches.length===1?matches[0]:null;
}

function hasSpecificVehicleName(text){
 const ignored=new Set([
  'where','is','the','a','an','my','this','that','right','now','currently','live',
  'location','position','track','fuel','odometer','driver','contact','phone','status',
  'vehicle','vehicles','truck','trucks','car','gadi','gaadi','gaadiyan','kahan',
  'what','whats','which','who','how','many','all','any','available','tell','me','please','of','for',
  'show','find','hai','hain','abhi','kaun','kitne','kitni','sabhi','sab','saare',
  'running','moving','idle','parked','stopped','offline','stale',
  'at','in','on','to','from','plant','plants','availability','outside','exit','exited',
  'today','yesterday','aaj','kal','bahar','gayi','gaye','gaya','se'
 ]);
 return normalizeText(text).split(' ').some(word=>word&&!ignored.has(word));
}

function isExitQuestion(text){
 return /\b(went|left|exit|exited|leaving|left|gaya|gayi|gaye|nikal|nikli|nikle)\b/.test(normalizeText(text));
}

function isPlantDetailsQuestion(text){
 return /\b(details?|address|coordinates|radius|plant info|plant location|pata|jaankari)\b/.test(normalizeText(text));
}

function answerText(text,type='text',extra={},language='en'){
 return {text:text||UNKNOWN_REPLY,type,language,...extra};
}

function vehicleSuggestions(numbers,language,history=false){
 return numbers.slice(0,4).map(number=>({
  label:number,
  question:language==='hi'
   ?history?`${number} की हाल की हिस्ट्री`:`${number} कहाँ है?`
   :history?`${number} vehicle history`:`Where is ${number}?`
 }));
}

function plantSuggestions(plants,language){
 return plants.map(plant=>({
  label:plant.name,
  question:language==='hi'?`${plant.name} में कौन-सी गाड़ियाँ उपलब्ध हैं?`:`Which vehicles are available at ${plant.name}?`
 }));
}

function buildClarificationSuggestions(query,language,plants=[],vehicles=[]){
 const normalized=normalizeText(query);
 const wantsPlant=/\b(plant|availability|outside|bahar|kitni|kitne)\b/.test(normalized);
 const wantsVehicle=/\b(vehicle|vehicles|gadi|gaadi|history|location|where|kahan|route)\b/.test(normalized);
 let suggestions=[];
 if(wantsPlant&&plants.length)suggestions=plantSuggestions(plants,language);
 if(wantsVehicle&&vehicles.length)suggestions=vehicleSuggestions(vehicles,language,isHistoryQuestion(query));
 if(!suggestions.length){
  if(plants.length)suggestions.push(...plantSuggestions(plants.slice(0,2),language));
  if(vehicles.length)suggestions.push(...vehicleSuggestions(vehicles.slice(0,2),language));
 }
 return suggestions.slice(0,4);
}

async function getClarificationSuggestions(models,permissions,query,language){
 const plantsAllowed=hasPageAccess(permissions,'dashboard');
 const gpsAllowed=hasPageAccess(permissions,'gpsTrack');
 const [plants,vehicles]=await Promise.all([
  plantsAllowed?fleetSnapshotService.getActivePlantRecords(models):Promise.resolve([]),
  gpsAllowed?models.Vehicle.find({status:'Active'}).select('vehicleNumber').lean():Promise.resolve([])
 ]);
 return buildClarificationSuggestions(
  query,language,plants,[...groupByVehicleNumber(vehicles).keys()]
 );
}

function getHistoryCutoff(now=new Date()){
 const {year,month,day}=istParts(now);
 return new Date(Date.UTC(year,month-1,day-HISTORY_ACCESS_DAYS)-330*60*1000);
}

function protectedStayFields(row,cutoff,language){
 if(!row.entryTime||new Date(row.entryTime)>=cutoff)return row;
 return {
  ...row,entryTime:null,stayHours:null,stayMinutes:null,
  stay:localized(language,'45+ days','45 दिनों से अधिक')
 };
}

function accessDenied(language,source){
 const labels={
  dashboard:localized(language,'Dashboard plant data','डैशबोर्ड प्लांट डेटा'),
  gpsTrack:localized(language,'GPS Track data','GPS Track डेटा'),
  plant:localized(language,'Plant data','प्लांट डेटा'),
  vehicleRegistry:localized(language,'Vehicle Registry documents and licences','Vehicle Registry के दस्तावेज़ और लाइसेंस')
 };
 return answerText(
  localized(language,`You do not have permission to access ${labels[source]}.`,`आपको ${labels[source]} देखने की अनुमति नहीं है।`),
  'forbidden',{},language
 );
}

const VEHICLE_CERTIFICATE_TYPES=[
 {field:'registration',name:'Registration Certificate'},
 {field:'insurance',name:'Insurance Certificate'},
 {field:'fitness',name:'Fitness Certificate'},
 {field:'statePermit',name:'State Permit Certificate'},
 {field:'nationalPermit',name:'National Permit Certificate'},
 {field:'tax',name:'Tax Certificate'},
 {field:'puc',name:'PUC Certificate'}
];

function extractDocumentVehicleNumber(text){
 const expression=/(?:AN|AP|AR|AS|BR|CG|CH|DD|DL|DN|GA|GJ|HR|HP|JH|JK|KA|KL|LA|LD|MH|ML|MN|MP|MZ|NL|OD|PB|PY|RJ|SK|TN|TR|TS|UK|UP|WB)[\s.-]*\d{1,2}[\s.-]*[A-Z]{0,3}[\s.-]*\d{4}/gi;
 for(const candidate of String(text||'').match(expression)||[]){
  const result=validateVehicleRegistration(candidate);
  if(result.valid)return result.normalized;
 }
 return null;
}

function documentDateLabel(value){
 if(!value)return 'Not added';
 const date=value instanceof Date?value:new Date(value);
 if(!Number.isFinite(date.getTime()))return 'Not added';
 return new Intl.DateTimeFormat('en-GB',{
  timeZone:TIME_ZONE,day:'2-digit',month:'short',year:'numeric'
 }).format(date).replace(/ /g,'-');
}

function documentRemainingDays(validTo,now=new Date()){
 if(!validTo)return null;
 const expiry=istParts(validTo instanceof Date?validTo:new Date(validTo));
 const today=istParts(now);
 return Math.round((Date.UTC(expiry.year,expiry.month-1,expiry.day)-
  Date.UTC(today.year,today.month-1,today.day))/DAY_MS);
}

function documentDayStatus(validTo,now=new Date()){
 const remaining=documentRemainingDays(validTo,now);
 if(remaining===null)return {remaining:null,status:'Not added',color:'none',remainingText:'Not added'};
 if(remaining<0)return {
  remaining,status:'Expired',color:'expired',
  remainingText:`Expired ${Math.abs(remaining)} day${Math.abs(remaining)===1?'':'s'} ago`
 };
 if(remaining<=30){
  const color=remaining>=25?'green':remaining>=20?'lightGreen':remaining>=15?'lightOrange':
   remaining>=10?'mediumOrange':remaining>=6?'darkOrange':remaining>=3?'lightRed':'mediumRed';
  return {remaining,status:'Expiring soon',color,remainingText:`${remaining} day${remaining===1?'':'s'} remaining`};
 }
 return {remaining,status:'Valid',color:'valid',remainingText:`${remaining} days remaining`};
}

function askedVehicleCertificate(query){
 const text=normalizeText(query);
 const tests=[
  ['registration',/\b(registration|rc)\b/],
  ['insurance',/\binsurance\b/],
  ['fitness',/\bfitness\b/],
  ['statePermit',/\bstate permit\b/],
  ['nationalPermit',/\bnational permit\b/],
  ['tax',/\b(tax|road tax)\b/],
  ['puc',/\b(puc|pollution|emission)\b/]
 ];
 return tests.find(([,pattern])=>pattern.test(text))?.[0]||null;
}

function isRegistryExpiryQuestion(query){
 const text=normalizeText(query);
 return /\b(expir(?:e|es|ed|ing|y)|validity|renew(?:al)?)\b/.test(text)&&
  /\b(document|documents|certificate|certificates|insurance|fitness|permit|tax|puc|driver|drivers|licence|license|dl)\b/.test(text);
}

function registryExpiryKind(query){
 const text=normalizeText(query);
 if(/\bdrivers?\b|\b(licence|license|dl)\b/.test(text)&&!/\b(vehicle|vehicles|insurance|fitness|permit|tax|puc)\b/.test(text))return 'driver';
 if(/\bvehicles?\b/.test(text)||/\b(insurance|fitness|permit|tax|puc|registration)\b/.test(text))return 'vehicle';
 return 'all';
}

function askedDriverSearchText(query){
 return normalizeText(query)
  .replace(/\b(driver|drivers|licence|license|dl|number|no|details?|validity|transport|non|expiring|expire|expired|expiry|which|who|is|the|of|for|please|show|find|search|record)\b/g,' ')
  .replace(/\s+/g,' ').trim();
}

function certificateIsFilled(certificate,version){
 return Boolean(certificate&&(certificate.number||certificate.validFrom||certificate.validTo||version));
}

async function documentVersionsFor(models,ownerType,ownerId){
 if(!models.DocumentVersion)return [];
 return models.DocumentVersion.find({ownerType,ownerId}).sort({uploadDate:-1}).lean();
}

async function answerVehicleRegistryQuestion(query,{models,now,permissions}){
 const vehicleNumber=extractDocumentVehicleNumber(query);
 const certificateType=askedVehicleCertificate(query);
 const normalized=normalizeText(query);
 const vehicleDocumentIntent=Boolean(
  /\b(doc|docs|document|documents|certificate|certificates|insurance|fitness|permit|tax|puc|registration|rc)\b/.test(normalized)
 );
 const expiryQuestion=isRegistryExpiryQuestion(query)&&!vehicleNumber;
 const driverIntent=!vehicleNumber&&/\b(driver|drivers|licence|license|dl)\b/.test(normalized);

 if(!vehicleNumber&&!expiryQuestion&&!driverIntent)return null;
 const language=detectLanguage(query);
 if(!hasPageAccess(permissions,'vehicleRegistry'))return accessDenied(language,'vehicleRegistry');

 if(expiryQuestion){
  const kind=registryExpiryKind(query);
  const requestedCertificate=askedVehicleCertificate(query);
  const expiredOnly=/\bexpired\b/.test(normalized)&&!/\b(expiring|expire in|expires in)\b/.test(normalized);
  const [vehicles,drivers]=await Promise.all([
   kind==='driver'?Promise.resolve([]):models.VehicleDocument.find({}).lean(),
   kind==='vehicle'?Promise.resolve([]):models.DriverRegister.find({}).lean()
  ]);
  const rows=[];
  for(const vehicle of vehicles)for(const cert of VEHICLE_CERTIFICATE_TYPES){
   if(requestedCertificate&&cert.field!==requestedCertificate)continue;
   const value=vehicle[cert.field];
   const state=documentDayStatus(value?.validTo,now);
   if(state.remaining===null||state.remaining < -15||state.remaining>30||(expiredOnly&&state.remaining>=0))continue;
   rows.push({
    targetType:'vehicle',targetName:vehicle.vehicleNumber,certificateType:cert.name,
    validTo:documentDateLabel(value.validTo),...state
   });
  }
  for(const driver of drivers)for(const [field,name] of [['transport','Transport Licence'],['nonTransport','Non-Transport Licence']]){
   const value=driver[field];
   const state=documentDayStatus(value?.validTo,now);
   if(state.remaining===null||state.remaining < -15||state.remaining>30||(expiredOnly&&state.remaining>=0))continue;
   rows.push({
    targetType:'driver',targetName:driver.fullName,certificateType:name,
    validTo:documentDateLabel(value.validTo),...state
   });
  }
  rows.sort((a,b)=>(a.remaining<0?0:1)-(b.remaining<0?0:1)||a.remaining-b.remaining);
  const text=rows.length
   ?localized(language,`${rows.length} document(s) match the expiry filter.`,`${rows.length} दस्तावेज़ expiry filter से मेल खाते हैं।`)
   :localized(language,'No saved document or licence matches that expiry filter.','उस expiry filter से मेल खाता कोई सहेजा हुआ दस्तावेज़ या लाइसेंस नहीं है।');
  return answerText(text,'registryExpiryList',{rows,expiredOnly},language);
 }

 if(vehicleNumber&&vehicleDocumentIntent){
  const record=await models.VehicleDocument.findOne({vehicleNumber:normalizeVehicleRegistration(vehicleNumber)}).lean();
  if(!record){
   return answerText(
    localized(language,`${vehicleNumber} is not registered in Vehicle Doc.`,`${vehicleNumber} Vehicle Doc में पंजीकृत नहीं है।`),
    'vehicleDocumentsNotFound',{vehicleNumber},language
   );
  }
  const versions=await documentVersionsFor(models,'vehicle',record._id);
  const available=certificateType?VEHICLE_CERTIFICATE_TYPES.filter(item=>item.field===certificateType):VEHICLE_CERTIFICATE_TYPES;
  const certificates=available.map(item=>{
   const value=record[item.field]||{};
   const matching=versions.filter(version=>version.certificateType===item.field);
   const latest=matching[0]||null;
   const status=documentDayStatus(value.validTo,now);
   const added=certificateIsFilled(value,latest);
   return {
    type:item.field,name:item.name,added,number:value.number||'',
    validFrom:documentDateLabel(value.validFrom),validTo:documentDateLabel(value.validTo),
    status:added?status.status:'Not added',color:added?status.color:'none',
    remaining:added?status.remaining:null,remainingText:added?status.remainingText:'Not added',
    viewUrl:latest?`/api/document-registry/files/${latest._id}`:null,
    olderVersions:Math.max(0,matching.length-1)
   };
  });
  const text=localized(
   language,
   `${record.vehicleNumber} Vehicle Doc record found.${certificateType?'':' Certificate details are listed below.'}`,
   `${record.vehicleNumber} का Vehicle Doc रिकॉर्ड मिला।${certificateType?'':' प्रमाणपत्रों का विवरण नीचे दिया गया है।'}`
  );
  return answerText(text,'vehicleDocuments',{
   vehicleNumber:record.vehicleNumber,chassisNumber:record.chassisNumber||'Not added',
   engineNumber:record.engineNumber||'Not added',
   showVehicleIdentity:!certificateType||certificateType==='registration',certificates
  },language);
 }

 if(driverIntent){
  const records=await models.DriverRegister.find({}).lean();
  const search=askedDriverSearchText(query);
  if(!search)return answerText(
   localized(language,'Please include a driver name or driving licence number.','कृपया ड्राइवर का नाम या ड्राइविंग लाइसेंस नंबर लिखें।'),
   'driverPrompt',{},language
  );
  const candidates=search.split(' ').filter(Boolean);
  const matched=records.filter(driver=>{
   const fullName=normalizeText(driver.fullName);
   const licence=normalizeText(driver.drivingLicenceNumber);
   return fullName.includes(search)||licence.includes(search)||
    candidates.some(token=>token.length>2&&(fullName.includes(token)||licence.includes(token)));
  });
  if(!matched.length)return answerText(
   localized(language,'That driver is not registered in Driver Register.','वह ड्राइवर Driver Register में पंजीकृत नहीं है।'),
   'driverNotFound',{search},language
  );
  const details=await Promise.all(matched.map(async driver=>{
   const versions=await documentVersionsFor(models,'driver',driver._id);
   const licences=[['transport','Transport Licence'],['nonTransport','Non-Transport Licence']].map(([field,name])=>{
    const value=driver[field]||{};
    const matching=versions.filter(version=>version.certificateType===field);
    const latest=matching[0]||null;
    const status=documentDayStatus(value.validTo,now);
    return {
     type:field,name,number:value.number||driver.drivingLicenceNumber||'',
     validFrom:documentDateLabel(value.validFrom),validTo:documentDateLabel(value.validTo),
     ...status,viewUrl:latest?`/api/document-registry/files/${latest._id}`:null,
     olderVersions:Math.max(0,matching.length-1)
    };
   });
   return {
    fullName:driver.fullName,dob:documentDateLabel(driver.dob),
    drivingLicenceNumber:driver.drivingLicenceNumber||'Not added',
    licensingAuthority:driver.licensingAuthority||'Not added',licences
   };
  }));
  return answerText(
   localized(language,`${details.length} Driver Register record(s) found.`,`${details.length} Driver Register रिकॉर्ड मिले।`),
   'driverLicenceDetails',{drivers:details},language
  );
 }

 return null;
}

function cleanChatQuestion(value){
 return String(value||'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,' ');
}

async function answerProjectWideQuestion(query,{models=M,now=new Date(),permissions,language='en'}){
 const text=normalizeText(query);
 const tripIntent=/\b(trip|trips|dispatch|dispatched|delivery|deliveries|pod|tat|invoice|invoices|do number|eway|e way|load plant|ship to party|bill to party)\b/.test(text);
 if(tripIntent){
  if(!hasPageAccess(permissions,'tripBoard')&&!hasPageAccess(permissions,'report'))return accessDenied(language,'tripBoard');
  const dateRequest=parseDateRequest(query,now);
  let from= dateRequest?.start||null;
  let to= dateRequest?.endOfRange?dateRequest.end:dateRequest?.end||null;
  if(/\blast week\b/.test(text)||/\bpichle week\b/.test(text)){
   const today=fromIstParts(...Object.values(istParts(now)).slice(0,3));
   from=new Date(today.getTime()-7*DAY_MS);
   to=new Date(today.getTime()-DAY_MS+86399999);
  }else if(/\btoday\b/.test(text)||/\baaj\b/.test(text)||/\brunning today\b/.test(text)){
   from=fromIstParts(istParts(now).year,istParts(now).month,istParts(now).day);
   to=new Date(from.getTime()+DAY_MS-1);
  }
  const mongoFilter={};
  if(from&&to)mongoFilter.tripDateTime={$gte:from,$lte:to};
  const vehicleNumber=extractVehicleNumber(query);
  if(vehicleNumber)mongoFilter.vehicleNumber=normalizeVehicleNumber(vehicleNumber);
  const [tripRecords,plants]=await Promise.all([
   models.Trip.find(mongoFilter).sort({tripDateTime:-1}).limit(100).lean(),
   typeof models.Plant?.find==='function'?models.Plant.find({}).select('plantId code name').lean():Promise.resolve([])
  ]);
  const plantNames=new Map((plants||[]).map(plant=>[
   String(plant.plantId||plant.code||plant.name||'').trim(),plant.name||String(plant.plantId||plant.code||plant.name||'').trim()
  ]));
  const partyMatch=tripRecords.filter(trip=>{
   if(!/\b(son|sons|agarwal|party|customer)\b/.test(text)&&!/[A-Z]/.test(query))return true;
   const haystack=normalizeText(`${trip.shipToParty||''} ${trip.billToParty||''} ${trip.city||''}`);
   const tokens=normalizeText(query).split(' ').filter(token=>token.length>3&&!['show','last','week','trip','trips','for','party','customer','all','the','with','from'].includes(token));
   return !tokens.length||tokens.some(token=>haystack.includes(token));
  });
  let rows=partyMatch.length?partyMatch:tripRecords;
  if(/\brunning\b/.test(text)||/\bpending delivery\b/.test(text)||/\bnot yet dispatched\b/.test(text)||/\bassigned\b/.test(text)){
   rows=rows.filter(trip=>trip.status!=='Closed Trip');
  }
  if(/\bpod\b/.test(text))rows=rows.filter(trip=>trip.status==='e-POD'||trip.status==='Closed Trip');
  const answerRows=rows.map(trip=>{
   const end=trip.tripEndOdometer!=null?Number(trip.tripEndOdometer):null;
   const start=trip.assignOdometer!=null?Number(trip.assignOdometer):null;
   const distance=end!=null&&start!=null&&end>=start?end-start:'';
   const diffStart=(trip.deliveryOrders||[])[0]?.dateTime;
   const duration=(endDate,startDate)=>{
    if(!endDate||!startDate)return '';
    const mins=Math.max(0,Math.round((new Date(endDate)-new Date(startDate))/60000));
    return `${Math.floor(mins/1440)}D ${String(Math.floor((mins%1440)/60)).padStart(2,'0')}H ${String(mins%60).padStart(2,'0')}M`;
   };
   return {
    tripId:trip.tripId||'',tripDateTime:trip.tripDateTime||null,status:trip.status||'',
    vehicleNumber:trip.vehicleNumber||'',driverName:trip.driverName||'',loadPlants:(trip.loadPlants||[]).map(code=>plantNames.get(String(code||'').trim())||String(code||'')).join(', '),
    billToParty:trip.billToParty||'',shipToParty:trip.shipToParty||'',doNumber:(trip.deliveryOrders||[]).map(d=>d.number).join(', '),
    doDateTime:diffStart||null,invoiceNumber:trip.invoiceNumber||'',cnNumber:trip.cnNumber||'',ewaybillNumber:trip.ewaybillNumber||'',
    loadQuantity:trip.loadQuantity??'',loadWeight:trip.loadWeight??'',distance,tatTime:duration(trip.deliveredDateTime,diffStart),
    tripTime:duration(trip.deliveredDateTime,trip.tripDateTime),actualDeliveredQty:trip.deliveredQuantity??'',
    returnQty:trip.returnQuantity??trip.podReturnQuantity??'',podStatus:trip.status==='Closed Trip'?'Completed':'Pending'
   };
  });
  const countText=language==='hi'?`${answerRows.length} trip रिकॉर्ड मिले।`:`${answerRows.length} trip record(s) found.`;
  if(!answerRows.length)return answerText(localized(language,'No data found','कोई डेटा नहीं मिला'),'projectRecords',{rows:[],source:'Trip Board'},language);
  return answerText(countText,'projectRecords',{rows:answerRows,source:'Trip Board',total:answerRows.length},language);
 }

 const reportIntent=/\b(live history|trip report|stay hour|outside hour|gps signal|tat time|trip time|quantity difference|distance travelled|delivered quantity|return quantity)\b/.test(text);
 if(reportIntent&&hasPageAccess(permissions,'report')){
  const dateRequest=parseDateRequest(query,now);
  if(/\blive history\b/.test(text)||/\bstay hour\b/.test(text)||/\bgps signal\b/.test(text)||/\boutside hour\b/.test(text)){
   const day=dateRequest?.start||fromIstParts(istParts(now).year,istParts(now).month,istParts(now).day);
   const report=await liveHistoryService.buildLiveHistory(models,day,day,now);
   const vehicleNumber=extractVehicleNumber(query);
   const rows=(report.rows||[]).filter(row=>!vehicleNumber||normalizeVehicleNumber(row.vehicleNumber)===normalizeVehicleNumber(vehicleNumber));
   return answerText(rows.length?localized(language,`${rows.length} Live History record(s) found.`,`${rows.length} Live History रिकॉर्ड मिले।`):localized(language,'No data found','कोई डेटा नहीं मिला'),'projectRecords',{rows,source:'Live History',total:rows.length},language);
  }
  const dateRequest2=parseDateRequest(query,now);
  const from=dateRequest2?.start||fromIstParts(istParts(now).year,istParts(now).month,istParts(now).day);
  const to=dateRequest2?.end||new Date(from.getTime()+DAY_MS-1);
  const trips=await models.Trip.find({tripDateTime:{$gte:from,$lte:to}}).sort({tripDateTime:-1}).lean();
  const vehicleNumber=extractVehicleNumber(query);
  const rows=trips.filter(trip=>!vehicleNumber||normalizeVehicleNumber(trip.vehicleNumber)===normalizeVehicleNumber(vehicleNumber)).map(trip=>{
   const end=Number(trip.tripEndOdometer),start=Number(trip.assignOdometer);
   const firstDo=(trip.deliveryOrders||[])[0]?.dateTime;
   const tat=trip.deliveredDateTime&&firstDo?Math.max(0,new Date(trip.deliveredDateTime)-new Date(firstDo)):null;
   const tripTime=trip.deliveredDateTime&&trip.tripDateTime?Math.max(0,new Date(trip.deliveredDateTime)-new Date(trip.tripDateTime)):null;
   const formatDiff=millis=>millis==null?'':`${Math.floor(millis/86400000)}D ${String(Math.floor((millis%86400000)/3600000)).padStart(2,'0')}H ${String(Math.floor((millis%3600000)/60000)).padStart(2,'0')}M`;
   return {tripId:trip.tripId||'',vehicleNumber:trip.vehicleNumber||'',shipToParty:trip.shipToParty||'',deliveredQuantity:trip.deliveredQuantity??'',returnQuantity:trip.returnQuantity??trip.podReturnQuantity??'',quantityDifference:Number.isFinite(Number(trip.loadQuantity))&&Number.isFinite(Number(trip.deliveredQuantity))?Number(trip.loadQuantity)-Number(trip.deliveredQuantity)+(Number(trip.returnQuantity??trip.podReturnQuantity)||0):'',distance:Number.isFinite(end)&&Number.isFinite(start)&&end>=start?end-start:'',tatTime:formatDiff(tat),tripTime:formatDiff(tripTime)};
  });
  return answerText(rows.length?localized(language,`${rows.length} Trip Report record(s) found.`,`${rows.length} Trip Report रिकॉर्ड मिले।`):localized(language,'No data found','कोई डेटा नहीं मिला'),'projectRecords',{rows,source:'Trip Report',total:rows.length},language);
 }

 const registryIntent=/\b(vehicle registry|registered vehicles|all vehicles|all drivers|customers|plants|dashboard|counts|total trips|running trips)\b/.test(text);
 if(registryIntent&&!/\bhistory\b/.test(text)){
  if(/\bcustomers?\b/.test(text)){
   if(!hasPageAccess(permissions,'customerRegistry')&&!hasPageAccess(permissions,'registryHub'))return accessDenied(language,'registryHub');
   const records=await models.Customer.find({active:true}).sort({customerName:1}).lean();
   const rows=records.map(item=>({customerName:item.customerName||'',city:item.city||'',state:item.state||'',mobile:item.mobile||''}));
   return answerText(rows.length?`${rows.length} customer record(s) found.`:'No data found','projectRecords',{rows,source:'Customers',total:rows.length},language);
  }
  if(/\bplants?\b/.test(text)&&hasPageAccess(permissions,'plant')){
   const records=await models.Plant.find({status:'Active'}).sort({name:1}).lean();
   const rows=records.map(item=>({plantName:item.name||'',plantId:item.plantId||'',address:item.address||'',radius:item.radius||''}));
   return answerText(rows.length?`${rows.length} active plant record(s) found.`:'No data found','projectRecords',{rows,source:'Plants',total:rows.length},language);
  }
  if(/\bregistered vehicles|all vehicles\b/.test(text)&&hasPageAccess(permissions,'vehicleRegistry')){
   const records=await models.Vehicle.find({}).sort({vehicleNumber:1}).lean();
   const rows=records.map(item=>({vehicleNumber:item.vehicleNumber||'',status:item.status||'',fleetType:item.fleetType||'',driver:item.driver||'',mobile:item.mobile||'',plant:item.plant||''}));
   return answerText(rows.length?`${rows.length} registered vehicle record(s) found.`:'No data found','projectRecords',{rows,source:'Vehicle Registry',total:rows.length},language);
  }
  if(/\bdashboard|counts|total trips|running trips\b/.test(text)&&hasPageAccess(permissions,'dashboard')){
   const [vehicles,trips,plants,customers]=await Promise.all([
    models.Vehicle.countDocuments({}),models.Trip.countDocuments({}),models.Plant.countDocuments({status:'Active'}),models.Customer.countDocuments({active:true})
   ]);
   const running=await models.Trip.countDocuments({status:{$ne:'Closed Trip'}});
   const closed=await models.Trip.countDocuments({status:'Closed Trip'});
   const rows=[{metric:'Registered Vehicles',count:vehicles},{metric:'Trips',count:trips},{metric:'Running Trips',count:running},{metric:'Closed Trips',count:closed},{metric:'Active Plants',count:plants},{metric:'Active Customers',count:customers}];
   return answerText('Sikka Fleet dashboard counts retrieved.','projectRecords',{rows,source:'Dashboard',total:rows.length},language);
  }
 }
 return null;
}

async function answerQuestion(question,{models=M,now=new Date(),previousLanguage,permissions,resolveLocation}={}){
 const query=String(question||'').trim();
 const language=detectLanguage(query,previousLanguage);
 if(!query.trim())return answerText(
  localized(language,'Please ask a question about a vehicle or plant.','कृपया किसी वाहन या प्लांट के बारे में सवाल पूछें।'),
  'clarification',{},language
 );
 const registryAnswer=await answerVehicleRegistryQuestion(query,{models,now,permissions});
 if(registryAnswer)return registryAnswer;
 const projectAnswer=await answerProjectWideQuestion(query,{models,now,permissions,language});
 if(projectAnswer)return projectAnswer;
 const normalized=normalizeText(query);
 let vehicleNumber=extractVehicleNumber(query);
 if(!vehicleNumber&&/\b(location|where|kahan|vehicle|gadi|gaadi)\b/.test(normalized)){
  const fragment=extractPartialVehicleFragment(query);
  if(fragment&&hasPageAccess(permissions,'vehicleRegistry')){
   const registered=await models.Vehicle.find({}).select('vehicleNumber').lean();
   const matches=registered.map(vehicle=>normalizeVehicleNumber(vehicle.vehicleNumber)).filter(number=>number.includes(fragment));
   if(matches.length===1)vehicleNumber=matches[0];
   if(matches.length>1)return answerText(
    localized(language,`Several vehicles match "${fragment}". Please specify one vehicle number.`,`"${fragment}" से कई वाहन मिलते हैं। कृपया पूरा vehicle number लिखें।`),
    'vehiclePrompt',{suggestions:matches.map(number=>({vehicleNumber:number}))},language
   );
  }
 }
 const dateRequest=parseDateRequest(query,now);
 if(dateRequest.future)return answerText(
  localized(language,FUTURE_HISTORY_REPLY,'भविष्य की GPS हिस्ट्री उपलब्ध नहीं है। Sikka AI केवल वर्तमान GPS जानकारी और पिछले 45 दिनों के वास्तविक ऐतिहासिक रिकॉर्ड दे सकता है।'),
  'future',{},language
 );
 const historyQuestion=isHistoryQuestion(query);
 const availabilityQuestion=isAvailabilityQuestion(query);
 const hasPlantWord=/\bplant\b/.test(normalized);
 const allPlantsQuestion=asksAllPlants(query)||/\bplant availability now\b/.test(normalized);
 const outsideQuestion=isOutsideQuestion(query);
 let unmatchedVehicleName=false;
 if(!vehicleNumber&&!historyQuestion&&!hasPlantWord&&!allPlantsQuestion&&!outsideQuestion&&
  /\b(where|location|position|track|fuel|odometer|driver|contact|phone|status|vehicle|truck|gadi|gaadi|kahan|गाड़ी|गाड़ियां|वाहन|कहाँ|कहां|लोकेशन|स्थान|ईंधन|चालक|ड्राइवर)\b/iu.test(query)){
  const registered=await models.Vehicle.find({status:'Active'}).select('vehicleNumber vehicleName').lean();
  const namedVehicle=matchVehicleName(query,registered);
  if(namedVehicle)vehicleNumber=namedVehicle.vehicleNumber;
  else unmatchedVehicleName=hasSpecificVehicleName(query);
 }
 const exitQuestion=outsideQuestion&&(isExitQuestion(query)||dateRequest.found);
 const historicalVehicle=Boolean(vehicleNumber&&(historyQuestion||dateRequest.found));
 const allFleetHistoryQuestion=Boolean(!vehicleNumber&&historyQuestion&&isGpsVehicleListQuestion(query));
 const historicalPlant=Boolean(dateRequest.found&&hasPlantWord&&!vehicleNumber&&
  (availabilityQuestion||historyQuestion||/\b(who|which|was|were|count)\b/.test(normalized)));
 const locationQuestion=!historicalVehicle&&!historicalPlant&&
  (Boolean(vehicleNumber)||isLocationQuestion(query));

 if((historicalVehicle||historicalPlant||exitQuestion||dateRequest.found&&historyQuestion)&&
  dateRequest.found&&isOlderThanAccessLimit(dateRequest.start,now)){
  return answerText(HISTORY_LIMIT_REPLY,'historyLimit',{},language);
 }

 const planQuestion=/\b(plan|schedule|planned)\b/.test(normalized);
 if(planQuestion){
  if(!hasPageAccess(permissions,'dashboard'))return accessDenied(language,'dashboard');
  const filter={
   ...(vehicleNumber?{vehicle:vehicleNumber}:{}),
   $and:[getActivePlanExpiryFilter(now)]
  };
  if(!vehicleNumber&&hasPlantWord){
   const plants=await fleetSnapshotService.getActivePlantRecords(models);
   const plant=matchPlant(query,plants);
   if(!plant)return answerText(
    localized(language,`Plant not found. Available plants: ${plants.map(item=>item.name).join(', ')}.`,`यह प्लांट नहीं मिला। उपलब्ध प्लांट: ${plants.map(item=>item.name).join(', ')}।`),
    'plantNotFound',{availablePlants:plants.map(item=>item.name),suggestions:plantSuggestions(plants,language)},language
   );
   filter.plant=plant._id;
  }
  const plans=await models.VehiclePlan.find(filter).sort({createdAt:-1}).limit(20).populate('plant').lean();
  return answerText(
   localized(language,`${plans.length} operational plan record(s) found.`,`${plans.length} ऑपरेशनल प्लान रिकॉर्ड मिले।`),
   'plans',{rows:plans.map(plan=>({vehicleNumber:plan.vehicle,planType:plan.planType,plantName:plan.plant?.name||'N/A',remarks:plan.remarks||'',expectedDeparture:plan.expectedDeparture||null}))},language
  );
 }

 if(/\b(sync|provider|gps status|connection|data status)\b/.test(normalized)){
  if(!hasPageAccess(permissions,'gpsTrack'))return accessDenied(language,'gpsTrack');
  const providers=await models.GpsProviderStatus.find({provider:{$in:GPS_PROVIDERS}})
   .select('provider status lastSuccessTime vehicleCount vehiclesReceived vehiclesNotResponding')
   .lean();
  return answerText(
   localized(language,`${providers.length} GPS provider status record(s) found.`,`${providers.length} GPS प्रदाता स्थिति रिकॉर्ड मिले।`),
   'providers',{rows:providers},language
  );
 }

 if(!vehicleNumber&&isFleetStatusQuestion(query)){
  if(!hasPageAccess(permissions,'gpsTrack'))return accessDenied(language,'gpsTrack');
  const [gpsRows,registered]=await Promise.all([
   getAiGpsVehicleRows(models,now),
   models.Vehicle.find({status:'Active'})
    .select('vehicleNumber gpsLink gpsProviders vehicleName vehicleMake vehicleModel fuelType').lean()
  ]);
  const rows=[...gpsRows];
  const withGps=new Set(rows.map(vehicle=>normalizeVehicleNumber(vehicle.vehicleNumber)));
  for(const [vehicleNumber,vehicles] of groupByVehicleNumber(registered)){
   if(withGps.has(vehicleNumber))continue;
   const vehicle=vehicles[0];
   rows.push({
    vehicleNumber,provider:primaryGpsProvider(vehicle),vehicleName:vehicle.vehicleName||null,
    vehicleMake:vehicle.vehicleMake||null,vehicleModel:vehicle.vehicleModel||null,
    fuelType:vehicle.fuelType||null,location:'Location unavailable',
    lat:null,lng:null,gpsTime:null,lastUpdate:null,speed:null,ignition:null,
    currentStatus:'GPS data unavailable',status:'GPS data unavailable',
    currentGps:false,stale:false
   });
  }
  const current=rows.filter(vehicle=>vehicle.currentGps);
  const stale=rows.filter(vehicle=>vehicle.stale&&!vehicle.currentGps);
  const offline=rows.filter(vehicle=>!vehicle.currentGps&&!vehicle.stale);
  const groups={
   running:current.filter(vehicle=>operationalStatus(vehicle)==='RUNNING'),
   idle:current.filter(vehicle=>operationalStatus(vehicle)==='IDLE'),
   parked:current.filter(vehicle=>operationalStatus(vehicle)==='PARKED'),
   unknown:current.filter(vehicle=>operationalStatus(vehicle)==='UNKNOWN')
  };
  const counts={
   total:rows.length,running:groups.running.length,idle:groups.idle.length,
   parked:groups.parked.length,unknown:groups.unknown.length,
   stale:stale.length,offline:offline.length
  };
  const text=language==='hi'
   ?`GPS रिकॉर्ड में कुल ${counts.total} पंजीकृत वाहन हैं: ${counts.running} चलते हुए, ${counts.idle} idle, ${counts.parked} parked, ${counts.unknown} स्थिति अज्ञात; ${counts.stale} के रिकॉर्ड पुराने हैं और ${counts.offline} के पास GPS डेटा नहीं है।`
   :`The GPS records contain ${counts.total} registered vehicles: ${counts.running} running, ${counts.idle} idle, ${counts.parked} parked, ${counts.unknown} with unknown status; ${counts.stale} are stale and ${counts.offline} have no GPS data.`;
  return answerText(text,'fleetStatus',{
   counts,
   running:groups.running.map(vehicle=>vehicle.vehicleNumber),
   idle:groups.idle.map(vehicle=>vehicle.vehicleNumber),
   parked:groups.parked.map(vehicle=>vehicle.vehicleNumber),
   unknown:groups.unknown.map(vehicle=>vehicle.vehicleNumber),
   stale:stale.map(vehicle=>vehicle.vehicleNumber),
   offline:offline.map(vehicle=>vehicle.vehicleNumber),
   rows:rows.map(vehicle=>({...vehicle,operationalStatus:vehicle.currentGps?operationalStatus(vehicle):'OFFLINE'}))
  },language);
 }

 if(locationQuestion||historicalVehicle||!vehicleNumber&&historyQuestion){
  if(!hasPageAccess(permissions,'gpsTrack'))return accessDenied(language,'gpsTrack');
 }
 if(allPlantsQuestion||historicalPlant||outsideQuestion||availabilityQuestion&&hasPlantWord){
  if(!hasPageAccess(permissions,'dashboard'))return accessDenied(language,'dashboard');
 }
 if(isPlantDetailsQuestion(query)&&!hasPageAccess(permissions,'plant'))return accessDenied(language,'plant');

 if(!vehicleNumber&&unmatchedVehicleName){
  if(!hasPageAccess(permissions,'gpsTrack'))return accessDenied(language,'gpsTrack');
  return answerText(
   localized(language,'No registered vehicle matched that name. Check the vehicle name or ask by its registration number.','इस नाम से कोई पंजीकृत वाहन नहीं मिला। वाहन का नाम जाँचें या registration number से पूछें।'),
   'vehicleNotFound',{vehicleNameQuery:query},language
  );
 }

 if(!vehicleNumber&&!isGpsVehicleListQuestion(query)&&
  (isLocationQuestion(query)||historyQuestion&&!hasPlantWord&&!allFleetHistoryQuestion)){
  if(!hasPageAccess(permissions,'gpsTrack'))return accessDenied(language,'gpsTrack');
  const vehicles=await models.Vehicle.find({status:'Active'}).select('vehicleNumber').lean();
  const suggestions=vehicleSuggestions(vehicles.map(vehicle=>vehicle.vehicleNumber),language,historyQuestion);
  return answerText(
   historyQuestion
    ?localized(language,'Write a vehicle number to see its recent history.','हाल की हिस्ट्री देखने के लिए वाहन नंबर लिखें।')
    :localized(language,'Which vehicle? Please enter its vehicle number.','कौन-सी गाड़ी? कृपया वाहन नंबर लिखें।'),
   'vehiclePrompt',{suggestions},language
  );
 }

 if(!vehicleNumber&&isGpsVehicleListQuestion(query)&&!historyQuestion){
  if(!hasPageAccess(permissions,'gpsTrack'))return accessDenied(language,'gpsTrack');
  const rows=(await getAiGpsVehicleRows(models,now)).map(({candidatePlants,...vehicle})=>vehicle);
  return answerText(
   localized(language,`${rows.length} registered GPS vehicle(s) found.`,`${rows.length} पंजीकृत GPS वाहन मिले।`),
   'vehicleList',{rows,total:rows.length},language
  );
 }

 if(historicalVehicle){
  const start=dateRequest.hasTime?dateRequest.instant:
   dateRequest.found?dateRequest.start:new Date(now.getTime()-7*DAY_MS);
  const requestedEnd=dateRequest.hasTime
   ?new Date(dateRequest.instant.getTime()+60000-1)
   :dateRequest.found?dateRequest.end:now;
  const end=new Date(Math.min(requestedEnd.getTime(),now.getTime()));
  if(isOlderThanAccessLimit(start,now))return answerText(HISTORY_LIMIT_REPLY,'historyLimit',{},language);
  const registered=await fleetSnapshotService.getActiveVehicle(models,vehicleNumber);
  if(!registered)return answerText(
   localized(language,'This vehicle number was not found in the registry.','यह वाहन नंबर रजिस्ट्री में नहीं मिला।'),
   'vehicleNotFound',{vehicleNumber},language
  );
  const storedNumber=registered.vehicleNumber;
  const matcher=vehicleNumberRegex(storedNumber);
  const provider=primaryGpsProvider(registered);
  const vehicleFilter={
   $or:[{vehicleNumber:matcher},{vehicle:matcher}],
   provider:provider||{$in:GPS_PROVIDERS}
  };
  const filter={...vehicleFilter,gpsTime:{$gte:start,$lte:end}};
  const [records,total]=await Promise.all([
   models.VehicleLocationHistory.find(filter).sort({gpsTime:1}).limit(20).lean(),
   models.VehicleLocationHistory.countDocuments(filter)
  ]);
  if(!hasGpsConfiguration(registered)&&!records.some(record=>record.provider||validCoordinates(record.lat,record.lng))){
   return answerText(
    localized(language,'This registered vehicle has no configured GPS integration or GPS history.','इस पंजीकृत वाहन के लिए GPS integration या GPS इतिहास उपलब्ध नहीं है।'),
    'vehicleUnavailable',{vehicleNumber},language
   );
  }
  if(!records.length)return answerText(
   localized(language,'No database history was found for this vehicle and date range.','इस वाहन और तारीख के लिए डेटाबेस में हिस्ट्री नहीं मिली।'),
   'history',{vehicleNumber,rows:[],total:0},language
  );
  return answerText(
   localized(language,`${total} location history record(s) for ${vehicleNumber}.`,`${vehicleNumber} के ${total} लोकेशन हिस्ट्री रिकॉर्ड मिले।`),
   'history',{vehicleNumber,rows:records.map(mapHistoryRecord),total,historyRange:{from:start.toISOString(),to:end.toISOString()}},language
  );
 }

 if(allFleetHistoryQuestion){
  if(!hasPageAccess(permissions,'gpsTrack'))return accessDenied(language,'gpsTrack');
  const start=dateRequest.hasTime?dateRequest.instant:
   dateRequest.found?dateRequest.start:new Date(now.getTime()-7*DAY_MS);
  const requestedEnd=dateRequest.hasTime
   ?new Date(dateRequest.instant.getTime()+60000-1)
   :dateRequest.found?dateRequest.end:now;
  const end=new Date(Math.min(requestedEnd.getTime(),now.getTime()));
  if(isOlderThanAccessLimit(start,now))return answerText(HISTORY_LIMIT_REPLY,'historyLimit',{},language);
  const gpsVehicles=await getAiGpsVehicleRows(models,now);
  const vehicleNumbers=gpsVehicles.map(vehicle=>vehicle.vehicleNumber);
  if(!vehicleNumbers.length)return answerText(
   localized(language,'No registered GPS vehicles were found.','कोई पंजीकृत GPS वाहन नहीं मिला।'),
   'history',{rows:[],total:0,historyRange:{from:start.toISOString(),to:end.toISOString()}},language
  );
  const vehicleMatchers=vehicleNumbers.map(vehicleNumberRegex).filter(Boolean);
  const filter={
   $or:[{vehicleNumber:{$in:vehicleMatchers}},{vehicle:{$in:vehicleMatchers}}],
   provider:{$in:GPS_PROVIDERS},
   gpsTime:{$gte:start,$lte:end}
  };
  const [records,total]=await Promise.all([
   models.VehicleLocationHistory.find(filter).sort({gpsTime:1}).limit(20).lean(),
   models.VehicleLocationHistory.countDocuments(filter)
  ]);
  return answerText(
   localized(language,`${total} GPS history record(s) found for registered vehicles.`,`${total} GPS इतिहास रिकॉर्ड मिले।`),
   'history',{rows:records.map(mapHistoryRecord),total,historyRange:{from:start.toISOString(),to:end.toISOString()}},language
  );
 }

 if(exitQuestion){
  if(!hasPageAccess(permissions,'dashboard'))return accessDenied(language,'dashboard');
  const istToday=istParts(now);
  const start=dateRequest.found?dateRequest.start:fromIstParts(istToday.year,istToday.month,istToday.day);
  const end=dateRequest.found?new Date(Math.min(dateRequest.end.getTime(),now.getTime())):now;
  if(isOlderThanAccessLimit(start,now))return answerText(HISTORY_LIMIT_REPLY,'historyLimit',{},language);
  const gpsVehicles=await getAiGpsVehicleRows(models,now);
  const vehicleNumbers=gpsVehicles.map(vehicle=>vehicle.vehicleNumber);
  if(!vehicleNumbers.length)return answerText(
   localized(language,'No registered GPS vehicles were found.','कोई पंजीकृत GPS वाहन नहीं मिला।'),
   'outsideHistory',{rows:[],total:0},language
  );
  const records=await models.VehiclePlantStay.find({
   vehicle:{$in:vehicleNumbers},
   exitTime:{$gte:new Date(Math.max(start.getTime(),getHistoryCutoff(now).getTime())),$lte:end}
  }).populate('plant').sort({exitTime:1}).lean();
  const rows=records.map(record=>({vehicleNumber:record.vehicle,plantName:record.plant?.name||'N/A',exitTime:record.exitTime}));
  return answerText(
   localized(language,`${rows.length} vehicle(s) left a plant in the requested period.`,`${rows.length} गाड़ियाँ दिए गए समय में प्लांट से बाहर गईं।`),
   'outsideHistory',{rows,total:rows.length},language
  );
 }

 if(historicalPlant){
  if(!hasPageAccess(permissions,'dashboard'))return accessDenied(language,'dashboard');
  const plants=await fleetSnapshotService.getActivePlantRecords(models);
  const plant=matchPlant(query,plants);
  if(!plant){
   const activePlants=plants.filter(item=>item.status==='Active');
   const names=activePlants.map(item=>item.name);
   return answerText(
    names.length
     ?localized(language,`Plant not found. Available plants: ${names.join(', ')}.`,`यह प्लांट नहीं मिला। उपलब्ध प्लांट: ${names.join(', ')}।`)
     :localized(language,'No plant records were found.','प्लांट का रिकॉर्ड नहीं मिला।'),
    'plantNotFound',{availablePlants:names,suggestions:plantSuggestions(activePlants,language)},language
   );
  }
  const at=dateRequest.hasTime?dateRequest.instant:new Date(Math.min(dateRequest.end.getTime(),now.getTime()));
  const filter={plant:plant._id,entryTime:{$gte:getHistoryCutoff(now),$lte:at}};
  if(dateRequest.hasTime)filter.$or=[{exitTime:{$exists:false}},{exitTime:null},{exitTime:{$gt:at}}];
  else filter.$or=[{exitTime:{$exists:false}},{exitTime:null},{exitTime:{$gt:dateRequest.start}}];
  const gpsVehicles=await getAiGpsVehicleRows(models,now);
  const vehicleNumbers=gpsVehicles.map(vehicle=>vehicle.vehicleNumber);
  if(!vehicleNumbers.length)return answerText(
   localized(language,'No registered GPS vehicles were found.','कोई पंजीकृत GPS वाहन नहीं मिला।'),
   'plantVehicles',{plantName:plant.name,rows:[],total:0,historical:true},language
  );
  filter.vehicle={$in:vehicleNumbers};
  const stays=await models.VehiclePlantStay.find(filter).lean();
  const uniqueStays=[...groupByVehicleNumber(stays,stay=>stay.vehicle).values()]
   .map(records=>records.sort((a,b)=>new Date(a.entryTime)-new Date(b.entryTime))[0]);
  const rows=uniqueStays.map(stay=>{
   const duration=durationAt(stay.entryTime,at);
   return {vehicleNumber:stay.vehicle,entryTime:stay.entryTime,stayHours:duration.hours,stay:formatDuration(duration)};
  });
  return answerText(
   localized(language,`${rows.length} vehicle(s) were at ${plant.name} at the requested time.`,`${plant.name} पर दिए गए समय में ${rows.length} गाड़ियाँ थीं।`),
   'plantVehicles',{plantName:plant.name,rows,total:rows.length,historical:true},language
  );
 }

 if(outsideQuestion&&!exitQuestion){
  if(!hasPageAccess(permissions,'dashboard'))return accessDenied(language,'dashboard');
  const vehicles=await getAiGpsVehicleRows(models,now);
  const rows=vehicles.filter(vehicle=>vehicle.currentGps&&!vehicle.candidatePlants.length);
  const unknown=vehicles.filter(vehicle=>!vehicle.currentGps);
  return answerText(
   localized(language,`${rows.length} registered GPS vehicle(s) are outside plant geofences; ${unknown.length} cannot be confirmed from current GPS data.`,`${rows.length} पंजीकृत GPS वाहन प्लांट geofence से बाहर हैं; ${unknown.length} की वर्तमान GPS जानकारी से पुष्टि नहीं हो सकी।`),
   'outside',{count:rows.length,vehicles:rows.map(vehicle=>vehicle.vehicleNumber),unknown:unknown.map(vehicle=>vehicle.vehicleNumber)},language
  );
 }

 if(allPlantsQuestion&&availabilityQuestion){
  if(!hasPageAccess(permissions,'dashboard'))return accessDenied(language,'dashboard');
  if(!hasPageAccess(permissions,'gpsTrack'))return accessDenied(language,'gpsTrack');
  const [plants,vehicles]=await Promise.all([
   fleetSnapshotService.getActivePlantRecords(models),
   getAiGpsVehicleRows(models,now)
  ]);
  const groups=plants.map(plant=>{
   const candidates=vehicles.flatMap(vehicle=>
    vehicle.candidatePlants.filter(candidate=>candidate.plantName===plant.name).map(candidate=>({
     ...vehicle,entryTime:candidate.entryTime,
     availabilityStatus:candidate.confirmed?'Available (confirmed)':'Availability not confirmed'
    }))
   );
   const rows=candidates.filter(vehicle=>vehicle.availabilityStatus==='Available (confirmed)');
   return {
    plantName:plant.name,count:rows.length,rows,
    unconfirmedRows:candidates.filter(vehicle=>vehicle.availabilityStatus!=='Available (confirmed)')
   };
  });
  const transit=vehicles.filter(vehicle=>vehicle.currentGps&&!vehicle.candidatePlants.length);
  const unknown=vehicles.filter(vehicle=>!vehicle.currentGps);
  const total=groups.reduce((sum,item)=>sum+item.count,0);
  return answerText(
   localized(language,`${total} vehicle(s) have confirmed plant availability; ${transit.length} are outside plant geofences and ${unknown.length} cannot be confirmed from current GPS data.`,`प्लांट में ${total} गाड़ियों की उपलब्धता की पुष्टि हुई; ${transit.length} geofence से बाहर हैं और ${unknown.length} की वर्तमान GPS जानकारी से पुष्टि नहीं हो सकी।`),
   'plants',{plants:groups,transit:{count:transit.length,vehicles:transit.map(vehicle=>vehicle.vehicleNumber)},unknown:{count:unknown.length,vehicles:unknown.map(vehicle=>vehicle.vehicleNumber)}},language
  );
 }

 if(isPlantDetailsQuestion(query)){
  if(!hasPageAccess(permissions,'plant'))return accessDenied(language,'plant');
  const plants=await fleetSnapshotService.getActivePlantRecords(models);
  const plant=matchPlant(query,plants);
  if(!plant)return answerText(
   localized(language,`Plant not found. Available plants: ${plants.map(item=>item.name).join(', ')}.`,`यह प्लांट नहीं मिला। उपलब्ध प्लांट: ${plants.map(item=>item.name).join(', ')}।`),
   'plantNotFound',{availablePlants:plants.map(item=>item.name),suggestions:plantSuggestions(plants,language)},language
  );
  return answerText(
   localized(language,`${plant.name}: ${plant.address||'Address not recorded'}. Radius: ${getPlantRadiusMeters(plant)} m.`,`प्लांट: ${plant.name}। पता: ${plant.address||'दर्ज नहीं'}। रेडियस: ${getPlantRadiusMeters(plant)} मीटर।`),
   'plantDetails',{plantName:plant.name,address:plant.address||null,radius:getPlantRadiusMeters(plant),lat:plant.lat,lng:plant.lng},language
  );
 }

 if(availabilityQuestion&&hasPlantWord||/\bplant availability now\b/.test(normalized)){
  if(!hasPageAccess(permissions,'dashboard'))return accessDenied(language,'dashboard');
  if(!hasPageAccess(permissions,'gpsTrack'))return accessDenied(language,'gpsTrack');
  const plants=await fleetSnapshotService.getActivePlantRecords(models);
  const plant=matchPlant(query,plants);
  if(!plant){
   const suggestions=plantSuggestions(plants,language);
   return answerText(
    plants.length
     ?localized(language,`Plant not found. Available plants: ${plants.map(item=>item.name).join(', ')}.`,`यह प्लांट नहीं मिला। उपलब्ध प्लांट: ${plants.map(item=>item.name).join(', ')}।`)
     :localized(language,'No active plant records were found.','कोई सक्रिय प्लांट रिकॉर्ड नहीं मिला।'),
    'plantNotFound',{availablePlants:plants.map(item=>item.name),suggestions},language
   );
  }
  const vehicles=await getAiGpsVehicleRows(models,now);
  const candidates=vehicles.flatMap(vehicle=>vehicle.candidatePlants
   .filter(candidate=>candidate.plantName===plant.name)
   .map(candidate=>({
    ...vehicle,entryTime:candidate.entryTime,
    availabilityStatus:candidate.confirmed?'Available (confirmed)':'Availability not confirmed'
   }))
  );
  const rows=candidates.filter(vehicle=>vehicle.availabilityStatus==='Available (confirmed)');
  const unconfirmedRows=candidates.filter(vehicle=>vehicle.availabilityStatus!=='Available (confirmed)');
  return answerText(
   localized(language,`${rows.length} vehicle(s) have confirmed availability at ${plant.name}; ${unconfirmedRows.length} vehicle(s) need GPS confirmation.`,`${plant.name} में ${rows.length} गाड़ियों की उपलब्धता की पुष्टि हुई; ${unconfirmedRows.length} गाड़ियों की GPS पुष्टि बाकी है।`),
   'plantVehicles',{plantName:plant.name,rows,unconfirmedRows,total:rows.length},language
  );
 }

 if(vehicleNumber){
  if(!hasPageAccess(permissions,'gpsTrack'))return accessDenied(language,'gpsTrack');
  const includeInactive=hasPageAccess(permissions,'vehicleRegistry');
  const {vehicle,live:rawLiveRecord,stay}=await fleetSnapshotService.getCurrentVehicle(models,vehicleNumber,{includeInactive});
  const liveRecord=isSupportedGpsRecord(rawLiveRecord)?rawLiveRecord:null;
  if(!vehicle){
   const text=includeInactive
    ?localized(language,'This vehicle number was not found in the registry.','यह वाहन नंबर रजिस्ट्री में नहीं मिला।')
    :localized(language,'No GPS record was found for this vehicle.','इस वाहन का GPS रिकॉर्ड नहीं मिला।');
   return answerText(text,includeInactive?'vehicleNotFound':'vehicleUnavailable',{vehicleNumber},language);
  }
  const cutoff=getHistoryCutoff(now);
  const liveTime=liveRecord?.gpsTime?new Date(liveRecord.gpsTime):null;
  const liveIsRecent=isCurrentGpsRecord(liveRecord,now)&&liveTime>=cutoff;
  let live=liveIsRecent?liveRecord:null;
  if(live&&typeof resolveLocation==='function'&&validCoordinates(live.lat,live.lng)){
   live=await resolveLocation(live);
  }
  let lastKnown=liveRecord&&liveIsRecent?liveRecord:null;
  if(!lastKnown){
    const history=typeof models.VehicleLocationHistory?.find==='function'?await models.VehicleLocationHistory.find({
    $and:[
     {$or:[
      {vehicleNumber:vehicleNumberRegex(vehicle.vehicleNumber)},
      {vehicle:vehicleNumberRegex(vehicle.vehicleNumber)}
     ]},
     {provider:{$in:GPS_PROVIDERS}},
     {gpsTime:{$gte:cutoff,$lte:now}}
    ]
    }).sort({gpsTime:-1}).limit(1).lean():[];
   lastKnown=history[0]||null;
  }
  if(!live||live.stale){
   const record=lastKnown;
   if(!hasGpsConfiguration(vehicle)&&!liveRecord?.provider&&!validCoordinates(liveRecord?.lat,liveRecord?.lng)&&
    !record?.provider&&!validCoordinates(record?.lat,record?.lng)){
    return answerText(
     localized(language,'This registered vehicle has no configured GPS integration or GPS history.','इस पंजीकृत वाहन के लिए GPS integration या GPS इतिहास उपलब्ध नहीं है।'),
     'vehicleUnavailable',{vehicleNumber},language
    );
   }
   const resolvedRecord=record&&typeof resolveLocation==='function'&&validCoordinates(record.lat,record.lng)
    ?await resolveLocation(record):record;
   const location=resolvedRecord?readableLocation(resolvedRecord):null;
   const gpsTime=record?.gpsTime||null;
   const coordinates=record&&validCoordinates(record.lat,record.lng)?`${record.lat}, ${record.lng}`:'N/A';
   const map=record&&validCoordinates(record.lat,record.lng)
    ?`https://www.google.com/maps?q=${record.lat},${record.lng}`:null;
   const text=record
    ?localized(language,`Live GPS data for ${vehicleNumber} is not available. Last known location: ${location}; coordinates: ${coordinates}; last time: ${new Date(gpsTime).toLocaleString('en-IN',{timeZone:TIME_ZONE})}.`,`इस वाहन का लाइव GPS डेटा अभी नहीं मिला। पिछली ज्ञात लोकेशन: ${location}; निर्देशांक: ${coordinates}; समय: ${new Date(gpsTime).toLocaleString('en-IN',{timeZone:TIME_ZONE})}।`)
    :localized(language,'Live GPS data for this vehicle is not available, and no last-known record was found in the permitted 45-day range.','इस वाहन का लाइव GPS डेटा उपलब्ध नहीं है और अनुमत 45 दिनों में पिछला रिकॉर्ड नहीं मिला।');
   return answerText(text,'vehicleMissing',{
    vehicleNumber,location,
    speed:record?.provider==='FleetX'
     ?record.speed??'N/A'
     :normalizeIgnitionStatus(record?.ignitionStatus??record?.ignition)==='OFF'
      ?0:record?.speed??'N/A',
    ignition:record?.ignition??'N/A',
    vehicleName:record?.vehicleName||vehicle.vehicleName||null,
    vehicleMake:record?.vehicleMake||vehicle.vehicleMake||null,
    vehicleModel:record?.vehicleModel||vehicle.vehicleModel||null,
    fuelType:record?.fuelType||vehicle.fuelType||null,
    driverName:record?.driverName||vehicle.driver||null,
    driverNumber:record?.driverNumber||vehicle.mobile||null,
    fuel:record?.fuel??'N/A',odometer:record?.totalOdometer??'N/A',
    currentStatus:record?.currentStatus||record?.vehicleStatus||'Offline',
    vehicleId:record?.vehicleId||vehicle.vehicleId||vehicle.providerVehicleId||null,
    deviceId:record?.deviceId||vehicle.deviceId||null,imei:record?.imei||vehicle.imei||null,
    gpsTime,provider:record?.provider||liveRecord?.provider||
     (hasGpsConfiguration(vehicle)?primaryGpsProvider(vehicle)||GPS_PROVIDER:'No GPS provider'),
    addressIsCurrent:Boolean(resolvedRecord?.addressIsCurrent),
    plantName:'Availability not confirmed',nearestPlantName:stay?.plant?.name||null,
    lastUpdate:resolvedRecord?.lastUpdatedAt||resolvedRecord?.syncedAt||resolvedRecord?.updatedAt||null,
    street:resolvedRecord?.street||'',galiNumber:resolvedRecord?.galiNumber||'',
    road:resolvedRecord?.road||'',nearby:resolvedRecord?.nearby||'',
    city:resolvedRecord?.city||'',cityOrVillage:resolvedRecord?.cityOrVillage||resolvedRecord?.city||'',
    district:resolvedRecord?.district||'',
    state:resolvedRecord?.state||'',pincode:resolvedRecord?.pincode||'',
    lat:resolvedRecord?.lat??null,lng:resolvedRecord?.lng??null,map,stale:true
   },language);
  }
  const stayDate=stay?.entryTime?new Date(stay.entryTime):null;
  const stayAllowed=stayDate&&stayDate>=cutoff;
  const stayDuration=stayAllowed?durationAt(stay.entryTime,now):null;
  const location=readableLocation(live);
  const plantConfirmed=Boolean(stay&&!stay.inferredFromGps);
  const plantName=plantConfirmed?stay.plant.name:'Availability not confirmed';
  let nearestPlantName=stay?.plant?.name||null;
  if(/(?:\b(?:nearest|closest)\b|निकटतम|पास)/iu.test(query)&&validCoordinates(live.lat,live.lng)){
   const plants=await fleetSnapshotService.getActivePlantRecords(models);
   nearestPlantName=plants
    .filter(plant=>validCoordinates(plant.lat,plant.lng))
    .sort((a,b)=>distanceMeters(live,a)-distanceMeters(live,b))[0]?.name||null;
  }
  const speed=live.provider==='FleetX'
   ?live.speed==null?'N/A':String(live.speed)
   :normalizeIgnitionStatus(live.ignitionStatus??live.ignition)==='OFF'
    ?'0':live.speed==null?'N/A':String(live.speed);
  const ignition=live.ignition==null?'N/A':String(live.ignition);
  const vehicleName=live.vehicleName||vehicle.vehicleName||null;
  const driverName=live.driverName||vehicle.driver||null;
  const driverNumber=live.driverNumber||vehicle.mobile||null;
  const fuel=live.fuel??'N/A';
  const odometer=live.totalOdometer??'N/A';
  const currentStatus=live.currentStatus||live.vehicleStatus||live.runningStatus||'Unknown';
  const coordinates=validCoordinates(live.lat,live.lng)?`${live.lat}, ${live.lng}`:'N/A';
  const lastUpdate=live.lastUpdatedAt||live.syncedAt||live.gpsTime||null;
  const map=validCoordinates(live.lat,live.lng)?`https://www.google.com/maps?q=${live.lat},${live.lng}`:null;
  const text=language==='hi'
   ?`${vehicleName?`${vehicleName} (${vehicleNumber})`:`${vehicleNumber}`} की लोकेशन: ${location}। निर्देशांक: ${coordinates}; स्पीड: ${speed}; ignition: ${ignition}; स्थिति: ${currentStatus}; GPS समय: ${live.gpsTime?new Date(live.gpsTime).toLocaleString('en-IN',{timeZone:TIME_ZONE}):'N/A'}; अंतिम अपडेट: ${lastUpdate?new Date(lastUpdate).toLocaleString('en-IN',{timeZone:TIME_ZONE}):'N/A'}; ईंधन: ${fuel}; ओडोमीटर: ${odometer}; ड्राइवर: ${driverName||'N/A'} (${driverNumber||'N/A'}); प्लांट: ${plantName}${!plantConfirmed&&nearestPlantName?`; निकटतम प्लांट: ${nearestPlantName}`:''}${stayAllowed?`; प्रवेश: ${new Date(stay.entryTime).toLocaleString('en-IN',{timeZone:TIME_ZONE})}; ठहराव: ${formatDuration(stayDuration)}`:stay?' प्लांट में 45 दिनों से अधिक समय से है':''}।`
   :`${vehicleName?`${vehicleName} (${vehicleNumber})`:`${vehicleNumber}`} location: ${location}. Coordinates: ${coordinates}; speed: ${speed}; ignition: ${ignition}; status: ${currentStatus}; GPS time: ${live.gpsTime?new Date(live.gpsTime).toLocaleString('en-IN',{timeZone:TIME_ZONE}):'N/A'}; last update: ${lastUpdate?new Date(lastUpdate).toLocaleString('en-IN',{timeZone:TIME_ZONE}):'N/A'}; fuel: ${fuel}; odometer: ${odometer}; driver: ${driverName||'N/A'} (${driverNumber||'N/A'}); provider: ${live.provider||GPS_PROVIDER}; plant: ${plantName}${!plantConfirmed&&nearestPlantName?`; nearest plant: ${nearestPlantName}`:''}${stayAllowed?`; entry: ${new Date(stay.entryTime).toLocaleString('en-IN',{timeZone:TIME_ZONE})}; stay: ${formatDuration(stayDuration)}`:stay?' in plant for more than 45 days':''}.`;
  return answerText(text,'vehicle',{
   vehicleNumber,vehicleName,vehicleMake:live.vehicleMake||vehicle.vehicleMake||null,
   vehicleModel:live.vehicleModel||vehicle.vehicleModel||null,fuelType:live.fuelType||vehicle.fuelType||null,
   driverName,driverNumber,fuel,odometer,
   vehicleId:live.vehicleId||vehicle.vehicleId||vehicle.providerVehicleId||null,
   deviceId:live.deviceId||vehicle.deviceId||null,imei:live.imei||vehicle.imei||null,
   currentStatus,providerCode:live.providerCode||null,
   location,speed,ignition,ignitionStatus:live.ignitionStatus||normalizeIgnitionStatus(ignition),gpsTime:live.gpsTime||null,
   lastUpdate:lastUpdate||live.updatedAt||null,provider:live.provider||GPS_PROVIDER,
   addressIsCurrent:Boolean(live.addressIsCurrent),
   street:live.street||'',galiNumber:live.galiNumber||'',road:live.road||'',
   nearby:live.nearby||'',city:live.city||'',cityOrVillage:live.cityOrVillage||live.city||'',
   district:live.district||'',
   state:live.state||'',pincode:live.pincode||'',
   plantName,nearestPlantName,plantConfirmed,status:currentStatus,
   entryTime:stayAllowed?stay.entryTime:null,
   stay:stayDuration?formatDuration(stayDuration):stay?'45+ days':null,
   stayHours:stayDuration?.hours??null,lat:live.lat,lng:live.lng,map,stale:Boolean(live.stale)
  },language);
 }

 if(isHistoryQuestion(query)||availabilityQuestion||hasPlantWord){
  const suggestions=await getClarificationSuggestions(models,permissions,query,language);
  const text=localized(
   language,
   'I could not match the question to a fleet record. Add a vehicle number, plant name, or date and try again.',
   'सवाल को किसी फ्लीट रिकॉर्ड से नहीं जोड़ पाया। कृपया वाहन नंबर, प्लांट का नाम या तारीख लिखें।'
  );
  return answerText(text,'clarification',{suggestions},language);
 }

 return answerText(
  localized(language,'I could not match that question to available fleet records. Include a vehicle number, plant name, or operational date.','सवाल को उपलब्ध फ्लीट रिकॉर्ड से नहीं जोड़ पाया। कृपया वाहन नंबर, प्लांट का नाम या तारीख लिखें।'),
  'clarification',{suggestions:await getClarificationSuggestions(models,permissions,query,language)},language
 );
}

function parseAdminDate(value,endOfDay=false){
 const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value||''));
 if(!match)return null;
 const start=fromIstParts(Number(match[1]),Number(match[2]),Number(match[3]));
 if(!start)return null;
 return endOfDay?fromIstParts(Number(match[1]),Number(match[2]),Number(match[3]),23,59,59,999):start;
}

module.exports={
 answerQuestion,cleanChatQuestion,containsSensitiveInput,detectLanguage,extractVehicleNumber,getChatExpiry,
 getHistoryCutoff,HISTORY_LIMIT_REPLY,FUTURE_HISTORY_REPLY,hasGpsConfiguration,mapHistoryRecord,matchPlant,parseAdminDate,
 parseDateRequest,UNKNOWN_REPLY
};
