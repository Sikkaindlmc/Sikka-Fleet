const test=require('node:test');
const assert=require('node:assert/strict');
const {mapProviderPayload}=require('../services/gpsProviderData');

test('WheelsEye mapping preserves IGN and address while showing zero speed when IGN is OFF',()=>{
 const now=new Date('2024-01-01T00:01:00Z');
 const address='Road 4, Example City';
 const mapped=mapProviderPayload({data:[{
  vehicleNumber:' ab-123 ',latitude:12.5,longitude:77.6,speed:'0.0',
  ignition:false,address,lastUpdatedAt:1704067200000
 }]},'Wheelseye',{now});
 assert.equal(mapped.received,1);
 assert.equal(mapped.records.length,1);
 assert.equal(mapped.records[0].vehicleNumber,'AB123');
 assert.equal(mapped.records[0].speed,0);
 assert.equal(mapped.records[0].ignition,false);
 assert.equal(mapped.records[0].ignitionStatus,'OFF');
 assert.equal(mapped.records[0].provider,'Wheelseye');
 assert.equal(mapped.records[0].providerAddress,address);
 assert.equal(mapped.records[0].gpsTime.toISOString(),'2024-01-01T00:00:00.000Z');
});

test('WheelsEye structured address fields use the returned formatted address',()=>{
 const mapped=mapProviderPayload({data:[{
  vehicleNumber:'AB123',latitude:12.5,longitude:77.6,speed:25,ignition:'ON',
  address:{formattedAddress:'Road 4, Example City'},lastUpdatedAt:1704067200000
 }]},'Wheelseye',{now:new Date('2024-01-01T00:01:00Z')});
 assert.equal(mapped.records[0].providerAddress,'Road 4, Example City');
 assert.equal(mapped.records[0].speed,25);
 assert.equal(mapped.records[0].ignition,'ON');
 assert.equal(mapped.records[0].ignitionStatus,'ON');
});

test('FleetX speed remains exactly as returned even when ignition is OFF',()=>{
 const now=new Date('2024-01-01T00:01:00Z');
 const mapped=mapProviderPayload({vehicles:[{
  vehicleNumber:'AB123',latitude:12.5,longitude:77.6,speed:37,
  ignitionStatus:'OFF',lastUpdatedAt:'2024-01-01T00:00:00Z'
 }]},'FleetX',{now});
 assert.equal(mapped.records[0].speed,37);
 assert.equal(mapped.records[0].ignitionStatus,'OFF');
});

test('FleetX payload maps nested vehicle identity and live GPS fields',()=>{
 const mapped=mapProviderPayload({data:[{
  vehicle:{vehicleNumber:'UP14GT3942'},
  currentLocation:{latitude:28.6139,longitude:77.2090},
  speedInKmph:42,ignitionStatus:'ON',lastLocationTime:'2024-01-01T00:00:00Z'
 }]},'FleetX',{now:new Date('2024-01-01T00:01:00Z')});
 assert.equal(mapped.validResponse,true);
 assert.equal(mapped.records.length,1);
 assert.equal(mapped.records[0].vehicleNumber,'UP14GT3942');
 assert.equal(mapped.records[0].provider,'FleetX');
 assert.equal(mapped.records[0].lat,28.6139);
 assert.equal(mapped.records[0].lng,77.209);
 assert.equal(mapped.records[0].speed,42);
 assert.equal(mapped.records[0].ignitionStatus,'ON');
});

test('FleetX mapping preserves vehicle, driver, fuel, odometer, and provider metadata',()=>{
 const mapped=mapProviderPayload({vehicles:[{
  vehicleId:'fx-vehicle-1',vehicleNumber:'UP14GT3942',vehicleName:'North route truck',
  vehicleMake:'Tata',vehicleModel:'407',fuelType:'Diesel',
  latitude:28.6139,longitude:77.209,speed:0,status:'ON',currentStatus:'IDLE',
  driver:{name:'A Driver',mobile:'9876543210'},deviceId:'device-1',imei:'imei-1',
  totalOdometer:12345,otherAttributes:{fuel:72,FUEL_NORMALISED:70,customFlag:true},
  lastUpdatedAt:'2024-01-01T00:00:00Z',lastStatusTime:'2024-01-01T00:00:30Z'
 }]},'FleetX',{now:new Date('2024-01-01T00:01:00Z')});
 const [record]=mapped.records;
 assert.equal(record.vehicleId,'fx-vehicle-1');
 assert.equal(record.vehicleName,'North route truck');
 assert.equal(record.vehicleMake,'Tata');
 assert.equal(record.vehicleModel,'407');
 assert.equal(record.fuelType,'Diesel');
 assert.equal(record.driverName,'A Driver');
 assert.equal(record.driverNumber,'9876543210');
 assert.equal(record.deviceId,'device-1');
 assert.equal(record.imei,'imei-1');
 assert.equal(record.totalOdometer,12345);
 assert.equal(record.fuel,72);
 assert.equal(record.ignitionStatus,'ON');
 assert.equal(record.currentStatus,'IDLE');
 assert.equal(record.runningStatus,'Idle');
 assert.equal(record.providerCode,'Fleetx');
 assert.equal(record.providerAttributes.customFlag,true);
 assert.equal(record.lastUpdatedAt.toISOString(),'2024-01-01T00:00:00.000Z');
 assert.equal(record.lastStatusTime.toISOString(),'2024-01-01T00:00:30.000Z');
});

