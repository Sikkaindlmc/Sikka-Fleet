const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const createVehicleRegistryRouter=require('../routes/vehicleRegistryRoutes');
const {parseRegistryDate,parseRegistryDatePair}=require('../services/vehicleRegistryDate');
const {VehicleDocument}=require('../models');

async function withRouter(models,run,{
 memoryStorage=false,isAdmin=false,requireAdmin=(req,res,next)=>next(),documentExtractor
}={}) {
 const previousVercel=process.env.VERCEL;
 if(memoryStorage)process.env.VERCEL='1';
 let server;
 try {
  const app=express();
  const auth=(req,res,next)=>{
   req.user={sub:'user-id',fullName:'Test User',isAdmin};
   next();
  };
  const permission=()=> (req,res,next)=>next();
  app.use(express.json());
  app.use('/api/document-registry',createVehicleRegistryRouter({
   models,auth,permission,requireAdmin,audit:async()=>{},documentExtractor
  }));
  server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const address=server.address();
  await run(`http://127.0.0.1:${address.port}/api/document-registry`);
 } finally {
  if(server)await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  if(memoryStorage){
   if(previousVercel===undefined)delete process.env.VERCEL;
   else process.env.VERCEL=previousVercel;
  }
 }
}

function appendDocumentFile(form,field='file'){
 form.append(field,new Blob(['certificate'],{type:'application/pdf'}),'certificate.pdf');
}

function findRecords(records){
 return ()=>({lean:async()=>records});
}

function dateInputOffset(days){
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(new Date());
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,Number(part.value)]));
 const date=new Date(Date.UTC(values.year,values.month-1,values.day+days));
 return `${String(date.getUTCMonth()+1).padStart(2,'0')}/${String(date.getUTCDate()).padStart(2,'0')}/${date.getUTCFullYear()}`;
}

test('extract-document requires an uploaded file and forwards scoped vehicle context',async()=>{
 let extractionRequest;
 await withRouter({},async url=>{
  const form=new FormData();
  form.append('documentType','tax');
  form.append('vehicleNumber','MH12AB1234');
  form.append('masterChassisNumber','CHASSIS1');
  form.append('masterEngineNumber','ENGINE1');
  form.append('file',new Blob([Buffer.from([137,80,78,71,13,10,26,10])],{type:'image/png'}),'tax.png');
  const response=await fetch(`${url}/extract-document`,{method:'POST',body:form});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{fields:{application_number:'APP-1'},warnings:[]});
 },{
  documentExtractor:async request=>{
   extractionRequest=request;
   return {fields:{application_number:'APP-1'},warnings:[]};
  }
 });
 assert.equal(extractionRequest.documentType,'tax');
 assert.equal(extractionRequest.vehicleContext.vehicleNumber,'MH12AB1234');
 assert.equal(extractionRequest.vehicleContext.chassisNumber,'CHASSIS1');
 assert.equal(extractionRequest.vehicleContext.engineNumber,'ENGINE1');
 assert.equal(extractionRequest.file.mimetype,'image/png');
});

test('persists Tax Receipt No. separately from Application No. on create',async()=>{
 let created,version;
 const models={VehicleDocument:{
  find:findRecords([]),
  exists:async()=>false,
  create:async payload=>(created={_id:'vehicle-id',...payload}),
  updateOne:async()=>{}
 },DocumentVersion:{
  create:async payload=>(version={_id:'version-id',...payload})
 }};
 await withRouter(models,async url=>{
  const form=new FormData();
  form.append('vehicleNumber','MH12AB1234');
  form.append('taxNumber','APP-123');
  form.append('taxReceiptNumber','RCPT-456');
  form.append('taxValidFrom','12/14/2026');
  form.append('taxValidTo','01/05/2027');
  appendDocumentFile(form,'taxFile');
  const response=await fetch(`${url}/vehicle-documents`,{method:'POST',body:form});
  assert.equal(response.status,201);
  const result=await response.json();
  assert.equal(result.tax.number,'APP-123');
  assert.equal(result.tax.receiptNumber,'RCPT-456');
  assert.equal(created.tax.validFrom.toISOString(),'2026-12-13T18:30:00.000Z');
  assert.equal(created.tax.validTo.toISOString(),'2027-01-04T18:30:00.000Z');
  assert.equal(created.registration.receiptNumber,undefined);
  assert.equal(version.certificateType,'tax');
  assert.equal(version.number,'APP-123');
 },{memoryStorage:true});
});

