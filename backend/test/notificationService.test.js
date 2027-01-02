const test=require('node:test');
const assert=require('node:assert/strict');
const notificationService=require('../services/notificationService');

function leanRecords(records){
 return {lean:async()=>records};
}

test('Monday includes expired and documents expiring within 0 to 30 days',async()=>{
 const monday=new Date('2026-12-28T03:30:00Z');
 const models={
  VehicleDocument:{find:()=>leanRecords([
   {_id:'v1',vehicleNumber:'UP14AA0001',insurance:{validTo:'2026-12-29T00:00:00Z'}},
   {_id:'v2',vehicleNumber:'UP14AA0002',fitness:{validTo:'2025-12-01T00:00:00Z'}}
  ])},
  DriverRegister:{find:()=>leanRecords([])}
 };
 const documents=await notificationService.collectDocuments(models,monday);
 assert.equal(documents.length,2);
 assert.equal(documents.find(doc=>doc.targetName==='UP14AA0001').status,'EXPIRING');
 assert.equal(documents.find(doc=>doc.targetName==='UP14AA0002').status,'EXPIRED');
});

test('Monday and expiry-day selection is dry-run safe without recipients',async()=>{
 const now=new Date('2026-12-28T05:30:00Z');
 const models={
  VehicleDocument:{find:()=>leanRecords([
   {_id:'v1',vehicleNumber:'UP14AA0001',registration:{validTo:'2026-12-28T00:00:00Z'}},
   {_id:'v2',vehicleNumber:'UP14AA0002',puc:{validTo:'2027-01-10T00:00:00Z'}}
  ])},
  DriverRegister:{find:()=>leanRecords([])},
  NotificationRecipient:{find:()=>leanRecords([])}
 };
 const result=await notificationService.runDaily(models,{now,dedupeSuffix:'test'});
 assert.equal(result.documents,2);
 assert.equal(result.sentEmail,0);
});

test('daily 11 AM email includes Expiring, Expired, and Updated documents',async()=>{
 const now=new Date('2026-12-31T05:30:00Z'); // 11:00 AM IST
 const since=new Date('2026-12-30T05:30:00Z');
 const models={
  VehicleDocument:{find:()=>leanRecords([
   {_id:'v1',vehicleNumber:'UP14AA0001',insurance:{validTo:'2027-01-10T00:00:00Z'}},
   {_id:'v2',vehicleNumber:'UP14AA0002',fitness:{validTo:'2026-12-20T00:00:00Z'}},
   {_id:'v3',vehicleNumber:'UP14AA0003',puc:{validTo:'2027-12-31T00:00:00Z'}}
  ])},
  DriverRegister:{find:()=>leanRecords([])},
  NotificationEvent:{find:()=>leanRecords([
   {kind:'extended',targetType:'vehicle',targetId:'v3',certificateType:'puc',createdAt:new Date('2026-12-30T10:00:00Z')}
  ])},
  DocumentVersion:{find:()=>leanRecords([])},
  NotificationRecipient:{find:()=>leanRecords([])}
 };
 const docs=await notificationService.collectDailyEmailDocuments(models,now,since);
 assert.equal(docs.length,3);
 assert.deepEqual(
  docs.map(d=>({v:d.targetName,t:d.documentType,s:d.status})),
  [
   {v:'UP14AA0002',t:'Fitness',s:'Expired'},
   {v:'UP14AA0001',t:'Insurance',s:'Expiring'},
   {v:'UP14AA0003',t:'PUC',s:'Updated'}
  ]
 );
 const html=notificationService.buildDailyEmailHtml(docs);
 assert.match(html,/Vehicle Number/);
 assert.match(html,/Document Type/);
 assert.match(html,/Expiry Date/);
 assert.match(html,/Note: This is a system auto-generated email\. Please do not reply\./);
 assert.match(html,/With Regards,/);
 assert.match(html,/Sikka AI/);
 assert.match(html,/Sikka Fleet/);
 assert.match(html,/Remaining Days/);
 assert.match(html,/UP14AA0001/);
 assert.match(html,/UP14AA0002/);
});

test('daily email does not send when there is nothing to report',async()=>{
 const now=new Date('2026-12-31T05:30:00Z');
 const models={
  VehicleDocument:{find:()=>leanRecords([
   {_id:'v1',vehicleNumber:'UP14AA0001',insurance:{validTo:'2027-06-01T00:00:00Z'}}
  ])},
  DriverRegister:{find:()=>leanRecords([])},
  NotificationEvent:{find:()=>leanRecords([])},
  DocumentVersion:{find:()=>leanRecords([])},
  NotificationRecipient:{find:()=>leanRecords([{_id:'r1',type:'email',value:'test@example.com',enabled:true}])}
 };
 const result=await notificationService.runDailyEmail(models,{now,since:new Date('2026-12-30T05:30:00Z')});
 assert.equal(result.documents,0);
 assert.equal(result.skipped,undefined);
 assert.equal(result.sentEmail,0);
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

test('renewal preview includes details',()=>{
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

test('recipient email normalization is canonical',()=>{
 assert.equal(notificationService.normalizeRecipientEmail('  Test.User@Example.COM  '),'test.user@example.com');
});

test('bell uses the exact vehicle expiry line format',async()=>{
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
