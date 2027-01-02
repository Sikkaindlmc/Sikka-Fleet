const mongoose = require('mongoose');
const {normalizeVehicleNumber}=require('./services/vehicleIdentity');
const {GPS_PROVIDERS}=require('./services/gpsProviders');

const pagePermissionSchema=new mongoose.Schema({
  view:{type:Boolean,default:false},
  edit:{type:Boolean,default:false},
  tabs:{type:mongoose.Schema.Types.Mixed,default:{}}
},{_id:false});

const permissionSchema = new mongoose.Schema({
  dashboard:{type:pagePermissionSchema,default:()=>({view:true,edit:false})},
  vehicleRegistry:{type:pagePermissionSchema,default:()=>({})},
  plant:{type:pagePermissionSchema,default:()=>({})},
  registryHub:{type:pagePermissionSchema,default:()=>({})},
  tripBoard:{type:pagePermissionSchema,default:()=>({})},
  report:{type:pagePermissionSchema,default:()=>({})},
  gpsTrack:{type:pagePermissionSchema,default:()=>({})},
  users:{type:pagePermissionSchema,default:()=>({})},
  cctv:{type:pagePermissionSchema,default:()=>({})},
  sikkaAi:{type:pagePermissionSchema,default:()=>({})}
},{_id:false});

const userSchema=new mongoose.Schema({
 fullName:{type:String,required:true},username:{type:String,required:true,unique:true,trim:true,lowercase:true},
 passwordHash:{type:String,required:true,select:false},isAdmin:{type:Boolean,default:false},active:{type:Boolean,default:true},
 notificationSettingsAccess:{type:Boolean,default:false},
 permissions:{type:permissionSchema,default:()=>({})},lastLogin:{type:Date},lastSeenAt:{type:Date},failedAttempts:{type:Number,default:0},lockedUntil:{type:Date}
},{timestamps:true});

const vehicleGpsProviderSchema=new mongoose.Schema({
 name:{type:String,enum:GPS_PROVIDERS,required:true},
 vehicleId:mongoose.Schema.Types.Mixed
},{_id:false});

const vehicleSchema=new mongoose.Schema({
 vehicleNumber:{type:String,required:true,unique:true},
 normalizedVehicleNumber:{type:String,required:true},
 fleetType:{type:String,enum:['Own Fleet','Contract Fleet'],required:true},
 gpsLink:{type:String,enum:GPS_PROVIDERS,required:true},
 driver:{type:String,trim:true},
 mobile:{type:String,trim:true},
 plant:{type:String,trim:true},
 createdBy:{type:mongoose.Schema.Types.ObjectId,ref:'User'},
 updatedBy:{type:mongoose.Schema.Types.ObjectId,ref:'User'},
 providerCode:String,
 providerVehicleId:mongoose.Schema.Types.Mixed,vehicleId:mongoose.Schema.Types.Mixed,deviceId:String,imei:String,
 vehicleName:String,vehicleMake:String,vehicleModel:String,fuelType:String,
 gpsProviders:{type:[vehicleGpsProviderSchema],default:[]},
 status:{type:String,enum:['Active','Inactive'],default:'Active'}
},{timestamps:true});
vehicleSchema.pre('validate',function(){
 const normalized=normalizeVehicleNumber(this.vehicleNumber);
 this.vehicleNumber=this.gpsLink==='FleetX'
  ?String(this.vehicleNumber||'').trim().toUpperCase()
  :normalized;
 this.normalizedVehicleNumber=normalized;
});
vehicleSchema.index({normalizedVehicleNumber:1},{unique:true,partialFilterExpression:{normalizedVehicleNumber:{$type:'string'}}});

const plantSchema=new mongoose.Schema({
 code:{type:String,trim:true,uppercase:true},plantId:{type:String,trim:true},name:{type:String,required:true,trim:true},
 address:{type:String,trim:true},lat:{type:Number,required:true},lng:{type:Number,required:true},
 radius:{type:Number,required:true,min:1},status:{type:String,enum:['Active','Inactive'],default:'Active'}
},{timestamps:true});
plantSchema.index({code:1},{unique:true,sparse:true});
plantSchema.index({plantId:1},{unique:true,sparse:true});

