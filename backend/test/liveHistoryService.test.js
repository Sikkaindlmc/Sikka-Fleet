'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {buildLiveHistory}=require('../services/liveHistoryService');

function leanChain(rows) {
 return {lean:async()=>rows};
}

function sortedChain(rows) {
 return {sort:()=>leanChain(rows)};
}

function populateChain(rows) {
 return {populate:()=>leanChain(rows)};
}

function selectedChain(rows) {
 return {select:()=>leanChain(rows)};
}

test('Live History splits a plant stay at midnight and returns 24-hour totals',async()=>{
 const tea={_id:'tea',name:'Tea Plant',lat:28,lng:77,radius:500};
 const models={
  Vehicle:{find:()=>selectedChain([{vehicleNumber:'UP14AA1234',status:'Active'}])},
  Plant:{find:()=>leanChain([tea])},
  VehicleLocationHistory:{find:()=>sortedChain([
   {vehicleNumber:'UP14AA1234',gpsTime:new Date('2026-12-29T17:30:00.000Z'),lat:28,lng:77},
   {vehicleNumber:'UP14AA1234',gpsTime:new Date('2026-12-30T06:30:00.000Z'),lat:28,lng:77},
   {vehicleNumber:'UP14AA1234',gpsTime:new Date('2026-12-30T18:30:00.000Z'),lat:28,lng:77}
  ])},
  VehiclePlantStay:{find:()=>populateChain([
   {normalizedVehicleNumber:'UP14AA1234',vehicle:'UP14AA1234',plant:tea,
    entryTime:new Date('2026-12-29T17:30:00.000Z'),
    exitTime:new Date('2026-12-30T18:30:00.000Z')}
  ])}
 };
 const report=await buildLiveHistory(models,
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-31T00:00:00+05:30')
 );
 assert.equal(report.rows.length,1);
 assert.equal(report.rows[0].plantStayHour,'Tea Plant – 24:00 Hrs');
 assert.equal(report.rows[0].outsideStayHour,'');
 assert.equal(report.rows[0].gpsSignalLoss,'');
 assert.equal(report.rows[0].outsideLocation1,'');
 assert.equal(report.rows[0].outsideLocation2,'');
});

test('Live History reports a full outside day and ranks repeated outside locations',async()=>{
 const outsideRecords=[];
 for(let minutes=0;minutes<=1440;minutes+=30){
  outsideRecords.push({
   vehicleNumber:'UP14BB5678',
   gpsTime:new Date(Date.parse('2026-12-29T18:30:00.000Z')+minutes*60000),
   lat:28,lng:77,cityOrVillage:'Alpha'
  });
 }
 const models={
  Vehicle:{find:()=>selectedChain([{vehicleNumber:'UP14BB5678',status:'Active'}])},
  Plant:{find:()=>leanChain([])},
  VehicleLocationHistory:{find:()=>sortedChain(outsideRecords)},
  VehiclePlantStay:{find:()=>populateChain([])}
 };
 const report=await buildLiveHistory(models,
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-31T00:00:00+05:30')
 );
 assert.equal(report.rows[0].outsideStayHour,'24:00');
 assert.equal(report.rows[0].plantStayHour,'');
 assert.equal(report.rows[0].outsideLocation1,'Alpha');
 assert.equal(report.rows[0].outsideLocation2,'');
 assert.equal(report.rows[0].gpsSignalLoss,'');
});

