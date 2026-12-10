'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const fleetxService = require('../services/fleetxService');
const { mapProviderPayload } = require('../services/gpsProviderData');

function findVehicleRows(value, depth = 0) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object' || depth > 3) return null;
  for (const key of [
    'data', 'vehicles', 'items', 'results', 'response', 'list', 'records', 'content',
    'vehicleList', 'vehicleDetails', 'live', 'liveVehicles', 'vehicleLocations',
    'vehicleStatusList', 'vehicleInfoList'
  ]) {
    const rows = findVehicleRows(value[key], depth + 1);
    if (rows) return rows;
  }
  return null;
}

function indiaTodayRange(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const start = Date.parse(`${values.year}-${values.month}-${values.day}T00:00:00+05:30`);
  return { from: start, to: start + 24 * 60 * 60 * 1000 - 1 };
}

function firstVehicleId(vehicle) {
  const value = vehicle?.vehicleId ?? vehicle?.VEHICLE_ID ?? vehicle?.id ??
    vehicle?.vehicle?.vehicleId ?? vehicle?.vehicle?.id;
  return /^\d+$/.test(String(value ?? '').trim()) ? String(value).trim() : '';
}

function redactSample(value) {
  if (Array.isArray(value)) return value.map(redactSample);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    /token|password|authorization|secret|basic/i.test(key)
      ? '[redacted]'
      : redactSample(item)
  ]));
}

async function main() {
  const mongoUri = String(process.env.MONGO_URI || process.env.MONGODB_URI || '').trim();
  if (!mongoUri) throw new Error('MONGO_URI or MONGODB_URI is not configured');
  await mongoose.connect(mongoUri, {
    dbName: process.env.MONGODB_DB_NAME || undefined,
    serverSelectionTimeoutMS: 7000
  });
  const originalInfo = console.info;
  console.info = () => {};
  try {
    const login = await fleetxService.login();
    console.log(`login HTTP ${login.response.status}`);
    console.log('access token stored in MongoDB');

    const live = await fleetxService.fetchLive();
    const vehicles = findVehicleRows(live.data);
    if (!vehicles) throw new Error('FleetX live response did not contain vehicles[]');
    console.log(`live HTTP ${live.status}`);
    console.log(`vehicles ${vehicles.length}: ${vehicles.map(vehicle =>
      String(vehicle?.vehicleNumber ?? vehicle?.VEHICLE_NUMBER ??
        vehicle?.vehicle_number ?? vehicle?.registrationNumber ?? 'N/A')
    ).join(', ')}`);

    if (!vehicles.length) throw new Error('FleetX live response contained no vehicles');
    console.log('sample live record field types:');
    console.log(JSON.stringify(Object.fromEntries(Object.entries(vehicles[0]).map(([key, value]) => [
      key, value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
    ])), null, 2));
    console.log('sample live record:');
    console.log(JSON.stringify(redactSample(vehicles[0]), null, 2));
    const mappedLive = mapProviderPayload(live.data, 'FleetX');
    const sample = mappedLive.records[0];
    if (sample) {
      console.log('mapped GPS fields:');
      console.log(JSON.stringify({
        vehicleNumber: sample.vehicleNumber,
        vehicleId: sample.vehicleId,
        latitude: sample.lat,
        longitude: sample.lng,
        speed: sample.speed,
        ignition: sample.ignition,
        gpsTime: sample.gpsTime
      }, null, 2));
    }
    const vehicleId = firstVehicleId(vehicles[0]);
    if (!vehicleId) throw new Error('The first FleetX live vehicle has no numeric vehicleId');
    const history = await fleetxService.fetchHistory({
      ...indiaTodayRange(),
      vehicleId,
      skipOBD: true
    });
    const mappedHistory = mapProviderPayload(history.data, 'FleetX');
    if (!mappedHistory.validResponse) {
      throw new Error('FleetX history response did not contain a points list');
    }
    console.log(`history HTTP ${history.status}, ${mappedHistory.received} points`);
  } finally {
    console.info = originalInfo;
    await mongoose.disconnect();
  }
}

main().catch(error => {
  const config = fleetxService.getConfig();
  const message = fleetxService.safeText(error.message, config)
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, '[redacted MongoDB URI]');
  console.error(message);
  process.exitCode = 1;
});
