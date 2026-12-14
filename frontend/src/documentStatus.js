export const DOCUMENT_STATUS_RANGES = {
 green: [30,25],
 lightGreen: [24,20],
 lightOrange: [19,15],
 mediumOrange: [14,10],
 darkOrange: [9,6],
 lightRed: [5,3],
 mediumRed: [2,0]
};

const MONTH_NAMES=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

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
 const parsedPickerInput=parseDateInput(raw);
 if (parsedPickerInput) return parsedPickerInput.split('-').map(Number);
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

function interpolateHex(start,end,position){
 const from=start.match(/[a-f\d]{2}/gi).map(value=>parseInt(value,16));
 const to=end.match(/[a-f\d]{2}/gi).map(value=>parseInt(value,16));
 return `#${from.map((value,index)=>Math.round(value+(to[index]-value)*position).toString(16).padStart(2,'0')).join('')}`;
}

function relativeLuminance(hex){
 const channels=hex.match(/[a-f\d]{2}/gi).map(value=>parseInt(value,16)/255).map(value=>
  value<=0.04045?value/12.92:((value+0.055)/1.055)**2
 );
 return 0.2126*channels[0]+0.7152*channels[1]+0.0722*channels[2];
}

function notificationStyle(className,background,border,color,darkBackground,darkBorder,darkColor){
 return {
  className:`notification-color ${className}`,
  style:{
   '--notification-background':background,
   '--notification-border':border,
   '--notification-color':color,
   '--notification-dark-background':darkBackground,
   '--notification-dark-border':darkBorder,
   '--notification-dark-color':darkColor
  }
 };
}

export function getNotificationStyle(remainingDays){
 if(!Number.isFinite(remainingDays))return notificationStyle('neutral','#f8fafc','#e2e8f0','#334155','#1f2937','#374151','#e5e7eb');
 if(remainingDays<0)return notificationStyle('expired','#dc2626','#991b1b','#fff','#7f1d1d','#ef4444','#fff');
 if(remainingDays===0)return notificationStyle('today','#fca5a5','#dc2626','#7f1d1d','#7f1d1d','#ef4444','#fee2e2');
 if(remainingDays<=15){
  const progress=(15-remainingDays)/14;
  const background=interpolateHex('#ffedd5','#f97316',progress);
  const border=interpolateHex('#fdba74','#c2410c',progress);
  const lightText=(1+0.05)/(relativeLuminance(background)+0.05);
  const darkText=Math.max(
   (relativeLuminance(background)+0.05)/(relativeLuminance('#7c2d12')+0.05),
   (relativeLuminance('#7c2d12')+0.05)/(relativeLuminance(background)+0.05)
  );
  const color=remainingDays<=5||lightText>darkText?'#fff':'#7c2d12';
  return notificationStyle('orange',background,border,color,
   interpolateHex('#431407','#7c2d12',progress),interpolateHex('#9a3412','#f97316',progress),'#fff7ed');
 }
 if(remainingDays<=30){
  const progress=(30-remainingDays)/14;
  return notificationStyle('yellow',interpolateHex('#fef9c3','#facc15',progress),
   interpolateHex('#fde68a','#ca8a04',progress),'#713f12',
   interpolateHex('#422006','#713f12',progress),interpolateHex('#854d0e','#ca8a04',progress),'#fef3c7');
 }
 return notificationStyle('neutral','#f8fafc','#e2e8f0','#334155','#1f2937','#374151','#e5e7eb');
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

export function parseDateInput(value) {
 const raw=String(value??'').trim();
 let match=/^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(raw);
 let day,month,year;
 if (match) {
  day=Number(match[1]);
  month=MONTH_NAMES.findIndex(name=>name.toLowerCase()===match[2].toLowerCase())+1;
  year=Number(match[3]);
 } else {
  match=/^(\d{2})([/-])(\d{2})\2(\d{4})$/.exec(raw);
  if (!match) return null;
  day=Number(match[1]);
  month=Number(match[3]);
  year=Number(match[4]);
 }
 if (!validCalendarDate(year,month,day)) return null;
 return `${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
}

export function normalizeDateInput(value) {
 const iso=parseDateInput(value);
 if (!iso) return null;
 const [year,month,day]=iso.split('-');
 return `${day}-${MONTH_NAMES[Number(month)-1]}-${year}`;
}

export function dateInputToIso(value) {
 if (!String(value??'').trim()) return '';
 const iso=parseDateInput(value);
 if (!iso) throw new Error('Invalid date. Use dd-mmm-yyyy, e.g. 10-Nov-2027');
 return iso;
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
 const parsedPickerInput=parseDateInput(raw);
 if (parsedPickerInput) return formatDateParts(parsedPickerInput.split('-').map(Number));
 const legacyInput=parseDateMMDDYYYY(raw);
 if (legacyInput) return formatDateParts(legacyInput.split('-').map(Number));
 const isoMatch=/^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
 if (isoMatch) {
  const parts=isoMatch.slice(1).map(Number);
  return validCalendarDate(parts[0],parts[1],parts[2])?formatDateParts(parts):'';
 }
 const date=new Date(raw);
 if (!Number.isFinite(date.getTime())) return '';
 return formatDateParts(datePartsForIndia(date));
}

export function isValidDateInput(value) {
 return parseDateInput(value)!==null;
}

export function formatDateMMDDYYYY(value) {
 const parts=datePartsInIndia(value);
 if (!parts) return '-';
 const [year,month,day]=parts;
 return `${String(month).padStart(2,'0')}/${String(day).padStart(2,'0')}/${String(year).padStart(4,'0')}`;
}

export function formatDateDDMMMYYYY(value) {
 if (!value) return '-';
 const parts=datePartsInIndia(value);
 return parts?formatDateParts(parts):'-';
}

function datePartsForIndia(date) {
 const parts=new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
 }).formatToParts(date);
 const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,Number(part.value)]));
 return [values.year,values.month,values.day];
}

function formatDateParts([year,month,day]) {
 return `${String(day).padStart(2,'0')}-${MONTH_NAMES[month-1]}-${String(year).padStart(4,'0')}`;
}