test('Live History splits Plant to Outside 10-hour gap 50/50 and keeps 24:00 total',async()=>{
 const tea={_id:'tea',name:'Tea Plant',lat:28,lng:77,radius:500};
 const models={
  Vehicle:{find:()=>selectedChain([{vehicleNumber:'UP14CC9999',status:'Active'}])},
  Plant:{find:()=>leanChain([tea])},
  VehicleLocationHistory:{find:()=>sortedChain([
   {vehicleNumber:'UP14CC9999',gpsTime:new Date('2026-12-30T00:00:00+05:30'),lat:28,lng:77},
   {vehicleNumber:'UP14CC9999',gpsTime:new Date('2026-12-30T04:00:00+05:30'),lat:28,lng:77},
   {vehicleNumber:'UP14CC9999',gpsTime:new Date('2026-12-30T10:00:00+05:30'),lat:28,lng:77,stale:true},
   {vehicleNumber:'UP14CC9999',gpsTime:new Date('2026-12-30T14:00:00+05:30'),lat:29,lng:78,cityOrVillage:'Beta'},
   {vehicleNumber:'UP14CC9999',gpsTime:new Date('2026-12-30T23:30:00+05:30'),lat:29,lng:78,cityOrVillage:'Beta'}
  ])},
  VehiclePlantStay:{find:()=>populateChain([])}
 };
 const report=await buildLiveHistory(models,
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-31T00:00:00+05:30')
 );
 // 00:00-04:00 Tea Plant (4h) + 50% of 10h gap (5h) = 09:00
 // 50% of 10h gap (5h) + 14:00-24:00 Beta (10h) = 15:00
 assert.equal(report.rows[0].plantStayHour,'Tea Plant – 09:00 Hrs');
 assert.equal(report.rows[0].outsideStayHour,'15:00');
 assert.equal(report.rows[0].outsideLocation1,'Beta');
 assert.equal(report.rows[0].gpsSignalLoss,'');
});

test('Live History splits Plant to different Plant gap 50/50',async()=>{
 const tea={_id:'tea',name:'Tea Plant',lat:28,lng:77,radius:500};
 const salt={_id:'salt',name:'Salt Plant',lat:29,lng:78,radius:500};
 const models={
  Vehicle:{find:()=>selectedChain([{vehicleNumber:'UP14DD1111',status:'Active'}])},
  Plant:{find:()=>leanChain([tea,salt])},
  VehicleLocationHistory:{find:()=>sortedChain([
   {vehicleNumber:'UP14DD1111',gpsTime:new Date('2026-12-30T06:00:00+05:30'),lat:28,lng:77},
   {vehicleNumber:'UP14DD1111',gpsTime:new Date('2026-12-30T18:00:00+05:30'),lat:29,lng:78}
  ])},
  VehiclePlantStay:{find:()=>populateChain([])}
 };
 const report=await buildLiveHistory(models,
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-31T00:00:00+05:30')
 );
 // 00:00-06:00 Tea (6h) + 50% of 12h gap (6h) = 12:00
 // 50% of 12h gap (6h) + 18:00-24:00 Salt (6h) = 12:00
 assert.equal(report.rows[0].plantStayHour,'Tea Plant – 12:00 Hrs, Salt Plant – 12:00 Hrs');
 assert.equal(report.rows[0].outsideStayHour,'');
 assert.equal(report.rows[0].gpsSignalLoss,'');
});

test('Live History splits Outside to Outside gap and ranks different locations 50/50',async()=>{
 const models={
  Vehicle:{find:()=>selectedChain([{vehicleNumber:'UP14EE2222',status:'Active'}])},
  Plant:{find:()=>leanChain([])},
  VehicleLocationHistory:{find:()=>sortedChain([
   {vehicleNumber:'UP14EE2222',gpsTime:new Date('2026-12-30T02:00:00+05:30'),lat:28,lng:77,cityOrVillage:'LocA'},
   {vehicleNumber:'UP14EE2222',gpsTime:new Date('2026-12-30T10:00:00+05:30'),lat:29,lng:78,cityOrVillage:'LocB'},
   {vehicleNumber:'UP14EE2222',gpsTime:new Date('2026-12-30T16:00:00+05:30'),lat:29,lng:78,cityOrVillage:'LocB'}
  ])},
  VehiclePlantStay:{find:()=>populateChain([])}
 };
 const report=await buildLiveHistory(models,
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-31T00:00:00+05:30')
 );
 // LocA: 00:00-02:00 (2h) + 4h = 6h
 // LocB: 4h + 10:00-16:00 (6h) + 16:00-24:00 (8h) = 18h
 assert.equal(report.rows[0].outsideStayHour,'24:00');
 assert.equal(report.rows[0].outsideLocation1,'LocB');
 assert.equal(report.rows[0].outsideLocation2,'LocA');
 assert.equal(report.rows[0].gpsSignalLoss,'');
});

