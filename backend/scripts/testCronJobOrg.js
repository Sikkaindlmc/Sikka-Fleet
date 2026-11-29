'use strict';

const { getJob } = require('../services/cronJobOrgService');

getJob()
  .then(job => {
    const nextExecution = Number(job.nextExecution);
    console.log(`Title: ${job.title || '(untitled)'}`);
    console.log(`Enabled: ${Boolean(job.enabled)}`);
    console.log(`Next execution: ${
      Number.isFinite(nextExecution) && nextExecution > 0
        ? new Date(nextExecution * 1000).toISOString()
        : 'not scheduled'
    }`);
  })
  .catch(error => {
    console.error(error.message || 'cron-job.org health check failed');
    process.exitCode = 1;
  });
