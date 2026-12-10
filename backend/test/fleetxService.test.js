const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const M=require('../models');
const service=require('../services/fleetxService');

let storedToken=null;
M.FleetXAuthToken.findOneAndUpdate=async(_filter,update)=>{
 storedToken={...update.$set};
 return storedToken;
};
M.FleetXAuthToken.findOne=()=>({
 select(){return this;},
 lean:async()=>storedToken?{...storedToken}:null
});
M.FleetXAuthToken.deleteOne=async filter=>{
 if(!filter.accessToken||storedToken?.accessToken===filter.accessToken)storedToken=null;
 return {deletedCount:storedToken?0:1};
};

const envNames=[
 'FLEETX_BASE_URL','FLEETX_LOGIN_URL','FLEETX_LIVE_URL','FLEETX_HISTORY_URL',
 'FLEETX_CLIENT_ID','FLEETX_AUTH_HEADER','FLEETX_USERNAME','FLEETX_PASSWORD'
];

function withFleetxEnvironment(values,callback){
 const previous=Object.fromEntries(envNames.map(name=>[name,process.env[name]]));
 service.clearTokenCache();
 storedToken=null;
 for(const name of envNames){
  if(values[name]===undefined)delete process.env[name];
  else process.env[name]=values[name];
 }
 return Promise.resolve().then(callback).finally(()=>{
  service.clearTokenCache();
  storedToken=null;
  for(const [name,value] of Object.entries(previous)){
   if(value===undefined)delete process.env[name];
   else process.env[name]=value;
  }
 });
}

