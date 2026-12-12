const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeVehicleRegistration,validateVehicleRegistration,VEHICLE_REGISTRATION_ERROR}=require('../services/vehicleRegistration');

test('normalizes and accepts Indian RTO vehicle registration formats',()=>{
 for(const value of ['UP14GT0300','UP14-GT0300','UP12BAT2190','DL01L2190','DL01LAC2190','HP932789','HR26AB1234','RJ14CD5678','UP14A0001','DL01AB0005']){
  assert.equal(validateVehicleRegistration(value).valid,true, value);
 }
 assert.equal(normalizeVehicleRegistration(' up14-gt 0300 '),'UP14GT0300');
});

test('rejects invalid state, series, number and zero suffix',()=>{
 for(const value of ['XX14GT0300','UP14GTAB0300','UP14GT0000','UP14GT03']){
  const result=validateVehicleRegistration(value);
  assert.equal(result.valid,false,value);
  assert.equal(result.error,VEHICLE_REGISTRATION_ERROR);
 }
});