const customerSchema=new mongoose.Schema({
 plantCodes:[{type:String,trim:true,uppercase:true}],
 customerCode:{type:String,required:true,trim:true,uppercase:true},
 customerCodeNormalized:{type:String,required:true,trim:true,lowercase:true,index:true},
 customerName:{type:String,required:true,trim:true},
 address:{type:String,trim:true},city:{type:String,required:true,trim:true},
 postalCode:{type:String,required:true,trim:true},mobile:{type:String,trim:true},
 gstin:{type:String,trim:true,uppercase:true},pan:{type:String,trim:true,uppercase:true},
 state:{type:String,trim:true},latitude:Number,longitude:Number,
 active:{type:Boolean,default:true},
 createdBy:{type:mongoose.Schema.Types.ObjectId,ref:'User'},updatedBy:{type:mongoose.Schema.Types.ObjectId,ref:'User'}
},{timestamps:true});
customerSchema.index({customerCode:1},{unique:true});
customerSchema.index({customerCodeNormalized:1},{unique:true});
customerSchema.pre('validate',function(){
 this.customerCode=String(this.customerCode||'').trim().toUpperCase();
 this.customerCodeNormalized=this.customerCode.toLowerCase();
});

const deliveryOrderSchema=new mongoose.Schema({
 number:{type:String,required:true,trim:true},
 dateTime:{type:Date,required:true}
},{_id:false});

const tripSchema=new mongoose.Schema({
 tripId:{type:String,required:true,unique:true,trim:true,uppercase:true},
 tripDateTime:{type:Date,required:true,default:Date.now},
 loadPlants:[{type:String,trim:true}],
 billToParty:{type:String,trim:true},shipToParty:{type:String,trim:true},
 city:{type:String,trim:true},postalCode:{type:String,trim:true},
 vehicleNumber:{type:String,trim:true},driverName:{type:String,trim:true},mobile:{type:String,trim:true},
 deliveryOrders:{type:[deliveryOrderSchema],default:[]},
 cnNumber:{type:String,trim:true},cnDate:{type:Date},
 loadQuantity:{type:Number,default:0},loadWeight:{type:Number,default:0},
 invoiceNumber:{type:String,trim:true},invoiceDate:{type:Date},
 ewaybillNumber:{type:String,trim:true},ewaybillExpiry:{type:Date},assignOdometer:{type:Number},
 status:{type:String,enum:['Assign Trip','Load Status','Transit Status','Delivery Status','Return Plant','e-POD','Closed Trip'],default:'Assign Trip'},
 loadCompleteDateTime:{type:Date},outDateTime:{type:Date},customerReportDateTime:{type:Date},
 deliveredDateTime:{type:Date},plantReportDateTime:{type:Date},tripEndOdometer:{type:Number},
 deliveredQuantity:{type:Number},podShortExcess:{type:Number},podReason:{type:String,trim:true},
 createdBy:{type:mongoose.Schema.Types.ObjectId,ref:'User'},updatedBy:{type:mongoose.Schema.Types.ObjectId,ref:'User'}
},{timestamps:true});

