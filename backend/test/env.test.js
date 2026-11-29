'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getCronJobOrgConfig, getCronSecret } = require('../config/env');

function withEnvironment(values, callback) {
  const previous = {};
  for (const [name, value] of Object.entries(values)) {
    previous[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return callback();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('scheduler environment values are trimmed without altering URL-safe key characters', () => {
  withEnvironment({
    CRONJOB_API_KEY: '  "key/with=padding=="  ',
    CRONJOB_API_BASE: ' "https://scheduler.example/api/" ',
    CRONJOB_JOB_ID: ' 123456 ',
    CRON_SECRET: ' secret/value=part '
  }, () => {
    assert.deepEqual(getCronJobOrgConfig(), {
      apiKey: 'key/with=padding==',
      apiBase: 'https://scheduler.example/api/',
      jobId: '123456'
    });
    assert.equal(getCronSecret(), 'secret/value=part');
  });
});

test('legacy scheduler variable names are accepted when canonical names are absent', () => {
  withEnvironment({
    CRONJOB_API_KEY: undefined,
    CRONJOB_ORG_API_KEY: 'legacy/key=value',
    CRONJOB_API_BASE: undefined,
    CRONJOB_JOB_ID: undefined,
    CRON_JOB_ID: ' 789 '
  }, () => {
    assert.deepEqual(getCronJobOrgConfig(), {
      apiKey: 'legacy/key=value',
      apiBase: '',
      jobId: '789'
    });
  });
});

test('canonical scheduler variables take precedence over aliases', () => {
  withEnvironment({
    CRONJOB_API_KEY: 'primary-key',
    CRONJOB_ORG_API_KEY: 'legacy-key',
    CRONJOB_JOB_ID: '123',
    CRON_JOB_ID: '456'
  }, () => {
    assert.equal(getCronJobOrgConfig().apiKey, 'primary-key');
    assert.equal(getCronJobOrgConfig().jobId, '123');
  });
});
