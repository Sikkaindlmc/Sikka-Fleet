const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const service=require('../services/fleetxService');

const envNames=[
 'FLEETX_LOGIN_URL','FLEETX_LIVE_URL','FLEETX_BY_NUMBER_URL',
 'FLEETX_HISTORY_URL','FLEETX_BASIC_AUTH','FLEETX_USERNAME',
 'FLEETX_PASSWORD','FLEETX_TOKEN'
];

function withFleetxEnvironment(values,callback){
 const previous=Object.fromEntries(envNames.map(name=>[name,process.env[name]]));
 for(const name of envNames){
  if(values[name]===undefined)delete process.env[name];
  else process.env[name]=values[name];
 }
 return Promise.resolve().then(callback).finally(()=>{
  for(const [name,value] of Object.entries(previous)){
   if(value===undefined)delete process.env[name];
   else process.env[name]=value;
  }
 });
}

test('FleetX login uses multipart credentials and retries live once after a 401',async()=>{
 let loginCalls=0,liveCalls=0,loginAuthorization='';
 const server=http.createServer(async(request,response)=>{
  const chunks=[];
  for await(const chunk of request)chunks.push(chunk);
  const body=Buffer.concat(chunks).toString();
  if(request.url==='/login'){
   loginCalls++;
   loginAuthorization=request.headers.authorization;
   assert.match(body,/name="username"/);
   assert.match(body,/name="password"/);
   assert.match(body,/name="grant_type"/);
   response.writeHead(200,{'content-type':'application/json'});
   response.end(JSON.stringify({access_token:`token-${loginCalls}`}));
   return;
  }
  if(request.url==='/live'){
   liveCalls++;
   if(request.headers.authorization==='Bearer token-1'){
    response.writeHead(401,{'content-type':'application/json'});
    response.end(JSON.stringify({message:'expired'}));
    return;
   }
   response.writeHead(200,{'content-type':'application/json'});
   response.end(JSON.stringify({data:[]}));
   return;
  }
  response.writeHead(404);
  response.end();
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const {port}=server.address();
 try{
  await withFleetxEnvironment({
   FLEETX_LOGIN_URL:`http://127.0.0.1:${port}/login`,
   FLEETX_LIVE_URL:`http://127.0.0.1:${port}/live`,
   FLEETX_BY_NUMBER_URL:`http://127.0.0.1:${port}/byNumber/{vehicleNumber}`,
   FLEETX_BASIC_AUTH:'Basic test-basic-auth',
   FLEETX_USERNAME:'test-user',
   FLEETX_PASSWORD:'test/password=value',
   FLEETX_TOKEN:''
  },async()=>{
   const result=await service.fetchLive();
   assert.equal(result.status,200);
   assert.equal(loginCalls,2);
   assert.equal(liveCalls,2);
   assert.equal(loginAuthorization,'Basic test-basic-auth');
  });
 }finally{
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 }
});

test('FleetX configuration values are trimmed without altering slash or equals characters',()=>{
 assert.equal(service.cleanEnv('  "test/password=value"  '),'test/password=value');
});

test('FleetX login fails clearly when credentials are missing without making a request',async()=>{
 await withFleetxEnvironment({},async()=>{
  await assert.rejects(service.login(),/FLEETX_USERNAME or FLEETX_PASSWORD/);
 });
});
