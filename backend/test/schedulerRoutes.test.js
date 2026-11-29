'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const cronJobOrgService = require('../services/cronJobOrgService');
const createSchedulerRouter = require('../routes/schedulerRoutes');

const run = {
  startedAt: new Date('2026-11-29T08:00:00.000Z'),
  finishedAt: new Date('2026-11-29T08:00:30.000Z'),
  status: 'success',
  triggerSource: 'github-actions',
  syncedCount: 12,
  skippedCount: 2,
  errorCount: 0,
  lastError: ''
};

async function getSchedulerStatus(t, externalError, persistedRuns, legacyRuns = []) {
  const originalGetJob = cronJobOrgService.getJob;
  cronJobOrgService.getJob = async () => { throw externalError; };
  const models = {
    GpsSyncConfiguration: {
      findOne: () => ({ lean: async () => ({ schedulerMode: 'external', enabled: true }) })
    },
    GpsSyncRun: {
      find: () => ({
        sort() { return this; },
        limit() { return this; },
        lean: async () => persistedRuns
      })
    },
    SyncLog: {
      find: () => ({
        sort() { return this; },
        limit() { return this; },
        lean: async () => legacyRuns
      })
    }
  };
  const app = express();
  app.use('/scheduler', createSchedulerRouter({
    auth: (_req, _res, next) => next(),
    requireAdmin: (_req, _res, next) => next(),
    recoverStale: async () => {},
    models
  }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    cronJobOrgService.getJob = originalGetJob;
    await new Promise(resolve => server.close(resolve));
  });

  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${server.address().port}/scheduler/status`, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, data: JSON.parse(body) }));
    }).on('error', reject);
  });
}

test('scheduler status falls back to persisted runs when cron-job.org reports a missing job', async t => {
  const result = await getSchedulerStatus(t, Object.assign(
    new Error('cron-job.org job was not found'),
    { statusCode: 404 }
  ), [run]);
  assert.equal(result.status, 200);
  assert.equal(result.data.linked, false);
  assert.equal(result.data.statusSource, 'database');
  assert.match(result.data.fallbackMessage, /using fallback sync/);
  assert.equal(result.data.lastStatus, 'success');
  assert.equal(result.data.syncedCount, 12);
  assert.equal(result.data.recentHistory[0].triggerSource, 'github-actions');
});

test('scheduler status falls back when cron credentials are missing or unavailable', async t => {
  const result = await getSchedulerStatus(t, Object.assign(
    new Error('CRONJOB_API_KEY is not configured'),
    { statusCode: 503 }
  ), [run]);
  assert.equal(result.status, 200);
  assert.equal(result.data.linked, false);
  assert.equal(result.data.lastExecution, '2026-11-29T08:00:00.000Z');
  assert.equal(result.data.recentHistory[0].syncedCount, 12);
});

test('scheduler status exposes legacy database sync history until new run records exist', async t => {
  const result = await getSchedulerStatus(t, Object.assign(
    new Error('Could not connect to cron-job.org'),
    { statusCode: 502 }
  ), [], [{
    startedAt: new Date('2026-11-28T08:00:00.000Z'),
    finishedAt: new Date('2026-11-28T08:00:20.000Z'),
    type: 'auto',
    success: true,
    status: 'Success',
    successfulVehicles: 8,
    result: { totalVehiclesSynced: 8, syncSummary: { inactiveVehiclesSkipped: 1 } }
  }]);
  assert.equal(result.status, 200);
  assert.equal(result.data.lastStatus, 'success');
  assert.equal(result.data.recentHistory[0].triggerSource, 'legacy-auto');
  assert.equal(result.data.recentHistory[0].syncedCount, 8);
});
