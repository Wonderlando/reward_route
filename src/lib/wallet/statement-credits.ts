// Match issuer benefit labels. A merchant return or a generic "credit" is insufficient evidence.
import { CREDITS, creditAmount, creditPeriod } from '../credits';
import { addYears } from '../engine/dates';
import type { Wallet } from './schema';

export type Activity = NonNullable<Wallet['history']>[number];

const descriptors: Record<string, RegExp> = {
  digital: /^digital entertainment$/, walmart: /^walmart\s*(?:\+|plus)$/,
  resy: /^resy$/, lululemon: /^lululemon$/, 'amex-hotel': /^hotel$/,
  airline: /^airline (?:incidental(?: fees?)?|fees?)$/, 'uber-one': /^uber one$/, clear: /^clear\+?$/,
  oura: /^oura(?: ring)?$/, equinox: /^equinox$/, airbnb: /^airbnb experiences?$/,
  travel: /^travel$/, 'chase-dining': /^exclusive tables(?: dining)?$/, stubhub: /^(?:stubhub(?: and viagogo)?|viagogo)$/,
  uber: /^uber cash$/, lyft: /^lyft(?: ride)?$/, 'doordash-15': /^doordash qualifying order$/,
  'doordash-10a': /^doordash grocery and retail promo 1$/, 'doordash-10b': /^doordash grocery and retail promo 2$/,
  'chase-hotels': /^select chase travel hotels$/, peloton: /^peloton(?: membership)?$/, edit: /^the edit(?: hotel)?$/,
  'amex-entry': /^(?:global entry|tsa precheck)$/, 'chase-entry': /^(?:global entry|tsa precheck|nexus)$/
};

export function matchPostedBenefit(row: Activity) {
  const label = row.description.toLowerCase().trim().replace(/\s+/g, ' ');
  if (/payment|autopay|merchandise|store credit|gift card|merchant refund|returned item/.test(label) ||
      /payment|return|pending/i.test(row.type) || /\bpending\b/.test(label)) return;
  // Restrict generic merchant names to issuer-style labels, including common dollar prefixes.
  const issuerLabel = /^(?:amex|american express|platinum|chase|sapphire)\b/.test(label);
  const description = issuerLabel ? label.replace(/\brefund$/, 'reimbursement') : label;
  const clean = description.replace(/^(?:(?:american express|amex|platinum|chase|sapphire reserve|sapphire|annual|statement|benefit|adjustment|reversal|reversed|of|\$[\d,.]+)\s*[-:]?\s+)+/, '')
    .replace(/(?:\s*[-:]?\s*(?:reversed|reversal))$/, '');
  const parts = clean.match(/^(.+?)\s+(?:(?:statement|benefit)\s+)?(?:credit|reimbursement)(?:\s+\$[\d,.]+(?:\/year)?)?$/);
  if (!parts || (row.signedCents > 0) !== /\brevers(?:al|ed)\b/.test(label)) return;
  const name = parts[1];
  const benefits = CREDITS.filter(b => b.card === row.cardId && descriptors[b.id]?.test(name));
  return benefits.length === 1 ? benefits[0].id : undefined;
}

// Purchases whose statement shows an applied benefit credit, keyed by the merchant that only one credit covers.
const appliedMerchants: Record<string, RegExp> = {
  uber: /\buber\b(?!\s*one)/, resy: /\bresy\b/, lululemon: /\blululemon\b/, walmart: /\bwalmart\s*(?:\+|plus)/,
  'uber-one': /\buber\s*one\b/, clear: /\bclear\b/, oura: /\boura\b/, equinox: /\bequinox\b/,
  stubhub: /\b(?:stubhub|viagogo)\b/, lyft: /\blyft\b/, peloton: /\bpeloton\b/,
};

export function matchAppliedCredit(row: Activity) {
  if (!row.creditCents) return;
  const label = row.description.toLowerCase();
  const benefits = CREDITS.filter(b => b.card === row.cardId && appliedMerchants[b.id]?.test(label));
  return benefits.length === 1 ? benefits[0].id : undefined;
}

export function creditMovement(row: Activity) {
  return row.creditCents ?? (row.creditId ? -row.signedCents : 0);
}

// Incoming benefit postings that take their credit past its amount: per period, or per posting when the credit has no fixed period.
export function overCapPostings(history: readonly Activity[], incoming: readonly Activity[]) {
  const all = new Map([...history, ...incoming].map(r => [r.id, r]));
  return incoming.flatMap(row => {
    const benefit = CREDITS.find(b => b.id === row.creditId && b.card === row.cardId);
    if (!benefit) return [];
    const period = creditPeriod(benefit.period, row.date);
    const totalCents = [...all.values()].filter(r => r.creditId === benefit.id && r.cardId === row.cardId &&
      (period ? r.date >= period.key && r.date < period.reset : r.id === row.id)).reduce((n, r) => n + creditMovement(r), 0);
    const limitCents = creditAmount(benefit, row.date);
    return totalCents > limitCents ? [{ row, benefit, totalCents, limitCents }] : [];
  });
}

// Manual amounts that an incoming posting falls behind (dated on or before the confirmation, in the same period).
// Importing that posting replaces the manual amount, so the statement decides the balance.
export function baselinesCoveredBy(w: Wallet, incoming: readonly Activity[]) {
  return Object.entries(w.credits || {}).filter(([id, snapshot]) => {
    const benefit = CREDITS.find(b => b.id === id);
    return benefit && incoming.some(r => r.creditId === id && r.cardId === benefit.card && r.date <= snapshot.confirmedOn &&
      (creditPeriod(benefit.period, r.date)?.key ?? snapshot.periodKey) === snapshot.periodKey);
  }).map(([id]) => id);
}

// A manually entered balance includes postings through its confirmation date.
export function benefitUsage(w: Wallet, benefit: typeof CREDITS[number], day: string) {
  const period = creditPeriod(benefit.period, day);
  const snapshot = w.credits?.[benefit.id];
  const baseline = snapshot && (period ? snapshot.periodKey === period.key : snapshot.periodKey >= day) ? snapshot : undefined;
  if (!period && !baseline && benefit.period === 'travel') return undefined; // Chase travel credit: see chaseRemainingCents
  const rows = (w.history || []).filter(r => r.cardId === benefit.card && r.creditId === benefit.id &&
    (!period || r.date >= period.key) && r.date <= day && (!baseline || r.date > baseline.confirmedOn));
  if (!rows.length) return baseline;
  const latest = rows.reduce((d,r) => d > r.date ? d : r.date, rows[0].date);
  // Without a fixed period or manual window, a posted credit covers its renewal window: four years for Global Entry
  // style credits, the calendar year for limited-time offers.
  const periodKey = period?.key ?? baseline?.periodKey ?? (benefit.period === 'account' ? addYears(latest, 4) : latest.slice(0,4) + '-12-31');
  if (!period && !baseline && periodKey < day) return undefined;
  return { periodKey, confirmedOn: latest,
    usedCents: Math.min(creditAmount(benefit, period?.key ?? day), Math.max(0, (baseline?.usedCents ?? 0) + rows.reduce((n,r) => n + creditMovement(r), 0))),
    fromStatements: true };
}
