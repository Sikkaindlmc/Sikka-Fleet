'use strict';

const axios = require('axios');
const FormData = require('form-data');
const M = require('../models');

const DEFAULT_TIMEOUT_MS = 20000;
const TOKEN_KEY = 'fleetx';
const DEFAULT_HISTORY_FIELDS = [
  'COURSE','TYPE','LATITUDE','LONGITUDE','CREATE_DATE','DEVICE_ID','TIMESTAMP',
  'STATUS','SPEED','VEHICLE_ID','VEHICLE_NAME','VEHICLE_NUMBER','DRIVER_NAME',
  'DURATION_ENGINE_ON','TOTAL_ODOMETER','CURRENT_ODOMETER'
];
let cachedToken = '';
let cachedTokenExpiresAt = 0;
let loginPromise = null;

function cleanEnv(value) {
  let cleaned = String(value || '').trim();
  if (cleaned.length >= 2 && cleaned[0] === cleaned[cleaned.length - 1] &&
    (cleaned[0] === '"' || cleaned[0] === "'")) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function getConfig() {
  return {
    loginUrl: cleanEnv(process.env.FLEETX_LOGIN_URL),
    liveUrl: cleanEnv(process.env.FLEETX_LIVE_URL),
    historyUrl: cleanEnv(process.env.FLEETX_HISTORY_URL),
    clientId: cleanEnv(process.env.FLEETX_CLIENT_ID),
    authHeader: cleanEnv(process.env.FLEETX_AUTH_HEADER),
    username: cleanEnv(process.env.FLEETX_USERNAME),
    password: cleanEnv(process.env.FLEETX_PASSWORD)
  };
}

function validateUrl(value, variableName) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${variableName} is missing or invalid`);
  }
  const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if (!['https:', 'http:'].includes(url.protocol) ||
    (url.protocol === 'http:' && !isLoopback) || url.username || url.password) {
    throw new Error(`${variableName} must be an HTTP(S) URL without embedded credentials`);
  }
  return url.toString();
}

function secretValues(config, extraToken) {
  const values = [
    config?.authHeader,
    config?.username,
    config?.password,
    extraToken
  ].filter(Boolean);
  if (config?.authHeader) {
    const encoded = config.authHeader.replace(/^Basic\s+/i, '');
    values.push(encoded);
    try {
      values.push(Buffer.from(encoded, 'base64').toString('utf8'));
    } catch {
      // The original credential value is still redacted.
    }
  }
  return [...new Set(values)].sort((a, b) => b.length - a.length);
}

function safeText(value, config, token) {
  let text = String(value || '');
  for (const secret of secretValues(config, token)) {
    text = text.split(secret).join('[redacted]');
  }
  return text.replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]').replace(/\s+/g, ' ').trim().slice(0, 300);
}

function responseMessage(data, config, token) {
  if (typeof data === 'string') return safeText(data, config, token);
  if (!data || typeof data !== 'object') return '';
  const candidate = data.message || data.error_description || data.error ||
    data.detail || data.msg || data.data?.message || data.data?.error;
  return typeof candidate === 'string' ? safeText(candidate, config, token) : '';
}

function safeLoginUrl(value) {
  const url = new URL(value);
  url.search = '';
  url.hash = '';
  return url.toString();
}

function logLoginRequest(url, headers, bodyKeys) {
  console.info('[FleetX login] request', {
    url: safeLoginUrl(url),
    method: 'POST',
    contentType: String(headers['content-type'] || headers['Content-Type'] || '')
      .split(';', 1)[0],
    headerNames: Object.keys(headers).map(name =>
      name.toLowerCase() === 'content-type' ? 'Content-Type' : name
    ),
    bodyKeys
  });
}

function logLoginResponse(status, message) {
  console.info('[FleetX login] response', { status: status || null, message: message || '' });
}

function accessTokenFromResponse(data) {
  return data?.access_token || data?.accessToken || data?.token ||
    data?.data?.access_token || data?.data?.accessToken || data?.data?.token;
}

function requestFailure(label, error, config, token) {
  const status = Number(error.response?.status || error.statusCode);
  const message = responseMessage(error.response?.data, config, token);
  const failure = new Error(
    `${label}${status ? ` returned HTTP ${status}` : ' request failed'}${message ? `: ${message}` : ''}`
  );
  if (status) failure.statusCode = status;
  else if (error.code) failure.code = String(error.code).replace(/[^A-Z0-9_-]/gi, '');
  return failure;
}

function setCachedToken(token, expiresAt) {
  cachedToken = token;
  const expiryMs = expiresAt ? new Date(expiresAt).getTime() : 0;
  const remainingMs = expiryMs ? expiryMs - Date.now() : 0;
  const refreshMarginMs = remainingMs > 0 ? Math.min(60000, remainingMs * 0.1) : 0;
  cachedTokenExpiresAt = expiryMs ? expiryMs - refreshMarginMs : 0;
}

function expiryFromResponse(data) {
  const expiresIn = Number(data?.expires_in ?? data?.expiresIn);
  return Number.isFinite(expiresIn) && expiresIn > 0
    ? new Date(Date.now() + expiresIn * 1000)
    : null;
}

async function persistToken(token, data) {
  const expiresAt = expiryFromResponse(data);
  await M.FleetXAuthToken.findOneAndUpdate(
    { key: TOKEN_KEY },
    { $set: {
      accessToken: token,
      refreshToken: data?.refresh_token || data?.refreshToken || undefined,
      tokenType: data?.token_type || data?.tokenType || 'bearer',
      expiresAt
    } },
    { upsert: true, returnDocument: 'after', runValidators: true }
  );
  return expiresAt;
}

async function loadStoredToken() {
  const stored = await M.FleetXAuthToken.findOne({ key: TOKEN_KEY })
    .select('+accessToken')
    .lean();
  if (!stored?.accessToken) return null;
  if (stored.expiresAt && new Date(stored.expiresAt).getTime() <= Date.now()) return null;
  return stored;
}

function clearTokenCache() {
  cachedToken = '';
  cachedTokenExpiresAt = 0;
  loginPromise = null;
}

async function login({ timeoutMs } = {}) {
  const config = getConfig();
  const loginUrl = validateUrl(config.loginUrl, 'FLEETX_LOGIN_URL');
  if (!config.username || !config.password) {
    throw new Error('FLEETX_USERNAME or FLEETX_PASSWORD is not configured');
  }
  if (!config.clientId) {
    throw new Error('FLEETX_CLIENT_ID is not configured');
  }
  const form = new FormData();
  const bodyKeys = ['username', 'password', 'grant_type'];
  form.append('username', config.username);
  form.append('password', config.password);
  form.append('grant_type', 'password');
  const headers = { Accept: 'application/json', ...form.getHeaders() };
  logLoginRequest(loginUrl, headers, bodyKeys);

  let response;
  try {
    response = await axios.post(loginUrl, form, {
      timeout: Number(timeoutMs) || DEFAULT_TIMEOUT_MS,
      headers
    });
  } catch (error) {
    const responseToken = accessTokenFromResponse(error.response?.data);
    logLoginResponse(
      error.response?.status,
      responseMessage(error.response?.data, config, responseToken) ||
        safeText(error.message, config, responseToken)
    );
    throw requestFailure('FleetX login', error, config, responseToken);
  }
  const token = accessTokenFromResponse(response.data);
  logLoginResponse(response.status, responseMessage(response.data, config, token));
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('FleetX login response did not contain a bearer token');
  }
  const cleanToken = token.trim();
  const expiresAt = await persistToken(cleanToken, response.data);
  setCachedToken(cleanToken, expiresAt);
  return { token: cleanToken, response };
}

async function getAccessToken(options = {}) {
  if (cachedToken && (!cachedTokenExpiresAt || Date.now() < cachedTokenExpiresAt)) {
    return cachedToken;
  }
  if (!loginPromise) {
    loginPromise = loadStoredToken()
      .then(stored => {
        if (stored) {
          setCachedToken(stored.accessToken, stored.expiresAt);
          return stored.accessToken;
        }
        return login(options).then(result => result.token);
      })
      .finally(() => { loginPromise = null; });
  }
  return loginPromise;
}

async function refreshAccessToken(rejectedToken, options = {}) {
  if (loginPromise) return loginPromise;
  if (cachedToken && cachedToken !== rejectedToken &&
    (!cachedTokenExpiresAt || Date.now() < cachedTokenExpiresAt)) {
    return cachedToken;
  }
  cachedToken = '';
  cachedTokenExpiresAt = 0;
  await M.FleetXAuthToken.deleteOne({ key: TOKEN_KEY, accessToken: rejectedToken });
  if (!loginPromise) {
    loginPromise = login(options)
      .then(result => result.token)
      .finally(() => { loginPromise = null; });
  }
  return loginPromise;
}

function liveHeaders(token, config, includeBrowserHeaders = false) {
  const headers = {
    accept: 'application/json',
    authorization: `Bearer ${token}`,
    clientid: config.clientId
  };
  if (includeBrowserHeaders) {
    headers.origin = 'https://app.fleetx.io';
    headers.referer = 'https://app.fleetx.io/';
    headers['user-agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
  }
  return headers;
}

async function requestFleetxGet(url, token, options, label) {
  const config = getConfig();
  const timeout = Number(options?.timeoutMs) || DEFAULT_TIMEOUT_MS;
  try {
    const response = await axios.get(url, {
      timeout,
      headers: liveHeaders(token, config, options?.includeBrowserHeaders)
    });
    return response;
  } catch (error) {
    if (Number(error.response?.status || error.statusCode) !== 403 ||
      options?.includeBrowserHeaders) {
      throw requestFailure(label, error, config, token);
    }
    try {
      const response = await axios.get(url, {
        timeout,
        headers: liveHeaders(token, config, true)
      });
      return response;
    } catch (fallbackError) {
      throw requestFailure(label, fallbackError, config, token);
    }
  }
}

async function requestLive(token, options = {}) {
  const config = getConfig();
  const liveUrl = validateUrl(config.liveUrl, 'FLEETX_LIVE_URL');
  return requestFleetxGet(liveUrl, token, options, 'FleetX live request');
}

function epochMilliseconds(value, fieldName) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const numeric = String(value ?? '').trim();
  if (/^\d+$/.test(numeric)) return Number(numeric);
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) throw new Error(`FleetX history ${fieldName} is invalid`);
  return timestamp;
}

function historyUrl(query = {}) {
  const config = getConfig();
  const url = new URL(validateUrl(config.historyUrl, 'FLEETX_HISTORY_URL'));
  const fields = {
    ...query,
    skipOBD: true,
    fields: DEFAULT_HISTORY_FIELDS
  };
  if (fields.fields && Array.isArray(fields.fields)) fields.fields = fields.fields.join(',');
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue;
    if (key === 'from' || key === 'to') {
      url.searchParams.set(key, String(epochMilliseconds(value, key)));
    } else if (key === 'vehicleId') {
      const vehicleId = String(value).trim();
      if (!/^\d+$/.test(vehicleId)) {
        throw new Error('FleetX history vehicleId must be numeric');
      }
      url.searchParams.set(key, vehicleId);
    } else {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

async function requestHistory(query, token, options = {}) {
  const config = getConfig();
  return requestFleetxGet(
    historyUrl(query), token, options, 'FleetX history request'
  );
}

async function fetchWithToken(request, options = {}) {
  const token = await getAccessToken(options);
  try {
    return await request(token, { includeBrowserHeaders: false });
  } catch (error) {
    if (Number(error.statusCode) !== 401) throw error;
    const refreshedToken = await refreshAccessToken(token, options);
    return request(refreshedToken, { includeBrowserHeaders: true });
  }
}

async function fetchLive(options = {}) {
  return fetchWithToken((token, retryOptions) =>
    requestLive(token, { ...options, ...retryOptions }), options);
}

async function fetchHistory(query = {}, options = {}) {
  return fetchWithToken((token, retryOptions) =>
    requestHistory(query, token, { ...options, ...retryOptions }), options);
}

module.exports = {
  DEFAULT_HISTORY_FIELDS,
  DEFAULT_TIMEOUT_MS,
  cleanEnv,
  clearTokenCache,
  fetchHistory,
  fetchLive,
  getAccessToken,
  getConfig,
  historyUrl,
  login,
  requestHistory,
  requestLive,
  refreshAccessToken,
  safeText
};
