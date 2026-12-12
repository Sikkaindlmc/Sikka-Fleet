const INDIAN_RTO_STATES = new Set([
 'AN','AP','AR','AS','BR','CG','CH','DD','DL','DN','GA','GJ','HR','HP','JH','JK',
 'KA','KL','LA','LD','MH','ML','MN','MP','MZ','NL','OD','PB','PY','RJ','SK','TN',
 'TR','TS','UK','UP','WB'
]);

const VEHICLE_REGISTRATION_ERROR =
 'Invalid Vehicle Registration Number. Please enter a valid Indian RTO registration number (e.g., UP14GT0300 or DL01L2190).';

const VEHICLE_REGISTRATION_REGEX =
 /^(?:AN|AP|AR|AS|BR|CG|CH|DD|DL|DN|GA|GJ|HR|HP|JH|JK|KA|KL|LA|LD|MH|ML|MN|MP|MZ|NL|OD|PB|PY|RJ|SK|TN|TR|TS|UK|UP|WB)\d{1,2}[A-Z]{0,3}-?\d{4}$/;

function normalizeVehicleRegistration(value) {
 return String(value || '')
  .normalize('NFKC')
  .toUpperCase()
  .replace(/\s/g, '')
  .replace(/-/g, '')
  .replace(/[^A-Z0-9]/g, '');
}

function validateVehicleRegistration(value) {
 const normalized = normalizeVehicleRegistration(value).replace(/-/g, '');
 if (!VEHICLE_REGISTRATION_REGEX.test(normalized)
  && !VEHICLE_REGISTRATION_REGEX.test(`${normalized.slice(0, -4)}-${normalized.slice(-4)}`)) {
  return {valid:false,normalized,error:VEHICLE_REGISTRATION_ERROR};
 }
 if (/0000$/.test(normalized)) {
  return {valid:false,normalized,error:VEHICLE_REGISTRATION_ERROR};
 }
 const stateCode = normalized.slice(0, 2);
 if (!INDIAN_RTO_STATES.has(stateCode)) {
  return {valid:false,normalized,error:VEHICLE_REGISTRATION_ERROR};
 }
 return {valid:true,normalized};
}

module.exports = {
 INDIAN_RTO_STATES,
 VEHICLE_REGISTRATION_ERROR,
 VEHICLE_REGISTRATION_REGEX,
 normalizeVehicleRegistration,
 validateVehicleRegistration
};