test('allows an empty vehicle document section but requires its attachment when filled',async()=>{
 let createCalled=false;
 const models={VehicleDocument:{
  find:findRecords([{
   _id:'existing-vehicle-id',vehicleNumber:'UP14GT0300',insurance:{number:''},
   statePermit:{number:''},nationalPermit:{number:''},tax:{number:'',receiptNumber:''}
  }]),
  exists:async()=>false,
  create:async payload=>(createCalled=true,{_id:'vehicle-id',...payload})
 }};
 await withRouter(models,async url=>{
  const emptyForm=new FormData();
  emptyForm.append('vehicleNumber','MH12AB1234');
  const emptyResponse=await fetch(`${url}/vehicle-documents`,{method:'POST',body:emptyForm});
  assert.equal(emptyResponse.status,201);

  const filledForm=new FormData();
  filledForm.append('vehicleNumber','MH14CD5678');
  filledForm.append('taxNumber','APP-456');
  const filledResponse=await fetch(`${url}/vehicle-documents`,{method:'POST',body:filledForm});
  assert.equal(filledResponse.status,400);
  assert.match((await filledResponse.json()).error,/Please upload the Tax document/);
  assert.equal(createCalled,true);
 });
});

test('requires an RC attachment when registration details are entered',async()=>{
 let createCalled=false;
 const models={VehicleDocument:{
  find:findRecords([]),
  exists:async()=>false,
  create:async payload=>(createCalled=true,payload)
 }};
 await withRouter(models,async url=>{
  const form=new FormData();
  form.append('vehicleNumber','MH12AB1234');
  form.append('chassisNumber','CHASSIS1');
  form.append('unladenWeightKgs','1000');
  form.append('ladenGvWeightKgs','900');
  const invalidWeights=await fetch(`${url}/vehicle-documents`,{method:'POST',body:form});
  assert.equal(invalidWeights.status,400);
  assert.match((await invalidWeights.json()).error,/Laden.GV Weight must be greater/);
  assert.equal(createCalled,false);

  form.set('ladenGvWeightKgs','1500');
  const missingFile=await fetch(`${url}/vehicle-documents`,{method:'POST',body:form});
  assert.equal(missingFile.status,400);
  assert.match((await missingFile.json()).error,/Please upload the Registration document/);
  assert.equal(createCalled,false);
 });
});

test('rejects invalid vehicle document dates before saving',async()=>{
 let createCalled=false;
 const models={VehicleDocument:{
  find:findRecords([]),
  exists:async()=>false,
  create:async payload=>(createCalled=true,payload)
 }};
 await withRouter(models,async url=>{
  for(const invalidDate of ['12/14/20266','02/30/2026']){
   const form=new FormData();
   form.append('vehicleNumber','MH12AB1234');
   form.append('taxValidFrom',invalidDate);
   form.append('taxValidTo','01/05/2027');
   const response=await fetch(`${url}/vehicle-documents`,{method:'POST',body:form});
   assert.equal(response.status,400);
   assert.match((await response.json()).error,/valid calendar dates/);
  }
  assert.equal(createCalled,false);
 });
});

