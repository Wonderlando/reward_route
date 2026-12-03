import {parseFlexibleDate} from '../../engine/dates';
import {parseSignedCents} from '../../engine/money';

// Return only structural evidence. No merchant names, amounts, account values or dates leave the browser.
export function inspectStatement(header, rows, adapter) {
  const names = header.map(h => h.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' '));
  if (header.some(h => parseFlexibleDate(h) || parseSignedCents(h) !== null))
    throw Error('Expected column names in the first row. Export a card activity CSV with headers.');
  const has = re => names.some(h => re.test(h));
  const otherLedger = has(/\b(?:sku|inventory|quantity on hand|invoice (?:number|id)|employee id|payroll|cost basis|ticker|check or slip|routing number|checking account|savings account)\b/);
  const accountFields = names.flatMap((name, i) => /^(?:account|card|account type|card type|card product|product|account name)$/.test(name) ? [i] : []);
  const typeFields = names.flatMap((name, i) => /^(?:type|activity type|transaction type|txn type|kind)$/.test(name) ? [i] : []);
  const accountLabels = new Set();
  let bankAccount = false, issuerPosting = false, cardActivityType = false;
  for (const row of rows) {
    for (const i of accountFields) {
      const value = row[i] || '';
      if (/\b(?:checking|savings|debit card|brokerage)\b/i.test(value)) bankAccount = true;
      if (/\b(?:amex|american express)\b.*\bplatinum\b/i.test(value)) accountLabels.add('amex_platinum');
      if (/\bsapphire reserve\b/i.test(value)) accountLabels.add('chase_sapphire_reserve');
    }
    if (typeFields.some(i => /^(?:sale|purchase|card purchase|payment|return|adjustment|refund|fee|interest charge)$/i.test((row[i] || '').trim()))) cardActivityType = true;
    if (row.some(cell => /\b(?:amex|american express|sapphire reserve|platinum)\b.{0,50}\b(?:statement credit|resy credit|membership fee|entertainment credit)\b|^travel credit \$300\/year$/i.test(cell))) issuerPosting = true;
  }
  if (otherLedger || bankAccount) throw Error('This file appears to be a different kind of ledger. Upload credit card activity from your issuer.');
  if (accountLabels.size > 1) throw Error('This export contains multiple cards. Upload a separate CSV for each card.');
  const evidence = [];
  if (adapter?.format === 'chase_activity' && has(/^post date$/) && cardActivityType) evidence.push('Chase activity layout and issuer transaction types');
  if (adapter?.format === 'amex_activity' && (has(/^card member$/) || (has(/^appears on your statement as$/) && has(/^reference$/))))
    evidence.push('Amex activity layout and issuer-specific headers');
  if (accountLabels.size) evidence.push('Named credit card in account field');
  if (issuerPosting) evidence.push('Issuer-specific benefit or fee posting');
  const issuerEvidence = evidence.length > 0;
  if (has(/\bcredit card\b|\bcardholder\b|^card member$|^card (?:ending|last four|last 4)/)) evidence.push('Credit card account field');
  if (has(/\b(?:points earned|rewards points|membership rewards|ultimate rewards)\b/) && cardActivityType) evidence.push('Rewards fields and card activity types');
  if (!evidence.length) throw Error('Could not verify credit card activity. Use an issuer export with card, rewards, or posting details. A date, description and amount alone are insufficient.');
  return {evidence, issuerEvidence, namedCard: [...accountLabels][0]};
}
