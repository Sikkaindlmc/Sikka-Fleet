'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const cronJobOrgService = require('../services/cronJobOrgService');
const axios = require('axios');

async function main() {
  const secret = String(process.env.CRON_SECRET || '').trim();
  const job = await cronJobOrgService.getJob();
  if (secret.length < 32) {
    throw new Error('CRON_SECRET must be set to at least 32 characters before configuring the job');
  }

  const apiBase = String(process.env.CRONJOB_API_BASE || 'https://api.cron-job.org')
    .trim()
    .replace(/\/+$/, '');
  const apiKey = String(process.env.CRONJOB_API_KEY || '').trim();
  const jobId = String(process.env.CRONJOB_JOB_ID || '').trim();
  const headers = Array.isArray(job.extendedData?.headers)
    ? job.extendedData.headers.filter(header =>
      String(header?.name || '').toLowerCase() !== 'x-cron-secret'
    )
    : [];
  headers.push({ name: 'x-cron-secret', value: secret });

  try {
    await axios.patch(`${apiBase}/jobs/${encodeURIComponent(jobId)}`, {
      job: {
        url: 'https://fleet.sikkaind.com/api/sync/cron',
        requestMethod: 'GET',
        extendedData: { ...(job.extendedData || {}), headers }
      }
    }, {
      timeout: 15000,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      }
    });
  } catch (error) {
    const status = Number(error.response?.status);
    if (status === 401) throw new Error('Invalid cron-job.org API key');
    if (status === 429) throw new Error('cron-job.org rate limit exceeded; retry later');
    if (status) throw new Error(`cron-job.org configuration failed (HTTP ${status})`);
    throw new Error(error.code === 'ECONNABORTED'
      ? 'cron-job.org configuration request timed out'
      : 'Could not connect to cron-job.org');
  }

  console.log(`Configured cron job ${jobId} to call the protected GET sync endpoint.`);
}

main().catch(error => {
  console.error(error.message || 'Cron job configuration failed');
  process.exitCode = 1;
});