test('rejects duplicate Vehicle Doc identifiers after normalizing case and spaces',async()=>{
 const cases=[
  {
   label:'Vehicle Number',existing:{vehicleNumber:'MH12 AB 1234'},
   vehicleNumber:'mh12ab1234',expectedVehicle:'MH12 AB 1234'
  },
  {
   label:'Policy Number',existing:{vehicleNumber:'UP14GT0300',insurance:{number:'Policy ABC'}},
   vehicleNumber:'MH12AB1234',field:'insuranceNumber',value:' policy   abc ',fileField:'insuranceFile',
   expectedVehicle:'UP14GT0300'
  },
  {
   label:'Permit Number',existing:{vehicleNumber:'UP14GT0300',nationalPermit:{number:'Permit 55'}},
   vehicleNumber:'MH12AB1234',field:'statePermitNumber',value:'permit55',fileField:'statePermitFile',
   expectedVehicle:'UP14GT0300'
  },
  {
   label:'Receipt Number',existing:{vehicleNumber:'UP14GT0300',tax:{receiptNumber:'Receipt 88'}},
   vehicleNumber:'MH12AB1234',field:'taxReceiptNumber',value:' receipt88 ',fileField:'taxFile',
   expectedVehicle:'UP14GT0300'
  },
  {
   label:'Application Number',existing:{vehicleNumber:'UP14GT0300',tax:{number:'App 77'}},
   vehicleNumber:'MH12AB1234',field:'taxNumber',value:'app77',fileField:'taxFile',
   expectedVehicle:'UP14GT0300'
  }
 ];
 for(const scenario of cases){
  let createCalled=false;
  const models={VehicleDocument:{
   find:findRecords([scenario.existing]),
   create:async payload=>(createCalled=true,{_id:'new-vehicle-id',...payload})
  }};
  await withRouter(models,async url=>{
   const form=new FormData();
   form.append('vehicleNumber',scenario.vehicleNumber);
   if(scenario.field)form.append(scenario.field,scenario.value);
   if(scenario.fileField)appendDocumentFile(form,scenario.fileField);
   const response=await fetch(`${url}/vehicle-documents`,{method:'POST',body:form});
   assert.equal(response.status,409,scenario.label);
   assert.equal((await response.json()).error,`Duplicate entry: this ${scenario.label} already exists for vehicle ${scenario.expectedVehicle}.`);
   assert.equal(createCalled,false);
  },{memoryStorage:true});
 }
});

test('updates Tax Receipt No. and preserves it when older clients omit it',async()=>{
 let version;
 const versions=[{
  _id:'old-version-id',ownerType:'vehicle',ownerId:'vehicle-id',certificateType:'tax',
  number:'APP-123',validFrom:null,validTo:null,fileName:'old-certificate.pdf',mimeType:'application/pdf',
  storage:'data',dataUrl:'data:application/pdf;base64,b2xk',uploadedBy:'old-user',uploadedByName:'Previous User',
  uploadDate:new Date('2026-01-01T00:00:00Z')
 }];
 const document={
  _id:'vehicle-id',
  vehicleNumber:'MH12AB1234',
  chassisNumber:'',
  engineNumber:'',
  fuelType:'',
  unladenWeightKgs:null,
  ladenGvWeightKgs:null,
  tax:{number:'APP-123',receiptNumber:'RCPT-OLD',validFrom:null,validTo:null,latestVersion:'old-version-id'},
  save:async()=>{}
 };
 const existingRecords=[document];
 const models={
  VehicleDocument:{find:findRecords(existingRecords),findById:async()=>document,updateOne:async()=>{}},
  DocumentVersion:{
   create:async payload=>{
    version={_id:'version-id',...payload};
    versions.push(version);
    return version;
   },
   findById:()=>({lean:async()=>version}),
   find:query=>({sort:()=>({lean:async()=>versions.filter(item=>
    Object.entries(query).every(([key,value])=>String(item[key])===String(value))
   )})})
  }
 };
 await withRouter(models,async url=>{
  const update=async({includeReceipt=false,includeFile=false,validFrom='',validTo=''}={})=>{
   const form=new FormData();
   form.append('certificateType','tax');
   form.append('number','APP-123');
   if(includeReceipt)form.append('taxReceiptNumber','RCPT-456');
   form.append('validFrom',validFrom);
   form.append('validTo',validTo);
   form.append('fuelType','');
   form.append('unladenWeightKgs','');
   form.append('ladenGvWeightKgs','');
   if(includeFile)appendDocumentFile(form);
   return fetch(`${url}/vehicle-documents/${document._id}`,{method:'PUT',body:form});
  };
  const unchanged=await update();
  assert.equal(unchanged.status,200);
  const blocked=await update({includeReceipt:true,validFrom:'12/14/2026',validTo:'01/05/2027'});
  assert.equal(blocked.status,400);
  assert.match((await blocked.json()).error,/Please upload the document for this change/);

  const updated=await update({includeReceipt:true,includeFile:true,validFrom:'12/14/2026',validTo:'01/05/2027'});
  assert.equal(updated.status,200);
  const updatedBody=await updated.json();
  assert.equal(updatedBody.tax.receiptNumber,'RCPT-456');
  assert.equal(updatedBody.tax.validFrom,'2026-12-13T18:30:00.000Z');
  assert.equal(version.certificateType,'tax');
  const legacyUpdate=await update({validFrom:'12/14/2026',validTo:'01/05/2027'});
  assert.equal(legacyUpdate.status,200);
  assert.equal((await legacyUpdate.json()).tax.receiptNumber,'RCPT-456');
  const history=await fetch(`${url}/document-history?ownerType=vehicle&ownerId=${document._id}`);
  assert.equal(history.status,200);
  const historyItems=(await history.json()).items;
  assert.equal(historyItems.length,2);
  assert.deepEqual(historyItems.map(item=>item._id),['old-version-id','version-id']);
  const view=await fetch(`${url}/files/version-id`);
  assert.equal(view.headers.get('content-disposition'),'inline; filename="certificate.pdf"');
  assert.equal(await view.text(),'certificate');
  const download=await fetch(`${url}/files/version-id?download=1`);
  assert.equal(download.headers.get('content-disposition'),'attachment; filename="certificate.pdf"');
  assert.equal(await download.text(),'certificate');
  existingRecords.push({_id:'duplicate-vehicle-id',vehicleNumber:'MH14CD5678',tax:{number:' app-123 '}});
  const duplicateUpdate=await update();
  const duplicateBody=await duplicateUpdate.json();
  assert.equal(duplicateUpdate.status,409,JSON.stringify(duplicateBody));
  assert.equal(duplicateBody.error,'Duplicate entry: this Application Number already exists for vehicle MH14CD5678.');
 },{memoryStorage:true});
});

