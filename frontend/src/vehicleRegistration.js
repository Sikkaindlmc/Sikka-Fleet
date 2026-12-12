export const VEHICLE_REGISTRATION_ERROR =
 'Invalid Vehicle Registration Number. Please enter a valid Indian RTO registration number (e.g., UP14GT0300 or DL01L2190).';

export function normalizeVehicleRegistrationInput(value) {
 return String(value || '')
  .normalize('NFKC')
  .toUpperCase()
  .replace(/\s/g, '')
  .replace(/[^A-Z0-9-]/g, '')
  .replace(/(.?)-.*-/, '$1-')
  .replace(/-{2,}/g, '-');
}

export function validateVehicleRegistration(value) {
 const normalized = String(value || '')
  .normalize('NFKC')
  .toUpperCase()
  .replace(/\s/g, '')
  .replace(/-/g, '');
 const regex = /^(?:AN|AP|AR|AS|BR|CG|CH|DD|DL|DN|GA|GJ|HR|HP|JH|JK|KA|KL|LA|LD|MH|ML|MN|MP|MZ|NL|OD|PB|PY|RJ|SK|TN|TR|TS|UK|UP|WB)\d{1,2}[A-Z]{0,3}\d{4}$/;
 if (!regex.test(normalized) || /0000$/.test(normalized)) {
  return {valid:false,normalized,error:VEHICLE_REGISTRATION_ERROR};
 }
 return {valid:true,normalized};
}
