'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

function firstValue(...names) {
  for (const name of names) {
    let value = String(process.env[name] || '').trim();
    if (value.length >= 2 && value[0] === value[value.length - 1] &&
      (value[0] === '"' || value[0] === "'")) {
      value = value.slice(1, -1).trim();
    }
    if (value) return value;
  }
  return '';
}

function getCronJobOrgConfig() {
  return {
    apiKey: firstValue('CRONJOB_API_KEY', 'CRONJOB_ORG_API_KEY'),
    apiBase: firstValue('CRONJOB_API_BASE'),
    jobId: firstValue('CRONJOB_JOB_ID', 'CRON_JOB_ID')
  };
}

function getCronSecret() {
  return firstValue('CRON_SECRET');
}

module.exports = { getCronJobOrgConfig, getCronSecret };
