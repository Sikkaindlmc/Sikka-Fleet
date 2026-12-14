const express = require('express');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const {validateVehicleRegistration,VEHICLE_REGISTRATION_ERROR}=require('../services/vehicleRegistration');
const {parseRegistryDate,parseRegistryDatePair,sameRegistryDate}=require('../services/vehicleRegistryDate');
const {DocumentExtractionError,extractVehicleDocument}=require('../services/vehicleDocumentExtractionService');

function documentFileFilter(_req,file,cb) {
 if (['application/pdf','image/jpeg','image/png'].includes(file.mimetype)) cb(null,true);
 else cb(new Error('Invalid file type. Only PDF, JPG, JPEG and PNG files are allowed.'));
}

const CERTIFICATE_FIELDS={
 registration:'Registration',
 insurance:'Insurance',
 fitness:'Fitness',
 statePermit:'State Permit',
 nationalPermit:'National Permit',
 tax:'Tax',
 puc:'PUC'
};

function createVehicleRegistryRouter({models,auth,permission,requireAdmin,audit,documentExtractor=extractVehicleDocument}) {
 const router=express.Router();
 const uploadDirectory=path.join(__dirname,'..','uploads');
 if(process.env.VERCEL!=='1')fs.mkdirSync(uploadDirectory,{recursive:true});
 const storage=process.env.VERCEL==='1'
  ?multer.memoryStorage()
  :multer.diskStorage({destination:(req,file,cb)=>cb(null,uploadDirectory),filename:(req,file,cb)=>{
   cb(null,`${Date.now()}-${file.originalname.replace(/[^a-z0-9._-]/gi,'_')}`);
  }});
 const upload=multer({
  storage,
  limits:{fileSize:4*1024*1024},
  fileFilter:documentFileFilter
 });
 const vehicleDocumentUpload=multer({
  storage,
  limits:{fileSize:10*1024*1024},
  fileFilter:documentFileFilter
 });
 const extractionUpload=multer({
  storage:multer.memoryStorage(),
  limits:{fileSize:10*1024*1024},
  fileFilter:documentFileFilter
 });
 const extractionLimiter=rateLimit({
  windowMs:60*1000,max:12,standardHeaders:true,legacyHeaders:false,
  keyGenerator:req=>String(req.user.sub),
  handler:(_req,res)=>res.status(429).json({
   code:'rate_limited',error:'Too many document read requests. Please try again in a minute.'
  })
 });
 const viewVehicle=permission('Vehicle Registry','view');
 const editVehicle=permission('Vehicle Registry','edit');

 function saveUploadedFile(file) {
  if (!file) return null;
  if (file.buffer) {
   return {storage:'data',fileName:file.originalname,mimeType:file.mimetype,fileSize:file.size,
    dataUrl:`data:${file.mimetype};base64,${file.buffer.toString('base64')}`,filePath:''};
  }
  return {storage:'disk',fileName:file.originalname,mimeType:file.mimetype,fileSize:file.size,
   filePath:`/uploads/${file.filename}`,dataUrl:''};
 }

 function vehicleWeightDetails(body) {
  const fuelType=String(body.fuelType||'');
  if (!['','Diesel','Petrol','CNG','Electric'].includes(fuelType)) {
   return {error:'Select a valid fuel type.'};
  }
  const parseWeight=(value,label)=>{
   if (value==null||String(value).trim()==='') return {value:null};
   const number=Number(value);
   if (!Number.isFinite(number)||number<=0) return {error:`${label} must be a positive number.`};
   return {value:number};
  };
  const unladen=parseWeight(body.unladenWeightKgs,'Unladen Weight');
  if (unladen.error) return unladen;
  const laden=parseWeight(body.ladenGvWeightKgs,'Laden/GV Weight');
  if (laden.error) return laden;
  if (unladen.value!==null&&laden.value!==null&&laden.value<=unladen.value) {
   return {error:'Laden/GV Weight must be greater than Unladen Weight.'};
  }
  return {values:{
   fuelType,
   unladenWeightKgs:unladen.value,
   ladenGvWeightKgs:laden.value,
   netPassingWeightMt:unladen.value===null||laden.value===null?null:(laden.value-unladen.value)/1000
  }};
 }

 async function createVersion(ownerType,ownerId,certificateType,fields,file,req,userName) {
  if (!file) return null;
  const stored=saveUploadedFile(file);
  const filePrefix=file.fieldname.endsWith('File')?file.fieldname.slice(0,-4):'';
  const originalSize=filePrefix?req.body[`${filePrefix}OriginalSize`]:req.body.originalSize;
  const sizeMessage=filePrefix?req.body[`${filePrefix}SizeMessage`]:req.body.sizeMessage;
  return models.DocumentVersion.create({
   ownerType,ownerId,certificateType,...fields,...stored,
   originalSize:Number(originalSize||stored.fileSize),
   sizeMessage:String(sizeMessage||''),
   uploadedBy:req.user.sub,uploadedByName:userName,uploadDate:new Date()
  });
 }

 function indiaRemaining(validTo) {
  if (!validTo) return null;
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'})
   .formatToParts(new Date());
  const values=Object.fromEntries(parts.filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
  const today=Date.UTC(Number(values.year),Number(values.month)-1,Number(values.day));
  const dateParts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'})
   .formatToParts(new Date(validTo));
  const dateValues=Object.fromEntries(dateParts.filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
  const to=Date.UTC(Number(dateValues.year),Number(dateValues.month)-1,Number(dateValues.day));
  return Math.round((to-today)/86400000);
 }

 function dateLabel(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric'})
   .format(new Date(value)).replace(/ /g,'-');
 }

 function certificateStatus(validTo) {
  const remaining=indiaRemaining(validTo);
  if (remaining===null) return null;
  if (remaining<0) return {remaining,expired:true};
  if (remaining<=30) return {remaining,expiring:true};
  return null;
 }

 function normalizeDuplicateValue(value) {
  return String(value??'').replace(/\s/g,'').toUpperCase();
 }

 async function findVehicleDocumentDuplicate(checks,excludeId) {
  const populatedChecks=checks.filter(check=>normalizeDuplicateValue(check.value));
  if (!populatedChecks.length) return null;
  const records=await models.VehicleDocument.find({},{
   vehicleNumber:1,insurance:1,statePermit:1,nationalPermit:1,tax:1,puc:1
  }).lean();
  const valuesByField={
   vehicleNumber:record=>[record.vehicleNumber],
   policyNumber:record=>[record.insurance?.number],
   permitNumber:record=>[record.statePermit?.number,record.nationalPermit?.number],
   receiptNumber:record=>[record.tax?.receiptNumber],
   applicationNumber:record=>[record.tax?.number],
   pucNumber:record=>[record.puc?.number]
  };
  const labels={
   vehicleNumber:'Vehicle Number',policyNumber:'Policy Number',permitNumber:'Permit Number',
   receiptNumber:'Receipt Number',applicationNumber:'Application Number',pucNumber:'PUC Certificate Number'
  };
  for (const check of populatedChecks) {
   const normalized=normalizeDuplicateValue(check.value);
   const duplicate=records.find(record=>
    !(excludeId!=null&&String(record._id)===String(excludeId))
    &&(valuesByField[check.field]?.(record)||[]).some(value=>normalizeDuplicateValue(value)===normalized)
   );
   if (duplicate) return `Duplicate entry: this ${labels[check.field]} already exists for vehicle ${duplicate.vehicleNumber}.`;
  }
  return null;
 }

 async function findDriverDuplicate(value,excludeId) {
  const normalized=normalizeDuplicateValue(value);
  if (!normalized) return null;
  const drivers=await models.DriverRegister.find({},{
   fullName:1,drivingLicenceNumber:1
  }).lean();
  const duplicate=drivers.find(driver=>
   !(excludeId!=null&&String(driver._id)===String(excludeId))
   &&normalizeDuplicateValue(driver.drivingLicenceNumber)===normalized
  );
  return duplicate?`Duplicate entry: this DL Number already exists for driver ${duplicate.fullName||duplicate.drivingLicenceNumber}.`:null;
 }

 router.get('/vehicle-documents',auth,viewVehicle,async(req,res)=>{
  const items=await models.VehicleDocument.find({}).sort({vehicleNumber:1}).lean();
  res.json({items});
 });

 router.post('/extract-document',auth,editVehicle,extractionLimiter,extractionUpload.single('file'),async(req,res)=>{
 try {
  const vehicleCheck=validateVehicleRegistration(req.body.vehicleNumber);
  let vehicleContext={
   vehicleNumber:vehicleCheck.valid?vehicleCheck.normalized:String(req.body.vehicleNumber||'').trim(),
   chassisNumber:String(req.body.masterChassisNumber||'').trim(),
   engineNumber:String(req.body.masterEngineNumber||'').trim()
  };
  if (vehicleCheck.valid&&models.VehicleDocument&&typeof models.VehicleDocument.findOne==='function') {
   const existing=await models.VehicleDocument.findOne({vehicleNumber:vehicleCheck.normalized}).lean();
   if (existing) {
    vehicleContext={
     vehicleNumber:existing.vehicleNumber,
     chassisNumber:existing.chassisNumber||vehicleContext.chassisNumber,
     engineNumber:existing.engineNumber||vehicleContext.engineNumber
    };
   }
  }
  const result=await documentExtractor({
   file:req.file,documentType:req.body.documentType,vehicleContext
  });
  res.json(result);
 } catch (error) {
  if (error instanceof DocumentExtractionError) {
   return res.status(error.status).json({code:error.code,error:error.message});
  }
  console.error('[Vehicle Registry] document extraction failed',{
   message:error.message,documentType:String(req.body.documentType||'')
  });
  res.status(502).json({
   code:'extraction_failed',error:'Could not read the document. Please fill the details manually.'
  });
 }
 });

 router.post('/vehicle-documents',auth,editVehicle,vehicleDocumentUpload.any(),async(req,res)=>{
  const check=validateVehicleRegistration(req.body.vehicleNumber);
  if (!check.valid) return res.status(400).json({error:VEHICLE_REGISTRATION_ERROR});
  const vehicleNumber=check.normalized;
  const duplicate=await findVehicleDocumentDuplicate([
   {field:'vehicleNumber',value:vehicleNumber},
   {field:'policyNumber',value:req.body.insuranceNumber},
   {field:'permitNumber',value:req.body.statePermitNumber},
   {field:'permitNumber',value:req.body.nationalPermitNumber},
   {field:'receiptNumber',value:req.body.taxReceiptNumber},
   {field:'applicationNumber',value:req.body.taxNumber},
   {field:'pucNumber',value:req.body.pucNumber}
  ]);
  if (duplicate) return res.status(409).json({error:duplicate});
  const vehicleDetails=vehicleWeightDetails(req.body);
  if (vehicleDetails.error) return res.status(400).json({error:vehicleDetails.error});
  const payload={vehicleNumber,chassisNumber:String(req.body.chassisNumber||'').trim(),engineNumber:String(req.body.engineNumber||'').trim(),
   ...vehicleDetails.values,createdBy:req.user.sub,updatedBy:req.user.sub};
  const uploadedFiles=req.files||[];
  for (const [field,label] of Object.entries(CERTIFICATE_FIELDS)) {
   const dates=parseRegistryDatePair(req.body[`${field}ValidFrom`],req.body[`${field}ValidTo`]);
   if (dates.error) return res.status(400).json({error:dates.error});
   const fields={
    number:String(req.body[`${field}Number`]||'').trim(),
    ...dates.values
   };
   if (field==='tax') fields.receiptNumber=String(req.body.taxReceiptNumber||'').trim();
   const file=uploadedFiles.find(item=>item.fieldname===`${field}File`);
   const sectionHasValues=[fields.number,fields.validFrom,fields.validTo,fields.receiptNumber].some(value=>
    value!=null&&String(value).trim()!==''
   );
   const registrationHasValues=field==='registration'
    &&[payload.chassisNumber,payload.engineNumber,payload.unladenWeightKgs,payload.ladenGvWeightKgs]
     .some(value=>value!=null&&String(value).trim()!=='');
   if ((sectionHasValues||registrationHasValues)&&!file) {
    return res.status(400).json({error:`Please upload the ${label} document for this section.`});
   }
   payload[field]=fields;
  }
  const document=await models.VehicleDocument.create(payload);
  for (const [field] of Object.entries(CERTIFICATE_FIELDS)) {
   const file=uploadedFiles.find(item=>item.fieldname===`${field}File`);
   if (!file) continue;
   const fields={
    number:payload[field].number,validFrom:payload[field].validFrom,validTo:payload[field].validTo,
    chassisNumber:payload.chassisNumber,engineNumber:payload.engineNumber
   };
   const version=await createVersion('vehicle',document._id,field,fields,file,req,req.user.fullName);
   await models.VehicleDocument.updateOne({_id:document._id},{$set:{[`${field}.latestVersion`]:version._id}});
  }
  await audit('create_vehicle_documents',req.user.sub,{vehicleNumber},req);
  res.status(201).json(document);
 });

 router.put('/vehicle-documents/:id',auth,editVehicle,vehicleDocumentUpload.single('file'),async(req,res)=>{
  const document=await models.VehicleDocument.findById(req.params.id);
  if (!document) return res.status(404).json({error:'Vehicle document record not found'});
  const certificateTypeAliases={
   'registration':'registration','insurance':'insurance','fitness':'fitness',
   'state permit':'statePermit','statepermit':'statePermit','statePermit':'statePermit',
   'national permit':'nationalPermit','nationalpermit':'nationalPermit','nationalPermit':'nationalPermit',
   'tax':'tax','puc':'puc'
  };
  const raw=String(req.body.certificateType||'');
  const field=certificateTypeAliases[raw]||certificateTypeAliases[raw.toLowerCase()]||raw;
  if (!CERTIFICATE_FIELDS[field]) return res.status(400).json({error:'Invalid certificate type'});
  const dateRangeRequiresStrictOrder=['registration','insurance','statePermit','nationalPermit','tax','puc'].includes(field);
  const dates=parseRegistryDatePair(req.body.validFrom,req.body.validTo,{
   allowSameDate:req.body.historyEdit==='true'&&req.body.renewal!=='true'&&!dateRangeRequiresStrictOrder
  });
  if (dates.error) return res.status(400).json({error:dates.error});
  const fields={
   number:String(req.body.number||req.body[`${field}Number`]||'').trim(),
   ...dates.values
  };
  if (field==='tax') fields.receiptNumber=Object.prototype.hasOwnProperty.call(req.body,'taxReceiptNumber')
   ?String(req.body.taxReceiptNumber||'').trim()
   :String(document.tax?.receiptNumber||'');
  const current=document[field]||{};
  const registrationDetailsChanged=field==='registration'
   &&(String(req.body.chassisNumber||document.chassisNumber||'').trim()!==String(document.chassisNumber||'')
    ||String(req.body.engineNumber||document.engineNumber||'').trim()!==String(document.engineNumber||''));
  const certificateChanged=String(current.number||'')!==fields.number
   ||!sameRegistryDate(current.validFrom,fields.validFrom)
   ||!sameRegistryDate(current.validTo,fields.validTo)
   ||(field==='tax'&&String(current.receiptNumber||'')!==fields.receiptNumber)
   ||registrationDetailsChanged;
  const duplicateChecks=[{field:'vehicleNumber',value:document.vehicleNumber},...(field==='insurance'
   ?[{field:'policyNumber',value:fields.number}]
   :field==='statePermit'||field==='nationalPermit'
    ?[{field:'permitNumber',value:fields.number}]
    :field==='tax'
     ?[{field:'applicationNumber',value:fields.number},{field:'receiptNumber',value:fields.receiptNumber}]
      :field==='puc'
       ?[{field:'pucNumber',value:fields.number}]
     :[])];
  const duplicate=await findVehicleDocumentDuplicate(duplicateChecks,document._id);
  if (duplicate) return res.status(409).json({error:duplicate});
  if (req.body.renewal==='true'&&!req.file) return res.status(400).json({error:'Please upload the new certificate.'});
  if (certificateChanged&&!req.file) return res.status(400).json({error:'Please upload the document for this change.'});
  const hasVehicleDetails=['fuelType','unladenWeightKgs','ladenGvWeightKgs']
   .some(key=>Object.prototype.hasOwnProperty.call(req.body,key));
  if (hasVehicleDetails) {
   const vehicleDetails=vehicleWeightDetails({
    fuelType:Object.prototype.hasOwnProperty.call(req.body,'fuelType')?req.body.fuelType:document.fuelType,
    unladenWeightKgs:Object.prototype.hasOwnProperty.call(req.body,'unladenWeightKgs')?req.body.unladenWeightKgs:document.unladenWeightKgs,
    ladenGvWeightKgs:Object.prototype.hasOwnProperty.call(req.body,'ladenGvWeightKgs')?req.body.ladenGvWeightKgs:document.ladenGvWeightKgs
   });
   if (vehicleDetails.error) return res.status(400).json({error:vehicleDetails.error});
   Object.assign(document,vehicleDetails.values);
  }
  const oldValidTo=document[field]?.validTo;
  document[field]={...fields,latestVersion:document[field]?.latestVersion};
  if (field==='registration') {
   document.chassisNumber=String(req.body.chassisNumber||document.chassisNumber||'').trim();
   document.engineNumber=String(req.body.engineNumber||document.engineNumber||'').trim();
  }
  document.updatedBy=req.user.sub;
  await document.save();
  if (req.file) {
   const versionFields={...fields,chassisNumber:document.chassisNumber,engineNumber:document.engineNumber};
   const version=await createVersion('vehicle',document._id,field,versionFields,req.file,req,req.user.fullName);
   await models.VehicleDocument.updateOne({_id:document._id},{$set:{[`${field}.latestVersion`]:version._id}});
  }
  const oldRemaining=indiaRemaining(oldValidTo);
  const newRemaining=indiaRemaining(fields.validTo);
  if ((oldRemaining!==null&&(oldRemaining<=30||oldRemaining<0)) && newRemaining!==null && newRemaining>30) {
   await models.NotificationEvent.create({
    kind:'extended',targetType:'vehicle',targetId:document._id,targetName:document.vehicleNumber,
    certificateType:field,message:`Vehicle ${document.vehicleNumber} - ${CERTIFICATE_FIELDS[field]} validity extended by ${req.user.fullName}.`,
    extendedBy:req.user.sub,extendedByName:req.user.fullName,seenBy:[]
   });
  }
  await audit('update_vehicle_document',req.user.sub,{vehicleNumber:document.vehicleNumber,certificateType:field},req);
  res.json(document);
 });

 router.delete('/vehicle-documents/:id',auth,editVehicle,requireAdmin,async(req,res)=>{
  if (req.body.confirmText!=='Delete') return res.status(400).json({error:'Type Delete to confirm vehicle document deletion'});
  const document=await models.VehicleDocument.findById(req.params.id);
  if (!document) return res.status(404).json({error:'Vehicle document record not found'});
  const versions=await models.DocumentVersion.find({ownerType:'vehicle',ownerId:document._id}).lean();
  for (const version of versions) if (version.storage==='disk'&&version.filePath) {
   const absolute=path.join(__dirname,'..',version.filePath.replace(/^\/+/,''));
   if (fs.existsSync(absolute))fs.unlinkSync(absolute);
  }
  await models.DocumentVersion.deleteMany({ownerType:'vehicle',ownerId:document._id});
  await models.NotificationEvent.deleteMany({targetType:'vehicle',targetId:document._id});
  await document.deleteOne();
  await audit('delete_vehicle_documents',req.user.sub,{vehicleNumber:document.vehicleNumber},req);
  res.json({ok:true});
 });

 router.get('/drivers',auth,viewVehicle,async(req,res)=>{
  res.json({items:await models.DriverRegister.find({}).sort({fullName:1}).lean()});
 });

 router.post('/drivers',auth,editVehicle,upload.single('file'),async(req,res)=>{
  const transportDates=parseRegistryDatePair(req.body.transportValidFrom,req.body.transportValidTo);
  if (transportDates.error) return res.status(400).json({error:transportDates.error});
  const nonTransportDates=parseRegistryDatePair(req.body.nonTransportValidFrom,req.body.nonTransportValidTo);
  if (nonTransportDates.error) return res.status(400).json({error:nonTransportDates.error});
  const dob=parseRegistryDate(req.body.dob);
  if (!dob.valid||!dob.date) return res.status(400).json({error:'DOB must be a valid MM/DD/YYYY calendar date.'});
  const duplicate=await findDriverDuplicate(req.body.drivingLicenceNumber);
  if (duplicate) return res.status(409).json({error:duplicate});
  const driverSectionHasValues=['fullName','dob','drivingLicenceNumber','transportValidFrom','transportValidTo','nonTransportValidFrom','nonTransportValidTo','licensingAuthority'].some(key=>
   req.body[key]!=null&&String(req.body[key]).trim()!==''
  );
  if (driverSectionHasValues&&!req.file) return res.status(400).json({error:'Please upload the driver document for this section.'});
  const driver=await models.DriverRegister.create({
   fullName:String(req.body.fullName||'').trim(),dob:dob.date,
   drivingLicenceNumber:String(req.body.drivingLicenceNumber||'').trim(),
   transport:{number:String(req.body.transportNumber||req.body.drivingLicenceNumber||'').trim(),...transportDates.values},
   nonTransport:{number:String(req.body.nonTransportNumber||req.body.drivingLicenceNumber||'').trim(),...nonTransportDates.values},
   licensingAuthority:String(req.body.licensingAuthority||'').trim(),
   createdBy:req.user.sub,updatedBy:req.user.sub
  });
  if (req.file) {
   const licenceType=req.body.licenceType||'Transport';
   const field=licenceType==='Transport'?'transport':'nonTransport';
   const fields={number:driver.drivingLicenceNumber,validFrom:driver[field].validFrom,validTo:driver[field].validTo};
   const version=await createVersion('driver',driver._id,field,fields,req.file,req,req.user.fullName);
   await models.DriverRegister.updateOne({_id:driver._id},{$set:{[`${field}.latestVersion`]:version._id}});
  }
  await audit('create_driver_register',req.user.sub,{fullName:driver.fullName},req);
  res.status(201).json(driver);
 });

 router.put('/drivers/:id',auth,editVehicle,upload.single('file'),async(req,res)=>{
  const driver=await models.DriverRegister.findById(req.params.id);
  if (!driver) return res.status(404).json({error:'Driver not found'});
  const licenceType=String(req.body.licenceType||'Transport');
  const field=licenceType==='Transport'?'transport':'nonTransport';
  const dates=parseRegistryDatePair(req.body.validFrom,req.body.validTo);
  if (dates.error) return res.status(400).json({error:dates.error});
  const dob=Object.prototype.hasOwnProperty.call(req.body,'dob')?parseRegistryDate(req.body.dob):null;
  if (dob&&(!dob.valid||!dob.date)) return res.status(400).json({error:'DOB must be a valid MM/DD/YYYY calendar date.'});
  const fields={
   number:String(req.body.drivingLicenceNumber||driver.drivingLicenceNumber||'').trim(),
   ...dates.values
  };
  const changed=String(driver.fullName||'')!==(req.body.fullName===undefined?String(driver.fullName||''):String(req.body.fullName).trim())
   ||(req.body.drivingLicenceNumber!==undefined&&String(req.body.drivingLicenceNumber).trim()!==String(driver.drivingLicenceNumber||''))
   ||(dob&&!sameRegistryDate(driver.dob,dob.date))
   ||fields.number!==String(driver.drivingLicenceNumber||'')
   ||!sameRegistryDate(driver[field]?.validFrom,fields.validFrom)
   ||!sameRegistryDate(driver[field]?.validTo,fields.validTo);
  const duplicate=await findDriverDuplicate(fields.number,driver._id);
  if (duplicate) return res.status(409).json({error:duplicate});
  if (changed&&!req.file) return res.status(400).json({error:'Please upload the document for this change.'});
  const oldValidTo=driver[field]?.validTo;
  if (req.body.fullName!==undefined)driver.fullName=String(req.body.fullName).trim();
  if (req.body.drivingLicenceNumber!==undefined)driver.drivingLicenceNumber=String(req.body.drivingLicenceNumber).trim();
  if (dob)driver.dob=dob.date;
  driver[field]={...fields,latestVersion:driver[field]?.latestVersion};
  driver.updatedBy=req.user.sub;
  await driver.save();
  if (req.file) {
   const version=await createVersion('driver',driver._id,field,fields,req.file,req,req.user.fullName);
   await models.DriverRegister.updateOne({_id:driver._id},{$set:{[`${field}.latestVersion`]:version._id}});
  }
  const oldRemaining=indiaRemaining(oldValidTo),newRemaining=indiaRemaining(fields.validTo);
  if ((oldRemaining!==null&&(oldRemaining<=30||oldRemaining<0))&&newRemaining!==null&&newRemaining>30) {
   await models.NotificationEvent.create({
    kind:'extended',targetType:'driver',targetId:driver._id,targetName:driver.fullName,
    licenceType,certificateType:field,
    message:`Driver ${driver.fullName} - ${licenceType} Licence validity extended by ${req.user.fullName}.`,
    extendedBy:req.user.sub,extendedByName:req.user.fullName,seenBy:[]
   });
  }
  await audit('update_driver_register',req.user.sub,{fullName:driver.fullName,licenceType},req);
  res.json(driver);
 });

 router.delete('/drivers/:id',auth,editVehicle,requireAdmin,async(req,res)=>{
  if (req.body.confirmText!=='Delete') return res.status(400).json({error:'Type Delete to confirm driver deletion'});
  const driver=await models.DriverRegister.findById(req.params.id);
  if (!driver) return res.status(404).json({error:'Driver not found'});
  const versions=await models.DocumentVersion.find({ownerType:'driver',ownerId:driver._id}).lean();
  for (const version of versions) if (version.storage==='disk'&&version.filePath) {
   const absolute=path.join(__dirname,'..',version.filePath.replace(/^\/+/,''));
   if (fs.existsSync(absolute))fs.unlinkSync(absolute);
  }
  await models.DocumentVersion.deleteMany({ownerType:'driver',ownerId:driver._id});
  await models.NotificationEvent.deleteMany({targetType:'driver',targetId:driver._id});
  await driver.deleteOne();
  await audit('delete_driver_register',req.user.sub,{fullName:driver.fullName},req);
  res.json({ok:true});
 });

 router.get('/document-history',auth,viewVehicle,async(req,res)=>{
  const ownerType=req.query.ownerType,ownerId=req.query.ownerId,certificateType=req.query.certificateType;
  if (!['vehicle','driver'].includes(ownerType)||!ownerId) return res.status(400).json({error:'Invalid history request'});
  const query={ownerType,ownerId};
  if (certificateType)query.certificateType=certificateType;
  const items=await models.DocumentVersion.find(query).sort({uploadDate:-1}).lean();
  res.json({items});
 });

 router.get('/files/:id',auth,viewVehicle,async(req,res)=>{
  const version=await models.DocumentVersion.findById(req.params.id).lean();
  if (!version) return res.status(404).json({error:'Document file not found'});
  res.set('Content-Type',version.mimeType||'application/octet-stream');
  const disposition=req.query.download==='1'?'attachment':'inline';
  res.set('Content-Disposition',`${disposition}; filename="${String(version.fileName||'document').replace(/["\\\r\n]/g,'_')}"`);
  res.set('X-Content-Type-Options','nosniff');
  if (version.storage==='data'&&version.dataUrl) {
   const encoded=version.dataUrl.slice(version.dataUrl.indexOf(',')+1);
   return res.send(Buffer.from(encoded,'base64'));
  }
  const filename=path.basename(version.filePath||'');
  if (!filename) return res.status(404).json({error:'Document file not found'});
  return res.sendFile(path.join(uploadDirectory,filename),error=>{
   if (error&&!res.headersSent)res.status(error.statusCode||404).json({error:'Document file not found'});
  });
 });

 router.delete('/document-history/:id',auth,requireAdmin,async(req,res)=>{
  if (req.body.confirmText!=='Delete') return res.status(400).json({error:'Type Delete to confirm document version deletion'});
  const version=await models.DocumentVersion.findById(req.params.id);
  if (!version) return res.status(404).json({error:'Document version not found'});
  if (version.storage==='disk'&&version.filePath) {
   const absolute=path.join(__dirname,'..',version.filePath.replace(/^\/+/,''));
   if (fs.existsSync(absolute))fs.unlinkSync(absolute);
  }
  await version.deleteOne();
  if (version.ownerType==='vehicle') {
   await models.VehicleDocument.updateOne(
    {_id:version.ownerId,[`${version.certificateType}.latestVersion`]:version._id},
    {$unset:{[`${version.certificateType}.latestVersion`]:''}}
   );
  } else {
   await models.DriverRegister.updateOne(
    {_id:version.ownerId,[`${version.certificateType}.latestVersion`]:version._id},
    {$unset:{[`${version.certificateType}.latestVersion`]:''}}
   );
  }
  res.json({ok:true});
 });

 router.get('/notifications',auth,viewVehicle,async(req,res)=>{
  const now=new Date();
  const items=[];
  const vehicles=await models.VehicleDocument.find({}).lean();
  for (const vehicle of vehicles) for (const [field,label] of Object.entries(CERTIFICATE_FIELDS)) {
   const remaining=indiaRemaining(vehicle[field]?.validTo);
   if (remaining===null) continue;
   if (remaining>=-15&&remaining<0) {
    items.push({kind:'expired',targetType:'vehicle',targetId:vehicle._id,targetName:vehicle.vehicleNumber,
     certificateType:field,message:`Vehicle ${vehicle.vehicleNumber} - ${label} is expired on ${dateLabel(vehicle[field].validTo)}.`,
     remaining,expired:true});
   } else if (remaining>=0&&remaining<=30) {
    items.push({kind:'expiring',targetType:'vehicle',targetId:vehicle._id,targetName:vehicle.vehicleNumber,
     certificateType:field,message:`Vehicle ${vehicle.vehicleNumber} - ${label} is expiring on ${dateLabel(vehicle[field].validTo)}. Remaining: ${remaining} days.`,
     remaining,expiring:true});
   }
  }
  const drivers=await models.DriverRegister.find({}).lean();
  for (const driver of drivers) for (const [field,licenceType] of [['transport','Transport'],['nonTransport','Non-Transport']]) {
   const remaining=indiaRemaining(driver[field]?.validTo);
   if (remaining===null) continue;
   if (remaining>=-15&&remaining<0) {
    items.push({kind:'expired',targetType:'driver',targetId:driver._id,targetName:driver.fullName,
     certificateType:field,licenceType,message:`Driver ${driver.fullName} - ${licenceType} Licence is expired on ${dateLabel(driver[field].validTo)}.`,
     remaining,expired:true});
   } else if (remaining>=0&&remaining<=30) {
    items.push({kind:'expiring',targetType:'driver',targetId:driver._id,targetName:driver.fullName,
     certificateType:field,licenceType,message:`Driver ${driver.fullName} - ${licenceType} Licence is expiring on ${dateLabel(driver[field].validTo)}. Remaining: ${remaining} days.`,
     remaining,expiring:true});
   }
  }
  const extended=await models.NotificationEvent.find({kind:'extended',seenBy:{$ne:req.user.sub}}).sort({createdAt:-1}).lean();
  for (const event of extended) items.push({...event,kind:'extended',remaining:999});
  items.sort((a,b)=>{
   if (a.kind==='extended'&&b.kind==='extended') return 0;
   if (a.kind==='extended') return 1;
   if (b.kind==='extended') return -1;
   if (a.expired!==b.expired) return a.expired?-1:1;
   return a.remaining-b.remaining;
  });
  res.json({items});
 });

 router.post('/notifications/seen',auth,viewVehicle,async(req,res)=>{
  await models.NotificationEvent.updateMany({seenBy:{$ne:req.user.sub}},{$addToSet:{seenBy:req.user.sub}});
  res.json({ok:true});
 });

 router.use((error,req,res,next)=>{
  if (error instanceof multer.MulterError) {
   const vehicleDocumentRoute=req.path.startsWith('/vehicle-documents')||req.path==='/extract-document';
   return res.status(400).json({error:error.code==='LIMIT_FILE_SIZE'
    ?`File is too large. Maximum allowed size is ${vehicleDocumentRoute?'10':'4'} MB.`:error.message});
  }
  if (error) return res.status(400).json({error:error.message||'Invalid upload'});
  next();
 });

 return router;
}

module.exports=createVehicleRegistryRouter;
