const GST_STATE_CODES=new Set([
 '01','02','03','04','05','06','07','08','09','10','11','12','13','14','15','16','17','18','19',
 '20','21','22','23','24','25','26','27','28','29','30','31','32','33','34','35','36','37','38','97','99'
]);
const GST_FORMAT=/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

function normalizeGstin(value){
 return String(value||'').trim().toUpperCase();
}

function normalizeCustomerCode(value){
 return String(value||'').trim().toUpperCase();
}

function gstinCheckDigit(gstin){
 let sum=0;
 for(let index=0;index<14;index++){
  const character=gstin[index];
  const value=/[0-9]/.test(character)?Number(character):character.charCodeAt(0)-55;
  const product=value*(index%2===0?1:2);
  sum+=Math.floor(product/36)+(product%36);
 }
 const remainder=(36-(sum%36))%36;
 return remainder<10?String(remainder):String.fromCharCode(55+remainder);
}

function validateGstin(value){
 const gstin=normalizeGstin(value);
 if(!gstin)return {valid:false,reason:'GSTIN is required'};
 if(gstin.length!==15)return {valid:false,reason:'GSTIN must be 15 characters'};
 if(!GST_FORMAT.test(gstin))return {valid:false,reason:'Invalid GSTIN format'};
 if(!GST_STATE_CODES.has(gstin.slice(0,2)))return {valid:false,reason:'Invalid GSTIN state code'};
 if(gstinCheckDigit(gstin)!==gstin[14])return {valid:false,reason:'Invalid GSTIN check digit'};
 return {valid:true,gstin};
}

module.exports={GST_STATE_CODES,normalizeGstin,normalizeCustomerCode,validateGstin};