test('Tax schema supports Receipt No. without adding it to other certificate types',()=>{
 const taxSchema=VehicleDocument.schema.path('tax').schema;
 assert.equal(taxSchema.path('receiptNumber').instance,'String');
 const registrationSchema=VehicleDocument.schema.path('registration').schema;
 assert.equal(registrationSchema.path('receiptNumber'),undefined);
});

test('registry date parser accepts exact dates and rejects malformed or impossible dates',()=>{
 for(const validDate of ['12/14/2026','01/05/2027','02/29/2024','2026-12-14']){
  assert.equal(parseRegistryDate(validDate).valid,true,validDate);
 }
 for(const invalidDate of ['1/14/2026','12/5/2026','12/14/20266','13/14/2026','02/30/2026','02/29/2026','2026-02-30']){
  assert.equal(parseRegistryDate(invalidDate).valid,false,invalidDate);
 }
 assert.equal(parseRegistryDate('12/14/2026').date.toISOString(),'2026-12-13T18:30:00.000Z');
});

test('registry date ranges reject incomplete and reversed dates',()=>{
 assert.equal(parseRegistryDatePair('12/14/2026','01/05/2027').values.validTo.toISOString(),'2027-01-04T18:30:00.000Z');
 assert.match(parseRegistryDatePair('12/14/2026','').error,/both Valid From and Valid To/);
 assert.match(parseRegistryDatePair('01/05/2027','12/14/2026').error,/after Valid From/);
 assert.match(parseRegistryDatePair('12/14/2026','12/14/2026').error,/after Valid From/);
 assert.equal(parseRegistryDatePair('12/14/2026','12/14/2026',{allowSameDate:true}).values.validFrom.toISOString(),'2026-12-13T18:30:00.000Z');
});

