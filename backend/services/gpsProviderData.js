const {normalizeVehicleNumber}=require('./vehicleIdentity');
const {GPS_PROVIDERS}=require('./gpsProviders');

const PROVIDER_ROW_KEYS=[
 'data','vehicles','items','results','response','list','records','content','vehicleList',
 'vehicleDetails','live','liveVehicles','vehicleLocations','vehicleStatusList','vehicleInfoList'
];

function findRows(value,depth=0){
 if(Array.isArray(value))return value;
 if(!value||typeof value!=='object'||depth>3)return null;
 for(const key of PROVIDER_ROW_KEYS){
  const rows=findRows(value[key],depth+1);
  if(rows)return rows;
 }
 return null;
}

function firstValue(record,keys){
 for(const key of keys){
  const value=key.split('.').reduce((current,part)=>current?.[part],record);
  if(value!==undefined&&value!==null&&value!=='')return value;
 }
 return null;
}

function parseGpsTime(value){
 if(value===null||value===undefined||value==='')return null;
 const numeric=Number(value);
 const date=Number.isFinite(numeric)&&numeric>0
  ?new Date(numeric<100000000000?numeric*1000:numeric)
  :new Date(value);
 return Number.isFinite(date.getTime())?date:null;
}

function coordinate(value,min,max){
 if(value===null||value===undefined||String(value).trim()==='')return null;
 const numeric=Number(value);
 return Number.isFinite(numeric)&&numeric>=min&&numeric<=max?numeric:null;
}

function normalizeIgnitionStatus(value){
 if(value===true||value===1)return 'ON';
 if(value===false||value===0)return 'OFF';
 const status=String(value??'').trim().toUpperCase();
 if(['ON','TRUE','1'].includes(status))return 'ON';
 if(['OFF','FALSE','0'].includes(status))return 'OFF';
 return 'UNKNOWN';
}

function normalizeRunningStatus(value){
 const status=String(value||'').trim().toLowerCase();
 if(status.includes('moving')||status.includes('running'))return 'Moving';
 if(status.includes('idle'))return 'Idle';
 if(status.includes('stopped')||status.includes('parked')||status==='stop')return 'Stopped';
 return 'Unknown';
}

function normalizeFleetxVehicleNumber(value){
 return typeof value==='string'?value.trim().toUpperCase():normalizeVehicleNumber(value);
}

function providerFields(record){
 const addressParts=typeof record.address==='object'&&record.address?record.address:{};
 return {
  street:record.street||record.STREET||addressParts.house_number||addressParts.plot_number||addressParts.plot||'',
  galiNumber:record.galiNumber||record.gali||addressParts.gali||'',
  road:record.road||record.ROAD||addressParts.road||addressParts.pedestrian||addressParts.residential||'',
  nearby:record.nearby||record.landmark||addressParts.amenity||addressParts.shop||addressParts.tourism||addressParts.leisure||addressParts.historic||'',
  locality:record.locality||record.LOCALITY||addressParts.locality||addressParts.suburb||'',
  city:record.city||record.CITY||addressParts.city||'',
  district:record.district||record.DISTRICT||addressParts.district||'',
  state:record.state||record.STATE||addressParts.state||'',
  pincode:record.pincode||record.pinCode||record.postalCode||record.POSTCODE||'',
  country:record.country||record.COUNTRY||addressParts.country||''
 };
}