const liveSchema=new mongoose.Schema({
 vehicleNumber:{type:String,required:true,unique:true},
 normalizedVehicleNumber:{type:String,required:true},lat:Number,lng:Number,speed:mongoose.Schema.Types.Mixed,
 ignition:{type:mongoose.Schema.Types.Mixed,default:null},ignitionStatus:{type:String,enum:['ON','OFF','UNKNOWN'],default:'UNKNOWN'},
 gpsTime:Date,syncedAt:Date,provider:{type:String,enum:GPS_PROVIDERS},
 address:String,heading:Number,unregistered:{type:Boolean,default:false},stale:{type:Boolean,default:false},
 lastGoodTime:Date,runningStatus:{type:String,enum:['Moving','Stopped','Idle','Unknown'],default:'Unknown'},
 providerVehicleId:mongoose.Schema.Types.Mixed,vehicleId:mongoose.Schema.Types.Mixed,vehicleName:String,vehicleMake:String,vehicleModel:String,
 fuelType:String,deviceId:String,imei:String,driverName:String,driverNumber:String,
 totalOdometer:mongoose.Schema.Types.Mixed,fuel:mongoose.Schema.Types.Mixed,
 currentStatus:String,lastUpdatedAt:Date,lastStatusTime:Date,providerCode:String,
 providerAttributes:mongoose.Schema.Types.Mixed,vehicleStatus:String,
 readableLocation:String,street:String,plotNumber:String,houseNumber:String,galiNumber:String,road:String,
 building:String,sector:String,nearby:String,nearestLocation:String,nearestLocationCategory:String,
 nearestLocationDistanceMeters:Number,nearbyProvider:String,locality:String,city:String,
 cityOrVillage:String,district:String,division:String,state:String,pincode:String,country:String,
 geocodedAt:Date,addressLat:Number,addressLng:Number,addressIsCurrent:{type:Boolean,default:false},
 addressDistanceKm:Number,
 geocodingProvider:{type:String,enum:['Google','GeoNames','Nominatim','LocationIQ','Geoapify','Provider','Coordinate']}
},{timestamps:true});
liveSchema.pre('validate',function(){
 const normalized=normalizeVehicleNumber(this.vehicleNumber);
 this.vehicleNumber=this.provider==='FleetX'
  ?String(this.vehicleNumber||'').trim().toUpperCase()
  :normalized;
 this.normalizedVehicleNumber=normalized;
});
liveSchema.index({normalizedVehicleNumber:1},{unique:true,partialFilterExpression:{normalizedVehicleNumber:{$type:'string'}}});

const historySchema=new mongoose.Schema({
 vehicle:{type:String,required:true,index:true,set:normalizeVehicleNumber},
 vehicleNumber:{type:String},lat:Number,lng:Number,address:String,
 readableLocation:String,street:String,plotNumber:String,houseNumber:String,galiNumber:String,road:String,
 building:String,sector:String,nearby:String,nearestLocation:String,nearestLocationCategory:String,
 nearestLocationDistanceMeters:Number,nearbyProvider:String,locality:String,city:String,
 cityOrVillage:String,district:String,division:String,state:String,pincode:String,country:String,
 geocodedAt:Date,addressLat:Number,addressLng:Number,addressIsCurrent:{type:Boolean,default:false},
 addressDistanceKm:Number,geocodingProvider:String,
 providerVehicleId:mongoose.Schema.Types.Mixed,vehicleId:mongoose.Schema.Types.Mixed,vehicleName:String,vehicleMake:String,vehicleModel:String,
 fuelType:String,deviceId:String,imei:String,driverName:String,driverNumber:String,
 totalOdometer:mongoose.Schema.Types.Mixed,fuel:mongoose.Schema.Types.Mixed,
 currentStatus:String,lastUpdatedAt:Date,lastStatusTime:Date,providerCode:String,
 providerAttributes:mongoose.Schema.Types.Mixed,vehicleStatus:String,
 speed:mongoose.Schema.Types.Mixed,ignition:mongoose.Schema.Types.Mixed,
 ignitionStatus:{type:String,enum:['ON','OFF','UNKNOWN'],default:'UNKNOWN'},
 gpsTime:{type:Date,index:true},provider:String,syncedAt:{type:Date,default:Date.now}
});
historySchema.pre('validate',function(){
 if(this.vehicleNumber){
  this.vehicleNumber=this.provider==='FleetX'
   ?String(this.vehicleNumber).trim().toUpperCase()
   :normalizeVehicleNumber(this.vehicleNumber);
 }
});
historySchema.index({vehicleNumber:1,gpsTime:1});
historySchema.index({vehicleNumber:1,gpsTime:1,provider:1},{unique:true,sparse:true});

const staySchema=new mongoose.Schema({
 vehicle:{type:String,required:true,index:true,set:normalizeVehicleNumber},
 normalizedVehicleNumber:{type:String,required:true},
 plant:{type:mongoose.Schema.Types.ObjectId,ref:'Plant',required:true},
 entryTime:{type:Date,required:true},exitTime:{type:Date}
});
staySchema.index({exitTime:1});
staySchema.pre('validate',function(){
 const normalized=normalizeVehicleNumber(this.vehicle);
 this.vehicle=normalized;
 this.normalizedVehicleNumber=normalized;
});
staySchema.index(
 {normalizedVehicleNumber:1},
 {unique:true,partialFilterExpression:{exitTime:null,normalizedVehicleNumber:{$type:'string'}}}
);

