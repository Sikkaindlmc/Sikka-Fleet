'use strict';

const axios = require('axios');
const fleetxService = require('./fleetxService');
const { normalizeVehicleNumber } = require('./vehicleIdentity');

const DEFAULT_DMS_BASE_URL = 'https://api.fleetx.io';
const REQUEST_BUDGET_MS = 8500;
const MAX_PLAYBACK_WINDOW_MS = 60 * 60 * 1000;
const CAMERA_ARRAY_KEYS = [
  'cameras', 'cameraList', 'cameraDevices', 'devices', 'deviceList',
  'vehicleDevices', 'cameraData', 'deviceData', 'dvrs', 'dvrList', 'dvr',
  'items', 'records', 'results', 'rows', 'list', 'content', 'data', 'result',
  'response'
];
const PLAYBACK_URL_KEYS = [
  'playbackUrl', 'playbackURL', 'videoUrl', 'streamUrl', 'hlsUrl',
  'flvUrl', 'mp4Url', 'm3u8', 'url', 'uri'
];

function createError(message, statusCode, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function cleanToken(value) {
  return fleetxService.cleanEnv(value).replace(/^(?:Bearer\s+)+/i, '').trim();
}

function dmsBaseUrl() {
  const configured = fleetxService.cleanEnv(process.env.FLEETX_DMS_BASE_URL);
  const value = (configured || DEFAULT_DMS_BASE_URL).replace(/\/+$/, '');
  let url;
  try {
    url = new URL(value);
  } catch {
    throw createError('FleetX video service URL is not configured correctly.', 500, 'INVALID_DMS_URL');
  }
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if (!['https:', 'http:'].includes(url.protocol) ||
    (url.protocol === 'http:' && !loopback) || url.username || url.password) {
    throw createError('FleetX video service URL is not configured correctly.', 500, 'INVALID_DMS_URL');
  }
  return url.toString().replace(/\/$/, '');
}

function getRemainingTime(deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw createError('FleetX is taking too long, please try again.', 504, 'FLEETX_TIMEOUT');
  }
  return remaining;
}

function mapFleetxError(error) {
  const status = Number(error?.response?.status || error?.statusCode);
  const code = String(error?.code || error?.cause?.code || '');
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || code === 'FLEETX_TIMEOUT') {
    return createError('FleetX is taking too long, please try again.', 504, 'FLEETX_TIMEOUT');
  }
  if (status === 401) {
    return createError('FleetX login expired. Please try again or contact your administrator.', 401, 'FLEETX_UNAUTHORIZED');
  }
  if (status === 403) {
    return createError(
      'Camera access is not enabled for this FleetX account. Please contact FleetX support.',
      403,
      'FLEETX_FORBIDDEN'
    );
  }
  if (status === 404) {
    return createError(
      'No recording found for this time. Old footage is overwritten by the camera, try a recent time.',
      404,
      'FLEETX_NOT_FOUND'
    );
  }
  return createError('FleetX could not complete this request. Please try again.', 502, 'FLEETX_REQUEST_FAILED');
}

async function requestDmsGet(path, params) {
  const deadline = Date.now() + REQUEST_BUDGET_MS;
  const baseUrl = dmsBaseUrl();
  const url = `${baseUrl}${path}`;
  const fallbackToken = cleanToken(process.env.FLEETX_BEARER_TOKEN);
  let token;
  try {
    token = fallbackToken || await fleetxService.getAccessToken({
      timeoutMs: getRemainingTime(deadline)
    });
  } catch (error) {
    if (['ECONNABORTED', 'ETIMEDOUT', 'FLEETX_TIMEOUT'].includes(error.code)) {
      throw mapFleetxError(error);
    }
    throw createError(
      'FleetX login failed. Please check the FleetX API key / username / password in the settings.',
      502,
      'FLEETX_LOGIN_FAILED'
    );
  }

  const headers = {
    accept: 'application/json, text/plain, */*',
    'accept-language': 'en',
    authorization: `Bearer ${token}`,
    clientid: 'fleetxweb',
    origin: 'https://app.fleetx.io',
    referer: 'https://app.fleetx.io/'
  };
  const makeRequest = requestToken => axios.get(url, {
    params,
    timeout: getRemainingTime(deadline),
    headers: { ...headers, authorization: `Bearer ${requestToken}` }
  });

  let response;
  let usedToken = token;
  try {
    response = await makeRequest(token);
  } catch (error) {
    if (Number(error.response?.status) !== 401) throw mapFleetxError(error);
    let refreshedToken;
    try {
      refreshedToken = fallbackToken
        ? (await fleetxService.login({ timeoutMs: getRemainingTime(deadline) })).token
        : await fleetxService.refreshAccessToken(token, { timeoutMs: getRemainingTime(deadline) });
    } catch (loginError) {
      if (['ECONNABORTED', 'ETIMEDOUT', 'FLEETX_TIMEOUT'].includes(loginError.code)) {
        throw mapFleetxError(loginError);
      }
      throw createError(
        'FleetX login failed. Please check the FleetX API key / username / password in the settings.',
        502,
        'FLEETX_LOGIN_FAILED'
      );
    }
    try {
      response = await makeRequest(refreshedToken);
      usedToken = refreshedToken;
    } catch (retryError) {
      throw mapFleetxError(retryError);
    }
  }

  if (![200, 202].includes(response.status)) {
    throw mapFleetxError({ statusCode: response.status });
  }
  return { response, token: usedToken };
}

