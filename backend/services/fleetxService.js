'use strict';

const axios = require('axios');

const DEFAULT_TIMEOUT_MS = 45000;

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
    byNumberUrl: cleanEnv(process.env.FLEETX_BY_NUMBER_URL),
    historyUrl: cleanEnv(process.env.FLEETX_HISTORY_URL),
    basicAuth: cleanEnv(process.env.FLEETX_BASIC_AUTH),
    username: cleanEnv(process.env.FLEETX_USERNAME),
    password: cleanEnv(process.env.FLEETX_PASSWORD),
    configuredToken: cleanEnv(process.env.FLEETX_TOKEN)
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
    config?.basicAuth,
    config?.username,
    config?.password,
    config?.configuredToken,
    extraToken
  ].filter(Boolean);
  if (config?.basicAuth) {
    const encoded = config.basicAuth.replace(/^Basic\s+/i, '');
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
  if (!data || typeof data !== 'object') return '';
  const candidate = data.message || data.error_description || data.error ||
    data.detail || data.msg || data.data?.message || data.data?.error;
  return typeof candidate === 'string' ? safeText(candidate, config, token) : '';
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

function getBasicAuthorization(config) {
  const value = config.basicAuth;
  if (!value) throw new Error('FLEETX_BASIC_AUTH is not configured');
  return /^Basic\s/i.test(value) ? value : `Basic ${value}`;
}

async function login({ timeoutMs } = {}) {
  const config = getConfig();
  if (!config.username || !config.password) {
    throw new Error('FLEETX_USERNAME or FLEETX_PASSWORD is not configured');
  }
  const loginUrl = validateUrl(config.loginUrl, 'FLEETX_LOGIN_URL');
  const form = new FormData();
  form.append('username', config.username);
  form.append('password', config.password);
  form.append('grant_type', 'password');
  let response;
  try {
    response = await axios.post(loginUrl, form, {
      timeout: Number(timeoutMs) || DEFAULT_TIMEOUT_MS,
      headers: {
        Accept: 'application/json',
        Authorization: getBasicAuthorization(config)
      }
    });
  } catch (error) {
    throw requestFailure('FleetX login', error, config);
  }
  const token = response.data?.access_token || response.data?.accessToken ||
    response.data?.token || response.data?.data?.access_token ||
    response.data?.data?.accessToken || response.data?.data?.token;
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('FleetX login response did not contain a bearer token');
  }
  return { token: token.trim(), response };
}

async function requestLive(token, { timeoutMs } = {}) {
  const config = getConfig();
  const liveUrl = validateUrl(config.liveUrl, 'FLEETX_LIVE_URL');
  try {
    return await axios.get(liveUrl, {
      timeout: Number(timeoutMs) || DEFAULT_TIMEOUT_MS,
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }
    });
  } catch (error) {
    throw requestFailure('FleetX live request', error, config, token);
  }
}

function byNumberUrl(vehicleNumber) {
  const config = getConfig();
  const marker = 'VEHICLENUMBERPLACEHOLDER';
  const containsPlaceholder = config.byNumberUrl.includes('{vehicleNumber}');
  const rawTemplate = containsPlaceholder
    ? config.byNumberUrl.replaceAll('{vehicleNumber}', marker)
    : config.byNumberUrl;
  const template = validateUrl(rawTemplate, 'FLEETX_BY_NUMBER_URL');
  const encodedNumber = encodeURIComponent(String(vehicleNumber || '').trim());
  if (!encodedNumber) throw new Error('A registered FleetX vehicle number is required');
  if (containsPlaceholder) {
    return template.replaceAll(marker, encodedNumber);
  }
  return `${template.replace(/\/+$/, '')}/${encodedNumber}`;
}

async function requestByNumber(vehicleNumber, token, { timeoutMs } = {}) {
  const config = getConfig();
  try {
    return await axios.get(byNumberUrl(vehicleNumber), {
      timeout: Number(timeoutMs) || DEFAULT_TIMEOUT_MS,
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }
    });
  } catch (error) {
    throw requestFailure('FleetX vehicle request', error, config, token);
  }
}

async function fetchLive(options = {}) {
  const { token } = await login(options);
  try {
    return await requestLive(token, options);
  } catch (error) {
    if (Number(error.statusCode) !== 401) throw error;
    const refreshed = await login(options);
    try {
      return await requestLive(refreshed.token, options);
    } catch (retryError) {
      throw retryError;
    }
  }
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  byNumberUrl,
  cleanEnv,
  fetchLive,
  getConfig,
  login,
  requestByNumber,
  requestLive,
  safeText
};
