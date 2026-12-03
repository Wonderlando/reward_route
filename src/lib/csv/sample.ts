// Generic synthetic sample exports, dated relative to "today" so they always land in the demo period.
import { addDays } from "../engine/dates";

const us = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;

export function sampleChaseCsv(today: string): string {
  const d = (n: number) => us(addDays(today, -n));
  return [
    "Transaction Date,Post Date,Description,Category,Type,Amount,Memo",
    `${d(6)},${d(5)},SAMPLE AIRLINE BAG FEE,Travel,Sale,-30.00,`,
    `${d(4)},${d(3)},TRAVEL CREDIT $300/YEAR,Travel,Adjustment,30.00,Synthetic demo row`,
    `${d(9)},${d(8)},"EXAMPLE BISTRO, DOWNTOWN",Food & Drink,Sale,-48.20,"He said ""great"" service"`,
    `${d(7)},${d(7)},EXAMPLE COFFEE CART,Food & Drink,Sale,-4.50,`,
    `${d(7)},${d(7)},EXAMPLE COFFEE CART,Food & Drink,Sale,-4.50,Second identical purchase`,
    `${d(2)},${d(2)},AUTOMATIC PAYMENT - THANK YOU,,Payment,250.00,`,
  ].join("\r\n") + "\r\n";
}

export function sampleAmexCsv(today: string): string {
  const d = (n: number) => us(addDays(today, -n));
  return [
    "Date,Description,Card Member,Account #,Amount",
    `${d(5)},SAMPLE AIRLINES TICKET,DEMO MEMBER,-00000,212.40`,
    `${d(4)},"EXAMPLE MARKET, NO. 4",DEMO MEMBER,-00000,63.15`,
    `${d(1)},AUTOPAY PAYMENT - THANK YOU,DEMO MEMBER,-00000,-275.55`,
  ].join("\r\n") + "\r\n";
}

// A follow-on statement for the rich demo, including an ordinary fare adjustment.
export function demoTopUpCsv(today: string): string {
  const date = us(today);
  return [
    'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
    date+','+date+',BOS AIRPORT PARKING,Travel,Sale,-42.00,',
    date+','+date+',TRAVEL CREDIT $300/YEAR,Travel,Adjustment,30.00,',
    date+','+date+',BOS AIRPORT PARKING PARTIAL REFUND,Travel,Return,4.00,'
  ].join('\r\n');
}
