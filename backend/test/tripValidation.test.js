const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeVehicleNumber,validateVehicleNumber,validateTripPayload}=require('../services/tripValidation');

test('vehicle number trims spaces and hyphens and validates regular format',()=>{
 assert.equal(normalizeVehicleNumber(' up 15 - AB 1234 '),'UP15AB1234');
 assert.equal(validateVehicleNumber('UP15 AB-1234'),'');
});

test('vehicle number rejects invalid state code and format',()=>{
 assert.equal(validateVehicleNumber('XX15AB1234'),'Invalid Vehicle Number');
 assert.equal(validateVehicleNumber('UP15AB123'),'Invalid Vehicle Number');
});

test('BH series vehicle number is valid',()=>{
 assert.equal(validateVehicleNumber('22BH1234AA'),'');
});

test('blank mandatory trip fields are reported',()=>{
 const errors=validateTripPayload({
  vehicleNumber:'',loadPlants:[],billToParty:' ',shipToParty:'',
  deliveryOrders:[{number:'',dateTime:''}],cnNumber:'',assignOdometer:'',
  loadQuantity:'',loadWeight:''
 });
 assert.ok(errors.vehicleNumber);
 assert.ok(errors.loadPlants);
 assert.ok(errors.billToParty);
 assert.ok(errors.shipToParty);
 assert.ok(errors.deliveryOrderNumber0);
 assert.ok(errors.deliveryOrderDateTime0);
 assert.ok(errors.cnNumber);
 assert.ok(errors.assignOdometer);
 assert.ok(errors.loadQuantity);
 assert.ok(errors.loadWeight);
});

test('CV only and MT only trips are valid',()=>{
 const base={
  vehicleNumber:'UP15AB1234',loadPlants:['P1'],billToParty:'Customer A',shipToParty:'Customer B',
  deliveryOrders:[{number:'DO1',dateTime:'2027-01-01T10:00:00'}],cnNumber:'CN1',assignOdometer:'100',
  loadQuantity:'',loadWeight:''
 };
 assert.equal(validateTripPayload({...base,loadQuantity:'12'}).loadQuantity,undefined);
 assert.equal(validateTripPayload({...base,loadWeight:'5.5'}).loadWeight,undefined);
});

test('filled CV, MT and odometer must be valid numbers',()=>{
 const base={
  vehicleNumber:'UP15AB1234',loadPlants:['P1'],billToParty:'A',shipToParty:'B',
  deliveryOrders:[{number:'DO1',dateTime:'2027-01-01T10:00:00'}],cnNumber:'CN1',assignOdometer:'-1',
  loadQuantity:'0',loadWeight:''
 };
 const errors=validateTripPayload(base);
 assert.ok(errors.assignOdometer);
 assert.ok(errors.loadQuantity);
});
