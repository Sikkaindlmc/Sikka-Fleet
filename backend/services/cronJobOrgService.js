'use strict';

const axios = require('axios');
const { getCronJobOrgConfig } = require('../config/env');

const CACHE_TTL_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 15 * 1000;
const ALLOWED_INTERVALS = [5, 10, 15, 30, 60];
const responseCache = new Map();

class CronJobOrgError extends Error {
  constructor(message, statusCode = 502) {
    super(message);
    this.name = 'CronJobOrgError';
    this.statusCode = statusCode;
  }
}

function getConfiguration() {
  const { apiKey, apiBase: configuredApiBase, jobId } = getCronJobOrgConfig();
  const apiBase = configuredApiBase.replace(/\/+$/, '');

  if (!apiKey) throw new CronJobOrgError('CRONJOB_API_KEY is not configured', 503);
  if (!apiBase) throw new CronJobOrgError('CRONJOB_API_BASE is not configured', 503);
  if (!jobId || !/^\d+$/.test(jobId)) {
    throw new CronJobOrgError('CRONJOB_JOB_ID is missing or invalid', 503);
  }
  let parsedBase;
  try {
    parsedBase = new URL(apiBase);
  } catch {
    throw new CronJobOrgError('CRONJOB_API_BASE is invalid', 503);
  }
  if (!['https:', 'http:'].includes(parsedBase.protocol) || parsedBase.username || parsedBase.password) {
    throw new CronJobOrgError('CRONJOB_API_BASE must be an HTTP(S) URL without embedded credentials', 503);
  }

  return { apiKey, apiBase, jobId };
}

function mapRequestError(error) {
  const status = Number(error.response && error.response.status);
  if (status === 401) return new CronJobOrgError('Invalid cron-job.org API key', 502);
  if (status === 403) return new CronJobOrgError('cron-job.org denied access to this job', 502);
  if (status === 404) return new CronJobOrgError('cron-job.org job was not found', 404);
  if (status === 429) return new CronJobOrgError('cron-job.org rate limit exceeded; retry later', 503);
  if (status >= 500) return new CronJobOrgError('cron-job.org is temporarily unavailable', 502);
  if (status) return new CronJobOrgError(`cron-job.org request failed (HTTP ${status})`, 502);
  if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
    return new CronJobOrgError('cron-job.org request timed out', 504);
  }
  return new CronJobOrgError('Could not connect to cron-job.org', 502);
}

async function request(method, path, data) {
  const { apiKey, apiBase } = getConfiguration();
  try {
    return await axios.request({
      method,
      url: `${apiBase}${path}`,
      data,
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      }
    });
  } catch (error) {
    throw mapRequestError(error);
  }
}

async function getCached(key, loader) {
  const cached = responseCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  responseCache.delete(key);
  const value = await loader();
  responseCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  return value;
}

function jobPath() {
  const { jobId } = getConfiguration();
  return `/jobs/${encodeURIComponent(jobId)}`;
}

function cacheKey(path) {
  const { apiBase } = getConfiguration();
  return `${apiBase}${path}`;
}

function invalidateCache() {
  responseCache.clear();
}

async function getJob() {
  const path = jobPath();
  return getCached(`GET:${cacheKey(path)}`, async () => {
    const response = await request('GET', path);
    if (!response.data || !response.data.jobDetails) {
      throw new CronJobOrgError('cron-job.org returned an invalid job response', 502);
    }
    return response.data.jobDetails;
  });
}

async function getHistory(limit = 10) {
  const count = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
  const path = `${jobPath()}/history?limit=${count}`;
  return getCached(`GET:${cacheKey(path)}`, async () => {
    const response = await request('GET', path);
    if (!response.data || !Array.isArray(response.data.history)) {
      throw new CronJobOrgError('cron-job.org returned an invalid history response', 502);
    }
    return response.data;
  });
}

async function patchJob(job) {
  const response = await request('PATCH', jobPath(), { job });
  invalidateCache();
  if (!response.data || !response.data.jobDetails) {
    return getJob();
  }
  return response.data.jobDetails;
}

async function setEnabled(enabled) {
  if (typeof enabled !== 'boolean') {
    throw new TypeError('enabled must be a boolean');
  }
  return patchJob({ enabled });
}

async function setIntervalMinutes(minutes) {
  if (!ALLOWED_INTERVALS.includes(Number(minutes))) {
    throw new TypeError('minutes must be one of 5, 10, 15, 30, or 60');
  }
  const currentJob = await getJob();
  const schedule = currentJob.schedule || {};
  const step = Number(minutes);
  const minuteValues = [];
  for (let minute = 0; minute < 60; minute += step) minuteValues.push(minute);
  return patchJob({
    schedule: { ...schedule, minutes: minuteValues }
  });
}

async function runHealthCheck() {
  const job = await getJob();
  return {
    ok: Boolean(job && job.jobId),
    title: job.title || '',
    enabled: Boolean(job.enabled),
    nextExecution: job.nextExecution ?? null
  };
}

module.exports = {
  ALLOWED_INTERVALS,
  CronJobOrgError,
  getJob,
  getHistory,
  setEnabled,
  setIntervalMinutes,
  runHealthCheck,
  invalidateCache
};