const planSchema=new mongoose.Schema({
 vehicle:{type:String,required:true,index:true,set:normalizeVehicleNumber},plant:{type:mongoose.Schema.Types.ObjectId,ref:'Plant'},
 planType:{type:String,enum:['Loading','Unloading','Maintenance','Waiting','Other'],required:true},
 remarks:String,expectedDeparture:Date,
 createdBy:{type:String},
 createdByUserId:{type:mongoose.Schema.Types.ObjectId,ref:'User'},createdByName:String,
 updatedByUserId:{type:mongoose.Schema.Types.ObjectId,ref:'User'},updatedByName:String,
 expiresAt:Date
},{timestamps:true});
planSchema.index({expiresAt:1},{expireAfterSeconds:0});

const providerStatusSchema=new mongoose.Schema({
 provider:{type:String,enum:GPS_PROVIDERS,unique:true},status:{type:String,enum:['Connected','Disconnected','Error','Disabled'],default:'Disconnected'},
 lastAttemptTime:Date,lastSuccessTime:Date,lastErrorMessage:String,lastErrorCode:Number,lastErrorTime:Date,vehicleCount:{type:Number,default:0},
 vehiclesReceived:{type:Number,default:0},vehiclesNotResponding:{type:Number,default:0},
 syncErrors:{type:Number,default:0},inactiveVehiclesSkipped:{type:Number,default:0},
 unregisteredRecordsIgnored:{type:Number,default:0},lastRegistrationError:{type:String,default:''},
 apiResponseStatus:Number
},{timestamps:true});
const gpsSettingSchema=new mongoose.Schema({
 provider:{type:String,enum:GPS_PROVIDERS,required:true,unique:true},
 enabled:{type:Boolean,default:true},
 credentialsReference:{type:String,required:true},
 lastSyncStatus:{type:String,enum:['Connected','Disconnected','Error','Disabled'],default:'Disconnected'},
 lastSyncError:{type:String,default:''},
 lastSyncedAt:Date
},{timestamps:true});

