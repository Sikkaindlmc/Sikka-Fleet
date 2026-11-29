'use strict';

const GPS_PROVIDERS = Object.freeze(['Wheelseye', 'FleetX']);
const PROVIDERS_BY_KEY = new Map(GPS_PROVIDERS.map(provider => [provider.toUpperCase(), provider]));

function canonicalGpsProvider(value) {
  return PROVIDERS_BY_KEY.get(String(value || '').trim().toUpperCase()) || null;
}

function vehicleGpsProviders(vehicle) {
  const values = [vehicle?.gpsLink, ...(vehicle?.gpsProviders || []).map(link => link?.name)];
  return [...new Set(values.map(canonicalGpsProvider).filter(Boolean))];
}

function vehicleHasGpsProvider(vehicle, provider) {
  const canonical = canonicalGpsProvider(provider);
  return Boolean(canonical && vehicleGpsProviders(vehicle).includes(canonical));
}

function primaryGpsProvider(vehicle) {
  return vehicleGpsProviders(vehicle)[0] || null;
}

module.exports = {
  GPS_PROVIDERS,
  canonicalGpsProvider,
  vehicleGpsProviders,
  vehicleHasGpsProvider,
  primaryGpsProvider
};