test('FleetX logs in without Basic auth, retries one 401, and stores the token',async()=>{
 let loginCalls=0,liveCalls=0,loginAuthorization='',clientId='';
 const liveAuthorizations=[];
 const liveRequestHeaders=[];
 const debugLogs=[];
 const originalInfo=console.info;
 const liveVehicles=Array.from({length:6},(_,index)=>({
  vehicleNumber:`UP14TT879${index}`,
  latitude:28.6+index/1000,longitude:77.2,speed:20,
  ignitionStatus:'ON',lastUpdatedAt:'2026-01-01T00:00:00Z'
 }));
 const server=http.createServer(async(request,response)=>{
  const chunks=[];
  for await(const chunk of request)chunks.push(chunk);
  const body=Buffer.concat(chunks).toString();
  if(request.url==='/login'){
   loginCalls++;
   loginAuthorization=request.headers.authorization||'';
   assert.match(request.headers['content-type'],/^multipart\/form-data; boundary=/);
   const fields=[...body.matchAll(/name="([^"]+)"\r\n\r\n([^\r\n]*)/g)];
   const form=Object.fromEntries(fields.map(([,name,value])=>[name,value]));
   assert.deepEqual(Object.keys(form),['username','password','grant_type']);
   assert.equal(form.username,'test-user');
   assert.equal(form.password,'test/@password=value');
   assert.equal(form.grant_type,'password');
   response.writeHead(200,{'content-type':'application/json'});
   response.end(JSON.stringify({
    access_token:`token-${loginCalls}`,token_type:'bearer',
    expires_in:3600,message:'Login OK'
   }));
   return;
  }
  if(request.url==='/live'){
   liveCalls++;
   clientId=request.headers.clientid;
   liveAuthorizations.push(request.headers.authorization);
   liveRequestHeaders.push(request.headers);
   if(request.headers.authorization==='Bearer token-1'){
    response.writeHead(401,{'content-type':'application/json'});
    response.end(JSON.stringify({message:'expired'}));
    return;
   }
   response.writeHead(200,{'content-type':'application/json'});
   response.end(JSON.stringify({vehicles:liveVehicles}));
   return;
  }
  response.writeHead(404);
  response.end();
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const {port}=server.address();
 try{
  console.info=(...args)=>debugLogs.push(args);
  try{
   await withFleetxEnvironment({
    FLEETX_LOGIN_URL:`http://127.0.0.1:${port}/login`,
    FLEETX_LIVE_URL:`http://127.0.0.1:${port}/live`,
    FLEETX_HISTORY_URL:`http://127.0.0.1:${port}/history`,
    FLEETX_CLIENT_ID:'fleetx-test-client',
    FLEETX_USERNAME:'  test-user  ',
    FLEETX_PASSWORD:'  test/@password=value  '
   },async()=>{
    const result=await service.fetchLive();
    assert.equal(result.status,200);
    assert.equal(result.data.vehicles.length,6);
    assert.equal(loginCalls,2);
    assert.equal(liveCalls,2);
    assert.deepEqual(liveAuthorizations,['Bearer token-1','Bearer token-2']);
    assert.equal(liveRequestHeaders[0].origin,undefined);
    assert.equal(liveRequestHeaders[1].origin,'https://app.fleetx.io');
    assert.equal(loginAuthorization,'');
    assert.equal(clientId,'fleetx-test-client');
    assert.equal(storedToken.accessToken,'token-2');
    assert.ok(storedToken.expiresAt instanceof Date);
    service.clearTokenCache();
    await service.fetchLive();
    assert.equal(loginCalls,2,'a fresh process cache should reuse the MongoDB token');
    assert.equal(liveCalls,3);
   });
  }finally{
   console.info=originalInfo;
  }
  const requestLog=debugLogs.find(([label])=>label==='[FleetX login] request')?.[1];
  assert.equal(requestLog.method,'POST');
  assert.equal(requestLog.contentType,'multipart/form-data');
  assert.deepEqual(requestLog.bodyKeys,['username','password','grant_type']);
  assert.equal(requestLog.headerNames.includes('Authorization'),false);
  assert.ok(debugLogs.some(([label,details])=>
   label==='[FleetX login] response'&&details.status===200&&details.message==='Login OK'
  ));
  const safeLogs=JSON.stringify(debugLogs);
  for(const secret of ['test-user','test/@password=value','test-basic-auth','token-1','token-2']){
   assert.equal(safeLogs.includes(secret),false,`debug logs must not include ${secret}`);
  }
 }finally{
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
});

test('FleetX logs in again only once after a live 401, then fails on a second 401',async()=>{
 let loginCalls=0;
 const authorizations=[];
 const server=http.createServer(async(request,response)=>{
  if(request.url==='/login'){
   loginCalls++;
   response.writeHead(200,{'content-type':'application/json'});
   response.end(JSON.stringify({access_token:'raw-token',expires_in:3600}));
   return;
  }
  authorizations.push(request.headers.authorization);
  response.writeHead(401,{'content-type':'application/json'});
  response.end(JSON.stringify({message:'expired'}));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const {port}=server.address();
 try{
  await withFleetxEnvironment({
   FLEETX_LOGIN_URL:`http://127.0.0.1:${port}/login`,
   FLEETX_LIVE_URL:`http://127.0.0.1:${port}/live`,
   FLEETX_HISTORY_URL:`http://127.0.0.1:${port}/history`,
   FLEETX_CLIENT_ID:'fleetxweb',
   FLEETX_USERNAME:'test-user',FLEETX_PASSWORD:'test-password'
  },async()=>{
   await assert.rejects(service.fetchLive(),error=>error.statusCode===401);
   assert.equal(loginCalls,2);
   assert.deepEqual(authorizations,['Bearer raw-token','Bearer raw-token']);
  });
 }finally{
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
});

test('FleetX login without a Basic key uses Bearer auth for live and history',async()=>{
 let loginCalls=0,loginAuthorization='not-called';
 const requests=[];
 const server=http.createServer(async(request,response)=>{
  if(request.url==='/login'){
   loginCalls++;
   loginAuthorization=request.headers.authorization||'';
   response.writeHead(200,{'content-type':'application/json'});
   response.end(JSON.stringify({access_token:'cached-token',expires_in:3600}));
   return;
  }
  requests.push({url:request.url,headers:request.headers});
  response.writeHead(200,{'content-type':'application/json'});
  response.end(JSON.stringify({vehicles:[]}));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const {port}=server.address();
 try{
  await withFleetxEnvironment({
   FLEETX_LOGIN_URL:`http://127.0.0.1:${port}/login`,
   FLEETX_LIVE_URL:`http://127.0.0.1:${port}/live`,
   FLEETX_HISTORY_URL:`http://127.0.0.1:${port}/api/v2/trips/merged`,
   FLEETX_CLIENT_ID:'fleetxweb',
   FLEETX_USERNAME:'test-user',FLEETX_PASSWORD:'test-password'
  },async()=>{
   await service.fetchLive();
   await service.fetchLive();
   await service.fetchHistory({
    from:'2026-01-01T00:00:00.000Z',to:'2026-01-02T00:00:00.000Z',
    vehicleId:'12345',skipOBD:true
   });
   assert.equal(loginCalls,1);
   assert.equal(loginAuthorization,'');
   assert.equal(requests.length,3);
   for(const request of requests){
    assert.equal(request.headers.accept,'application/json');
    assert.equal(request.headers.authorization,'Bearer cached-token');
    assert.equal(request.headers.clientid,'fleetxweb');
    assert.equal(request.headers.origin,undefined);
    assert.equal(request.headers.referer,undefined);
   }
   const url=new URL(service.historyUrl({
    from:'2026-01-01T00:00:00.000Z',to:'2026-01-02T00:00:00.000Z',
    vehicleId:'12345',skipOBD:true
   }));
   assert.equal(url.searchParams.get('from'),String(Date.parse('2026-01-01T00:00:00.000Z')));
   assert.equal(url.searchParams.get('to'),String(Date.parse('2026-01-02T00:00:00.000Z')));
   assert.equal(url.searchParams.get('vehicleId'),'12345');
   assert.equal(url.searchParams.get('skipOBD'),'true');
   assert.equal(url.searchParams.get('fields'),service.DEFAULT_HISTORY_FIELDS.join(','));
  });
 }finally{
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
});

test('FleetX adds browser headers only after a minimal request receives 403',async()=>{
 let loginCalls=0;
 const liveHeaders=[];
 const server=http.createServer((request,response)=>{
  if(request.url==='/login'){
   loginCalls++;
   response.writeHead(200,{'content-type':'application/json'});
   response.end(JSON.stringify({access_token:'browser-token'}));
   return;
  }
  liveHeaders.push(request.headers);
  if(!request.headers.origin){
   response.writeHead(403,{'content-type':'application/json'});
   response.end(JSON.stringify({message:'browser headers required'}));
   return;
  }
  response.writeHead(200,{'content-type':'application/json'});
  response.end(JSON.stringify({vehicles:[]}));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const {port}=server.address();
 try{
  await withFleetxEnvironment({
   FLEETX_LOGIN_URL:`http://127.0.0.1:${port}/login`,
   FLEETX_LIVE_URL:`http://127.0.0.1:${port}/live`,
   FLEETX_HISTORY_URL:`http://127.0.0.1:${port}/history`,
   FLEETX_CLIENT_ID:'fleetxweb',
   FLEETX_USERNAME:'test-user',
   FLEETX_PASSWORD:'test-password'
  },async()=>{
   assert.equal((await service.fetchLive()).status,200);
   assert.equal(loginCalls,1);
   assert.equal(storedToken.expiresAt,null);
   assert.equal(liveHeaders.length,2);
   assert.equal(liveHeaders[0].origin,undefined);
   assert.equal(liveHeaders[1].origin,'https://app.fleetx.io');
   assert.equal(liveHeaders[1].referer,'https://app.fleetx.io/');
   assert.match(liveHeaders[1]['user-agent'],/^Mozilla\//);
   service.clearTokenCache();
   await service.fetchLive();
   assert.equal(loginCalls,1,'FleetX did not return an expiry; keep the token until a 401');
  });
 }finally{
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
});

test('FleetX configuration values are trimmed without altering slash or equals characters',()=>{
 assert.equal(service.cleanEnv('  "test/password=value"  '),'test/password=value');
});

test('FleetX login fails clearly when credentials are missing without making a request',async()=>{
 await withFleetxEnvironment({
  FLEETX_LOGIN_URL:'http://127.0.0.1/login'
 },async()=>{
  await assert.rejects(service.login(),/FLEETX_USERNAME or FLEETX_PASSWORD/);
 });
});

test('FleetX login debug logs a safe HTTP 400 response message',async()=>{
 const server=http.createServer((_request,response)=>{
  response.writeHead(400,{'content-type':'text/plain'});
  response.end('Something went wrong !');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const {port}=server.address();
 const debugLogs=[];
 const originalInfo=console.info;
 try{
  console.info=(...args)=>debugLogs.push(args);
  await withFleetxEnvironment({
   FLEETX_LOGIN_URL:`http://127.0.0.1:${port}/login`,
   FLEETX_CLIENT_ID:'fleetxweb',
   FLEETX_USERNAME:'test-user',
   FLEETX_PASSWORD:'test-password'
  },async()=>{
   await assert.rejects(service.login(),/HTTP 400: Something went wrong !/);
  });
 }finally{
  console.info=originalInfo;
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
 assert.ok(debugLogs.some(([label,details])=>
  label==='[FleetX login] response'&&details.status===400&&
  details.message==='Something went wrong !'
 ));
 const safeLogs=JSON.stringify(debugLogs);
 for(const secret of ['test-user','test-password']){
  assert.equal(safeLogs.includes(secret),false,`debug logs must not include ${secret}`);
 }
});
