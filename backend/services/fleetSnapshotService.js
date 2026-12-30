const {
 normalizeVehicleNumber,groupByVehicleNumber,vehicleNumberRegex
}=require('./vehicleIdentity');
const {normalizeIgnitionStatus}=require('./gpsProviderData');
const vehicleNumberKey=normalizeVehicleNumber;
const {GPS_PROVIDERS,primaryGpsProvider}=require('./gpsProviders');
const {getPlantRadiusMeters}=require('./plantGeofence');

function readableAddress(record){
 if(record?.addressIsCurrent===false&&validGps(record))return `${record.lat}, ${record.lng}`;
 const value=record?.readableLocation||record?.address;
 if(typeof value==='string'&&value.trim()&&
  !/^\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*$/.test(value)&&
  !/^(?:address|location)\s+unavailable$/i.test(value.trim())&&
  !/\b(?:undefined|null)\b/i.test(value)){
  return value;
 }
 return validGps(record)?`${record.lat}, ${record.lng}`:'Location unavailable';
}

function elapsedStay(entryTime,now){
 if(!entryTime||!Number.isFinite(new Date(entryTime).getTime()))return {stayHours:null,stayMinutes:null,stay:'N/A'};
 const minutes=Math.max(0,Math.floor((now.getTime()-new Date(entryTime).getTime())/60000));
 return {stayHours:Math.floor(minutes/60),stayMinutes:minutes%60,stay:`${Math.floor(minutes/60)} h ${minutes%60} m`};
}

function validGps(record){
 return record?.lat!==null&&record?.lat!==undefined&&String(record.lat).trim()!==''&&
  record?.lng!==null&&record?.lng!==undefined&&String(record.lng).trim()!==''&&
  Number.isFinite(Number(record.lat))&&Number(record.lat)>=-90&&Number(record.lat)<=90&&
  Number.isFinite(Number(record?.lng))&&Number(record.lng)>=-180&&Number(record.lng)<=180;
}

function haversine(a,b){
 const toRad=value=>value*Math.PI/180;
 const dLat=toRad(b.lat-a.lat),dLng=toRad(b.lng-a.lng);
 const value=Math.sin(dLat/2)**2+Math.cos(toRad(a.lat))*Math.cos(toRad(b.lat))*Math.sin(dLng/2)**2;
 return 6371000*2*Math.atan2(Math.sqrt(value),Math.sqrt(1-value));
}

function nearestPlant(record,plants){
 if(!validGps(record))return null;
 let nearest=null,distance=Infinity;
 for(const plant of plants){
  const next=haversine({lat:Number(record.lat),lng:Number(record.lng)},{lat:Number(plant.lat),lng:Number(plant.lng)});
  if(next<=getPlantRadiusMeters(plant)&&next<distance){nearest=plant;distance=next}
 }
 return nearest;
}

function preferredVehicle(records){
 return [...records].sort((a,b)=>
  new Date(b.updatedAt||0)-new Date(a.updatedAt||0)||
  new Date(a.createdAt||0)-new Date(b.createdAt||0)||
  String(a._id||'').localeCompare(String(b._id||''))
 )[0];
}

function preferredLive(records,vehicle){
 return [...records].sort((a,b)=>{
  const validDifference=Number(validGps(b))-Number(validGps(a));
  if(validDifference)return validDifference;
  const providerLinked=provider=>{
   const normalized=String(provider||'').toUpperCase();
   return normalized===String(vehicle?.gpsLink||'').toUpperCase()||
    (vehicle?.gpsProviders||[]).some(link=>String(link.name||'').toUpperCase()===normalized);
  };
  const providerDifference=Number(providerLinked(b.provider))-Number(providerLinked(a.provider));
  if(providerDifference)return providerDifference;
  return new Date(b.gpsTime||0)-new Date(a.gpsTime||0)||
   new Date(b.syncedAt||b.updatedAt||0)-new Date(a.syncedAt||a.updatedAt||0);
 })[0];
}

