'use strict';

const express = require('express');
const cronJobOrgService = require('../services/cronJobOrgService');

const ALLOWED_INTERVALS = new Set([5, 10, 15, 30, 60]);

function toIso(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  const date = Number.isFinite(numeric)
    ? new Date(numeric < 1e12 ? numeric * 1000 : numeric)
    : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function normalizeStatus(value) {
  if (value === null || value === undefined || value === '') return null;
  const status = String(value ?? '').trim().toLowerCase();
  return ['ok', 'success', 'successful', 'succeeded', '1'].includes(status) ? 'OK' : 'failed';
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

function durationInMilliseconds(value) {
  const duration = Number(value);
  if (!Number.isFinite(duration) || duration < 0) return null;
  return Math.round(duration * 1000);
}

function recentHistoryItem(item) {
  return {
    time: toIso(item.date ?? item.datePlanned),
    status: normalizeStatus(item.status),
    httpStatus: item.httpStatus ?? null,
    durationMs: durationInMilliseconds(item.duration),
    statusText: String(item.statusText || '')
  };
}

function createSchedulerRouter({ auth, requireAdmin }) {
  const router = express.Router();

  router.get('/status', auth, requireAdmin, async (_req, res) => {
    try {
      const [job, historyResponse] = await Promise.all([
        cronJobOrgService.getJob(),
        cronJobOrgService.getHistory(10)
      ]);
      const lastDurationMs = durationInMilliseconds(job.lastDuration);
      return res.json({
        enabled: Boolean(job.enabled),
        title: String(job.title || ''),
        lastStatus: normalizeStatus(job.lastStatus),
        lastExecution: toIso(job.lastExecution),
        nextExecution: toIso(job.nextExecution),
        intervalMinutes: inferIntervalMinutes(job.schedule),
        lastDurationMs,
        recentHistory: historyResponse.history.slice(0, 10).map(recentHistoryItem)
      });
    } catch (error) {
      const status = Number(error.statusCode) || 502;
      return res.status(status).json({ error: error.message || 'Scheduler status unavailable' });
    }
  });

  router.post('/enable', auth, requireAdmin, async (_req, res) => {
    try {
      const job = await cronJobOrgService.setEnabled(true);
      return res.json({ enabled: Boolean(job.enabled) });
    } catch (error) {
      return res.status(Number(error.statusCode) || 502)
        .json({ error: error.message || 'Could not enable scheduler' });
    }
  });

  router.post('/disable', auth, requireAdmin, async (_req, res) => {
    try {
      const job = await cronJobOrgService.setEnabled(false);
      return res.json({ enabled: Boolean(job.enabled) });
    } catch (error) {
      return res.status(Number(error.statusCode) || 502)
        .json({ error: error.message || 'Could not disable scheduler' });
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
      return res.status(Number(error.statusCode) || 502)
        .json({ error: error.message || 'Could not update scheduler interval' });
    }
  });

  return router;
}

module.exports = createSchedulerRouter;
