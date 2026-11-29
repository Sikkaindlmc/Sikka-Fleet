'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const cronJobOrgService = require('../services/cronJobOrgService');

test('job reads are cached and interval changes preserve the existing schedule', async t => {
  const jobId = String(9000000 + Math.floor(Math.random() * 99999));
  const job = {
    jobId: Number(jobId),
    title: 'GPS sync',
    enabled: true,
    schedule: {
      timezone: 'UTC',
      hours: ['*'],
      mdays: ['*'],
      minutes: [0, 30],
      months: ['*'],
      wdays: ['*']
    },
    extendedData: { headers: [] }
  };
  let getCount = 0;
  let authHeader = '';
  const server = http.createServer((req, res) => {
    authHeader = req.headers.authorization;
    let requestBody = '';
    req.on('data', chunk => { requestBody += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'GET') {
        getCount++;
        res.end(JSON.stringify({ jobDetails: job }));
        return;
      }
      if (req.method === 'PATCH') {
        Object.assign(job, JSON.parse(requestBody).job);
        res.end(JSON.stringify({ jobDetails: job }));
        return;
      }
      res.writeHead(405).end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const previous = {
    key: process.env.CRONJOB_API_KEY,
    base: process.env.CRONJOB_API_BASE,
    jobId: process.env.CRONJOB_JOB_ID
  };
  process.env.CRONJOB_API_KEY = 'test-only-key';
  process.env.CRONJOB_API_BASE = `http://127.0.0.1:${server.address().port}`;
  process.env.CRONJOB_JOB_ID = jobId;
  t.after(async () => {
    server.close();
    if (previous.key === undefined) delete process.env.CRONJOB_API_KEY;
    else process.env.CRONJOB_API_KEY = previous.key;
    if (previous.base === undefined) delete process.env.CRONJOB_API_BASE;
    else process.env.CRONJOB_API_BASE = previous.base;
    if (previous.jobId === undefined) delete process.env.CRONJOB_JOB_ID;
    else process.env.CRONJOB_JOB_ID = previous.jobId;
  });

  const first = await cronJobOrgService.getJob();
  const cached = await cronJobOrgService.getJob();
  assert.equal(first.title, 'GPS sync');
  assert.equal(cached.title, 'GPS sync');
  assert.equal(getCount, 1);
  assert.equal(authHeader, 'Bearer test-only-key');

  const updated = await cronJobOrgService.setIntervalMinutes(15);
  assert.deepEqual(updated.schedule.minutes, [0, 15, 30, 45]);
  assert.equal(updated.schedule.timezone, 'UTC');
});