function dateRange(date) {
  const value = String(date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw createError('Choose a valid date.', 400, 'INVALID_DATE');
  }
  const start = new Date(`${value}T00:00:00+05:30`).getTime();
  const end = new Date(start + 24 * 60 * 60 * 1000 - 1).getTime();
  const calendarDate = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(calendarDate.getTime()) ||
    calendarDate.toISOString().slice(0, 10) !== value) {
    throw createError('Choose a valid date.', 400, 'INVALID_DATE');
  }
  return { from: start, to: end };
}

function playbackRange(deviceId, fromValue, toValue) {
  const id = String(deviceId || '').trim();
  if (!id) throw createError('Select a camera before playing a video.', 400, 'DEVICE_REQUIRED');
  if (id.length > 200) throw createError('The selected camera ID is invalid.', 400, 'INVALID_DEVICE');
  const from = /^\d+$/.test(String(fromValue ?? '')) ? Number(fromValue) : NaN;
  const to = /^\d+$/.test(String(toValue ?? '')) ? Number(toValue) : NaN;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) {
    throw createError('Choose a valid playback start and end time.', 400, 'INVALID_TIME');
  }
  if (from >= to) throw createError('The playback start time must be before its end time.', 400, 'INVALID_RANGE');
  if (to - from > MAX_PLAYBACK_WINDOW_MS) {
    throw createError('Playback can be requested for up to 60 minutes at a time.', 400, 'RANGE_TOO_LARGE');
  }
  return { deviceId: id, from, to };
}

function findArray(value, depth = 0) {
  if (Array.isArray(value)) return value.filter(item => item && typeof item === 'object' && !Array.isArray(item));
  if (!value || typeof value !== 'object' || depth > 5) return [];
  for (const key of CAMERA_ARRAY_KEYS) {
    const child = Object.entries(value).find(([name]) => name.toLowerCase() === key)?.[1];
    if (child !== undefined) {
      const found = findArray(child, depth + 1);
      if (found.length) return found;
    }
  }
  return [];
}

