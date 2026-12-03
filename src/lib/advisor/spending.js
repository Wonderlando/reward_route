import {isValidIsoDate} from '../engine/dates';

// These patterns normalize issuer categories. Merchant names do not decide a category.
const categoryRules = [
  ['groceries', /\b(grocer(?:y|ies)|supermarkets?|food stores?)\b/i],
  ['dining', /\b(restaurants?|dining|caf[eé]s?|coffee shops?|bars?|fast food|food (?:&|and) drink|eating places|caterers?|food delivery)\b/i],
  ['travel', /\b(travel|airlines?|airfare|lodging|hotels?|car rental)\b/i],
  ['transport', /\b(transport(?:ation)?|transit|parking|tolls?|gas(?:oline)?|fuel|rideshare|taxi)\b/i],
  ['shopping', /\b(shopping|merchandise|retail|clothing|department stores?)\b/i],
  ['entertainment', /\b(entertainment|recreation|amusement)\b/i],
  ['utilities', /\b(utilities|communications?|telecom|internet|cable|phone)\b/i],
  ['health', /\b(health|medical|pharmac(?:y|ies)|drug stores?|dental)\b/i],
];
export const SPENDING_CATEGORIES = [...categoryRules.map(([name])=>name),'other','uncategorized'];

export function spendingCategory(row) {
  const label = row.category?.trim();
  if (!label || /^(?:unknown|uncategorized|unclassified|n\/a)$/i.test(label)) return 'uncategorized';
  return categoryRules.find(([,pattern])=>pattern.test(label))?.[0] || 'other';
}

export function isSpendingRow(row) {
  if (row.creditId && row.signedCents < 0) return false;
  if (/\b(?:payment|autopay|transfer)\b/i.test(row.type)) return false;
  if (row.signedCents < 0 && /^(?:automatic payment|autopay payment|payment received|online payment)|payment.*thank you/i.test(row.description)) return false;
  return true;
}

export function spendingSummary(wallet, args) {
  if (!isValidIsoDate(args.start_date || '') || !isValidIsoDate(args.end_date || '') || args.start_date > args.end_date)
    return {error:'Provide valid start and end dates in YYYY-MM-DD format.'};
  if (!['all','amex_platinum','chase_sapphire_reserve'].includes(args.card)) return {error:'Choose a supported card.'};
  if (args.categories && (!Array.isArray(args.categories) || args.categories.some(c=>!SPENDING_CATEGORIES.includes(c))))
    return {error:'Choose supported spending categories.'};
  const history=(wallet.history || []).filter(row=>wallet[row.cardId].selected && (args.card==='all' || row.cardId===args.card));
  const period=history.filter(row=>row.date>=args.start_date && row.date<=args.end_date);
  const spending=period.filter(isSpendingRow);
  const selected=spending.filter(row=>!args.categories?.length || args.categories.includes(spendingCategory(row)));
  const aggregate = rows => ({
    transaction_count:rows.length,
    charges_cents:rows.reduce((n,r)=>n+Math.max(0,r.signedCents),0),
    refunds_and_other_credits_cents:rows.reduce((n,r)=>n+Math.max(0,-r.signedCents),0),
    net_spending_cents:rows.reduce((n,r)=>n+r.signedCents,0),
  });
  const unknown=spending.filter(row=>spendingCategory(row)==='uncategorized');
  const dates=history.map(r=>r.date).sort();
  return {
    ...aggregate(selected),
    by_category:SPENDING_CATEGORIES.map(category=>({category,...aggregate(selected.filter(r=>spendingCategory(r)===category))})).filter(g=>g.transaction_count),
    by_card:['amex_platinum','chase_sapphire_reserve'].filter(card=>wallet[card].selected && (args.card==='all' || args.card===card)).map(card=>({
      card,...aggregate(selected.filter(r=>r.cardId===card)),imported_rows_in_period:period.filter(r=>r.cardId===card).length,
    })),
    by_issuer_category:[...new Set(selected.map(r=>r.category || 'Unreported'))].sort().map(category=>({
      category,...aggregate(selected.filter(r=>(r.category || 'Unreported')===category)),
    })),
    uncategorized_in_period:aggregate(unknown),
    excluded_payment_and_benefit_count:period.length-spending.length,
    imported_history_range:dates.length?{start:dates[0],end:dates.at(-1)}:null,
    requested_range:{start:args.start_date,end:args.end_date},
    note:'Totals cover all matching imported rows, without pagination or overlapping category counts. Food means dining plus groceries. Categories come from the issuer. Other categories may require review. Missing categories and missing statement periods can leave spending uncounted. A card with zero imported rows has no available history for this period. Payments and posted benefit reimbursements are excluded from spending. Refunds and other non-benefit credits reduce net spending.',
  };
}