const syncLogSchema=new mongoose.Schema({
 type:{type:String,enum:['auto','manual']},startedAt:{type:Date,default:Date.now},finishedAt:Date,
 result:{type:Object},success:{type:Boolean,default:false},
 totalRegisteredVehicles:{type:Number,default:0},successfulVehicles:{type:Number,default:0},
 failedVehicles:{type:Number,default:0},
 status:{type:String,enum:['Success','Failed','Skipped']},
 errorDetails:{type:[mongoose.Schema.Types.Mixed],default:[]}
},{timestamps:true});
syncLogSchema.index({type:1,startedAt:-1});
syncLogSchema.index({success:1,finishedAt:-1});
const cronSyncLogSchema=new mongoose.Schema({
 startedAt:{type:Date,required:true},finishedAt:{type:Date,required:true},
 success:{type:Boolean,required:true},status:{type:String,enum:['success','failed','skipped'],required:true},
 vehiclesFetched:{type:Number,default:0},vehiclesSynced:{type:Number,default:0},
 durationMs:{type:Number,required:true},errorMessage:{type:String,default:''},errorStack:{type:String,default:''}
},{timestamps:true,collection:'syncLogs'});
cronSyncLogSchema.index({startedAt:-1});
const gpsSyncConfigurationSchema=new mongoose.Schema({
 key:{type:String,required:true,unique:true},
 enabled:{type:Boolean,default:true},
 intervalMinutes:{type:Number,default:30},
 lastExecutionAt:Date,nextExecutionAt:Date,lastSuccessfulAt:Date,
 nextRetryAt:Date,retryAttempts:{type:Number,default:0},
 schedulerStatus:{type:String,enum:['starting','running','disabled','error','stopped'],default:'starting'},
 schedulerMode:{type:String,enum:['persistent','external']},
 schedulerHeartbeatAt:Date
},{timestamps:true});
const gpsSyncLockSchema=new mongoose.Schema({
 key:{type:String,required:true,unique:true},
 owner:{type:String,required:true},
 type:{type:String,enum:['auto','manual']},
 lockUntil:{type:Date,required:true},
 startedAt:{type:Date,required:true},acquiredAt:{type:Date}
},{timestamps:true});
const syncStatusSchema=new mongoose.Schema({
 key:{type:String,required:true,unique:true},
 lastSyncAt:Date,lastAttemptAt:Date,lastSuccessfulSyncAt:Date,lastSyncType:{type:String,enum:['AUTO','MANUAL']},
 lastSyncStatus:{type:String,enum:['Successful','Failed','Token error']},
 lastError:{type:String,default:''},lastAutoSyncAt:Date,
 isSyncing:{type:Boolean,default:false},syncStartedAt:Date,
 lastRunAt:Date,lastStatus:{type:String,enum:['running','success','failed','skipped','token_error']},
 lastErrorMessage:{type:String,default:''},syncedCount:{type:Number,default:0},
 skippedCount:{type:Number,default:0},errorCount:{type:Number,default:0},
 triggerSource:{type:String}
},{timestamps:true});
const gpsSyncRunSchema=new mongoose.Schema({
 startedAt:{type:Date,required:true},finishedAt:Date,
 status:{type:String,enum:['running','success','failed','skipped'],required:true},
 lastError:{type:String,default:''},syncedCount:{type:Number,default:0},
 skippedCount:{type:Number,default:0},errorCount:{type:Number,default:0},
 triggerSource:{type:String,required:true}
},{timestamps:true,collection:'gps_sync_runs'});
gpsSyncRunSchema.index({startedAt:-1});
const geocodeRequestSlotSchema=new mongoose.Schema({
 key:{type:String,required:true,unique:true},
 nextAllowedAt:{type:Date,required:true}
},{timestamps:true});

const shareSchema=new mongoose.Schema({
 vehicleNumber:{type:String,required:true,set:normalizeVehicleNumber},token:{type:String,required:true,unique:true},
 expiresAt:{type:Date,required:true},revoked:{type:Boolean,default:false},createdBy:{type:String}
},{timestamps:true});

