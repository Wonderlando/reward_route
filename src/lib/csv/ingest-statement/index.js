import { inspectStatement } from './recognize';
import { z } from 'zod';
import instructions from './SKILL.md';
import { ProviderUnavailableError, requestModel } from '../../advisor/provider';
import { detectAdapter, issuerColumns, normalizeColumns } from '../adapters';
import { MAX_CSV_BYTES, parseCsv } from '../parse';

const index = z.number().int().nonnegative();
const mapSchema = z.object({
  kind: z.literal('credit_card_activity'), card: z.enum(['amex_platinum', 'chase_sapphire_reserve']),
  date: index, description: index, amount: index.optional(),
  chargeSign: z.enum(['positive', 'negative']).optional(), debit: index.optional(), credit: index.optional(),
  type: index.optional(), reference: index.optional(), category: index.optional(),
  points: index.optional(), appliedCredit: index.optional(),
}).strict();

async function mapWithProvider(headers, cardHint, evidence, connection) {
  const input = JSON.stringify({headers, evidence, cardHint: cardHint || null});
  let body;
  if (connection.provider === 'gemini') {
    body = {systemInstruction: {parts: [{text: instructions}]}, contents: [{role: 'user', parts: [{text: input}]}],
      generationConfig: {responseMimeType: 'application/json'}};
  } else if (connection.provider === 'parley') {
    body = {model: connection.model, max_tokens: 650, messages: [
      {role: 'system', content: instructions}, {role: 'user', content: input},
    ]};
  } else {
    body = {model: 'gpt-4.1-mini', store: false, instructions, input, text: {format: {type: 'json_object'}}};
  }
  const data = await requestModel(connection, body);
  const answer = connection.provider === 'parley' ? data.choices?.[0]?.message?.content :
    connection.provider === 'gemini' ? data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') :
    data.output?.flatMap(item => item.content || []).filter(p => p.type === 'output_text').map(p => p.text).join('');
  let raw;
  try { raw = JSON.parse(answer.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, '')); }
  catch { throw Error('The provider returned an unreadable column map.'); }
  if (raw?.kind === 'other' || raw?.kind === 'uncertain') throw Error('The provider could not verify this as a credit card activity statement. No transactions imported.');
  if (typeof raw?.error === 'string') throw Error(raw.error.slice(0, 200));
  const parsed = mapSchema.safeParse(raw);
  if (!parsed.success) throw Error('The provider returned an incomplete column map.');
  const {kind, card, chargeSign, ...fields} = parsed.data;
  const indexes = Object.values(fields);
  const single = fields.amount !== undefined && chargeSign && fields.debit === undefined && fields.credit === undefined;
  const split = fields.amount === undefined && !chargeSign && fields.debit !== undefined && fields.credit !== undefined;
  if ((!single && !split) || indexes.some(i => i >= headers.length) || new Set(indexes).size !== indexes.length ||
      (cardHint && card !== cardHint)) throw Error('The provider returned conflicting card or column assignments.');
  return {card, chargeSign, ...fields};
}

