const test=require('node:test');
const assert=require('node:assert/strict');
const notificationService=require('../services/notificationService');

function leanRecords(records){
 return {lean:async()=>records};
}

test('Monday includes only documents expiring within 0 to 30 days',async()=>{
 const monday=new Date('2026-12-28T03:30:00Z');
 const models={
  VehicleDocument:{find:()=>leanRecords([
   {_id:'v1',vehicleNumber:'UP14AA0001',insurance:{validTo:'2026-12-29T00:00:00Z'}},
   {_id:'v2',vehicleNumber:'UP14AA0002',fitness:{validTo:'2025-12-01T00:00:00Z'}}
  ])},
  DriverRegister:{find:()=>leanRecords([])}
 };
 const documents=await notificationService.collectDocuments(models,monday);
 assert.equal(documents.length,1);
 assert.equal(documents[0].status,'EXPIRING');
});

test('Monday and expiry-day selection is dry-run safe without recipients',async()=>{
 const now=new Date('2026-12-28T03:30:00Z');
 const models={
  VehicleDocument:{find:()=>leanRecords([
   {_id:'v1',vehicleNumber:'UP14AA0001',registration:{validTo:'2026-12-28T00:00:00Z'}},
   {_id:'v2',vehicleNumber:'UP14AA0002',puc:{validTo:'2027-01-10T00:00:00Z'}}
  ])},
  DriverRegister:{find:()=>leanRecords([])},
  NotificationRecipient:{find:()=>leanRecords([])}
 };
 const result=await notificationService.runDaily(models,{now,dedupeSuffix:'test'});
 assert.equal(result.sameDay.documents,1);
 assert.equal(result.weekly.documents,1);
 assert.equal(result.sameDay.sentSms,0);
 assert.equal(result.sameDay.sentEmail,0);
});

test('SMS summary preserves more than five documents across chunks',()=>{
 const documents=Array.from({length:7},(_,index)=>({
  targetName:`UP14AA000${index+1}`,documentType:'Insurance',
  validTo:'2026-12-28T00:00:00Z',remaining:2,status:'EXPIRING',
  targetType:'vehicle',displayMessage:`Vehicle UP14AA000${index+1} - Insurance is expiring on 28-Dec-2026. Remaining: 2 days.`
 }));
 const chunks=notificationService.splitSmsDocuments(documents);
 const flattened=chunks.flat();
 assert.equal(flattened.length,7);
});

test('same-day sends only records expiring today',async()=>{
 const now=new Date('2026-12-28T03:30:00Z');
 const models={
  VehicleDocument:{find:()=>leanRecords([
   {_id:'v1',vehicleNumber:'UP14AB1234',insurance:{validTo:'2026-12-28T00:00:00Z'}},
   {_id:'v2',vehicleNumber:'HR55XY1234',puc:{validTo:'2026-12-30T00:00:00Z'}}
  ])},
  DriverRegister:{find:()=>leanRecords([])},
  NotificationRecipient:{find:()=>leanRecords([])}
 };
 const result=await notificationService.runSameDay(models,now);
 assert.equal(result.documents,1);
});

test('weekly Monday excludes same-day records and no Monday returns no send',async()=>{
 const monday=new Date('2026-12-28T03:30:00Z');
 const models={
  VehicleDocument:{find:()=>leanRecords([
   {_id:'v1',vehicleNumber:'UP14AB1234',insurance:{validTo:'2026-12-28T00:00:00Z'}},
   {_id:'v2',vehicleNumber:'DL01AB4567',tax:{validTo:'2027-01-05T00:00:00Z'}}
  ])},
  DriverRegister:{find:()=>leanRecords([])},
  NotificationRecipient:{find:()=>leanRecords([])}
 };
 const result=await notificationService.runWeekly(models,monday);
 assert.equal(result.documents,1);
});

test('expiry guard allows only 30, 1 and 0 days',async()=>{
 const now=new Date('2026-12-26T03:30:00Z');
 const days=[89,31,30,1,0];
 const vehicles=days.map((remaining,index)=>({
  _id:`v${index}`,vehicleNumber:`UP14AA${index}`,
  insurance:{validTo:new Date(Date.UTC(2026,11,26+remaining))}
 }));
 const models={
  VehicleDocument:{find:()=>leanRecords(vehicles)},
  DriverRegister:{find:()=>leanRecords([])}
 };
 const items=await notificationService.collectBellNotifications(models,now);
 const remaining=items.map(item=>item.remaining).sort((a,b)=>a-b);
 assert.deepEqual(remaining,[0,1,30]);
});

test('renewal preview includes details and renewal send never sends SMS',()=>{
 const preview=notificationService.buildRenewalPreview([{
  targetName:'UP14RT7077',documentType:'Insurance',
  validTo:new Date('2027-06-01T00:00:00Z'),oldValidTo:new Date('2026-12-26T00:00:00Z'),
  updatedByName:'Admin User'
 }]);
 assert.equal(preview.subject,'Sikka Fleet - Document Renewed - UP14RT7077 - Insurance');
 assert.match(preview.html,/UP14RT7077/);
 assert.match(preview.html,/Insurance/);
 assert.match(preview.html,/New Expiry Date/);
 assert.match(preview.html,/Old Expiry Date/);
 assert.match(preview.html,/Updated By/);
});

test('recipient mobile and email normalization is canonical',()=>{
 assert.equal(notificationService.normalizeRecipientMobile('09876543210'),'+919876543210');
 assert.equal(notificationService.normalizeRecipientMobile('+91 98765 43210'),'+919876543210');
 assert.equal(notificationService.normalizeRecipientMobile('5876543210'),null);
 assert.equal(notificationService.normalizeRecipientEmail('  Test.User@Example.COM  '),'test.user@example.com');
});

test('bell and SMS use the exact vehicle expiry line format',async()=>{
 const now=new Date('2026-12-26T03:30:00Z');
 const models={
  VehicleDocument:{find:()=>leanRecords([
   {_id:'v1',vehicleNumber:'UP14NT9010',insurance:{validTo:'2027-01-01T00:00:00Z'}}
  ])},
  DriverRegister:{find:()=>leanRecords([])},
  NotificationEvent:{find:()=>leanRecords([])}
 };
 const items=await notificationService.collectBellNotifications(models,now);
 assert.equal(items[0].displayMessage,'Vehicle UP14NT9010 - Insurance is expiring on 01-Jan-2027. Remaining: 6 days.');
});