function selectCurrentStays(records,liveByNumber,plants,registeredNumbers){
 const selected=new Map();
 const stayGroups=groupByVehicleNumber(records,stay=>stay.vehicle);
 for(const vehicleNumber of registeredNumbers){
  const stays=stayGroups.get(vehicleNumber)||[];
  const live=liveByNumber.get(vehicleNumber);
  if(live&&validGps(live)){
   const nearest=nearestPlant(live,plants);
   if(!nearest)continue;
   const eligible=stays
    .filter(stay=>String(stay.plant?._id||stay.plant)===String(nearest._id))
    .sort((a,b)=>new Date(a.entryTime||0)-new Date(b.entryTime||0));
   selected.set(vehicleNumber,eligible.length
    ?{...eligible[0],vehicle:vehicleNumber}
    :{vehicle:vehicleNumber,plant:nearest,entryTime:null,inferredFromGps:true});
   continue;
  }
  const latestStay=[...stays].sort((a,b)=>new Date(b.entryTime||0)-new Date(a.entryTime||0))[0];
  if(latestStay){
   const samePlant=stays.filter(stay=>String(stay.plant?._id||stay.plant)===String(latestStay.plant?._id||latestStay.plant))
    .sort((a,b)=>new Date(a.entryTime||0)-new Date(b.entryTime||0));
   selected.set(vehicleNumber,{...samePlant[0],vehicle:vehicleNumber});
  }
 }
 return selected;
}

async function getActivePlantRecords(models){
 return models.Plant.find({status:'Active'}).lean();
}

async function getPlantAvailability(models,plant,now=new Date()){
 const snapshot=await getOperationalSnapshot(models,now,{includeMetadata:false});
 const record=snapshot.plants.find(item=>String(item._id||item.plantId||item.plant)===String(plant._id)||item.plant===plant.name);
 const rows=(record?.rows||[]).map(stay=>({
  vehicleNumber:stay.vehicleNumber,entryTime:stay.entryTime,...elapsedStay(stay.entryTime,now)
 }));
 return {plant:plant.name,count:rows.length,rows};
}

async function getActiveVehicle(models,vehicleNumber){
 const normalized=normalizeVehicleNumber(vehicleNumber);
 const exact=await models.Vehicle.findOne({vehicleNumber:normalized,status:'Active'})
  .select('vehicleNumber normalizedVehicleNumber status fleetType gpsLink providerVehicleId vehicleId deviceId imei vehicleName vehicleMake vehicleModel fuelType gpsProviders driver mobile plant createdAt updatedAt').lean();
 if(exact)return {...exact,vehicleNumber:normalized};
 const matches=await models.Vehicle.find({status:'Active'})
  .select('vehicleNumber normalizedVehicleNumber status fleetType gpsLink providerVehicleId vehicleId deviceId imei vehicleName vehicleMake vehicleModel fuelType gpsProviders driver mobile plant createdAt updatedAt').lean();
 const record=preferredVehicle(matches.filter(vehicle=>normalizeVehicleNumber(vehicle.vehicleNumber)===normalized));
 return record?{...record,vehicleNumber:normalized}:null;
}

async function getCurrentVehicle(models,vehicleNumber,{includeInactive=false}={}){
 let vehicle=await getActiveVehicle(models,vehicleNumber);
 if(!vehicle&&includeInactive){
  const normalized=normalizeVehicleNumber(vehicleNumber);
  const exact=await models.Vehicle.findOne({vehicleNumber:normalized})
   .select('vehicleNumber normalizedVehicleNumber status fleetType gpsLink providerVehicleId vehicleId deviceId imei vehicleName vehicleMake vehicleModel fuelType gpsProviders driver mobile plant createdAt updatedAt').lean();
  if(exact)vehicle={...exact,vehicleNumber:normalized};
  else{
   const matches=await models.Vehicle.find({})
    .select('vehicleNumber normalizedVehicleNumber status fleetType gpsLink providerVehicleId vehicleId deviceId imei vehicleName vehicleMake vehicleModel fuelType gpsProviders driver mobile plant createdAt updatedAt').lean();
   const record=preferredVehicle(matches.filter(item=>normalizeVehicleNumber(item.vehicleNumber)===normalized));
   vehicle=record?{...record,vehicleNumber:normalized}:null;
  }
 }
 if(!vehicle)return {vehicle:null,live:null,stay:null};
 const storedNumber=normalizeVehicleNumber(vehicle.vehicleNumber);
 const matcher=vehicleNumberRegex(storedNumber);
 const [allLive,allStays,plants]=await Promise.all([
  models.VehicleLiveStatus.find({vehicleNumber:matcher,provider:{$in:GPS_PROVIDERS}}).lean(),
  models.VehiclePlantStay.find({vehicle:matcher,exitTime:null}).populate('plant').lean(),
  models.Plant.find({status:'Active'}).lean()
 ]);
 const provider=primaryGpsProvider(vehicle);
 const live=provider
  ?preferredLive(allLive.filter(item=>normalizeVehicleNumber(item.vehicleNumber)===storedNumber&&item.provider===provider),vehicle)||null
  :null;
 const stayRecords=allStays.filter(item=>normalizeVehicleNumber(item.vehicle)===storedNumber);
 const stays=selectCurrentStays(stayRecords,new Map([[storedNumber,live]]),plants,new Set([storedNumber]));
 const stay=stays.get(storedNumber)||null;
 return {vehicle,live,stay};
}

