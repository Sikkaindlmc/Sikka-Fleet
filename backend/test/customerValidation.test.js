const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeCustomerCode,validateGstin}=require('../services/customerValidation');

test('customer code is trimmed and uppercased for comparison',()=>{
 assert.equal(normalizeCustomerCode('  abc-123  '),'ABC-123');
});

test('valid GSTIN passes format, state code and check digit',()=>{
 assert.deepEqual(validateGstin(' 27AAPFU0939F1ZV '),{valid:true,gstin:'27AAPFU0939F1ZV'});
});

test('14-character GSTIN is rejected',()=>{
 assert.equal(validateGstin('27AAPFU0939F1Z').reason,'GSTIN must be 15 characters');
});

test('wrong GSTIN format is rejected',()=>{
 assert.equal(validateGstin('27AAPFU0939-1ZV').reason,'Invalid GSTIN format');
});

test('wrong GSTIN state code is rejected',()=>{
 assert.equal(validateGstin('40AAPFU0939F1ZV').reason,'Invalid GSTIN state code');
});

test('wrong GSTIN check digit is rejected',()=>{
 assert.equal(validateGstin('27AAPFU0939F1Z9').reason,'Invalid GSTIN check digit');
});

test('blank GSTIN is rejected',()=>{
 assert.equal(validateGstin('  ').reason,'GSTIN is required');
});

test('duplicate code comparison ignores case and spaces',()=>{
 const codes=new Set(['abc-123','customer-1']);
 assert.equal(codes.has(normalizeCustomerCode('  AbC-123 ').toLowerCase()),true);
 assert.equal(codes.has(normalizeCustomerCode('CUSTOMER-1').toLowerCase()),true);
});