export async function ingestStatement(file, today, connection, chosenCard) {
  if (file.size > MAX_CSV_BYTES) throw Error('File exceeds 1 MB.');
  const parsed = parseCsv(await file.text());
  if (!parsed.ok) throw Error(parsed.error);
  const [header] = parsed.rows;
  if (parsed.rows.length < 2) throw Error('Include a header and at least one transaction.');
  if (header.length > 120 || header.some(h => h.length > 160)) throw Error('Column header exceeds the supported size.');
  const currency = header.findIndex(h => /^currency(?: code)?$/i.test(h.trim()));
  const foreign = currency < 0 ? undefined : parsed.rows.slice(1).map(r => (r[currency] || '').trim()).find(v => v && !/^usd$/i.test(v));
  if (foreign) throw Error('Only USD statements are supported. This file lists amounts in ' + foreign.slice(0, 12) + '.');
  const adapter = detectAdapter(header);
  const {evidence, issuerEvidence, amexLayout, namedCard} = inspectStatement(header, parsed.rows.slice(1), adapter);
  if (!evidence.length) throw Error(!connection?.key && !adapter
    ? 'This is not a standard Amex or Chase activity layout. Connect an AI provider to map its columns, or download the activity CSV from your issuer.'
    : 'Could not verify credit card activity. Use an issuer export with card, rewards, or posting details. A date, description and amount alone are insufficient.');
  if (chosenCard && namedCard && chosenCard !== namedCard) throw Error('Selected card differs from the card identified in this file.');
  const cardHint = namedCard || chosenCard || adapter?.cardId;
  if (adapter?.format === 'chase_activity' && cardHint !== adapter.cardId) throw Error('This file has Chase activity columns. Check the statement card.');
  if (amexLayout && cardHint !== adapter.cardId) throw Error('This file has Amex activity columns. Check the statement card.');
  const builtIn = adapter && cardHint === adapter.cardId
    ? {card: adapter.cardId, ...issuerColumns(adapter, header)} : null;
  let mapping = builtIn, method = 'Built-in issuer verification and mapping';
  let inferred, notice;
  if (connection?.key) {
    try {
      inferred = await mapWithProvider(header, cardHint, evidence, connection);
    } catch (error) {
      if (!(error instanceof ProviderUnavailableError) || connection.signal?.aborted) throw error;
      if (!builtIn || !issuerEvidence) {
        throw Error(error.message + ' This CSV needs an API check. Retry the upload after reconnecting, or upload a standard Amex or Chase activity export.');
      }
      notice = error.message + ' Card Compass verified the issuer format locally.';
    }
  }
  if (inferred) {
    // Canonical issuer fields retain their historical fingerprint and polarity.
    const knownFields = Object.entries(builtIn || {}).filter(([,v]) => v !== undefined);
    if (knownFields.some(([k,v]) => inferred[k] !== undefined && inferred[k] !== v) ||
        (builtIn && inferred.amount === undefined)) throw Error('Column map conflicts with the issuer format.');
    mapping = {...inferred, ...Object.fromEntries(knownFields)};
    const columns = Object.values(mapping).filter(Number.isInteger);
    if (new Set(columns).size !== columns.length) throw Error('Two fields use the same column.');
    method = 'Verified and mapped by API';
  }
  if (!connection?.key && !issuerEvidence) throw Error('This file needs a connected provider to verify its statement type.');
  if (!mapping) throw Error('Connect an AI provider to map this format and select its statement card.');
  const {card: cardId, ...columns} = mapping;
  const label = h => h.trim().toLowerCase().replace(/\s+/g, ' ');
  for (const i of Object.values(columns).filter(Number.isInteger))
    if (header.filter(h => label(h) === label(header[i])).length > 1) throw Error('This file has more than one "' + header[i].trim() + '" column. Remove the duplicate and upload again.');
  const [otherCard, otherName] = cardId === 'amex_platinum'
    ? [/\bsapphire reserve\b/i, 'Chase Sapphire Reserve'] : [/\b(?:amex|american express)\b.*\bplatinum\b/i, 'American Express Platinum'];
  const occurrences = new Map(), references = new Map(), rows = [], errors = [];
  let outsideYear = 0, repeated = 0, identical = 0;
  for (const row of normalizeColumns(columns, parsed.rows)) {
    if (row.error || row.date > today) {
      errors.push('Row ' + row.line + ': ' + (row.error || 'Future date.'));
      continue;
    }
    if (row.date.slice(0,4) !== today.slice(0,4)) { outsideYear++; continue; }
    const description = row.description.slice(0,200);
    if (otherCard.test(description)) {
      errors.push('Row ' + row.line + ': names ' + otherName + ', a different card. Import it with that card\'s statement.');
      continue;
    }
    const reference = builtIn && builtIn.reference === undefined ? '' : row.reference.slice(0,120);
    // An issuer reference identifies one transaction: repeats are the same row, a reuse on different details is an error.
    if (reference) {
      const content = JSON.stringify([row.date, row.signedCents, description]), seen = references.get(reference);
      if (seen !== undefined) {
        if (seen === content) repeated++;
        else errors.push('Row ' + row.line + ': Reference ' + reference + ' is also used by a different transaction.');
        continue;
      }
      references.set(reference, content);
    }
    const base = JSON.stringify([cardId, row.date, row.signedCents, description, reference]);
    const n = (occurrences.get(base) || 0) + 1;
    occurrences.set(base, n);
    if (n > 1) identical++;
    rows.push({id: base + '#' + n, cardId, date: row.date, description, signedCents: row.signedCents,
      type: row.type.slice(0,80), category: row.category.slice(0,100) || undefined, points: row.points, creditCents: row.creditCents});
  }
  if (errors.length > rows.length + outsideYear) throw Error('Most rows do not match the expected transaction fields. ' + errors[0]);
  return {rows, errors, outsideYear, repeated, identical, method, notice, cardId, columns, header};
}

// Preserve legacy identities and fill only previously unreported fields on overlapping uploads.
// A row imported without a Reference column is the same transaction as one imported with it.
function contentOf(id) {
  try {
    const [card, date, cents, description, reference] = JSON.parse(id.slice(0, id.lastIndexOf('#')));
    return {key: JSON.stringify([card, date, cents, description]), hasReference: Boolean(reference)};
  } catch { return null; }
}

export function mergeImportedHistory(history, incoming) {
  const byId = new Map(history.map(row => [row.id, row]));
  const byContent = new Map(), claimed = new Set();
  for (const row of history) {
    const content = contentOf(row.id);
    if (content) byContent.set(content.key, [...(byContent.get(content.key) || []), {row, hasReference: content.hasReference}]);
  }
  const changed = new Map();
  for (const row of incoming) {
    let existing = byId.get(row.id);
    if (!existing) {
      const content = contentOf(row.id);
      existing = content && byContent.get(content.key)?.find(e => e.hasReference !== content.hasReference && !claimed.has(e.row.id))?.row;
    }
    if (existing) claimed.add(existing.id);
    let merged = row;
    if (existing) {
      const additions = {};
      for (const field of ['category', 'points', 'creditCents', 'type']) {
        if ((existing[field] === undefined || existing[field] === '') && row[field] !== undefined && row[field] !== '') additions[field] = row[field];
      }
      if (!Object.keys(additions).length) continue;
      merged = {...existing, ...additions};
    }
    byId.set(merged.id, merged);
    changed.set(merged.id, merged);
  }
  const added = byId.size - history.length;
  return {history: [...byId.values()], changed: [...changed.values()], added, updated: changed.size - added};
}