function getValue(record, ...keys) {
  const entries = Object.entries(record || {});
  for (const key of keys) {
    const value = entries.find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function getNestedValue(record, path) {
  return path.split('.').reduce((value, key) => {
    if (!value || typeof value !== 'object') return undefined;
    return getValue(value, key);
  }, record);
}

function textValue(value) {
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  return '';
}

function cameraVehicleNumber(camera) {
  const direct = textValue(
    getValue(camera, 'vehicleNumber', 'vehicleNo', 'registrationNumber', 'vehicleRegistrationNumber', 'assetName')
  ) || textValue(getNestedValue(camera, 'vehicle.vehicleNumber')) ||
    textValue(getNestedValue(camera, 'vehicle.registrationNumber'));
  if (direct) return normalizeVehicleNumber(direct);
  const id = textValue(getValue(camera, 'cameraId', 'deviceId', 'device_id', 'id', '_id', 'serialNumber'));
  const prefix = id.replace(/[_-](?:CAM(?:ERA)?|DVR)(?:[_-].*)?$/i, '');
  return /^[A-Z]{2}\d{1,2}[A-Z]{1,3}\d{1,4}$/i.test(prefix)
    ? normalizeVehicleNumber(prefix)
    : '';
}

function normalizeStatus(record) {
  const value = getValue(record, 'status', 'deviceStatus', 'onlineStatus', 'online', 'isOnline');
  if (typeof value === 'boolean') return value ? 'online' : 'offline';
  const text = textValue(value).toLowerCase();
  if (['online', 'connected', 'active', '1', 'true'].includes(text)) return 'online';
  if (['offline', 'disconnected', 'inactive', '0', 'false'].includes(text)) return 'offline';
  return text || null;
}

function normalizeCameras(payload, vehicles = []) {
  const vehicleByNumber = new Map(vehicles.map(vehicle => {
    const number = normalizeVehicleNumber(vehicle.normalizedVehicleNumber || vehicle.vehicleNumber || '');
    return [number, vehicle.vehicleNumber || number];
  }));
  return findArray(payload).map(camera => {
    const deviceId = textValue(getValue(
      camera, 'cameraId', 'deviceId', 'device_id', 'dvrId', 'id', '_id', 'serialNumber'
    )) || textValue(getNestedValue(camera, 'device.id'));
    if (!deviceId) return null;
    const candidate = cameraVehicleNumber(camera);
    const vehicleNumber = vehicleByNumber.get(candidate) || candidate || null;
    return {
      deviceId,
      name: textValue(getValue(camera, 'cameraName', 'deviceName', 'name', 'alias', 'title')) || `Camera ${deviceId}`,
      vehicleNumber,
      status: normalizeStatus(camera)
    };
  }).filter(Boolean);
}

function findMediaUrl(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return '';
  if (Array.isArray(value)) {
    for (const child of value) {
      const found = findMediaUrl(child, depth + 1);
      if (found) return found;
    }
    return '';
  }
  for (const key of PLAYBACK_URL_KEYS) {
    const child = getValue(value, key);
    if (typeof child === 'string' && child.trim()) return child.trim();
  }
  for (const child of Object.values(value)) {
    const found = findMediaUrl(child, depth + 1);
    if (found) return found;
  }
  return '';
}

function findMediaType(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return '';
  if (Array.isArray(value)) {
    for (const child of value) {
      const found = findMediaType(child, depth + 1);
      if (found) return found;
    }
    return '';
  }
  for (const key of ['mediaType', 'mimeType', 'contentType', 'videoType', 'format', 'protocol', 'type']) {
    const text = textValue(getValue(value, key)).toLowerCase();
    if (/mpegurl|m3u8|hls/.test(text)) return 'hls';
    if (/flv/.test(text)) return 'flv';
    if (/mp4|video\/mp4/.test(text)) return 'mp4';
  }
  for (const child of Object.values(value)) {
    const found = findMediaType(child, depth + 1);
    if (found) return found;
  }
  return '';
}

function findPendingStatus(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return false;
  if (Array.isArray(value)) return value.some(item => findPendingStatus(item, depth + 1));
  const status = textValue(getValue(value, 'status', 'state', 'jobStatus', 'message')).toLowerCase();
  if (/pending|prepar|queued|processing|in[_ -]?progress/.test(status)) return true;
  return Object.values(value).some(child => findPendingStatus(child, depth + 1));
}

function containsCredential(url, token) {
  const config = fleetxService.getConfig();
  const basic = String(config.authHeader || '').replace(/^(?:Basic\s+)+/i, '').trim();
  const secrets = [
    token,
    cleanToken(process.env.FLEETX_BEARER_TOKEN),
    config.username,
    config.password,
    basic
  ].filter(Boolean);
  let pathAndQuery = '';
  try {
    const parsed = new URL(url);
    pathAndQuery = `${parsed.pathname}${parsed.search}`;
    pathAndQuery = decodeURIComponent(pathAndQuery);
  } catch {
    return true;
  }
  return secrets.some(secret => pathAndQuery.includes(secret));
}

function playbackResult(response, token) {
  const rawUrl = findMediaUrl(response.data);
  if (rawUrl) {
    let url;
    try {
      url = new URL(rawUrl, dmsBaseUrl());
    } catch {
      url = null;
    }
    if (url && ['http:', 'https:'].includes(url.protocol) &&
      !url.username && !url.password && !containsCredential(url.href, token)) {
      const type = findMediaType(response.data) ||
        (/\.m3u8(?:[?#]|$)/i.test(url.href) ? 'hls'
          : /\.flv(?:[?#]|$)/i.test(url.href) ? 'flv'
            : /\.(?:mp4|m4v|webm|mov)(?:[?#]|$)/i.test(url.href) ? 'mp4'
              : 'embed');
      return { status: 'ready', url: url.toString(), mediaType: type };
    }
  }
  if (response.status === 202 || findPendingStatus(response.data)) {
    return { status: 'preparing' };
  }
  return { status: 'notFound' };
}

async function getCameras(date, vehicles = []) {
  const range = dateRange(date);
  const { response } = await requestDmsGet('/dms/v1/dvr', range);
  return normalizeCameras(response.data, vehicles);
}

async function getPlayback(deviceId, from, to) {
  const range = playbackRange(deviceId, from, to);
  const { response, token } = await requestDmsGet('/dms/v1/playback', {
    deviceId: range.deviceId,
    assetId: range.deviceId,
    queryStartTime: range.from,
    queryEndTime: range.to
  });
  return playbackResult(response, token);
}

module.exports = {
  DEFAULT_DMS_BASE_URL,
  MAX_PLAYBACK_WINDOW_MS,
  dateRange,
  findArray,
  findMediaUrl,
  findMediaType,
  getCameras,
  getPlayback,
  normalizeCameras,
  playbackRange,
  playbackResult
};
