'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const service=require('../services/fleetxCctvService');
const fleetxService=require('../services/fleetxService');

const envNames=[
 'FLEETX_DMS_BASE_URL','FLEETX_BEARER_TOKEN','FLEETX_LOGIN_URL',
 'FLEETX_AUTH_HEADER','FLEETX_USERNAME','FLEETX_PASSWORD'
];

async function withEnvironment(values,callback){
 const previous=Object.fromEntries(envNames.map(name=>[name,process.env[name]]));
 fleetxService.clearTokenCache();
 for(const name of envNames){
  if(values[name]===undefined)delete process.env[name];
  else process.env[name]=values[name];
 }
 try{return await callback()}
 finally{
  fleetxService.clearTokenCache();
  for(const [name,value] of Object.entries(previous)){
   if(value===undefined)delete process.env[name];
   else process.env[name]=value;
  }
 }
}

async function startServer(handler){
 const server=http.createServer(handler);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const {port}=server.address();
 return {server,baseUrl:`http://127.0.0.1:${port}`};
}

test('interprets the requested calendar date in India Standard Time',()=>{
 const range=service.dateRange('2026-12-08');
 assert.equal(new Date(range.from).toISOString(),'2026-12-07T18:30:00.000Z');
 assert.equal(new Date(range.to).toISOString(),'2026-12-08T18:29:59.999Z');
 assert.throws(()=>service.dateRange('2026-02-30'),{code:'INVALID_DATE'});
});

test('validates required camera ID and a maximum one-hour playback range',()=>{
 assert.throws(()=>service.playbackRange('',1000,2000),{code:'DEVICE_REQUIRED'});
 assert.throws(()=>service.playbackRange('camera',2000,1000),{code:'INVALID_RANGE'});
 assert.throws(()=>service.playbackRange('camera',1000,1000+60*60*1000+1),{code:'RANGE_TOO_LARGE'});
 assert.deepEqual(service.playbackRange('camera',1000,2000),{
  deviceId:'camera',from:1000,to:2000
 });
});

test('normalizes FleetX camera records and matches registry vehicle numbers',()=>{
 const cameras=service.normalizeCameras({data:{devices:[{
  deviceId:'UP14TT8797_CAM',deviceName:'Front camera',online:true
 }]}},[{
  vehicleNumber:'UP14TT8797',normalizedVehicleNumber:'UP14TT8797'
 }]);
 assert.deepEqual(cameras,[{
  deviceId:'UP14TT8797_CAM',
  name:'Front camera',
  vehicleNumber:'UP14TT8797',
  status:'online'
 }]);
});

