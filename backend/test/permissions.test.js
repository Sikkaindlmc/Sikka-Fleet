const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizePermissions,hasPermission,canAccessNotificationSettings}=require('../permissions');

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
 assert.deepEqual(permissions,{
  dashboard:{view:true,edit:false},
  vehicleRegistry:{view:true,edit:true},
  plant:{view:true,edit:false},
  gpsTrack:{view:false,edit:false},
  users:{view:false,edit:false},
  cctv:{view:false,edit:false},
  sikkaAi:{view:true,edit:false}
 });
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

test('administrators receive every permission level',()=>{
 const permissions=normalizePermissions({},true);
 for(const key of Object.keys(permissions)){
  assert.deepEqual(permissions[key],{view:true,edit:true});
  assert.equal(hasPermission(permissions,key,'view',true),true);
  assert.equal(hasPermission(permissions,key,'edit',true),key!=='sikkaAi');
 }
});

test('notification settings access is OFF by default and always ON for admins',()=>{
 assert.equal(canAccessNotificationSettings({isAdmin:false,notificationSettingsAccess:false}),false);
 assert.equal(canAccessNotificationSettings({isAdmin:false,notificationSettingsAccess:true}),true);
 assert.equal(canAccessNotificationSettings({isAdmin:true,notificationSettingsAccess:false}),true);
});