test('FleetX camera-device suffix remains a separate vehicle registration',()=>{
 const mapped=mapProviderPayload({vehicles:[{
  vehicleNumber:'UP14TT8797_CAM',
  latitude:28.6139,longitude:77.209,speed:5,ignitionStatus:'ON',
  lastUpdatedAt:'2024-01-01T00:00:00Z'
 }]},'FleetX',{now:new Date('2024-01-01T00:01:00Z')});

 assert.equal(mapped.records.length,1);
 assert.equal(mapped.records[0].vehicleNumber,'UP14TT8797_CAM');
});

test('FleetX history fields map numeric IDs, uppercase ignition, speed, and odometer',()=>{
 const mapped=mapProviderPayload({vehicles:[{
  VEHICLE_ID:18563,VEHICLE_NUMBER:'UP14TT8797_CAM',VEHICLE_NAME:'Truck 8797',
  LATITUDE:28.6139,LONGITUDE:77.209,STATUS:'OFF',SPEED:18,
  CREATE_DATE:'2024-01-01T00:00:00Z',DEVICE_ID:'device-8797',
  TOTAL_ODOMETER:52100,CURRENT_ODOMETER:52000
 }]},'FleetX',{now:new Date('2024-01-01T00:01:00Z')});
 const [record]=mapped.records;
 assert.equal(record.vehicleId,18563);
 assert.equal(record.vehicleNumber,'UP14TT8797_CAM');
 assert.equal(record.vehicleName,'Truck 8797');
 assert.equal(record.ignitionStatus,'OFF');
 assert.equal(record.speed,18);
 assert.equal(record.deviceId,'device-8797');
 assert.equal(record.totalOdometer,52100);
});

test('FleetX can resolve a missing registration number by its provider vehicle ID',()=>{
 const payload={vehicles:[{
  vehicleId:'fx-vehicle-1',vehicleName:'North route truck',
  latitude:28.6139,longitude:77.209,speed:5,status:'ON',
  lastUpdatedAt:'2024-01-01T00:00:00Z'
 }]};
 const options={
  now:new Date('2024-01-01T00:01:00Z'),
  resolveVehicleNumber:record=>record.vehicleId==='fx-vehicle-1'?'UP14GT3942':null
 };
 const mapped=mapProviderPayload(payload,'FleetX',options);
 assert.equal(mapped.records[0].vehicleNumber,'UP14GT3942');
 assert.equal(mapped.records[0].vehicleName,'North route truck');
 assert.deepEqual(mapProviderPayload(payload,'FleetX',{now:options.now}).rejected,{'missing vehicle number':1});
});

test('provider mapping never infers running status from speed or ignition',()=>{
 const mapped=mapProviderPayload({data:[
  {vehicleNumber:'AB123',latitude:12.5,longitude:77.6,speed:45,ignition:'ON',lastUpdatedAt:1704067200000},
  {vehicleNumber:'CD456',latitude:12.5,longitude:77.6,speed:0,ignition:'OFF',lastUpdatedAt:1704067200000},
  {vehicleNumber:'EF789',latitude:12.5,longitude:77.6,runningStatus:'Idle',lastUpdatedAt:1704067200000}
 ]},'Wheelseye',{now:new Date('2024-01-01T00:01:00Z')});
 assert.deepEqual(mapped.records.map(record=>record.runningStatus),['Unknown','Unknown','Idle']);
});

test('WheelsEye ignition status accepts only explicit ON/OFF values',()=>{
 const values=[
  [true,'ON'],[1,'ON'],['1','ON'],['ON','ON'],['TRUE','ON'],
  [false,'OFF'],[0,'OFF'],['0','OFF'],['OFF','OFF'],['FALSE','OFF'],
  [null,'UNKNOWN'],['running','UNKNOWN'],['stopped','UNKNOWN'],['yes','UNKNOWN']
 ];
 for(const [ignition,expected] of values){
  const mapped=mapProviderPayload({data:[{
   vehicleNumber:'AB123',latitude:12.5,longitude:77.6,speed:0,ignition,
   lastUpdatedAt:1704067200000
  }]},'Wheelseye',{now:new Date('2024-01-01T00:01:00Z')});
  assert.equal(mapped.records[0].ignitionStatus,expected);
  assert.equal(mapped.records[0].ignition,ignition);
 }
});

test('WheelsEye records without real coordinates or timestamps are rejected',()=>{
 const mapped=mapProviderPayload({data:[
  {vehicleNumber:'AB123',latitude:null,longitude:77.6,speed:0,lastUpdatedAt:1704067200000},
  {vehicleNumber:'CD456',latitude:12.5,longitude:77.6,speed:0}
 ]},'Wheelseye',{now:new Date('2024-01-01T00:01:00Z')});
 assert.equal(mapped.records.length,0);
 assert.deepEqual(mapped.rejected,{'missing latitude':1,'invalid timestamp':1});
});

test('unsupported GPS provider payloads are rejected',()=>{
 assert.throws(()=>mapProviderPayload({data:[]},'Other'),/Unsupported GPS provider/);
});

test('provider payloads distinguish a valid empty records list from an unexpected response shape',()=>{
 assert.equal(mapProviderPayload({data:[]},'Wheelseye').validResponse,true);
 assert.equal(mapProviderPayload({unexpected:[]},'Wheelseye').validResponse,false);
});
