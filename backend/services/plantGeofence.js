'use strict';

const FIXED_RADII_METERS=new Map([
 ['DASNA',300],
 ['SALT',500],
 ['TEA',500]
]);

function getPlantRadiusMeters(plant){
 const name=String(plant?.name||'').trim().toUpperCase();
 const fixed=[...FIXED_RADII_METERS].find(([key])=>
  new RegExp(`(?:^|\\W)${key}(?:$|\\W)`).test(name)
 );
 return fixed?fixed[1]:Number(plant?.radius);
}

module.exports={getPlantRadiusMeters};
