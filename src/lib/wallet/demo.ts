import type { Wallet } from './schema';
import { addDays } from '../engine/dates';
import { CARDS, type CardId, type Category } from '../engine/catalog';
import { pointsFor } from '../engine/money';
import { matchPostedBenefit, type Activity } from './statement-credits';

const A = 'amex_platinum', C = 'chase_sapphire_reserve';
export const DEMO_ACCOUNT = 'Synthetic demo · Maya Chen';
export const demoBio = 'Maya Chen lives in Somerville, commutes to Cambridge and travels for client workshops. She puts direct flights and subscriptions on her Platinum, and usually pays for meals and groceries with her Sapphire Reserve.';

// Everything is synthetic. Calendar-based dates and stable IDs make resets repeatable.
export function demoWallet(today: string): Wallet {
  const year = today.slice(0,4), start = year + '-01-01';
  const history: Activity[] = [];
  const anniversary = addDays(today, -60), asOf = addDays(today,-10);
  const payments: {date: string; month: string; card: CardId}[] = [];
  let airfare = 0;
  function record(date: string, key: string, cardId: CardId, description: string, signedCents: number, type: string, points?: number) {
    if (date < start || date > today) return;
    const row: Activity = { id: 'maya/' + date + '/' + key, cardId, date, description, signedCents, type };
    if (points !== undefined) row.points = points;
    const benefit = matchPostedBenefit(row);
    if (benefit) row.creditId = benefit;
    if (row.creditId === 'travel') row.account = DEMO_ACCOUNT;
    history.push(row);
  }
  function buy(date: string, key: string, card: CardId, merchant: string, amount: number, category: Category = 'other') {
    record(date,key,card,merchant,amount,'Purchase',pointsFor(amount,CARDS[card].multipliers[category]));
    if (date <= today && card === A && category === 'airfare') airfare += amount;
  }
  const hotels = ['Exchange Place Hotel · Providence','Hudson Square Inn · New York','Market Street Hotel · Philadelphia'];
  const cafes = ['Broadsheet Coffee · Cambridge','Nine Bar Espresso · Somerville','Forge Baking Co · Somerville'];
  const dinners = ['Field & Vine · Somerville','Sarma · Somerville','Little Donkey · Cambridge','Sugar & Spice · Cambridge'];
  const markets = ['Market Basket #28','Neighborhood Produce','Star Market · Porter Square'];
  for (let m=1; m<=Number(today.slice(5,7)); m++) {
    const month = year + '-' + String(m).padStart(2,'0');
    const date = (d: number) => month + '-' + String(d).padStart(2,'0');
    buy(date(1),'stream',A,'HULU *MONTHLY SUBSCRIPTION',1899);
    record(date(2),'stream-credit',A,'AMEX Digital Entertainment Credit',-1899,'Statement credit',0);
    buy(date(4),'membership',A,'WALMART+ MONTHLY',1295);
    record(date(6),'membership-credit',A,'Platinum Walmart+ Credit',-1295,'Statement credit',0);
    buy(date(3),'phone',C,'MOBILE SERVICE • AUTOPAY BILL',6200);
    for (let week=0; week<4; week++) {
      const i = m*4+week, d=2+week*7;
      buy(date(d),'coffee',C,cafes[i%3],415+(i*73)%410,'dining');
      buy(date(d+1),'market',C,markets[i%3],4760+(i*787)%6500);
      buy(date(d+2),'dinner',C,dinners[i%4],2040+(i*573)%6900,'dining');
      buy(date(d+3),'drugstore',i%3===0?A:C,i%2?'CVS #0717 · Davis Square':'Porter Square Hardware',895+(i*329)%3400);
    }
    if (m%3===1) {
      buy(date(11),'resy',A,'Moona · Cambridge',7640,'dining');
      record(date(14),'resy-credit',A,'Amex Resy Credit',-7640,'Statement credit',0);
      buy(date(16),'flight',A,'DELTA AIR LINES · BOS–LGA',26460+m*1435,'airfare');
    }
    if (m%3===2) {
      buy(date(9),'outerwear',A,'lululemon · Newbury Street',8400);
      record(date(11),'apparel-credit',A,'Platinum lululemon Credit',-7500,'Statement credit',0);
      record(date(18),'return',A,'lululemon · Newbury Street · item returned',-8400,'Merchant refund',-84);
      record(date(20),'recapture',A,'Platinum lululemon Credit Reversal',7500,'Credit reversal',0);
    }
    // Pay each previous calendar month's net statement in full.
    if (m > 1) {
      const previous = year+'-'+String(m-1).padStart(2,'0');
      for (const card of [A,C]) {
        // Payments are added after all purchases and adjustments have been generated.
        payments.push({date:date(22),month:previous,card});
      }
    }
  }
  // Anniversary-year opening snapshot includes this reimbursed stay, even in January
  // when the original posting belongs to the previous calendar year's statement.
  const stay = addDays(today,-21);
  record(stay,'work-hotel',C,hotels[(Number(today.slice(5,7))-1)%3],27000,'Purchase',0);
  record(addDays(stay,3),'travel-credit',C,'TRAVEL CREDIT $300/YEAR',-27000,'Statement credit',0);
  const recent=addDays(today,-1);
  buy(recent,'commuter-am',C,'Davis Square Coffee Window',625,'dining');
  buy(recent,'commuter-pm',C,'Davis Square Coffee Window',625,'dining');
  record(today,'uncoded',A,'SQ *PAPER TRAIL BOOKS',3275,'Purchase');
  for (const payment of payments) {
    const balance=history.filter(r=>r.cardId===payment.card && r.date.startsWith(payment.month) && r.type!=='Payment').reduce((sum,r)=>sum+r.signedCents,0);
    if (balance>0) record(payment.date,'autopay-'+payment.card,payment.card,'AUTOMATIC PAYMENT – THANK YOU',-balance,'Payment',0);
  }
  history.sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
  return { demoAsOf:today, amex_platinum:{ selected:true, cppHundredths:100,cap:{status:'known',openingUsedCents:airfare,asOf:today,year:Number(year)} },
    chase_sapphire_reserve:{selected:true,cppHundredths:100,account:DEMO_ACCOUNT,credit:{status:'confirmed',openingRemainingCents:3000,asOf,benefitYearStart:anniversary}},
    events:[],history,credits:{airline:{periodKey:start,confirmedOn:today,usedCents:0}} };
}
