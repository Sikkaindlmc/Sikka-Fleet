'use strict';

const path=require('path');
require('dotenv').config({path:path.join(__dirname,'..','.env')});

const mongoose=require('mongoose');
const M=require('../models');
const fleetxService=require('../services/fleetxService');
const {mapProviderPayload}=require('../services/gpsProviderData');
const {normalizeVehicleNumber}=require('../services/vehicleIdentity');
const {primaryGpsProvider}=require('../services/gpsProviders');

const configuration=fleetxService.getConfig();
let hasFailure=false;

function masked(value){
 return value?'[configured]':'[missing]';
}

function reportStep(name,status,error='',passed){
 const result=(passed===undefined?status>=200&&status<300:passed)?'PASS':'FAIL';
 console.log(`${result} ${name} — HTTP ${status||'N/A'}${error?`: ${fleetxService.safeText(error,configuration)}`:''}`);
 if(result==='FAIL')hasFailure=true;
}

function reportSkipped(name,reason){
 console.log(`SKIP ${name} — ${reason}`);
}

function configuredDiagnostics(){
 for(const [name,value] of [
  ['FLEETX_LOGIN_URL',configuration.loginUrl],
  ['FLEETX_LIVE_URL',configuration.liveUrl],
  ['FLEETX_BY_NUMBER_URL',configuration.byNumberUrl],
  ['FLEETX_HISTORY_URL',configuration.historyUrl],
  ['FLEETX_BASIC_AUTH',configuration.basicAuth],
  ['FLEETX_USERNAME',configuration.username],
  ['FLEETX_PASSWORD',configuration.password],
  ['FLEETX_TOKEN',configuration.configuredToken]
 ]){
  console.log(`${name}=${masked(value)}`);
 }
}

async function findRegisteredFleetxVehicle(){
 const uri=String(process.env.MONGO_URI||process.env.MONGODB_URI||'').trim();
 if(!uri)throw new Error('MONGO_URI or MONGODB_URI is not configured');
 await mongoose.connect(uri,{dbName:process.env.MONGODB_DB_NAME});
 const vehicles=await M.Vehicle.find({}).select('vehicleNumber gpsLink gpsProviders').lean();
 return vehicles.find(vehicle=>primaryGpsProvider(vehicle)==='FleetX')||null;
}

async function main(){
 configuredDiagnostics();

 let token='';
 try{
  const login=await fleetxService.login();
  token=login.token;
  reportStep('A. FleetX login',login.response.status);
 }catch(error){
  reportStep('A. FleetX login',error.statusCode,error.message);
  reportSkipped('B. FleetX realtime live','login did not provide a bearer token');
  reportSkipped('C. FleetX realtime by vehicle','login did not provide a bearer token');
  return;
 }

 try{
  const response=await fleetxService.requestLive(token);
  const mapped=mapProviderPayload(response.data,'FleetX');
  if(!mapped.validResponse){
   reportStep('B. FleetX realtime live',response.status,'response did not contain a vehicle list',false);
  }else if(mapped.received===0){
   reportStep('B. FleetX realtime live',response.status,'FleetX returned an empty vehicle list',false);
  }else{
   reportStep('B. FleetX realtime live',response.status);
  }
 }catch(error){
  reportStep('B. FleetX realtime live',error.statusCode,error.message);
 }

 let vehicle;
 try{
  vehicle=await findRegisteredFleetxVehicle();
 }catch(error){
  reportStep('C. FleetX realtime by vehicle',0,error.message==='MONGO_URI or MONGODB_URI is not configured'
   ?error.message:'Could not read the registered FleetX vehicle from MongoDB');
  return;
 }finally{
  if(mongoose.connection.readyState)await mongoose.disconnect();
 }
 if(!vehicle){
  reportStep('C. FleetX realtime by vehicle',0,'no registered FleetX vehicle is available to test');
  return;
 }

 try{
  const response=await fleetxService.requestByNumber(vehicle.vehicleNumber,token);
  const mapped=mapProviderPayload(response.data,'FleetX');
  const expected=normalizeVehicleNumber(vehicle.vehicleNumber);
  const matched=mapped.records.some(record=>normalizeVehicleNumber(record.vehicleNumber)===expected);
  if(!mapped.validResponse||!matched){
   reportStep('C. FleetX realtime by vehicle',response.status,'response did not include GPS data for the requested vehicle',false);
  }else{
   reportStep('C. FleetX realtime by vehicle',response.status);
  }
 }catch(error){
  reportStep('C. FleetX realtime by vehicle',error.statusCode,error.message);
 }
}

main().catch(error=>{
 hasFailure=true;
 console.error(`FleetX test script failed: ${fleetxService.safeText(error.message,configuration)}`);
}).finally(()=>{
 if(hasFailure)process.exitCode=1;
 if(mongoose.connection.readyState)mongoose.disconnect().catch(()=>{});
});
