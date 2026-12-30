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
 assert.equal(report.rows[0].gpsSignalLoss,'00:00');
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
 assert.equal(report.rows[0].gpsSignalLoss,'00:00');
});

test('Live History excludes missing periods and keeps the complete day balance',async()=>{
 const missingTestRecords=[];
 for(let minutes=0;minutes<=120;minutes+=30){
  missingTestRecords.push({
   vehicleNumber:'UP14CC9999',
   gpsTime:new Date(Date.parse('2026-12-30T00:00:00.000Z')+minutes*60000),
   lat:28,lng:77,cityOrVillage:'Beta'
  });
 }
 const models={
  Vehicle:{find:()=>selectedChain([{vehicleNumber:'UP14CC9999',status:'Active'}])},
  Plant:{find:()=>leanChain([])},
  VehicleLocationHistory:{find:()=>sortedChain(missingTestRecords)},
  VehiclePlantStay:{find:()=>populateChain([])}
 };
 const report=await buildLiveHistory(models,
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-30T00:00:00+05:30'),
  new Date('2026-12-31T00:00:00+05:30')
 );
 assert.equal(report.rows[0].outsideStayHour,'02:00');
 assert.equal(report.rows[0].gpsSignalLoss,'22:00');
});
