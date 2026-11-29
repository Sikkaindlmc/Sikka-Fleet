'use strict';

const express = require('express');
const cronJobOrgService = require('../services/cronJobOrgService');

const ALLOWED_INTERVALS = new Set([5, 10, 15, 30, 60]);
let lastFallbackDiagnosticAt = 0;

function toIso(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  const date = Number.isFinite(numeric)
    ? new Date(numeric < 1e12 ? numeric * 1000 : numeric)
    : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function inferIntervalMinutes(schedule = {}) {
  const raw = schedule.minutes;
  if (raw === '*' || raw === undefined || raw === null) return 1;
  const values = (Array.isArray(raw) ? raw : [raw])
    .map(Number)
    .filter(value => Number.isInteger(value) && value >= 0 && value <= 59)
    .sort((a, b) => a - b);
  for (const interval of ALLOWED_INTERVALS) {
    const expected = [];
    for (let minute = 0; minute < 60; minute += interval) expected.push(minute);
    if (expected.length === values.length && expected.every((minute, index) => minute === values[index])) {
      return interval;
    }
  }
  return null;
}

function durationInMilliseconds(startedAt, finishedAt) {
  if (!startedAt || !finishedAt) return null;
  const duration = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  return Number.isFinite(duration) && duration >= 0 ? duration : null;
}

function recentHistoryItem(run) {
  return {
    time: toIso(run.startedAt),
    status: run.status === 'success' ? 'OK' : run.status,
    httpStatus: null,
    durationMs: durationInMilliseconds(run.startedAt, run.finishedAt),
    triggerSource: run.triggerSource,
    syncedCount: Number(run.syncedCount) || 0,
    skippedCount: Number(run.skippedCount) || 0,
    errorCount: Number(run.errorCount) || 0
  };
}

function legacyHistoryItem(run) {
  const summary = run.result?.syncSummary || {};
  const status = run.status === 'Skipped'
    ? 'skipped'
    : run.success ? 'OK' : 'failed';
  return {
    time: toIso(run.startedAt),
    status,
    httpStatus: null,
    durationMs: durationInMilliseconds(run.startedAt, run.finishedAt),
    triggerSource: run.type === 'auto' ? 'legacy-auto' : 'legacy-manual',
    syncedCount: Number(run.result?.totalVehiclesSynced ?? run.successfulVehicles) || 0,
    skippedCount: (Number(summary.inactiveVehiclesSkipped) || 0) +
      (Number(summary.unregisteredGpsRecordsIgnored) || 0),
    errorCount: Number(summary.actualErrors ?? run.failedVehicles) || 0
  };
}

function fallbackReason(error) {
  if (Number(error.statusCode) === 404 || /job was not found/i.test(error.message || '')) {
    return 'job_not_found';
  }
  if (/not configured|missing or invalid/i.test(error.message || '')) return 'credentials_missing';
  return 'temporarily_unavailable';
}

function controlError(res, error, fallbackMessage) {
  const status = Number(error.statusCode) || 502;
  cronJobOrgService.invalidateCache();
  const message = error.name === 'CronJobOrgError'
    ? 'External scheduler unavailable; GPS sync remains available'
    : error.message || fallbackMessage;
  return res.status(status === 404 ? 503 : status).json({ error: message });
}

function createSchedulerRouter({ auth, requireAdmin, models, recoverStale }) {
  const router = express.Router();

  router.get('/status', auth, requireAdmin, async (_req, res) => {
    await recoverStale();
    const [jobResult, configuration, gpsRuns, legacyRuns] = await Promise.all([
      cronJobOrgService.getJob()
        .then(job => ({ job }))
        .catch(error => ({ error })),
      models.GpsSyncConfiguration.findOne({ key: 'global' }).lean(),
      models.GpsSyncRun.find({}).sort({ startedAt: -1 }).limit(10).lean(),
      models.SyncLog.find({}).sort({ finishedAt: -1 }).limit(10).lean()
    ]);
    const job = jobResult.job || null;
    const fallback = !job;
    if (fallback && Date.now() - lastFallbackDiagnosticAt > 60 * 1000) {
      lastFallbackDiagnosticAt = Date.now();
      console.warn('[scheduler] External scheduler unavailable; using database sync history', {
        reason: fallbackReason(jobResult.error)
      });
    }
    const recentHistory = gpsRuns.length
      ? gpsRuns.map(recentHistoryItem)
      : legacyRuns.map(legacyHistoryItem);
    const latestRun = recentHistory[0] || null;
    const persistent = configuration?.schedulerMode === 'persistent';

    return res.json({
      linked: Boolean(job),
      statusSource: 'database',
      schedulerMode: job ? 'cron-job.org' : configuration?.schedulerMode || 'fallback',
      fallbackMessage: fallback ? 'External scheduler not linked / using fallback sync' : '',
      enabled: job ? Boolean(job.enabled) : Boolean(persistent && configuration?.enabled !== false),
      title: String(job?.title || ''),
      lastStatus: latestRun?.status === 'OK' ? 'success' : latestRun?.status || null,
      lastExecution: latestRun?.time || null,
      nextExecution: job ? toIso(job.nextExecution) : toIso(configuration?.nextExecutionAt),
      intervalMinutes: job
        ? inferIntervalMinutes(job.schedule) || 30
        : Number(configuration?.intervalMinutes) || 30,
      lastDurationMs: latestRun?.durationMs ?? null,
      syncedCount: Number(latestRun?.syncedCount) || 0,
      skippedCount: Number(latestRun?.skippedCount) || 0,
      errorCount: Number(latestRun?.errorCount) || 0,
      triggerSource: latestRun?.triggerSource || null,
      recentHistory
    });
  });

  router.post('/enable', auth, requireAdmin, async (_req, res) => {
    try {
      const job = await cronJobOrgService.setEnabled(true);
      return res.json({ enabled: Boolean(job.enabled) });
    } catch (error) {
      return controlError(res, error, 'Could not enable scheduler');
    }
  });

  router.post('/disable', auth, requireAdmin, async (_req, res) => {
    try {
      const job = await cronJobOrgService.setEnabled(false);
      return res.json({ enabled: Boolean(job.enabled) });
    } catch (error) {
      return controlError(res, error, 'Could not disable scheduler');
    }
  });

  router.patch('/interval', auth, requireAdmin, async (req, res) => {
    const minutes = Number(req.body?.minutes);
    if (!Number.isInteger(minutes) || !ALLOWED_INTERVALS.has(minutes)) {
      return res.status(400).json({ error: 'minutes must be one of 5, 10, 15, 30, or 60' });
    }
    try {
      const job = await cronJobOrgService.setIntervalMinutes(minutes);
      return res.json({
        intervalMinutes: inferIntervalMinutes(job.schedule),
        nextExecution: toIso(job.nextExecution)
      });
    } catch (error) {
      return controlError(res, error, 'Could not update scheduler interval');
    }
  });

  return router;
}

module.exports = createSchedulerRouter;
