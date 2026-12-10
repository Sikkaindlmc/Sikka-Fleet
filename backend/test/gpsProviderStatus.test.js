'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { publicProviderStatuses } = require('../services/gpsProviderStatus');

test('public provider status is per-provider and never includes raw errors or secrets', () => {
  const statuses = publicProviderStatuses([
    {
      provider: 'FleetX',
      status: 'Error',
      lastErrorMessage: 'FleetX login returned HTTP 401: password=private-token',
      lastSuccessTime: '2026-12-08T10:00:00.000Z',
      lastErrorCode: 401,
      vehiclesReceived: 3
    },
    {
      provider: 'Wheelseye',
      status: 'Connected',
      lastSuccessTime: '2026-12-08T10:05:00.000Z',
      vehiclesReceived: 8
    }
  ]);
  const fleetx = statuses.find(status => status.provider === 'FleetX');
  const wheelseye = statuses.find(status => status.provider === 'Wheelseye');

  assert.equal(statuses.length, 2);
  assert.equal(fleetx.message, 'FleetX login failed: username, password or Basic key is wrong.');
  assert.equal(fleetx.lastSuccessTime, '2026-12-08T10:00:00.000Z');
  assert.equal(wheelseye.status, 'Connected');
  assert.equal(wheelseye.vehiclesReceived, 8);
  assert.equal(JSON.stringify(statuses).includes('private-token'), false);
  assert.equal(JSON.stringify(statuses).includes('401'), false);
});

test('public provider status describes unavailable APIs without exposing transport errors', () => {
  const status = publicProviderStatuses([{
    provider: 'FleetX',
    status: 'Error',
    lastErrorMessage: 'FleetX request failed: ECONNABORTED https://private-url'
  }]).find(item => item.provider === 'FleetX');

  assert.equal(status.message, 'FleetX server did not respond. Will retry at next sync.');
  assert.equal(JSON.stringify(status).includes('private-url'), false);
  assert.equal(JSON.stringify(status).includes('ECONNABORTED'), false);
});

test('FleetX login timeouts are reported as connection failures, not bad credentials', () => {
  const status = publicProviderStatuses([{
    provider: 'FleetX',
    status: 'Error',
    lastErrorMessage: 'FleetX login request failed: ECONNABORTED'
  }]).find(item => item.provider === 'FleetX');

  assert.equal(status.message, 'FleetX server did not respond. Will retry at next sync.');
});

test('FleetX HTTP 400 is a connection configuration error, not a credential error', () => {
  const status = publicProviderStatuses([{
    provider: 'FleetX',
    status: 'Error',
    lastErrorMessage: 'FleetX login returned HTTP 400: Something went wrong !'
  }]).find(item => item.provider === 'FleetX');

  assert.equal(
    status.message,
    'FleetX rejected the login request. The FleetX connection settings on the server need to be checked.'
  );
  assert.notEqual(status.message, 'FleetX login failed: username or password is wrong.');
});

test('FleetX HTTP 401 reports invalid login credentials', () => {
  const status = publicProviderStatuses([{
    provider: 'FleetX',
    status: 'Error',
    lastErrorMessage: 'FleetX login returned HTTP 401: Unauthorized'
  }]).find(item => item.provider === 'FleetX');

  assert.equal(status.message, 'FleetX login failed: username, password or Basic key is wrong.');
});

test('FleetX missing authorization key is reported without exposing values', () => {
  const status = publicProviderStatuses([{
    provider: 'FleetX',
    status: 'Error',
    lastErrorMessage: 'FleetX authorization key is not set on the server'
  }]).find(item => item.provider === 'FleetX');

  assert.equal(status.message, 'FleetX authorization key is not set on the server.');
});

test('a successful FleetX response explains when no live vehicles match registered vehicles', () => {
  const status = publicProviderStatuses([{
    provider: 'FleetX',
    status: 'Connected',
    vehicleCount: 0,
    vehiclesReceived: 4
  }]).find(item => item.provider === 'FleetX');

  assert.equal(
    status.message,
    'FleetX returned 4 GPS vehicle(s), but none match an active FleetX registration. Add or link them in Vehicle Registry.'
  );
});

test('a successful empty FleetX response does not look like a sync that never ran', () => {
  const status = publicProviderStatuses([{
    provider: 'FleetX',
    status: 'Connected',
    vehicleCount: 6,
    vehiclesReceived: 0
  }]).find(item => item.provider === 'FleetX');

  assert.equal(status.message, 'FleetX login worked but returned no vehicles.');
});
