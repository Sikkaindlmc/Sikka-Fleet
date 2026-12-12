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
 const [y,m,d] = String(validTo).slice(0,10).split('-').map(Number);
 if (!y || !m || !d) return null;
 const today = indiaTodayIso().split('-').map(Number);
 const utcToday = Date.UTC(today[0],today[1]-1,today[2]);
 const utcTo = Date.UTC(y,m-1,d);
 return Math.round((utcTo-utcToday)/86400000);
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

export function formatDateDDMMMYYYY(value) {
 if (!value) return '-';
 const date = new Date(String(value).length===10?`${value}T00:00:00+05:30`:value);
 if (!Number.isFinite(date.getTime())) return '-';
 return new Intl.DateTimeFormat('en-GB',{
  timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric'
 }).format(date).replace(/ /g,'-');
}
