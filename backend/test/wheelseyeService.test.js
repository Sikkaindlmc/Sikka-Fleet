'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const axios=require('axios');
const {fetchLive}=require('../services/wheelseyeService');

test('WheelsEye retries a failed request at most twice before succeeding',async()=>{
 const originalGet=axios.get;
 const originalUrl=process.env.WHEELSEYE_API_URL;
 const originalToken=process.env.WHEELSEYE_API_TOKEN;
 const originalTimeout=process.env.WHEELSEYE_TIMEOUT_MS;
 let calls=0;
 process.env.WHEELSEYE_API_URL='https://wheelseye.example/live';
 process.env.WHEELSEYE_API_TOKEN='test-token';
 process.env.WHEELSEYE_TIMEOUT_MS='25';
 axios.get=async()=>{
  calls++;
  if(calls<3){
   const error=new Error('request timed out');
   error.code='ETIMEDOUT';
   error.isAxiosError=true;
   throw error;
  }
  return {data:{success:true,vehicles:[]}};
 };
 try{
  const response=await fetchLive();
  assert.equal(response.data.success,true);
  assert.equal(calls,3);
 }finally{
  axios.get=originalGet;
  if(originalUrl===undefined)delete process.env.WHEELSEYE_API_URL;
  else process.env.WHEELSEYE_API_URL=originalUrl;
  if(originalToken===undefined)delete process.env.WHEELSEYE_API_TOKEN;
  else process.env.WHEELSEYE_API_TOKEN=originalToken;
  if(originalTimeout===undefined)delete process.env.WHEELSEYE_TIMEOUT_MS;
  else process.env.WHEELSEYE_TIMEOUT_MS=originalTimeout;
 }
});