test('accepts a 202 DVR response and sends the FleetX DMS headers',async()=>{
 let requestUrl='';
 let receivedHeaders={};
 const {server,baseUrl}=await startServer((request,response)=>{
  requestUrl=request.url;
  receivedHeaders=request.headers;
  response.writeHead(202,{'content-type':'application/json'});
  response.end(JSON.stringify({data:[{id:'cam-1',name:'Cabin'}]}));
 });
 try{
  await withEnvironment({
   FLEETX_DMS_BASE_URL:baseUrl,
   FLEETX_BEARER_TOKEN:'Bearer test-token'
  },async()=>{
   const cameras=await service.getCameras('2026-12-08');
   assert.deepEqual(cameras,[{
    deviceId:'cam-1',name:'Cabin',vehicleNumber:null,status:null
   }]);
   assert.match(requestUrl,/^\/dms\/v1\/dvr\?from=1796668200000&to=1796754599999$/);
   assert.equal(receivedHeaders.authorization,'Bearer test-token');
   assert.equal(receivedHeaders.accept,'application/json, text/plain, */*');
   assert.equal(receivedHeaders['accept-language'],'en');
   assert.equal(receivedHeaders.clientid,'fleetxweb');
   assert.equal(receivedHeaders.origin,'https://app.fleetx.io');
   assert.equal(receivedHeaders.referer,'https://app.fleetx.io/');
  });
 }finally{
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
});

test('retries one unauthorized CCTV request after login and treats 202 playback as preparing',async()=>{
 let loginCalls=0;
 let playbackCalls=0;
 let playbackQuery;
 const {server,baseUrl}=await startServer(async(request,response)=>{
  if(request.url==='/login'){
   loginCalls++;
   for await(const _chunk of request){}
   response.writeHead(200,{'content-type':'application/json'});
   response.end(JSON.stringify({access_token:'fresh-test-token'}));
   return;
  }
  playbackCalls++;
  playbackQuery=new URL(request.url,'http://localhost').searchParams;
  if(request.headers.authorization==='Bearer expired-test-token'){
   response.writeHead(401,{'content-type':'application/json'});
   response.end(JSON.stringify({message:'expired'}));
   return;
  }
  response.writeHead(202,{'content-type':'application/json'});
  response.end(JSON.stringify({jobStatus:'queued',jobId:'job-1'}));
 });
 const originalInfo=console.info;
 try{
  console.info=()=>{};
  await withEnvironment({
   FLEETX_DMS_BASE_URL:baseUrl,
   FLEETX_BEARER_TOKEN:'expired-test-token',
   FLEETX_LOGIN_URL:`${baseUrl}/login`,
   FLEETX_AUTH_HEADER:'Basic test-key',
   FLEETX_USERNAME:'test-user',
   FLEETX_PASSWORD:'test-password'
  },async()=>{
   const result=await service.getPlayback('camera-7',1796704200000,1796705100000);
   assert.deepEqual(result,{status:'preparing'});
   assert.equal(loginCalls,1);
   assert.equal(playbackCalls,2);
   assert.equal(playbackQuery.get('deviceId'),'camera-7');
   assert.equal(playbackQuery.get('assetId'),'camera-7');
   assert.equal(playbackQuery.get('queryStartTime'),'1796704200000');
   assert.equal(playbackQuery.get('queryEndTime'),'1796705100000');
  });
 }finally{
  console.info=originalInfo;
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
});

test('does not expose media URLs containing configured FleetX bearer tokens',async()=>{
 await withEnvironment({FLEETX_BEARER_TOKEN:'secret-token'},async()=>{
  assert.deepEqual(service.playbackResult({
   status:200,data:{playbackUrl:'https://video.example/camera.m3u8?auth=secret-token'}
  },'secret-token'),{status:'notFound'});
 });
});

test('returns a playable URL and identifies an empty 200 response as no recording',()=>{
 assert.deepEqual(service.playbackResult({
  status:200,data:{data:{playbackUrl:'https://video.example/clip.m3u8'}}
 }),{status:'ready',url:'https://video.example/clip.m3u8',mediaType:'hls'});
 assert.deepEqual(service.playbackResult({status:200,data:{data:[]}}),{status:'notFound'});
});

test('reports FleetX login failure without retrying repeatedly',async()=>{
 let loginCalls=0;
 const {server,baseUrl}=await startServer((request,response)=>{
  if(request.url==='/login'){
   loginCalls++;
   response.writeHead(401,{'content-type':'application/json'});
   response.end(JSON.stringify({message:'bad credentials'}));
   return;
  }
  response.writeHead(401);
  response.end();
 });
 const originalInfo=console.info;
 try{
  console.info=()=>{};
  await withEnvironment({
   FLEETX_DMS_BASE_URL:baseUrl,
   FLEETX_BEARER_TOKEN:'expired-token',
   FLEETX_LOGIN_URL:`${baseUrl}/login`,
   FLEETX_AUTH_HEADER:'Basic test-key',
   FLEETX_USERNAME:'test-user',
   FLEETX_PASSWORD:'test-password'
  },async()=>{
   await assert.rejects(
    service.getPlayback('camera-7',1000,2000),
    error=>error.code==='FLEETX_LOGIN_FAILED'&&
     error.message==='FleetX login failed. Please check the FleetX API key / username / password in the settings.'
   );
   assert.equal(loginCalls,1);
  });
 }finally{
  console.info=originalInfo;
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
});