test('history edits require increasing validity dates and an uploaded document',async()=>{
 let version,saveCalled=false;
 const document={
  _id:'vehicle-id',vehicleNumber:'MH12AB1234',
  insurance:{number:'POL-1',validFrom:null,validTo:null},
  save:async()=>{saveCalled=true}
 };
 const models={
  VehicleDocument:{find:findRecords([document]),findById:async()=>document,updateOne:async()=>{}},
  DocumentVersion:{create:async payload=>(version={_id:'new-version-id',...payload})}
 };
 await withRouter(models,async url=>{
  const makeForm=(includeFile,renewal=false,validTo='01/05/2027')=>{
   const form=new FormData();
   form.append('certificateType','insurance');
   form.append('number','POL-1');
   form.append('validFrom','12/14/2026');
   form.append('validTo',validTo);
   form.append('historyEdit','true');
   if(renewal)form.append('renewal','true');
   if(includeFile)appendDocumentFile(form);
   return form;
  };
  const sameDay=await fetch(`${url}/vehicle-documents/${document._id}`,{method:'PUT',body:makeForm(true,false,'12/14/2026')});
  assert.equal(sameDay.status,400);
  assert.match((await sameDay.json()).error,/Valid To must be after Valid From/);
  assert.equal(saveCalled,false);

  const missingFile=await fetch(`${url}/vehicle-documents/${document._id}`,{method:'PUT',body:makeForm(false)});
  assert.equal(missingFile.status,400);
  assert.match((await missingFile.json()).error,/Please upload the document for this change/);
  assert.equal(saveCalled,false);

  const saved=await fetch(`${url}/vehicle-documents/${document._id}`,{method:'PUT',body:makeForm(true)});
  assert.equal(saved.status,200);
  assert.equal(document.insurance.validFrom.toISOString(),'2026-12-13T18:30:00.000Z');
  assert.equal(document.insurance.validTo.toISOString(),'2027-01-04T18:30:00.000Z');
  assert.equal(version.number,'POL-1');
  const missingRenewalFile=await fetch(`${url}/vehicle-documents/${document._id}`,{method:'PUT',body:makeForm(false,true)});
  assert.equal(missingRenewalFile.status,400);
  assert.match((await missingRenewalFile.json()).error,/Please upload the new certificate/);
 },{memoryStorage:true});
});

test('renewal stores a new version, preserves the old file, and clears only that expiry',async()=>{
 const soonFrom=dateInputOffset(-30),soonTo=dateInputOffset(5),renewedTo=dateInputOffset(365);
 const oldVersion={
  _id:'old-insurance-version',ownerType:'vehicle',ownerId:'vehicle-id',certificateType:'insurance',
  number:'POL-1',validFrom:parseRegistryDate(soonFrom).date,validTo:parseRegistryDate(soonTo).date,
  fileName:'old-certificate.pdf',mimeType:'application/pdf',storage:'data',
  dataUrl:`data:application/pdf;base64,${Buffer.from('old-certificate').toString('base64')}`,
  uploadedBy:'old-user',uploadedByName:'Previous User',uploadDate:new Date('2026-01-01T00:00:00Z')
 };
 const document={
  _id:'vehicle-id',vehicleNumber:'MH12AB1234',
  insurance:{number:'POL-1',validFrom:oldVersion.validFrom,validTo:oldVersion.validTo,latestVersion:oldVersion._id},
  tax:{number:'APP-1',validFrom:parseRegistryDate(soonFrom).date,validTo:parseRegistryDate(soonTo).date},
  save:async()=>{}
 };
 const versions=[oldVersion],extendedEvents=[];
 const models={
  VehicleDocument:{
   find:findRecords([document]),findById:async()=>document,
   updateOne:async(_filter,update)=>{document.insurance.latestVersion=update.$set['insurance.latestVersion'];}
  },
  DocumentVersion:{
   create:async payload=>{
    const version={_id:'new-insurance-version',...payload};
    versions.push(version);
    return version;
   },
   find:query=>({sort:()=>({lean:async()=>versions.filter(version=>
    Object.entries(query).every(([key,value])=>String(version[key])===String(value))
   )})}),
   findById:id=>({lean:async()=>versions.find(version=>String(version._id)===String(id))})
  },
  DriverRegister:{find:findRecords([])},
  NotificationEvent:{
   create:async event=>{extendedEvents.push(event);},
   find:()=>({sort:()=>({lean:async()=>extendedEvents})})
  }
 };
 await withRouter(models,async url=>{
  const form=new FormData();
  form.append('certificateType','insurance');
  form.append('number','POL-1');
  form.append('validFrom',soonFrom);
  form.append('validTo',renewedTo);
  form.append('historyEdit','true');
  form.append('renewal','true');
  appendDocumentFile(form);
  const updated=await fetch(`${url}/vehicle-documents/${document._id}`,{method:'PUT',body:form});
  assert.equal(updated.status,200);
  assert.equal(document.insurance.validTo.toISOString(),parseRegistryDate(renewedTo).date.toISOString());
  assert.equal(versions.length,2);
  assert.equal(versions[0].fileName,'old-certificate.pdf');

  const history=await fetch(`${url}/document-history?ownerType=vehicle&ownerId=${document._id}&certificateType=insurance`);
  assert.equal((await history.json()).items.length,2);
  const oldFile=await fetch(`${url}/files/${oldVersion._id}`);
  assert.equal(await oldFile.text(),'old-certificate');
  const newFile=await fetch(`${url}/files/new-insurance-version`);
  assert.equal(await newFile.text(),'certificate');

  const notifications=await fetch(`${url}/notifications`);
  const notificationItems=(await notifications.json()).items;
  assert.deepEqual(notificationItems.filter(item=>item.kind!=='extended').map(item=>item.certificateType),['tax']);
 },{memoryStorage:true});
});