async function getOperationalSnapshot(models,now=new Date(),{includeMetadata=true}={}){
 const [plants,rawVehicles,rawStays]=await Promise.all([
  models.Plant.find({status:'Active'}).lean(),
  models.Vehicle.find({}).select('vehicleNumber fleetType gpsLink providerVehicleId gpsProviders driver mobile plant createdAt updatedAt status').lean(),
  models.VehiclePlantStay.find({exitTime:null}).populate('plant').lean()
 ]);
 const vehicles=[...groupByVehicleNumber(rawVehicles).entries()].map(([vehicleNumber,records])=>({
  ...preferredVehicle(records),vehicleNumber,normalizedVehicleNumber:vehicleNumber
 }));
 const gpsVehicles=vehicles;
 const vehicleByNumber=new Map(vehicles.map(vehicle=>[vehicleNumberKey(vehicle.vehicleNumber),vehicle]));
 const registeredNumbers=new Set(gpsVehicles.map(vehicle=>vehicleNumberKey(vehicle.vehicleNumber)));
 const rawLive=await models.VehicleLiveStatus.find({provider:{$in:GPS_PROVIDERS}}).lean();
 const liveByNumber=new Map();
 for(const [vehicleNumber,records] of groupByVehicleNumber(rawLive).entries()){
  const vehicle=vehicleByNumber.get(vehicleNumber);
  if(!vehicle||!registeredNumbers.has(vehicleNumber))continue;
  const provider=primaryGpsProvider(vehicle);
  const matchingProvider=provider?records.filter(record=>record.provider===provider):[];
  const selected=preferredLive(matchingProvider.length?matchingProvider:records,vehicle);
  if(selected)liveByNumber.set(vehicleNumber,{...selected,vehicleNumber,normalizedVehicleNumber:vehicleNumber});
 }
 const live=[...liveByNumber.values()].sort((a,b)=>a.vehicleNumber.localeCompare(b.vehicleNumber));
 const currentStays=selectCurrentStays(rawStays,liveByNumber,plants,registeredNumbers);
 const groups=plants.map(plant=>{
  const rows=[...currentStays.values()].filter(stay=>stay.plant&&String(stay.plant._id)===String(plant._id)).map(stay=>{
   const gps=liveByNumber.get(vehicleNumberKey(stay.vehicle));
   const data=validGps(gps)?gps:null;
   return {
    vehicleNumber:stay.vehicle,
    vehicleId:String(vehicleByNumber.get(vehicleNumberKey(stay.vehicle))?._id||''),
    entryTime:stay.entryTime,...elapsedStay(stay.entryTime,now),
    location:data?readableAddress(data):'No GPS data',addressIsCurrent:Boolean(data?.addressIsCurrent),
    street:data?.street||'',galiNumber:data?.galiNumber||'',road:data?.road||'',
    nearby:data?.nearby||'',city:data?.city||'',cityOrVillage:data?.cityOrVillage||data?.city||'',
    district:data?.district||'',
    state:data?.state||'',pincode:data?.pincode||'',
    lat:data?.lat??null,lng:data?.lng??null,gpsTime:data?.gpsTime??null,
    speed:data?.speed??'N/A',ignition:data?.ignition??'N/A',
    ignitionStatus:normalizeIgnitionStatus(data?.ignitionStatus??data?.ignition),
    provider:data?.provider||null,hasGps:Boolean(data),noGpsData:!data,stale:Boolean(data?.stale)
   };
  });
  return {
   _id:plant._id,plant:plant.name,plantCode:plant.code||'',plantId:plant.plantId||'',
   address:plant.address||'',updatedAt:plant.updatedAt,count:rows.length,rows
  };
 });
 const inPlants=new Set(currentStays.keys());
 const transitVehicles=vehicles.filter(vehicle=>!inPlants.has(vehicleNumberKey(vehicle.vehicleNumber)));
 const transitNumbers=transitVehicles.map(vehicle=>vehicleNumberKey(vehicle.vehicleNumber));
 const lastStays=transitNumbers.length
  ?await models.VehiclePlantStay.find({normalizedVehicleNumber:{$in:transitNumbers}})
   .sort({exitTime:-1,entryTime:-1}).populate('plant').lean()
  :[];
 const lastStayByVehicle=new Map();
 for(const stay of lastStays){
  const vehicleNumber=vehicleNumberKey(stay.vehicle);
  if(!lastStayByVehicle.has(vehicleNumber))lastStayByVehicle.set(vehicleNumber,stay);
 }
 const transitRows=transitVehicles.map(vehicle=>{
  const record=liveByNumber.get(vehicleNumberKey(vehicle.vehicleNumber));
  const data=validGps(record)?record:null;
  const lastStay=lastStayByVehicle.get(vehicleNumberKey(vehicle.vehicleNumber));
  return {
   vehicleId:String(vehicle._id||''),vehicleNumber:vehicle.vehicleNumber,
   leftPlant:lastStay?.plant?.name||'Not recorded',
    plantOutDateTime:lastStay?.exitTime||null,
   location:data?readableAddress(data):'No GPS data',
   addressIsCurrent:Boolean(data?.addressIsCurrent),
   street:data?.street||'',galiNumber:data?.galiNumber||'',road:data?.road||'',
   nearby:data?.nearby||'',city:data?.city||'',cityOrVillage:data?.cityOrVillage||data?.city||'',
   district:data?.district||'',state:data?.state||'',pincode:data?.pincode||'',
   latitude:data?.lat??null,longitude:data?.lng??null,lastGpsUpdatedAt:data?.gpsTime??null,
   speed:data?.speed??'N/A',ignition:data?.ignition??'N/A',
   ignitionStatus:normalizeIgnitionStatus(data?.ignitionStatus??data?.ignition),
   provider:data?.provider||primaryGpsProvider(vehicle),stale:Boolean(data?.stale),
   noGpsData:!data
  };
 });
 const trackingRows=gpsVehicles.map(vehicle=>{
  const record=liveByNumber.get(vehicleNumberKey(vehicle.vehicleNumber));
  const provider=primaryGpsProvider(vehicle);
  const data=validGps(record)?record:null;
  return data?{
   ...data,vehicleId:String(vehicle._id||''),location:readableAddress(data),fleetType:vehicle.fleetType,
   driver:vehicle.driver||'',driverName:data.driverName||vehicle.driver||'',
   mobile:vehicle.mobile||'',plant:vehicle.plant||''
  }:{
   vehicleId:String(vehicle._id||''),vehicleNumber:vehicle.vehicleNumber,
   normalizedVehicleNumber:vehicleNumberKey(vehicle.vehicleNumber),
   provider:provider||'N/A',fleetType:vehicle.fleetType,driver:vehicle.driver||'',
   mobile:vehicle.mobile||'',plant:vehicle.plant||'',speed:'N/A',ignition:'N/A',
   ignitionStatus:'UNKNOWN',
   runningStatus:'Unknown',location:'No GPS data',addressIsCurrent:false,
   lat:null,lng:null,stale:false,noGpsData:true
  };
 }).sort((a,b)=>a.vehicleNumber.localeCompare(b.vehicleNumber));
 const freshRows=trackingRows.filter(record=>!record.stale&&!record.noGpsData);
 const activeNumbers=new Set(gpsVehicles
  .filter(vehicle=>vehicle.status!=='Inactive')
  .map(vehicle=>vehicleNumberKey(vehicle.vehicleNumber)));
 const dashboardPlants=groups.map(plant=>{
  const rows=plant.rows.filter(row=>activeNumbers.has(vehicleNumberKey(row.vehicleNumber)));
  return {...plant,count:rows.length,rows};
 });
 const dashboardTransitRows=transitRows.filter(row=>activeNumbers.has(vehicleNumberKey(row.vehicleNumber)));
 return {
  plants:groups,
  dashboard:{
   plants:dashboardPlants,
   transit:{count:dashboardTransitRows.length,rows:dashboardTransitRows}
  },
  plantRecords:plants,
  openStays:[...currentStays.values()],
  transit:{count:transitRows.length,rows:transitRows},
  live:trackingRows,
  liveRecords:live,
  registeredVehicles:gpsVehicles.map(vehicle=>({
   vehicleNumber:vehicle.vehicleNumber,
   status:vehicle.status||'Active',
   provider:primaryGpsProvider(vehicle),
   providerVehicleId:vehicle.providerVehicleId||liveByNumber.get(vehicle.vehicleNumber)?.providerVehicleId
  })),
  registeredCount:gpsVehicles.length,
  activeRegisteredCount:activeNumbers.size,
  summary:{
   moving:freshRows.filter(record=>record.runningStatus==='Moving').length,
   stopped:freshRows.filter(record=>record.runningStatus==='Stopped').length,
   ignitionOn:trackingRows.filter(record=>normalizeIgnitionStatus(record.ignitionStatus??record.ignition)==='ON').length,
   ignitionOff:trackingRows.filter(record=>normalizeIgnitionStatus(record.ignitionStatus??record.ignition)==='OFF').length,
   ignitionUnknown:trackingRows.filter(record=>normalizeIgnitionStatus(record.ignitionStatus??record.ignition)==='UNKNOWN').length,
   notResponding:Math.max(0,gpsVehicles.length-new Set(freshRows.map(record=>record.vehicleNumber)).size)
  }
 };
}

