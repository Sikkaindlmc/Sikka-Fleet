const test=require('node:test');
const assert=require('node:assert/strict');
const {
 getOperationalSnapshot,getVehicleConsistency,readableAddress
}=require('../services/fleetSnapshotService');

const now=new Date('2026-11-22T10:00:00.000Z');
const chain=rows=>({
 select(){return this},
 sort(){return this},
 populate(){return this},
 lean(){return Promise.resolve(rows)}
});

test('snapshot address falls back to coordinates instead of an unavailable sentinel',()=>{
 assert.equal(readableAddress({
  lat:28.6692,lng:77.4538,readableLocation:'Address unavailable'
 }),'28.6692, 77.4538');
});

test('snapshot counts one registered vehicle once across provider/live/stay duplicates',async()=>{
 const plantA={_id:'plant-a',name:'Salt Plant',lat:28,lng:77,radius:1000,status:'Active'};
 const plantB={_id:'plant-b',name:'Tea Plant',lat:29,lng:78,radius:1000,status:'Active'};
 const models={
  Plant:{find:()=>chain([plantA,plantB])},
  Vehicle:{find:()=>chain([
   {vehicleNumber:'UP 14-GT-0100',fleetType:'Own Fleet',gpsLink:'Wheelseye',
    gpsProviders:[{name:'Wheelseye'}],updatedAt:new Date('2026-11-21T00:00:00Z')},
   {vehicleNumber:'UP14GT0100',fleetType:'Own Fleet',gpsLink:'Wheelseye',
    gpsProviders:[{name:'Wheelseye'}],updatedAt:new Date('2026-11-22T00:00:00Z')},
   {_id:'vehicle-dl-1',vehicleNumber:'DL01AA1234',fleetType:'Contract Fleet',gpsLink:'Wheelseye'},
   {vehicleNumber:'MH02BB9876',fleetType:'Own Fleet',gpsLink:'Wheelseye'},
   {vehicleNumber:'KA03CC4567',fleetType:'Contract Fleet',gpsLink:'Wheelseye'}
  ])},
  VehiclePlantStay:{find:()=>chain([
   {vehicle:'UP14GT0100',plant:plantA,entryTime:new Date('2026-11-22T07:00:00Z')},
   {vehicle:'UP 14-GT-0100',plant:plantA,entryTime:new Date('2026-11-22T08:00:00Z')},
   {vehicle:'UP14GT0100',plant:plantB,entryTime:new Date('2026-11-22T09:00:00Z')},
   {vehicle:'DL01AA1234',plant:plantA,entryTime:new Date('2026-11-22T09:00:00Z')}
  ])},
  VehicleLiveStatus:{find:()=>chain([
   {vehicleNumber:'UP14GT0100',provider:'Wheelseye',gpsTime:new Date('2026-11-22T08:00:00Z'),lat:28,lng:77,stale:false},
   {vehicleNumber:'UP 14-GT-0100',provider:'Wheelseye',gpsTime:new Date('2026-11-22T09:00:00Z'),lat:28,lng:77,stale:false},
   {vehicleNumber:'DL01AA1234',provider:'Wheelseye',gpsTime:new Date('2026-11-22T09:30:00Z'),lat:28.2,lng:77.2,ignition:false,stale:false},
   {vehicleNumber:'MH02BB9876',provider:'Wheelseye',gpsTime:new Date('2026-11-22T09:45:00Z'),lat:28.0002,lng:77.0002,ignition:true,stale:false}
  ])},
 };

 const snapshot=await getOperationalSnapshot(models,now);
 assert.equal(snapshot.registeredCount,4);
 assert.equal(snapshot.live.length,4);
 assert.equal(snapshot.live.find(record=>record.vehicleNumber==='KA03CC4567').noGpsData,true);
 assert.equal(snapshot.summary.notResponding,1);
 assert.equal(snapshot.summary.ignitionOn,1);
 assert.equal(snapshot.summary.ignitionOff,1);
 assert.equal(snapshot.summary.ignitionUnknown,2);
 const truck=snapshot.live.find(record=>record.vehicleNumber==='UP14GT0100');
 assert.equal(truck.provider,'Wheelseye');
 assert.deepEqual(snapshot.plants.map(plant=>plant.count),[2,0]);
 assert.equal(snapshot.plants[0].rows.find(row=>row.vehicleNumber==='UP14GT0100').entryTime.toISOString(),'2026-11-22T07:00:00.000Z');
 assert.equal(snapshot.plants[0].rows.find(row=>row.vehicleNumber==='MH02BB9876').entryTime,null);
 assert.equal(snapshot.transit.count,2);
 assert.equal(snapshot.transit.rows[0].vehicleNumber,'DL01AA1234');
 assert.equal(snapshot.transit.rows[0].vehicleId,'vehicle-dl-1');
 assert.equal(snapshot.transit.rows[1].vehicleNumber,'KA03CC4567');
 assert.equal(snapshot.transit.rows[1].noGpsData,true);
});

test('snapshot includes FleetX vehicles and live data',async()=>{
 const models={
  Plant:{find:()=>chain([])},
  Vehicle:{find:()=>chain([
   {vehicleNumber:'UP14GT3942',fleetType:'Own Fleet',gpsLink:'FleetX'}
  ])},
  VehiclePlantStay:{find:()=>chain([])},
  VehicleLiveStatus:{find:()=>chain([
   {vehicleNumber:'UP14GT3942',provider:'FleetX',gpsTime:now,lat:28.6,lng:77.2,stale:false}
  ])},
 };
 const snapshot=await getOperationalSnapshot(models,now);
 assert.equal(snapshot.registeredCount,1);
 assert.equal(snapshot.live[0].provider,'FleetX');
 assert.equal(snapshot.live[0].lat,28.6);
 assert.equal(snapshot.registeredVehicles[0].provider,'FleetX');
});