const appSettingSchema=new mongoose.Schema({key:{type:String,unique:true},value:String},{timestamps:true});
const fleetxAuthTokenSchema=new mongoose.Schema({
 key:{type:String,required:true,unique:true},
 accessToken:{type:String,required:true,select:false},
 refreshToken:{type:String,select:false},
 tokenType:{type:String,default:'bearer'},
 expiresAt:{type:Date,default:null}
},{timestamps:true,collection:'fleetx_auth_tokens'});
const auditSchema=new mongoose.Schema({action:String,user:String,details:Object,ip:String},{timestamps:true});
const geocodeCacheSchema=new mongoose.Schema({
 key:{type:String,required:true,unique:true},
 lat:{type:Number,required:true},
 lng:{type:Number,required:true},
 readableLocation:{type:String},
 baseReadableLocation:String,basePlaceName:String,addressDistanceKm:Number,
 locality:String,plotNumber:String,houseNumber:String,building:String,sector:String,
 nearestLocation:String,nearestLocationCategory:String,nearestLocationDistanceMeters:Number,
 nearbyProvider:String,nearbyFetchedAt:Date,nearbyFailureUntil:Date,division:String,
 city:String,
 cityOrVillage:String,
 district:String,
 state:String,
 pincode:String,
 street:String,
 galiNumber:String,
 road:String,
 nearby:String,
 country:String,
 provider:{type:String,enum:['Google','GeoNames','Nominatim','LocationIQ','Geoapify','Provider','Coordinate']},
 layer2Provider:{type:String,enum:['Nominatim','LocationIQ','Geoapify']},
 geocodedAt:Date,layer2GeocodedAt:Date,layer2FailureUntil:Date,
 failureUntil:Date,
 expiresAt:{type:Date,required:true}
},{timestamps:true});
geocodeCacheSchema.index({expiresAt:1},{expireAfterSeconds:0});
const geoPlaceSchema=new mongoose.Schema({
 key:{type:String,required:true,unique:true},
 countryCode:{type:String,required:true},
 postalCode:{type:String,required:true},
 placeName:{type:String,required:true},
 state:String,stateCode:String,district:String,districtCode:String,
 subdistrict:String,subdistrictCode:String,
 location:{
  type:{type:String,enum:['Point'],required:true},
  coordinates:{type:[Number],required:true}
 },
 accuracy:Number
},{versionKey:false});
geoPlaceSchema.index({location:'2dsphere'});
const geocoderQuotaSchema=new mongoose.Schema({
 key:{type:String,required:true,unique:true},
 count:{type:Number,default:0},
 expiresAt:{type:Date,required:true}
},{versionKey:false});
geocoderQuotaSchema.index({expiresAt:1},{expireAfterSeconds:0});
const sessionSchema=new mongoose.Schema({
 sessionId:{type:String,required:true,unique:true,index:true},
 user:{type:mongoose.Schema.Types.ObjectId,ref:'User',required:true,index:true},
 revoked:{type:Boolean,default:false},
 expiresAt:{type:Date,required:true},
 lastSeenAt:{type:Date,default:Date.now},
 userAgent:String,
 ip:String
},{timestamps:true});
sessionSchema.index({expiresAt:1},{expireAfterSeconds:0});
const sikkaAiChatSchema=new mongoose.Schema({
 userId:{type:mongoose.Schema.Types.ObjectId,ref:'User',required:true,index:true},
 username:{type:String,required:true,index:true},
 userFullName:{type:String,required:true},
 fullName:{type:String,required:true},
 role:{type:String,enum:['admin','user'],required:true},
 sessionId:{type:String,required:true,index:true},
 question:{type:String,required:true},
 answer:{type:mongoose.Schema.Types.Mixed,required:true},
 askedAt:{type:Date,required:true},
 answeredAt:{type:Date,required:true},
 language:{type:String,enum:['en','hi'],default:'en'},
 createdAt:{type:Date,required:true,default:Date.now},
 expireAt:{type:Date,required:true}
},{versionKey:false});
sikkaAiChatSchema.index({expireAt:1},{expireAfterSeconds:0});
sikkaAiChatSchema.index({userId:1,createdAt:-1});
sikkaAiChatSchema.index({createdAt:-1});
sikkaAiChatSchema.index({userId:1,askedAt:-1});
sikkaAiChatSchema.index({askedAt:-1});

const certificateSchema=new mongoose.Schema({
 number:{type:String,default:''},
 validFrom:{type:Date,default:null},
 validTo:{type:Date,default:null},
 latestVersion:{type:mongoose.Schema.Types.ObjectId,ref:'DocumentVersion',default:null}
},{_id:false});

const taxCertificateSchema=new mongoose.Schema({
 number:{type:String,default:''},
 receiptNumber:{type:String,default:''},
 validFrom:{type:Date,default:null},
 validTo:{type:Date,default:null},
 latestVersion:{type:mongoose.Schema.Types.ObjectId,ref:'DocumentVersion',default:null}
},{_id:false});

const vehicleDocumentSchema=new mongoose.Schema({
 vehicleNumber:{type:String,required:true,unique:true,index:true},
 chassisNumber:{type:String,default:''},
 engineNumber:{type:String,default:''},
 fuelType:{type:String,enum:['','Diesel','Petrol','CNG','Electric'],default:''},
 unladenWeightKgs:{type:Number,default:null},
 ladenGvWeightKgs:{type:Number,default:null},
 netPassingWeightMt:{type:Number,default:null},
 registration:certificateSchema,
 insurance:certificateSchema,
 fitness:certificateSchema,
 statePermit:certificateSchema,
 nationalPermit:certificateSchema,
 tax:taxCertificateSchema,
 puc:certificateSchema,
 createdBy:{type:mongoose.Schema.Types.ObjectId,ref:'User'},
 updatedBy:{type:mongoose.Schema.Types.ObjectId,ref:'User'}
},{timestamps:true,collection:'vehicle_documents'});

