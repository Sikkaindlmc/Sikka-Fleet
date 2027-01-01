const INDIAN_STATE_UT_CODES=new Set([
 'AN','AP','AR','AS','BR','CH','CG','DN','DD','DL','GA','GJ','HR','HP','JK','JH','KA','KL','LA','LD','MP','MH','MN','ML','MZ','NL','OD','PY','PB','RJ','SK','TN','TS','TR','UP','UK','WB'
]);

function normalizeVehicleNumber(value){
 return String(value||'').trim().toUpperCase().replace(/[ -]/g,'');
}

function validateVehicleNumber(value){
 const normalized=normalizeVehicleNumber(value);
 if(!normalized)return 'Vehicle Number is required';
 const bh=/^[0-9]{2}BH[0-9]{4}[A-Z]{1,2}$/.test(normalized);
 const regular=/^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/.test(normalized);
 if(!bh&&!regular)return 'Invalid Vehicle Number';
 if(regular&&!INDIAN_STATE_UT_CODES.has(normalized.slice(0,2)))return 'Invalid Vehicle Number';
 return '';
}

function blank(value){
 return String(value??'').trim()==='';
}

function validateTripPayload(body){
 const errors={};
 const vehicleError=validateVehicleNumber(body.vehicleNumber);
 if(vehicleError)errors.vehicleNumber=vehicleError;

 if(!Array.isArray(body.loadPlants)||body.loadPlants.length===0)errors.loadPlants='Load Plant is required';
 if(blank(body.billToParty))errors.billToParty='Bill to Party is required';
 if(blank(body.shipToParty))errors.shipToParty='Ship to Party is required';
 const deliveries=Array.isArray(body.deliveryOrders)?body.deliveryOrders:[];
 if(!deliveries.length)errors.deliveryOrders='DO Number and DO Date Time are required';
 deliveries.forEach((delivery,index)=>{
  if(blank(delivery.number))errors[`deliveryOrderNumber${index}`]='DO Number is required';
  if(blank(delivery.dateTime))errors[`deliveryOrderDateTime${index}`]='DO Date Time is required';
 });
 if(blank(body.cnNumber))errors.cnNumber='CN Number is required';
 if(blank(body.assignOdometer))errors.assignOdometer='Odometer KM is required';
 else{
  const odometer=Number(body.assignOdometer);
  if(!Number.isFinite(odometer)||odometer<0)errors.assignOdometer='Odometer KM must be 0 or more';
 }
 const cvFilled=!blank(body.loadQuantity);
 const mtFilled=!blank(body.loadWeight);
 if(!cvFilled&&!mtFilled){
  errors.loadQuantity='Load Quantity CV or Loading Weight MT is required';
  errors.loadWeight='Load Quantity CV or Loading Weight MT is required';
 }else{
  if(cvFilled&&( !Number.isFinite(Number(body.loadQuantity))||Number(body.loadQuantity)<=0))errors.loadQuantity='Load Quantity CV must be greater than 0';
  if(mtFilled&&( !Number.isFinite(Number(body.loadWeight))||Number(body.loadWeight)<=0))errors.loadWeight='Loading Weight MT must be greater than 0';
 }
 return errors;
}

module.exports={INDIAN_STATE_UT_CODES,normalizeVehicleNumber,validateVehicleNumber,validateTripPayload};
