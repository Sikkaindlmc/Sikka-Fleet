const test=require('node:test');
const assert=require('node:assert/strict');
const {
 GPS_SYNC_INTERVAL_MS,GPS_SYNC_RETRY_MS,GPS_SYNC_HEARTBEAT_MS,
 GPS_SYNC_EXTERNAL_HEARTBEAT_MAX_AGE_MS,isGpsSchedulerHealthy,isGpsSchedulerSecretValid,
 isLastSuccessfulSyncRecent,shouldSelfHealSync,isGpsSyncDelayed,
 getNextScheduledSyncAt,getNextAutoSyncAt,getNextGpsExecutionAt,getGpsRetryAt
}=require('../services/gpsSyncSchedule');

test('a failed GPS sync is retryable exactly five minutes later',()=>{
 const now=new Date('2026-11-25T05:30:00.000Z');
 assert.equal(getGpsRetryAt(now).getTime()-now.getTime(),GPS_SYNC_RETRY_MS);
});

test('duplicate triggers skip within 12 minutes of a successful sync',()=>{
 const now=new Date('2026-11-25T05:30:00.000Z');
 assert.equal(isLastSuccessfulSyncRecent(new Date(now.getTime()-12*60*1000+1),now),true);
 assert.equal(isLastSuccessfulSyncRecent(new Date(now.getTime()-12*60*1000),now),false);
 assert.equal(isLastSuccessfulSyncRecent(null,now),false);
});

test('self-healing and delayed states use persisted successful-sync time',()=>{
 const now=new Date('2026-11-25T05:30:00.000Z');
 assert.equal(shouldSelfHealSync(new Date(now.getTime()-20*60*1000),now),false);
 assert.equal(shouldSelfHealSync(new Date(now.getTime()-20*60*1000-1),now),true);
 assert.equal(shouldSelfHealSync(null,now),true);
 assert.equal(isGpsSyncDelayed(new Date(now.getTime()-25*60*1000),now),false);
 assert.equal(isGpsSyncDelayed(new Date(now.getTime()-25*60*1000-1),now),true);
 assert.equal(isGpsSyncDelayed(null,now),true);
});

test('scheduler health requires a recent persisted heartbeat and running status',()=>{
 const now=new Date('2026-11-25T05:30:00.000Z');
 const recentConfig={
  enabled:true,schedulerStatus:'running',
  schedulerHeartbeatAt:new Date(now.getTime()-GPS_SYNC_HEARTBEAT_MS*2)
 };
 assert.equal(isGpsSchedulerHealthy(now,recentConfig),true);
 assert.equal(isGpsSchedulerHealthy(now,{
  schedulerStatus:'running',schedulerHeartbeatAt:recentConfig.schedulerHeartbeatAt
 }),true);
 assert.equal(isGpsSchedulerHealthy(now,{
  ...recentConfig,schedulerHeartbeatAt:new Date(now.getTime()-GPS_SYNC_HEARTBEAT_MS*4)
 }),false);
 assert.equal(isGpsSchedulerHealthy(now,{...recentConfig,schedulerStatus:'error'}),false);
 assert.equal(isGpsSchedulerHealthy(now,{...recentConfig,enabled:false}),false);
 assert.equal(isGpsSchedulerHealthy(now,{
  ...recentConfig,schedulerHeartbeatAt:new Date(now.getTime()+1000)
 }),true);
 assert.equal(isGpsSchedulerHealthy(now,{
  ...recentConfig,schedulerHeartbeatAt:new Date(now.getTime()+60001)
 }),false);
});

test('external scheduler health uses a bounded heartbeat window',()=>{
 const now=new Date('2026-11-25T05:30:00.000Z');
 const recentConfig={
  enabled:true,schedulerStatus:'running',schedulerMode:'external',
  schedulerHeartbeatAt:new Date(now.getTime()-GPS_SYNC_INTERVAL_MS)
 };
 assert.equal(isGpsSchedulerHealthy(now,recentConfig),true);
 assert.equal(
  isGpsSchedulerHealthy(now,{
   ...recentConfig,
   schedulerHeartbeatAt:new Date(now.getTime()-GPS_SYNC_EXTERNAL_HEARTBEAT_MAX_AGE_MS-1)
  }),false
 );
});

