import {addDays} from '../engine/dates';
import {CREDITS,creditPeriod} from '../credits';
const A='amex_platinum', C='chase_sapphire_reserve';
function legacySeed(w,day){
 const yearStart=day.slice(0,4)+'-01-01', date=days=>{const d=addDays(day,-days);return d<yearStart?yearStart:d};
 const examples=[
  [C,20,'Harborview Hotel',50000,920,27000,'travel'],
  [C,12,'North End Trattoria',7280,218,0,null],
  [C,9,'Neighborhood Coffee',680,20,0,null],
  [C,7,'DoorDash dinner',2875,86,1500,'doordash-15'],
  [C,5,'Lyft ride',1850,18,1000,'lyft'],
  [C,3,'Market Street Grocer',8432,84,0,null],
  [A,24,'Sample Airlines flight',31240,1562,0,null],
  [A,10,'Streaming subscription',1899,18,1899,'digital'],
  [A,8,'Walmart+ membership',1295,12,1295,'walmart'],
  [A,6,'Resy restaurant',8650,86,8650,'resy'],
  [A,2,'City bookshop',3475,34,0,null]
 ];
 const history=examples.map(([cardId,days,description,signedCents,points,creditCents,creditId],i)=>({id:`demo-purchase-${i}`,cardId,date:date(days),description,signedCents,type:'Purchase',points,creditCents,...(creditId?{creditId}:{})}));
 const credits={...w.credits};
 for(const benefitId of ['digital','walmart','resy','doordash-15','lyft']){const benefit=CREDITS.find(c=>c.id===benefitId),period=creditPeriod(benefit.period,day);const used=history.filter(row=>row.creditId===benefitId&&row.date>=period.key&&row.date<period.reset).reduce((sum,row)=>sum+row.creditCents,0);if(used&&credits[benefitId]===undefined)credits[benefitId]={usedCents:Math.min(used,benefit.amount),periodKey:period.key,confirmedOn:day}}
 return {...w,history,credits};
}

export function isOriginalDemo(w) {
 if(w.demoAsOf || w[C].account!=='Synthetic demo ••0000' || w[C].credit.status!=='confirmed')return false;
 const day=addDays(w[C].credit.asOf,10);
 const base={
   [A]:{selected:true,cppHundredths:100,cap:{status:'known',openingUsedCents:0,asOf:addDays(day,-10),year:Number(day.slice(0,4))}},
   [C]:{selected:true,cppHundredths:100,account:'Synthetic demo ••0000',credit:{status:'confirmed',openingRemainingCents:3000,asOf:addDays(day,-10),benefitYearStart:addDays(day,-60)}},events:[]
 };
 // Compare values independent of the property order in backups.
 function equal(a,b) {
   if(a===b)return true;
   if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
   return Object.keys(a).length===Object.keys(b).length && Object.keys(a).every(k=>equal(a[k],b[k]));
 }
 return equal(w,base) || equal(w,legacySeed(base,day));
}