test('Live History divides overnight gap at 00:00 and marks full-day signal loss as 24:00',async()=>{
 const tea={_id:'tea',name:'Tea Plant',lat:28,lng:77,radius:500};
 const models={
  Vehicle:{find:()=>selectedChain([{vehicleNumber:'UP14FF3333',status:'Active'}])},
  Plant:{find:()=>leanChain([tea])},
  VehicleLocationHistory:{find:()=>sortedChain([
   // Day 1 (Dec 29): 20:00 Tea Plant -> 10h gap crossing midnight to Day 2 06:00 Outside
   {vehicleNumber:'UP14FF3333',gpsTime:new Date('2026-12-29T20:00:00+05:30'),lat:28,lng:77},
   {vehicleNumber:'UP14FF3333',gpsTime:new Date('2026-12-30T06:00:00+05:30'),lat:29,lng:78,cityOrVillage:'Gamma'}
   // Day 3 (Dec 31): no GPS signal at all
  ])},
  VehiclePlantStay:{find:()=>populateChain([])}
 };
 const report=await buildLiveHistory(models,
  new Date('2026-12-29T00:00:00+05:30'),
  new Date('2026-12-31T00:00:00+05:30'),
  new Date('2027-01-01T00:00:00+05:30')
 );
 assert.equal(report.rows.length,3);
 // Dec 29: 00:00-20:00 Tea (20h) + 20:00-24:00 Tea (4h) = 24:00
 assert.equal(report.rows[0].plantStayHour,'Tea Plant – 24:00 Hrs');
 assert.equal(report.rows[0].outsideStayHour,'');
 assert.equal(report.rows[0].gpsSignalLoss,'');
 // Dec 30: 00:00-01:00 Tea (1h) + 01:00-06:00 Gamma (5h) + 06:00-24:00 Gamma (18h)
 assert.equal(report.rows[1].plantStayHour,'Tea Plant – 01:00 Hrs');
 assert.equal(report.rows[1].outsideStayHour,'23:00');
 assert.equal(report.rows[1].outsideLocation1,'Gamma');
 assert.equal(report.rows[1].gpsSignalLoss,'');
 // Dec 31: Full day signal loss -> 24:00, all other columns blank
 assert.equal(report.rows[2].gpsSignalLoss,'24:00');
 assert.equal(report.rows[2].plantStayHour,'');
 assert.equal(report.rows[2].outsideStayHour,'');
 assert.equal(report.rows[2].outsideLocation1,'');
 assert.equal(report.rows[2].outsideLocation2,'');
});

test('Live History totals equal elapsed time on current day',async()=>{
 const tea={_id:'tea',name:'Tea Plant',lat:28,lng:77,radius:500};
 const models={
  Vehicle:{find:()=>selectedChain([{vehicleNumber:'UP14GG4444',status:'Active'}])},
  Plant:{find:()=>leanChain([tea])},
  VehicleLocationHistory:{find:()=>sortedChain([
   {vehicleNumber:'UP14GG4444',gpsTime:new Date('2026-12-31T02:00:00+05:30'),lat:28,lng:77},
   {vehicleNumber:'UP14GG4444',gpsTime:new Date('2026-12-31T12:00:00+05:30'),lat:29,lng:78,cityOrVillage:'Delta'}
  ])},
  VehiclePlantStay:{find:()=>populateChain([])}
 };
 // Current time: 16:00 IST on Dec 31
 const report=await buildLiveHistory(models,
  new Date('2026-12-31T00:00:00+05:30'),
  new Date('2026-12-31T00:00:00+05:30'),
  new Date('2026-12-31T16:00:00+05:30')
 );
 // 00:00-02:00 Tea (2h) + 50% of 10h gap (5h) = 07:00
 // 50% of 10h gap (5h) + 12:00-16:00 Delta (4h) = 09:00
 // Total = 07:00 + 09:00 = 16:00 (elapsed time)
 assert.equal(report.rows[0].plantStayHour,'Tea Plant – 07:00 Hrs');
 assert.equal(report.rows[0].outsideStayHour,'09:00');
 assert.equal(report.rows[0].gpsSignalLoss,'');
});
