const PERMISSION_PAGES={
 dashboard:'Dashboard',
 vehicleRegistry:'Vehicle Registry',
 registryHub:'Registry Hub',
 tripBoard:'Trip Board',
 report:'Report',
 plant:'Plant',
 gpsTrack:'GPS Track',
 users:'Users',
 cctv:'CCTV',
 sikkaAi:'Sikka AI'
};

const PAGE_TABS={
 vehicleRegistry:['Vehicle Registry','Driver Registry','Vehicle Doc'],
 registryHub:['Plant','Customers'],
 tripBoard:['Trip Board'],
 report:['Live History','Trip Report'],
 users:['Users','Notification Settings']
};

const LEGACY_KEYS=Object.fromEntries(Object.entries(PERMISSION_PAGES).map(([key,label])=>[key,label]));

function legacyAccess(saved){
 if(typeof saved==='string'){const level=saved.toLowerCase();return {view:level==='view'||level==='edit',edit:level==='edit'};}
 if(saved&&typeof saved==='object')return {view:saved.view===true||saved.edit===true,edit:saved.edit===true};
 return {view:false,edit:false};
}

function normalizePermissions(value={},isAdmin=false){
 const result={};
 for(const [key,label] of Object.entries(PERMISSION_PAGES)){
  if(PAGE_TABS[key])continue;
  const saved=value?.[key]??value?.[LEGACY_KEYS[key]];
  let {view,edit}=legacyAccess(saved);
  if(key==='dashboard')view=true;
  if(isAdmin)view=edit=true;
  result[key]={view,edit};
 }
 for(const [key,tabs] of Object.entries(PAGE_TABS)){
  const saved=value?.[key];
  const tabResult={};
  for(const tab of tabs){
   const access=saved?.tabs?.[tab];
   let view=access?.view===true;
   let edit=access?.edit===true;
   if(isAdmin){view=true;edit=true;}
   tabResult[tab]={view,edit};
  }
  let pageView=Object.values(tabResult).some(access=>access.view);
  let pageEdit=Object.values(tabResult).some(access=>access.edit);
  if(isAdmin){pageView=true;pageEdit=true;}
  result[key]={view:pageView,edit:pageEdit,tabs:tabResult};
 }

 // Preserve legacy users: Vehicle Registry/Plant/GPS permissions continue to work until tabs are explicitly saved.
 if(!value?.vehicleRegistry&&value?.vehicleRegistry!==null){
  const legacy=result.vehicleRegistryLegacy||legacyAccess(value?.vehicleRegistry);
  // Legacy vehicleRegistry is handled above only if it has no tab data.
 }
 if(!value?.registryHub&&result.plant){
  const plant=result.plant;
  if(plant.view||plant.edit){
   result.registryHub.tabs.Plant={view:plant.view,edit:plant.edit};
   result.registryHub.tabs.Customers={view:plant.view,edit:plant.edit};
   result.registryHub.view=true;
   result.registryHub.edit=plant.edit;
  }
 }
 if(!value?.report&&result.gpsTrack){
  if(result.gpsTrack.view||result.gpsTrack.edit){
   result.report.tabs['Live History']={view:result.gpsTrack.view,edit:result.gpsTrack.edit};
   result.report.tabs['Trip Report']={view:result.gpsTrack.view,edit:result.gpsTrack.edit};
   result.report.view=true;
   result.report.edit=result.gpsTrack.edit;
  }
 }
 if(result.vehicleRegistry&&!(value?.vehicleRegistry?.tabs||value?.['Vehicle Registry']?.tabs)){
  const legacy=legacyAccess(value?.vehicleRegistry??value?.['Vehicle Registry']);
  if(legacy.view||legacy.edit){
   for(const tab of PAGE_TABS.vehicleRegistry)result.vehicleRegistry.tabs[tab]={view:legacy.view,edit:legacy.edit};
   result.vehicleRegistry.view=legacy.view;
   result.vehicleRegistry.edit=legacy.edit;
  }
 }
 if(!value?.tripBoard){
  const full={view:true,edit:true};
  result.tripBoard={view:!isAdmin?true:true,edit:!isAdmin?true:true,tabs:{'Trip Board':isAdmin?full:full}};
 }
 return result;
}

function hasPermission(permissions,name,level='view',isAdmin=false){
 if(isAdmin&&(name==='Registry Hub'||name==='registryHub'||name==='Trip Board'||name==='tripBoard'||name==='Report'||name==='report'||name==='Vehicle Registry'||name==='vehicleRegistry'))return true;
 const key=Object.prototype.hasOwnProperty.call(PERMISSION_PAGES,name)
  ?name
  :Object.entries(PERMISSION_PAGES).find(([,label])=>label===name)?.[0];
 if(!key)return false;
 if(key==='sikkaAi'&&level==='edit')return false;
 if(isAdmin)return true;
 if(key==='dashboard'&&level==='view')return true;
 return permissions?.[key]?.[level]===true;
}

function canAccessNotificationSettings(user){
 return Boolean(user?.isAdmin||user?.notificationSettingsAccess===true);
}

function hasTabPermission(permissions,page,tab,level='view',isAdmin=false){
 if(isAdmin)return true;
 if(page==='Registry Hub')var key='registryHub';
 else if(page==='Trip Board')var key='tripBoard';
 else if(page==='Report')var key='report';
 else if(page==='Vehicle Registry')var key='vehicleRegistry';
 else var key=undefined;
 if(!key)key=Object.prototype.hasOwnProperty.call(PERMISSION_PAGES,page)?page:
  Object.entries(PERMISSION_PAGES).find(([,label])=>label===page)?.[0];
 if(!key)return false;
 if(key==='tripBoard')return permissions?.tripBoard?.tabs?.['Trip Board']?.[level]===true;
 if(key==='vehicleRegistry')return permissions?.vehicleRegistry?.tabs?.[tab]?.[level]===true;
 if(!permissions?.[key]?.tabs)return false;
 return permissions[key].tabs[tab]?.[level]===true;
}

module.exports={PERMISSION_PAGES,PAGE_TABS,normalizePermissions,hasPermission,hasTabPermission,canAccessNotificationSettings};
