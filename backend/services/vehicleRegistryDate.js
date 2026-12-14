function isCalendarDate(year,month,day) {
 if (!Number.isInteger(year)||year<1||year>9999||!Number.isInteger(month)||month<1||month>12||!Number.isInteger(day)||day<1) return false;
 const date=new Date(Date.UTC(2000,0,1));
 date.setUTCFullYear(year,month-1,day);
 return date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day;
}

function parseRegistryDate(value) {
 if (value==null||value==='') return {valid:true,date:null};
 const raw=String(value);
 const usDate=/^(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])\/(\d{4})$/.exec(raw);
 const isoDate=/^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
 if (!usDate&&!isoDate) return {valid:false,date:null};
 const year=Number(usDate?usDate[3]:isoDate[1]);
 const month=Number(usDate?usDate[1]:isoDate[2]);
 const day=Number(usDate?usDate[2]:isoDate[3]);
 if (!isCalendarDate(year,month,day)) return {valid:false,date:null};
 const dateString=`${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
 return {valid:true,date:new Date(`${dateString}T00:00:00+05:30`)};
}

function parseRegistryDatePair(validFromInput,validToInput,{allowSameDate=false}={}) {
 const from=parseRegistryDate(validFromInput);
 const to=parseRegistryDate(validToInput);
 if (!from.valid||!to.valid) return {error:'Dates must be valid MM/DD/YYYY calendar dates.'};
 if (Boolean(from.date)!==Boolean(to.date)) return {error:'Enter both Valid From and Valid To dates.'};
 if (from.date&&to.date&&(allowSameDate?to.date<from.date:to.date<=from.date)) {
  return {error:allowSameDate?'Valid To must be on or after Valid From.':'Valid To must be after Valid From.'};
 }
 return {values:{validFrom:from.date,validTo:to.date}};
}

function sameRegistryDate(first,second) {
 if (!first&&!second) return true;
 if (!first||!second) return false;
 const dateKey=value=>new Intl.DateTimeFormat('en-CA',{
  timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'
 }).format(new Date(value));
 return dateKey(first)===dateKey(second);
}

module.exports={parseRegistryDate,parseRegistryDatePair,sameRegistryDate};