function getVehicleConsistency(snapshot){
 const registeredVehicles=snapshot?.registeredVehicles||[];
 const registeredNumbers=[...new Set(registeredVehicles
  .map(vehicle=>normalizeVehicleNumber(vehicle.vehicleNumber)).filter(Boolean))].sort();
 const activeNumbers=[...new Set(registeredVehicles
  .filter(vehicle=>vehicle.status!=='Inactive')
  .map(vehicle=>normalizeVehicleNumber(vehicle.vehicleNumber)).filter(Boolean))].sort();
 const dashboard=snapshot?.dashboard||{
  plants:snapshot?.plants||[],transit:snapshot?.transit||{rows:[]}
 };
 const dashboardNumbers=new Set([
  ...(dashboard.plants||[]).flatMap(plant=>plant.rows||[]),
  ...(dashboard.transit?.rows||[])
 ].map(vehicle=>normalizeVehicleNumber(vehicle.vehicleNumber)).filter(Boolean));
 const gpsTrackNumbers=new Set((snapshot?.live||[])
  .map(vehicle=>normalizeVehicleNumber(vehicle.vehicleNumber)).filter(Boolean));
 return {
  registeredCount:registeredNumbers.length,
  activeRegisteredCount:activeNumbers.length,
  dashboardCount:dashboardNumbers.size,
  gpsTrackCount:gpsTrackNumbers.size,
  missingFromDashboard:activeNumbers.filter(number=>!dashboardNumbers.has(number)),
  missingFromGpsTrack:registeredNumbers.filter(number=>!gpsTrackNumbers.has(number))
 };
}

module.exports={
 getActivePlantRecords,getActiveVehicle,getCurrentVehicle,getOperationalSnapshot,getPlantAvailability,
 getVehicleConsistency,
 normalizeVehicleNumber,readableAddress
};