const documentVersionSchema=new mongoose.Schema({
 ownerType:{type:String,enum:['vehicle','driver'],required:true,index:true},
 ownerId:{type:mongoose.Schema.Types.ObjectId,required:true,index:true},
 certificateType:{type:String,required:true,index:true},
 number:{type:String,default:''},
 validFrom:{type:Date,default:null},
 validTo:{type:Date,default:null},
 chassisNumber:{type:String,default:''},
 engineNumber:{type:String,default:''},
 fileName:{type:String,default:''},
 mimeType:{type:String,default:''},
 fileSize:{type:Number,default:0},
 originalSize:{type:Number,default:0},
 sizeMessage:{type:String,default:''},
 storage:{type:String,enum:['disk','data'],default:'disk'},
 filePath:{type:String,default:''},
 dataUrl:{type:String,default:''},
 uploadedBy:{type:mongoose.Schema.Types.ObjectId,ref:'User',required:true},
 uploadedByName:{type:String,required:true},
 uploadDate:{type:Date,required:true,default:Date.now}
},{timestamps:true,collection:'document_versions'});
documentVersionSchema.index({ownerType:1,ownerId:1,certificateType:1,uploadDate:-1});

const driverRegisterSchema=new mongoose.Schema({
 fullName:{type:String,required:true,index:true},
 dob:{type:Date,required:true},
 drivingLicenceNumber:{type:String,required:true,index:true},
 transport:{certificateSchema},
 nonTransport:{certificateSchema},
 licensingAuthority:{type:String,required:true},
 createdBy:{type:mongoose.Schema.Types.ObjectId,ref:'User'},
 updatedBy:{type:mongoose.Schema.Types.ObjectId,ref:'User'}
},{timestamps:true,collection:'driver_register'});

const notificationEventSchema=new mongoose.Schema({
 kind:{type:String,enum:['extended'],required:true},
 targetType:{type:String,enum:['vehicle','driver'],required:true},
 targetId:{type:mongoose.Schema.Types.ObjectId,required:true},
 targetName:{type:String,required:true},
 certificateType:{type:String,required:true},
 licenceType:{type:String,default:''},
 message:{type:String,required:true},
 extendedBy:{type:mongoose.Schema.Types.ObjectId,ref:'User',required:true},
 extendedByName:{type:String,required:true},
 seenBy:[{type:mongoose.Schema.Types.ObjectId,ref:'User'}]
},{timestamps:true,collection:'notification_events'});
notificationEventSchema.index({targetType:1,targetId:1,certificateType:1,createdAt:-1});

const notificationRecipientSchema=new mongoose.Schema({
 name:{type:String,required:true,trim:true},
 type:{type:String,enum:['email'],required:true,index:true},
 value:{type:String,required:true,trim:true,index:true},
 enabled:{type:Boolean,default:true,index:true}
},{timestamps:true,collection:'notification_recipients'});
notificationRecipientSchema.index(
 {type:1,value:1},
 {
  unique:true,
  name:'notificationRecipientsUniquePartial',
  partialFilterExpression:{value:{$type:'string'}}
 }
);

const notificationDeliverySchema=new mongoose.Schema({
 channel:{type:String,enum:['email'],required:true,index:true},
 recipientId:{type:mongoose.Schema.Types.ObjectId,ref:'NotificationRecipient',default:null},
 recipientName:{type:String,default:''},
 recipientValue:{type:String,required:true,index:true},
 kind:{type:String,enum:['Manual','Auto - Daily','Auto - Weekly','Auto - Same Day','Auto - Renewed'],required:true,index:true},
 dateKey:{type:String,required:true,index:true},
 scheduledDate:{type:String,default:''},
 notificationType:{type:String,enum:['manual','daily','weekly','same-day','renewed'],default:'manual'},
 dedupeKey:{type:String,required:true,index:true},
 documentKeys:[{type:String}],
 status:{type:String,enum:['sent','failed'],required:true,index:true},
 message:{type:String,default:''},
 error:{type:String,default:''},
 providerMessageId:{type:String,default:''},
 sentAt:{type:Date,default:null},
 createdBy:{type:mongoose.Schema.Types.ObjectId,ref:'User',default:null},
 createdByName:{type:String,default:''}
},{timestamps:true,collection:'notification_deliveries'});
notificationDeliverySchema.index({dedupeKey:1,channel:1,recipientValue:1,status:1});
notificationDeliverySchema.index({channel:1,status:1,createdAt:-1});