test('scheduler secret comparison rejects missing, mismatched, and differently sized values',()=>{
 assert.equal(isGpsSchedulerSecretValid('secret-value','secret-value'),true);
 assert.equal(isGpsSchedulerSecretValid('wrong-value','secret-value'),false);
 assert.equal(isGpsSchedulerSecretValid('short','secret-value'),false);
 assert.equal(isGpsSchedulerSecretValid('secret-value',''),false);
 assert.equal(isGpsSchedulerSecretValid(undefined,'secret-value'),false);
});

test('automatic syncs stay aligned to fixed UTC 15-minute slots',()=>{
 const finishedAt=new Date('2026-11-24T05:07:00.000Z');
 assert.equal(GPS_SYNC_INTERVAL_MS,900000);
 assert.equal(
  getNextScheduledSyncAt(finishedAt).toISOString(),
  '2026-11-24T05:15:00.000Z'
 );
});

test('startup catches up once when a fixed slot was missed',()=>{
 const now=new Date('2026-11-24T06:00:00.000Z');
 const lastSync={finishedAt:new Date('2026-11-24T05:00:00.000Z')};
 assert.equal(GPS_SYNC_RETRY_MS,300000);
 assert.equal(
  getNextAutoSyncAt(now,lastSync).toISOString(),
  now.toISOString()
 );
});

test('initial schedule uses the next UTC 15-minute boundary and persisted times survive refreshes',()=>{
 const now=new Date('2026-11-24T05:01:00.000Z');
 assert.equal(
  getNextAutoSyncAt(now).toISOString(),
  '2026-11-24T05:15:00.000Z'
 );
 assert.equal(
  getNextAutoSyncAt(now,null,new Date('2026-11-24T06:00:00.000Z')).toISOString(),
  '2026-11-24T06:00:00.000Z'
 );
});

test('next slot after an exact boundary is the following 15-minute slot',()=>{
 assert.equal(
  getNextScheduledSyncAt(new Date('2026-11-24T05:30:00.000Z')).toISOString(),
  '2026-11-24T05:45:00.000Z'
 );
});

test('a UTC day contains 96 fixed scheduled sync slots',()=>{
 let cursor=new Date('2026-11-23T23:45:00.000Z');
 const slots=[];
 for(let cycle=0;cycle<96;cycle++){
  cursor=getNextScheduledSyncAt(cursor);
  slots.push(cursor.toISOString());
 }
 assert.equal(slots.length,96);
 assert.equal(slots[0],'2026-11-24T00:00:00.000Z');
 assert.equal(slots[95],'2026-11-24T23:45:00.000Z');
 assert.equal(
  getNextScheduledSyncAt(cursor).toISOString(),
  '2026-11-25T00:00:00.000Z'
 );
});

test('a controlled retry is earlier than the fixed schedule without shifting it',()=>{
 const now=new Date('2026-11-24T05:10:00.000Z');
 const scheduledAt=new Date('2026-11-24T05:30:00.000Z');
 const retryAt=new Date('2026-11-24T05:15:00.000Z');
 assert.equal(
  getNextGpsExecutionAt(now,{nextExecutionAt:scheduledAt,nextRetryAt:retryAt}).toISOString(),
  retryAt.toISOString()
 );
 assert.equal(
  getNextGpsExecutionAt(now,{nextExecutionAt:scheduledAt}).toISOString(),
  scheduledAt.toISOString()
 );
});

test('a missed scheduled cycle takes priority as one catch-up execution',()=>{
 const now=new Date('2026-11-24T05:35:00.000Z');
 assert.equal(
  getNextGpsExecutionAt(now,{
   nextExecutionAt:new Date('2026-11-24T05:30:00.000Z'),
   nextRetryAt:new Date('2026-11-24T05:40:00.000Z')
  }).toISOString(),
  now.toISOString()
 );
});
