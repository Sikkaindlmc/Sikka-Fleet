import assert from 'node:assert/strict';
import test from 'node:test';
import {
 constrainDateInput,dateInputValue,daysFromToday,formatDateMMDDYYYY,indiaTodayIso,isValidDateInput
} from '../src/documentStatus.js';

test('date input enforces MM/DD/YYYY component widths',()=>{
 assert.equal(constrainDateInput('12/14/2026'),'12/14/2026');
 assert.equal(constrainDateInput('12142026'),'12/14/2026');
 assert.equal(constrainDateInput('12/14/20266'),null);
 assert.equal(constrainDateInput('123/14/2026'),null);
 assert.equal(constrainDateInput('12/145/2026'),null);
 assert.equal(isValidDateInput('12/14/2026'),true);
 assert.equal(isValidDateInput('01/05/2027'),true);
 assert.equal(isValidDateInput('1/14/2026'),false);
 assert.equal(isValidDateInput('12/5/2026'),false);
 assert.equal(isValidDateInput('13/14/2026'),false);
 assert.equal(isValidDateInput('02/30/2026'),false);
});

test('date formatting preserves calendar days across stored IST timestamps',()=>{
 assert.equal(isValidDateInput('02/29/2024'),true);
 assert.equal(isValidDateInput('02/29/2026'),false);
 assert.equal(dateInputValue('2026-12-13T18:30:00.000Z'),'12/14/2026');
 assert.equal(formatDateMMDDYYYY('2026-12-13T18:30:00.000Z'),'12/14/2026');
 assert.equal(formatDateMMDDYYYY('2026-12-14'),'12/14/2026');
});

test('expiry-day calculations use the stored calendar date in India',()=>{
 const tomorrow=new Date(`${indiaTodayIso()}T00:00:00Z`);
 tomorrow.setUTCDate(tomorrow.getUTCDate()+1);
 const tomorrowIso=tomorrow.toISOString().slice(0,10);
 const storedTimestamp=new Date(`${tomorrowIso}T00:00:00+05:30`).toISOString();
 assert.equal(daysFromToday(storedTimestamp),1);
});