function mapRecord(record,provider,startedAt,resolveVehicleNumber){
 const numberValue=firstValue(record,[
  'vehicleNumber','vehicleNo','vehicle_no','registrationNo','registrationNumber',
  'registration_number','registration_no','vehicle_number','licensePlate',
  'vehicleRegistrationNumber','rcNumber','VEHICLE_NUMBER',
  'vehicle.vehicleNumber','vehicle.registrationNumber','vehicle.licensePlate','vehicle.number','vehicle'
 ].concat(provider==='FleetX'?[]:['name','VEHICLE_NAME','vehicle_name','vehicle.name']));
 const rawNumber=typeof numberValue==='string'||typeof numberValue==='number'?numberValue:null;
 const rawVehicleId=firstValue(record,['vehicleId','VEHICLE_ID','vehicle_id','id','vehicle.id']);
 const rawDeviceId=firstValue(record,['deviceId','device_id','DEVICE_ID','gpsDeviceId','device.id']);
 const rawImei=firstValue(record,['imei','IMEI','deviceImei','device.imei']);
 const rawLatitude=firstValue(record,[
  'latitude','lat','LATITUDE','currentLatitude','gps.latitude','location.lat',
  'location.latitude','gpsLocation.lat','gpsLocation.latitude','currentLocation.lat',
  'currentLocation.latitude','lastLocation.latitude','position.latitude','currentPosition.latitude'
 ]);
 const rawLongitude=firstValue(record,[
  'longitude','lng','lon','LONGITUDE','currentLongitude','gps.longitude','location.lng',
  'location.longitude','gpsLocation.lng','gpsLocation.longitude','currentLocation.lng',
  'currentLocation.longitude','lastLocation.longitude','position.longitude','currentPosition.longitude'
 ]);
 const rawSpeed=firstValue(record,[
  'speed','vehicleSpeed','currentSpeed','speedKph','SPEED','speedInKmph','vehicle.speed'
 ]);
 const rawIgnition=firstValue(record,['ignition','ignitionStatus','ignition_status','ignitionOn','status','STATUS']);
 const ignitionStatus=normalizeIgnitionStatus(rawIgnition);
 const rawTime=firstValue(record,[
  'gpsTime','timestamp','time','locationTime','lastSeen','updatedAt','lastUpdate','deviceTime',
  'TIMESTAMP','TIME','CREATE_DATE','gps_time','dttimeInEpoch','dttime','createdDate',
  'createdDateReadable','lastUpdatedAt','lastLocationTime','lastGpsTime','lastGpsUpdateTime',
  'gpsDateTime','dateTime','vehicle.lastLocationTime'
 ]);
 const rawLastUpdatedAt=firstValue(record,['lastUpdatedAt','last_updated_at','updatedAt','lastUpdate']);
 const rawLastStatusTime=firstValue(record,['lastStatusTime','last_status_time','statusTime']);
 const resolvedNumber=rawNumber??resolveVehicleNumber?.(record);
 const number=provider==='FleetX'
  ?normalizeFleetxVehicleNumber(resolvedNumber)
  :normalizeVehicleNumber(resolvedNumber);
 const lat=coordinate(rawLatitude,-90,90);
 const lng=coordinate(rawLongitude,-180,180);
 const gpsTime=parseGpsTime(rawTime);
 let reason='';
 if(!number)reason='missing vehicle number';
 else if(lat===null)reason=rawLatitude===null?'missing latitude':'invalid latitude';
 else if(lng===null)reason=rawLongitude===null?'missing longitude':'invalid longitude';
 else if(!gpsTime)reason='invalid timestamp';
 else if(gpsTime>startedAt)reason='future timestamp';
 if(reason)return {reason};

 const rawHeading=firstValue(record,['heading','course','bearing','COURSE']);
 const numericHeading=rawHeading===null?null:Number(rawHeading);
 const heading=Number.isFinite(numericHeading)?((numericHeading%360)+360)%360:null;
 const currentStatus=firstValue(record,[
  'currentStatus','current_status','movementStatus','MOVEMENT_STATUS','vehicleStatus','vehicle_status'
 ]);
 const runningStatus=normalizeRunningStatus(
  firstValue(record,['runningStatus','running_status','currentStatus','current_status',
   'movementStatus','MOVEMENT_STATUS','vehicleStatus','vehicle_status'])
 );
 const rawAddress=firstValue(record,[
  'readableLocation','formattedAddress','fullAddress','currentAddress','ADDRESS',
  'location.address','address.formattedAddress','address.formatted_address',
  'address.fullAddress','address.display_name','address.label','address'
 ]);
 return {
  vehicleNumber:number,lat,lng,
  speed:provider==='FleetX'?rawSpeed:ignitionStatus==='OFF'?0:rawSpeed,
  ignition:rawIgnition,
  ignitionStatus,gpsTime,
  provider,heading,
  providerAddress:typeof rawAddress==='string'?rawAddress:'',
  providerFields:providerFields(record),runningStatus,
  providerVehicleId:rawVehicleId,
  vehicleId:rawVehicleId,
  vehicleName:firstValue(record,['vehicleName','vehicle_name','VEHICLE_NAME','vehicle.name','name']),
  vehicleMake:firstValue(record,['vehicleMake','make','vehicle.make']),
  vehicleModel:firstValue(record,['vehicleModel','model','vehicle.model']),
  fuelType:firstValue(record,['fuelType','fuel_type','vehicle.fuelType']),
  deviceId:rawDeviceId,
  imei:rawImei,
  driverName:firstValue(record,['driverName','DRIVER_NAME','driver_name','driver.name','driver.fullName']),
  driverNumber:firstValue(record,['driverNumber','driverMobile','driverPhone','driver.mobile','driver.phone']),
  totalOdometer:firstValue(record,[
   'totalOdometer','TOTAL_ODOMETER','CURRENT_ODOMETER','odometer','total_odometer','odometerReading'
  ]),
  fuel:firstValue(record,['otherAttributes.fuel','otherAttributes.FUEL_NORMALISED',
   'fuel','FUEL_NORMALISED','fuelLevel']),
  currentStatus,
  vehicleStatus:currentStatus??record.STATUS??record.status??null,
  lastUpdatedAt:parseGpsTime(rawLastUpdatedAt),
  lastStatusTime:parseGpsTime(rawLastStatusTime),
  providerCode:provider==='FleetX'?'Fleetx':provider,
  providerAttributes:record.otherAttributes&&typeof record.otherAttributes==='object'
   ?record.otherAttributes:null
 };
}

function mapProviderPayload(payload,provider,{now=new Date(),resolveVehicleNumber}={}){
 if(!GPS_PROVIDERS.includes(provider))throw new Error('Unsupported GPS provider');
 const sourceRows=findRows(payload);
 const rows=sourceRows||[];
 const result={
  records:[],received:rows.length,rejected:{},validResponse:Array.isArray(sourceRows),
  sampleRecord:rows[0]||null
 };
 for(const source of rows){
  const mapped=mapRecord(source,provider,now,resolveVehicleNumber);
  if(mapped.reason){
   result.rejected[mapped.reason]=(result.rejected[mapped.reason]||0)+1;
  }else{
   result.records.push(mapped);
  }
 }
 return result;
}

module.exports={mapProviderPayload,parseGpsTime,normalizeIgnitionStatus};