const notificationSchedulerRunSchema=new mongoose.Schema({
 eventKey:{type:String,required:true,unique:true,index:true},
 kind:{type:String,enum:['Auto - Daily','Auto - Weekly','Auto - Same Day'],required:true,index:true},
 scheduledDate:{type:String,required:true,index:true},
 status:{type:String,enum:['running','completed','failed'],default:'running',index:true},
 result:Object,
 error:{type:String,default:''},
 completedAt:{type:Date,default:null}
},{timestamps:true,collection:'notification_scheduler_runs'});

module.exports={
 User:mongoose.model('User',userSchema),Vehicle:mongoose.model('Vehicle',vehicleSchema),
 Plant:mongoose.model('Plant',plantSchema),
 Customer:mongoose.model('Customer',customerSchema),
 Trip:mongoose.model('Trip',tripSchema),
 VehicleLiveStatus:mongoose.model('VehicleLiveStatus',liveSchema),
 VehicleLocationHistory:mongoose.model('VehicleLocationHistory',historySchema),
 VehiclePlantStay:mongoose.model('VehiclePlantStay',staySchema),VehiclePlan:mongoose.model('VehiclePlan',planSchema),
 GpsProviderStatus:mongoose.model('GpsProviderStatus',providerStatusSchema),
 GpsSetting:mongoose.model('GpsSetting',gpsSettingSchema,'gps_settings'),
 SyncLog:mongoose.model('SyncLog',syncLogSchema),CronSyncLog:mongoose.model('CronSyncLog',cronSyncLogSchema),
 ShareLink:mongoose.model('ShareLink',shareSchema),
 GpsSyncConfiguration:mongoose.model('GpsSyncConfiguration',gpsSyncConfigurationSchema,'gps_sync_configuration'),
 AppSetting:mongoose.model('AppSetting',appSettingSchema),AuditLog:mongoose.model('AuditLog',auditSchema),
 FleetXAuthToken:mongoose.model('FleetXAuthToken',fleetxAuthTokenSchema),
 GeocodeCache:mongoose.model('GeocodeCache',geocodeCacheSchema),
 GeocodeRequestSlot:mongoose.model('GeocodeRequestSlot',geocodeRequestSlotSchema,'geocode_request_slots'),
 GeoPlace:mongoose.model('GeoPlace',geoPlaceSchema,'geo_places'),
 GeocoderQuota:mongoose.model('GeocoderQuota',geocoderQuotaSchema,'geocoder_daily_usage'),
 Session:mongoose.model('Session',sessionSchema),SikkaAiChat:mongoose.model('SikkaAiChat',sikkaAiChatSchema,'SikkaAiChat'),
 GpsSyncLock:mongoose.model('GpsSyncLock',gpsSyncLockSchema),
 SyncStatus:mongoose.model('SyncStatus',syncStatusSchema,'sync_status'),
 GpsSyncRun:mongoose.model('GpsSyncRun',gpsSyncRunSchema),
 VehicleDocument:mongoose.model('VehicleDocument',vehicleDocumentSchema,'vehicle_documents'),
 DocumentVersion:mongoose.model('DocumentVersion',documentVersionSchema,'document_versions'),
 DriverRegister:mongoose.model('DriverRegister',driverRegisterSchema,'driver_register'),
 NotificationEvent:mongoose.model('NotificationEvent',notificationEventSchema,'notification_events'),
 NotificationRecipient:mongoose.model('NotificationRecipient',notificationRecipientSchema,'notification_recipients'),
 NotificationDelivery:mongoose.model('NotificationDelivery',notificationDeliverySchema,'notification_deliveries'),
 NotificationSchedulerRun:mongoose.model('NotificationSchedulerRun',notificationSchedulerRunSchema,'notification_scheduler_runs')
};