test('Driver Register add and edit store MM/DD/YYYY dates without shifting calendar days',async()=>{
 let driver,version;
 const models={
  DriverRegister:{
   create:async payload=>(driver={_id:'driver-id',...payload,save:async()=>{}}),
   findById:async()=>driver,
   find:()=>({lean:async()=>driver?[driver]:[]}),
   updateOne:async()=>{}
  },
  DocumentVersion:{create:async payload=>(version={_id:'driver-version-id',...payload})}
 };
 await withRouter(models,async url=>{
  const addForm=new FormData();
  addForm.append('fullName','Test Driver');
  addForm.append('dob','02/29/2024');
  addForm.append('drivingLicenceNumber','DL-123');
  addForm.append('transportValidFrom','01/05/2027');
  addForm.append('transportValidTo','12/14/2027');
  appendDocumentFile(addForm);
  const added=await fetch(`${url}/drivers`,{method:'POST',body:addForm});
  assert.equal(added.status,201);
  assert.equal(driver.dob.toISOString(),'2024-02-28T18:30:00.000Z');
  assert.equal(driver.transport.validFrom.toISOString(),'2027-01-04T18:30:00.000Z');

  const createUpdateForm=includeFile=>{
   const form=new FormData();
   form.append('dob','12/14/2026');
   form.append('licenceType','Transport');
   form.append('validFrom','12/14/2026');
   form.append('validTo','01/05/2027');
   if(includeFile)appendDocumentFile(form);
   return form;
  };
  const blocked=await fetch(`${url}/drivers/driver-id`,{method:'PUT',body:createUpdateForm(false)});
  assert.equal(blocked.status,400);
  assert.match((await blocked.json()).error,/Please upload the document for this change/);
  const updated=await fetch(`${url}/drivers/driver-id`,{method:'PUT',body:createUpdateForm(true)});
  assert.equal(updated.status,200);
  assert.equal(driver.dob.toISOString(),'2026-12-13T18:30:00.000Z');
  assert.equal(driver.transport.validTo.toISOString(),'2027-01-04T18:30:00.000Z');
  assert.equal(version.certificateType,'transport');
 },{memoryStorage:true});
});

