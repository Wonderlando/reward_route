// Match issuer benefit labels. A merchant return or a generic "credit" is insufficient evidence.
import { CREDITS, creditPeriod } from '../credits';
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
    return totalCents > benefit.amount ? [{ row, benefit, totalCents, limitCents: benefit.amount }] : [];
  });
}

// A manually entered balance includes postings through its confirmation date.
export function benefitUsage(w: Wallet, benefit: typeof CREDITS[number], day: string) {
  const period = creditPeriod(benefit.period, day);
  const snapshot = w.credits?.[benefit.id];
  const baseline = snapshot && (period ? snapshot.periodKey === period.key : snapshot.periodKey >= day) ? snapshot : undefined;
  if (!period && !baseline) return undefined;
  const rows = (w.history || []).filter(r => r.cardId === benefit.card && r.creditId === benefit.id &&
    (!period || r.date >= period.key) && r.date <= day && (!baseline || r.date > baseline.confirmedOn));
  if (!rows.length) return baseline;
  return { periodKey: period?.key ?? baseline!.periodKey, confirmedOn: rows.reduce((d,r) => d > r.date ? d : r.date, rows[0].date),
    usedCents: Math.min(benefit.amount, Math.max(0, (baseline?.usedCents ?? 0) + rows.reduce((n,r) => n + creditMovement(r), 0))),
    fromStatements: true };
}
