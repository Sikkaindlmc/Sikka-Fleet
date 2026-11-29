'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {getPlantRadiusMeters}=require('../services/plantGeofence');

test('named plant geofences use the required radii and other plants retain configuration',()=>{
 assert.equal(getPlantRadiusMeters({name:'DASNA',radius:1200}),300);
 assert.equal(getPlantRadiusMeters({name:'Salt Plant',radius:250}),500);
 assert.equal(getPlantRadiusMeters({name:'Tea',radius:250}),500);
 assert.equal(getPlantRadiusMeters({name:'Other Plant',radius:250}),250);
});