test('requires a driver document for populated sections and allows unchanged legacy records to save',async()=>{
 let createCalled=false,saveCalled=false;
 const driver={
  _id:'legacy-driver-id',
  fullName:'Legacy Driver',
  dob:new Date('1990-01-02T00:00:00+05:30'),
  drivingLicenceNumber:'DL-OLD',
  transport:{validFrom:new Date('2026-01-01T00:00:00+05:30'),validTo:new Date('2027-01-01T00:00:00+05:30')},
  save:async()=>{saveCalled=true}
 };
 const models={DriverRegister:{
  create:async()=>{createCalled=true;return driver},
  findById:async()=>driver,
  find:findRecords([driver])
 }};
 await withRouter(models,async url=>{
  const missingFileForm=new FormData();
  missingFileForm.append('fullName','New Driver');
  missingFileForm.append('dob','01/02/1990');
  missingFileForm.append('drivingLicenceNumber','DL-NEW');
  const missingFile=await fetch(`${url}/drivers`,{method:'POST',body:missingFileForm});
  assert.equal(missingFile.status,400);
  assert.match((await missingFile.json()).error,/Please upload the driver document/);
  assert.equal(createCalled,false);

  const unchangedForm=new FormData();
  unchangedForm.append('fullName','Legacy Driver');
  unchangedForm.append('dob','01/02/1990');
  unchangedForm.append('drivingLicenceNumber','DL-OLD');
  unchangedForm.append('licenceType','Transport');
  unchangedForm.append('validFrom','01/01/2026');
  unchangedForm.append('validTo','01/01/2027');
  const unchanged=await fetch(`${url}/drivers/legacy-driver-id`,{method:'PUT',body:unchangedForm});
  assert.equal(unchanged.status,200);
  assert.equal(saveCalled,true);
 });
});

test('rejects duplicate Driver Register DL numbers on create and edit',async()=>{
 let createCalled=false,saveCalled=false;
 const existing={_id:'existing-driver-id',fullName:'Existing Driver',drivingLicenceNumber:' DL 123 '};
 const editing={
  _id:'editing-driver-id',fullName:'Editing Driver',drivingLicenceNumber:'DL-OLD',
  transport:{validFrom:null,validTo:null},save:async()=>{saveCalled=true}
 };
 const models={DriverRegister:{
  create:async()=>{createCalled=true;return editing},
  findById:async()=>editing,
  find:findRecords([existing,editing])
 }};
 await withRouter(models,async url=>{
  const addForm=new FormData();
  addForm.append('fullName','New Driver');
  addForm.append('dob','01/02/1990');
  addForm.append('drivingLicenceNumber','dl 123');
  appendDocumentFile(addForm);
  const addResponse=await fetch(`${url}/drivers`,{method:'POST',body:addForm});
  assert.equal(addResponse.status,409);
  assert.equal((await addResponse.json()).error,'Duplicate entry: this DL Number already exists for driver Existing Driver.');
  assert.equal(createCalled,false);

  const updateForm=new FormData();
  updateForm.append('licenceType','Transport');
  updateForm.append('drivingLicenceNumber','dl123');
  const updateResponse=await fetch(`${url}/drivers/editing-driver-id`,{method:'PUT',body:updateForm});
  assert.equal(updateResponse.status,409);
  assert.equal((await updateResponse.json()).error,'Duplicate entry: this DL Number already exists for driver Existing Driver.');
  assert.equal(saveCalled,false);
 },{memoryStorage:true});
});

test('requires Administrator role for document history deletion',async()=>{
 let findByIdCalled=false,deleteCalled=false;
 const version={
  _id:'history-version-id',ownerType:'vehicle',ownerId:'vehicle-id',certificateType:'tax',
  storage:'data',deleteOne:async()=>{deleteCalled=true}
 };
 const models={
  DocumentVersion:{findById:async()=>{findByIdCalled=true;return version}},
  VehicleDocument:{updateOne:async()=>{}}
 };
 const requireAdmin=(req,res,next)=>req.user.isAdmin
  ?next()
  :res.status(403).json({error:'Admin access required'});
 await withRouter(models,async url=>{
  const response=await fetch(`${url}/document-history/${version._id}`,{
   method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmText:'Delete'})
  });
  assert.equal(response.status,403);
  assert.equal((await response.json()).error,'Admin access required');
  assert.equal(findByIdCalled,false);
  assert.equal(deleteCalled,false);
 },{requireAdmin});
 await withRouter(models,async url=>{
  const response=await fetch(`${url}/document-history/${version._id}`,{
   method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmText:'Delete'})
  });
  assert.equal(response.status,200);
  assert.equal((await response.json()).ok,true);
  assert.equal(deleteCalled,true);
 },{requireAdmin,isAdmin:true});
});