test('snapshot includes inactive registrations without fabricating GPS values',async()=>{
 const models={
  Plant:{find:()=>chain([])},
  Vehicle:{find:()=>chain([
   {vehicleNumber:'UP 14-GT-3942',status:'Inactive',gpsLink:'FleetX',fleetType:'Own Fleet'},
   {vehicleNumber:'DL-01-AA-1234',status:'Inactive',gpsLink:null,fleetType:'Contract Fleet'}
  ])},
  VehiclePlantStay:{find:()=>chain([])},
  VehicleLiveStatus:{find:()=>chain([])}
 };
 const snapshot=await getOperationalSnapshot(models,now);
 assert.equal(snapshot.registeredCount,2);
 assert.deepEqual(snapshot.live.map(vehicle=>vehicle.vehicleNumber),['DL01AA1234','UP14GT3942']);
 assert.ok(snapshot.live.every(vehicle=>vehicle.noGpsData&&vehicle.lat===null&&vehicle.lng===null));
 assert.equal(snapshot.transit.count,2);
 assert.equal(snapshot.plants.reduce((total,plant)=>total+plant.count,0)+snapshot.transit.count,2);
 assert.equal(snapshot.activeRegisteredCount,0);
 assert.equal(snapshot.dashboard.plants.reduce((total,plant)=>total+plant.count,0)+snapshot.dashboard.transit.count,0);
 assert.equal(snapshot.live.length,2);
});

test('snapshot treats stored GPS rows without valid coordinates as no GPS data',async()=>{
 const plant={_id:'plant-a',name:'DASNA',lat:28,lng:77,radius:300,status:'Active'};
 const models={
  Plant:{find:()=>chain([plant])},
  Vehicle:{find:()=>chain([
   {vehicleNumber:'UP14GT3942',status:'Inactive',gpsLink:'FleetX',fleetType:'Own Fleet'}
  ])},
  VehiclePlantStay:{find:()=>chain([
   {vehicle:'UP14GT3942',normalizedVehicleNumber:'UP14GT3942',plant,entryTime:now}
  ])},
  VehicleLiveStatus:{find:()=>chain([
   {vehicleNumber:'UP14GT3942',provider:'FleetX',lat:null,lng:null,speed:45,ignition:true}
  ])}
 };
 const snapshot=await getOperationalSnapshot(models,now);
 const plantVehicle=snapshot.plants[0].rows[0];
 const trackVehicle=snapshot.live[0];
 assert.equal(plantVehicle.noGpsData,true);
 assert.equal(plantVehicle.location,'No GPS data');
 assert.equal(plantVehicle.speed,'N/A');
 assert.equal(plantVehicle.ignitionStatus,'UNKNOWN');
 assert.equal(trackVehicle.noGpsData,true);
 assert.equal(trackVehicle.location,'No GPS data');
 assert.equal(trackVehicle.speed,'N/A');
 assert.equal(trackVehicle.ignitionStatus,'UNKNOWN');
 assert.equal(snapshot.transit.count,0);
});

test('snapshot uses the requested DASNA geofence radius rather than a stale database radius',async()=>{
 const plant={_id:'plant-a',name:'DASNA',lat:28,lng:77,radius:1000,status:'Active'};
 const models={
  Plant:{find:()=>chain([plant])},
  Vehicle:{find:()=>chain([
   {vehicleNumber:'UP14GT3942',gpsLink:'Wheelseye',fleetType:'Own Fleet'}
  ])},
  VehiclePlantStay:{find:()=>chain([])},
  VehicleLiveStatus:{find:()=>chain([
   {vehicleNumber:'UP14GT3942',provider:'Wheelseye',lat:28.0032,lng:77,gpsTime:now}
  ])}
 };
 const snapshot=await getOperationalSnapshot(models,now);
 assert.equal(snapshot.plants[0].count,0);
 assert.equal(snapshot.transit.count,1);
});

test('consistency report normalizes numbers and lists registered vehicles missing from each view',()=>{
 const report=getVehicleConsistency({
  registeredVehicles:[{vehicleNumber:'UP 14-GT-3942'},{vehicleNumber:'DL-01-AA-1234'}],
  plants:[{rows:[{vehicleNumber:'UP14GT3942'}]}],
  transit:{rows:[{vehicleNumber:'DL01AA1234'}]},
  live:[{vehicleNumber:'DL 01-AA-1234'}]
 });
 assert.deepEqual(report,{
  registeredCount:2,activeRegisteredCount:2,dashboardCount:2,gpsTrackCount:1,
  missingFromDashboard:[],
  missingFromGpsTrack:['UP14GT3942']
 });
});

test('consistency report excludes inactive registrations from the Dashboard expectation only',()=>{
 const report=getVehicleConsistency({
  registeredVehicles:[
   {vehicleNumber:'UP14GT3942',status:'Active'},
   {vehicleNumber:'DL01AA1234',status:'Inactive'}
  ],
  dashboard:{plants:[{rows:[{vehicleNumber:'UP14GT3942'}]}],transit:{rows:[]}},
  live:[{vehicleNumber:'UP14GT3942'},{vehicleNumber:'DL01AA1234'}]
 });
 assert.deepEqual(report,{
  registeredCount:2,activeRegisteredCount:1,dashboardCount:1,gpsTrackCount:2,
  missingFromDashboard:[],missingFromGpsTrack:[]
 });
});
