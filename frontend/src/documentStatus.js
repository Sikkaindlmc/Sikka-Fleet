export const DOCUMENT_STATUS_RANGES = {
 green: [30,25],
 lightGreen: [24,20],
 lightOrange: [19,15],
 mediumOrange: [14,10],
 darkOrange: [9,6],
 lightRed: [5,3],
 mediumRed: [2,0]
};

export function indiaTodayIso() {
 const parts = new Intl.DateTimeFormat('en-CA', {
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(new Date());
 const values = Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type,p.value]));
 return `${values.year}-${values.month}-${values.day}`;
}

export function daysFromToday(validTo) {
 if (!validTo) return null;
 const target=datePartsInIndia(validTo);
 if (!target) return null;
 const today = indiaTodayIso().split('-').map(Number);
 const utcToday = utcCalendarTime(today[0],today[1],today[2]);
 const utcTo = utcCalendarTime(target[0],target[1],target[2]);
 return Math.round((utcTo-utcToday)/86400000);
}

function datePartsInIndia(value) {
 const raw=String(value);
 const isoMatch=/^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
 if (isoMatch) {
  const parts=isoMatch.slice(1).map(Number);
  return validCalendarDate(parts[0],parts[1],parts[2])?parts:null;
 }
 const parsedInput=parseDateMMDDYYYY(raw);
 if (parsedInput) return parsedInput.split('-').map(Number);
 const date=new Date(raw);
 if (!Number.isFinite(date.getTime())) return null;
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(date);
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,Number(part.value)]));
 return [values.year,values.month,values.day];
}

function utcCalendarTime(year,month,day) {
 const date=new Date(Date.UTC(2000,0,1));
 date.setUTCFullYear(year,month-1,day);
 return date.getTime();
}

export function documentStatusForRemaining(remaining) {
 if (!Number.isFinite(remaining)) return null;
 if (remaining < 0) return {key:'expired',label:'Expired',className:'expired',remaining};
 if (remaining > 30) return null;
 for (const [key,[min,max]] of Object.entries(DOCUMENT_STATUS_RANGES).reverse()) {
  if (remaining >= min && remaining <= max) {
   return {key,label:`${remaining} days`,className:key,remaining};
  }
 }
 return null;
}

export function documentStatus(validTo) {
 return documentStatusForRemaining(daysFromToday(validTo));
}

function validCalendarDate(year,month,day) {
 if (!Number.isInteger(year)||year<1||year>9999||!Number.isInteger(month)||month<1||month>12||!Number.isInteger(day)||day<1) return false;
 const date=new Date(Date.UTC(2000,0,1));
 date.setUTCFullYear(year,month-1,day);
 return date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day;
}

export function parseDateMMDDYYYY(value) {
 const match=/^(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])\/(\d{4})$/.exec(String(value??''));
 if (!match) return null;
 const [,month,day,year]=match;
 if (!validCalendarDate(Number(year),Number(month),Number(day))) return null;
 return `${year}-${month}-${day}`;
}

export function constrainDateInput(value) {
 if (/[^0-9/]/.test(value)) return null;
 if (!value.includes('/')) {
  if (value.length>8) return null;
  if (value.length<=2) return value;
  if (value.length<=4) return `${value.slice(0,2)}/${value.slice(2)}`;
  return `${value.slice(0,2)}/${value.slice(2,4)}/${value.slice(4)}`;
 }
 if (value.length>10) return null;
 return /^\d{0,2}(?:\/\d{0,2}(?:\/\d{0,4})?)?$/.test(value)?value:null;
}

export function dateInputValue(value) {
 if (!value) return '';
 const raw=String(value);
 const isoMatch=/^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
 if (isoMatch) {
  const [,year,month,day]=isoMatch;
  return validCalendarDate(Number(year),Number(month),Number(day))?`${month}/${day}/${year}`:'';
 }
 if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(raw)) return parseDateMMDDYYYY(raw)?raw:'';
 const inputDate=parseDateMMDDYYYY(raw);
 if (inputDate) return raw;
 const date=new Date(raw);
 if (!Number.isFinite(date.getTime())) return '';
 return new Intl.DateTimeFormat('en-US',{
  timeZone:'Asia/Kolkata',month:'2-digit',day:'2-digit',year:'numeric'
 }).format(date);
}

export function isValidDateInput(value) {
 return parseDateMMDDYYYY(value)!==null;
}

export function formatDateMMDDYYYY(value) {
 return dateInputValue(value)||'-';
}

export function formatDateDDMMMYYYY(value) {
 if (!value) return '-';
 const date = new Date(String(value).length===10?`${value}T00:00:00+05:30`:value);
 if (!Number.isFinite(date.getTime())) return '-';
 return new Intl.DateTimeFormat('en-GB',{
  timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric'
 }).format(date).replace(/ /g,'-');
}
