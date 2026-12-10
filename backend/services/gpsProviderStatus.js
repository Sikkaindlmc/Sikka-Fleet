'use strict';

const { GPS_PROVIDERS } = require('./gpsProviders');

function providerLabel(provider) {
  return provider === 'FleetX' ? 'FleetX' : 'WheelsEye';
}

function describeProviderFailure(provider, error) {
  const label = providerLabel(provider);
  const message = String(error || '').toLowerCase();
  if (provider === 'FleetX' && /login.*http 401/.test(message)) {
    return 'FleetX login failed: username, password or Basic key is wrong.';
  }
  if (provider === 'FleetX' && /login.*http 400/.test(message)) {
    return 'FleetX rejected the login request. The FleetX connection settings on the server need to be checked.';
  }
  if (provider === 'FleetX' && /authorization key is not set/.test(message)) {
    return 'FleetX authorization key is not set on the server.';
  }
  if (provider === 'FleetX' &&
    /timeout|timed out|econn|enotfound|network|unreachable|request failed/.test(message)) {
    return 'FleetX server did not respond. Will retry at next sync.';
  }
  if (/http (401|403)|unauthorized|token.*(?:invalid|expired)/.test(message)) {
    return `${label} authorization failed. Please ask an administrator to check its access settings.`;
  }
  if (/timeout|timed out|econn|enotfound|network|unreachable|request failed/.test(message)) {
    return `${label} did not respond. Last good data is shown where available.`;
  }
  return `${label} sync failed. Please try again after some time. Last good data is shown where available.`;
}

function publicProviderStatus(provider, status) {
  const record = status || {};
  const name = providerLabel(provider);
  const state = record.status || 'Disconnected';
  return {
    provider,
    status: state,
    lastAttemptTime: record.lastAttemptTime || null,
    lastSuccessTime: record.lastSuccessTime || null,
    vehicleCount: Number(record.vehicleCount) || 0,
    vehiclesReceived: Number(record.vehiclesReceived) || 0,
    vehiclesNotResponding: Number(record.vehiclesNotResponding) || 0,
    registrationError: String(record.lastRegistrationError || ''),
    message: state === 'Error'
      ? describeProviderFailure(provider, record.lastErrorMessage)
      : state === 'Disconnected'
        ? record.vehicleCount === 0
          ? `No active vehicles are registered with ${name}.`
          : `${name} has not completed a successful sync yet.`
        : state === 'Disabled'
          ? `${name} sync is disabled.`
          : state === 'Connected' &&
              provider === 'FleetX' &&
              Number(record.vehiclesReceived) === 0
            ? 'FleetX login worked but returned no vehicles.'
          : state === 'Connected' &&
              Number(record.vehicleCount) === 0 &&
              Number(record.vehiclesReceived) === 0
            ? `${name} is connected, but no live GPS vehicle data was returned.`
          : state === 'Connected' &&
              Number(record.vehicleCount) === 0 &&
              Number(record.vehiclesReceived) > 0
            ? `${name} returned ${Number(record.vehiclesReceived)} GPS vehicle(s), but none match an active ${name} registration. Add or link them in Vehicle Registry.`
          : ''
  };
}

function publicProviderStatuses(records = []) {
  const byProvider = new Map((Array.isArray(records) ? records : [])
    .map(record => [record.provider, record]));
  return GPS_PROVIDERS.map(provider => publicProviderStatus(provider, byProvider.get(provider)));
}

module.exports = {
  describeProviderFailure,
  publicProviderStatus,
  publicProviderStatuses
};
