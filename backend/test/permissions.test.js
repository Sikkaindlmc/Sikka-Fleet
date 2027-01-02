const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizePermissions,hasPermission,hasTabPermission,canAccessNotificationSettings}=require('../permissions');

test('converts legacy levels and always grants Dashboard view',()=>{
 const permissions=normalizePermissions({
  Dashboard:'None',
  'Vehicle Registry':'Edit',
  Plant:'View',
  'GPS Track':'None',
  Users:'None',
  CCTV:'None',
  'Sikka AI':'View'
 });
 assert.equal(permissions.dashboard.view,true);
 assert.equal(permissions.vehicleRegistry.view,true);
 assert.equal(permissions.vehicleRegistry.edit,true);
 assert.equal(permissions.plant.view,true);
 assert.equal(permissions.gpsTrack.view,false);
 assert.equal(permissions.sikkaAi.view,true);
});

test('CCTV is off by default for sub-users and available to administrators',()=>{
 const userPermissions=normalizePermissions({});
 assert.deepEqual(userPermissions.cctv,{view:false,edit:false});
 const adminPermissions=normalizePermissions({},true);
 assert.deepEqual(adminPermissions.cctv,{view:true,edit:true});
 assert.equal(hasPermission(userPermissions,'CCTV','view'),false);
 assert.equal(hasPermission(adminPermissions,'CCTV','view',true),true);
});

test('Edit implies View and Sikka AI never grants write access',()=>{
 const permissions=normalizePermissions({
  vehicleRegistry:{view:false,edit:true},
  sikkaAi:{view:true,edit:true}
 });
 assert.equal(permissions.vehicleRegistry.view,true);
 assert.equal(hasPermission(permissions,'vehicleRegistry','edit'),true);
 assert.equal(hasPermission(permissions,'sikkaAi','edit'),false);
 assert.equal(hasPermission(permissions,'sikkaAi','view'),true);
});

test('Registry Hub and Report tabs remain independent',()=>{
 const plantOnly=normalizePermissions({registryHub:{tabs:{Plant:{view:true,edit:true},Customers:{view:false,edit:false}}}});
 assert.equal(hasTabPermission(plantOnly,'Registry Hub','Plant','view'),true);
 assert.equal(hasTabPermission(plantOnly,'Registry Hub','Customers','view'),false);
 const customersOnly=normalizePermissions({registryHub:{tabs:{Plant:{view:false,edit:false},Customers:{view:true,edit:true}}}});
 assert.equal(hasTabPermission(customersOnly,'Registry Hub','Plant','view'),false);
 assert.equal(hasTabPermission(customersOnly,'Registry Hub','Customers','view'),true);
 const liveOnly=normalizePermissions({report:{tabs:{'Live History':{view:true,edit:true},'Trip Report':{view:false,edit:false}}}});
 assert.equal(hasTabPermission(liveOnly,'Report','Live History','view'),true);
 assert.equal(hasTabPermission(liveOnly,'Report','Trip Report','view'),false);
 const tripOnly=normalizePermissions({report:{tabs:{'Live History':{view:false,edit:false},'Trip Report':{view:true,edit:true}}}});
 assert.equal(hasTabPermission(tripOnly,'Report','Live History','view'),false);
 assert.equal(hasTabPermission(tripOnly,'Report','Trip Report','view'),true);
 const both=normalizePermissions({report:{tabs:{'Live History':{view:true,edit:true},'Trip Report':{view:true,edit:true}}}});
 assert.equal(hasTabPermission(both,'Report','Live History','view'),true);
 assert.equal(hasTabPermission(both,'Report','Trip Report','view'),true);
});

test('administrators receive every permission level',()=>{
 const permissions=normalizePermissions({},true);
 for(const key of Object.keys(permissions)){
  assert.equal(permissions[key].view,true);
  if(key!=='sikkaAi')assert.equal(permissions[key].edit,true);
  assert.equal(hasPermission(permissions,key,'view',true),true);
  assert.equal(hasPermission(permissions,key,'edit',true),key!=='sikkaAi');
 }
});

test('notification settings access is OFF by default and always ON for admins',()=>{
 assert.equal(canAccessNotificationSettings({isAdmin:false,notificationSettingsAccess:false}),false);
 assert.equal(canAccessNotificationSettings({isAdmin:false,notificationSettingsAccess:true}),true);
 assert.equal(canAccessNotificationSettings({isAdmin:true,notificationSettingsAccess:false}),true);
});
