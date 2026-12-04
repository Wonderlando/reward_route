// Amounts are the maximum available in each listed period, in cents. A description, where present, says what the credit covers
// and is the only eligibility the advisor may state.
export const CREDITS = [
  {id:'uber',card:'amex_platinum',name:'Uber Cash',amount:1500,period:'month',monthAmounts:{12:3500},description:'Uber Cash for U.S. Uber rides or Uber Eats orders: $15 a month plus $20 extra in December. The card must be added to the Uber account.'},
  {id:'digital',card:'amex_platinum',name:'Digital entertainment',amount:2500,period:'month',description:'Up to $25 a month on eligible purchases at participating digital entertainment partners (enrollment required). The partner list is not in this app: check Amex before saying a service qualifies.'},
  {id:'walmart',card:'amex_platinum',name:'Walmart+',amount:1295,period:'month',description:'Covers one auto-renewing monthly Walmart+ membership, up to $12.95 plus tax. It does not apply to groceries or other Walmart purchases.'},
  {id:'resy',card:'amex_platinum',name:'Resy',amount:10000,period:'quarter'},
  {id:'lululemon',card:'amex_platinum',name:'lululemon',amount:7500,period:'quarter'},
  {id:'amex-hotel',card:'amex_platinum',name:'Hotel credit',amount:30000,period:'half',description:'Prepaid Fine Hotels + Resorts or The Hotel Collection bookings through American Express Travel, up to $300 each half-year.'},
  {id:'airline',card:'amex_platinum',name:'Airline incidental fees',amount:20000,period:'year',description:'Incidental fees with one selected airline, such as checked bags. Airfare itself is not covered.'},
  {id:'uber-one',card:'amex_platinum',name:'Uber One',amount:12000,period:'year',description:'Covers an auto-renewing Uber One membership.'},
  {id:'clear',card:'amex_platinum',name:'CLEAR+',amount:21900,period:'year',description:'Covers a CLEAR+ membership.'},
  {id:'oura',card:'amex_platinum',name:'Oura Ring',amount:20000,period:'year'},
  {id:'equinox',card:'amex_platinum',name:'Equinox',amount:30000,period:'year'},
  {id:'airbnb',card:'amex_platinum',name:'Airbnb Experiences',amount:25000,period:'year'},
  {id:'amex-entry',card:'amex_platinum',name:'Global Entry or TSA PreCheck',amount:12000,period:'account',description:'Reimburses the Global Entry or TSA PreCheck application fee.'},
  {id:'travel',card:'chase_sapphire_reserve',name:'Annual travel credit',amount:30000,period:'travel',description:'Statement credits on travel purchases each account anniversary year; the credited portion earns no points.'},
  {id:'chase-dining',card:'chase_sapphire_reserve',name:'Exclusive Tables dining',amount:15000,period:'half'},
  {id:'stubhub',card:'chase_sapphire_reserve',name:'StubHub and viagogo',amount:15000,period:'half'},
  {id:'doordash-15',card:'chase_sapphire_reserve',name:'DoorDash qualifying order',amount:1500,period:'month'},
  {id:'doordash-10a',card:'chase_sapphire_reserve',name:'DoorDash grocery and retail promo 1',amount:1000,period:'month'},
  {id:'doordash-10b',card:'chase_sapphire_reserve',name:'DoorDash grocery and retail promo 2',amount:1000,period:'month'},
  {id:'lyft',card:'chase_sapphire_reserve',name:'Lyft ride credit',amount:1000,period:'month'},
  {id:'peloton',card:'chase_sapphire_reserve',name:'Peloton membership',amount:1000,period:'month'},
  {id:'edit',card:'chase_sapphire_reserve',name:'The Edit hotel credit',amount:50000,period:'year'},
  {id:'chase-hotels',card:'chase_sapphire_reserve',name:'Select Chase Travel hotels',amount:25000,period:'limited'},
  {id:'chase-entry',card:'chase_sapphire_reserve',name:'Global Entry, TSA PreCheck or NEXUS',amount:12000,period:'account',description:'Reimburses the Global Entry, TSA PreCheck or NEXUS application fee.'},
];
// The most a credit gives in the period containing this date (Uber Cash adds $20 in December).
export function creditAmount(benefit, date) {
  return benefit.monthAmounts?.[Number(date.slice(5,7))] ?? benefit.amount;
}
export function creditPeriod(period, today) {
  const year=Number(today.slice(0,4)), month=Number(today.slice(5,7));
  if(period==='account'||period==='travel'||period==='limited') return null;
  const months=period==='month'?1:period==='quarter'?3:period==='half'?6:12;
  const startMonth=Math.floor((month-1)/months)*months;
  const start=new Date(Date.UTC(year,startMonth,1));
  const end=new Date(Date.UTC(year,startMonth+months,1));
  return {key:start.toISOString().slice(0,10),reset:end.toISOString().slice(0,10)};
}
