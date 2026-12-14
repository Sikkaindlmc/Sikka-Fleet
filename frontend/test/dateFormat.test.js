import assert from 'node:assert/strict';
import test from 'node:test';
import {
 dateInputToIso,dateInputValue,daysFromToday,formatDateDDMMMYYYY,indiaTodayIso,isValidDateInput,
 normalizeDateInput,parseDateInput
} from '../src/documentStatus.js';

test('date input accepts and normalizes the supported formats',()=>{
 assert.equal(parseDateInput('10-Nov-2027'),'2027-11-10');
 assert.equal(parseDateInput('10/11/2027'),'2027-11-10');
 assert.equal(parseDateInput('10-11-2027'),'2027-11-10');
 assert.equal(normalizeDateInput('10/11/2027'),'10-Nov-2027');
 assert.equal(normalizeDateInput('05-jan-2026'),'05-Jan-2026');
 assert.equal(dateInputToIso('14-Dec-2026'),'2026-12-14');
 assert.equal(dateInputToIso(''),'');
});

test('date input requires two-digit day and month, a four-digit year, and a real date',()=>{
 for(const date of ['1-Nov-2027','10/1/2027','10/11/202','10/11/20277','32-Jan-2027','31-Feb-2027','10/13/2027','29-Feb-2026']){
  assert.equal(isValidDateInput(date),false,date);
 }
 assert.equal(isValidDateInput('29-Feb-2024'),true);
 assert.equal(isValidDateInput('10-Nov-2027'),true);
 assert.equal(isValidDateInput('10/11/2027'),true);
});

test('date display and ISO conversion preserve India calendar days',()=>{
 const storedTimestamp=new Date('2026-12-14T00:00:00+05:30').toISOString();
 assert.equal(dateInputToIso('14-Dec-2026'),'2026-12-14');
 assert.equal(dateInputValue(storedTimestamp),'14-Dec-2026');
 assert.equal(formatDateDDMMMYYYY(storedTimestamp),'14-Dec-2026');
 assert.equal(dateInputValue('2026-12-14'),'14-Dec-2026');
});

test('expiry-day calculations use the stored calendar date in India',()=>{
 const tomorrow=new Date(`${indiaTodayIso()}T00:00:00Z`);
 tomorrow.setUTCDate(tomorrow.getUTCDate()+1);
 const tomorrowIso=tomorrow.toISOString().slice(0,10);
 const storedTimestamp=new Date(`${tomorrowIso}T00:00:00+05:30`).toISOString();
 assert.equal(daysFromToday(storedTimestamp),1);
});
