const test=require('node:test');
const assert=require('node:assert/strict');
const {mapProviderPayload}=require('../services/gpsProviderData');

test('WheelsEye mapping keeps API speed, ignition, and address values unchanged',()=>{
 const now=new Date('2024-01-01T00:01:00Z');
 const address='Road 4, Example City';
 const mapped=mapProviderPayload({data:[{
  vehicleNumber:' ab-123 ',latitude:12.5,longitude:77.6,speed:'0.0',
  ignition:false,address,lastUpdatedAt:1704067200000
 }]},'Wheelseye',{now});
 assert.equal(mapped.received,1);
 assert.equal(mapped.records.length,1);
 assert.equal(mapped.records[0].vehicleNumber,'AB123');
 assert.equal(mapped.records[0].speed,'0.0');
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
