// Issuer activity-export adapters. Output polarity: positive cents = charge, negative = credit.
import { parseFlexibleDate } from "../engine/dates";
import { parseSignedCents } from "../engine/money";
import type { CardId } from "../engine/catalog";

export type SourceFormat = "amex_activity" | "chase_activity";

export interface NormalizedRow {
  line: number;
  date: string | null;
  description: string;
  signedCents: number | null; // + charge, − credit
  type: string; // issuer type column when present
  reference: string;
  category: string;
  points?: number;
  creditCents?: number;
  error: string | null;
}

export interface Adapter {
  format: SourceFormat;
  label: string;
  cardId: CardId;
  required: readonly string[];
}

export const ADAPTERS: readonly Adapter[] = [
  { format: "chase_activity", label: "Chase activity export", cardId: "chase_sapphire_reserve", required: ["transaction date", "description", "type", "amount"] },
  { format: "amex_activity", label: "American Express activity export", cardId: "amex_platinum", required: ["date", "description", "amount"] },
];

const norm = (h: string) => h.trim().toLowerCase().replace(/\s+/g, " ");

export function detectAdapter(header: readonly string[]): Adapter | null {
  const h = header.map(norm);
  // Chase first: its header is a superset of Amex's required columns.
  for (const a of ADAPTERS) if (a.required.every((r) => h.includes(r))) return a;
  return null;
}

export interface StatementColumns {
  date: number;
  description: number;
  amount?: number;
  chargeSign?: "positive" | "negative";
  debit?: number;
  credit?: number;
  type?: number;
  reference?: number;
  category?: number;
  points?: number;
  appliedCredit?: number;
}

export function issuerColumns(adapter: Adapter, header: readonly string[]): StatementColumns {
  const names = header.map(norm);
  const find = (...aliases: string[]) => aliases.map(a => names.indexOf(a)).find(i => i >= 0);
  const chase = adapter.format === "chase_activity";
  return {
    date: chase ? find("post date", "transaction date")! : find("date")!,
    description: find("description")!, amount: find("amount")!,
    chargeSign: chase ? "negative" : "positive",
    type: find("type"), reference: find("reference"), category: find("category"),
    points: find("points earned", "rewards points", "points"),
    appliedCredit: find("benefit credit applied", "statement credit applied"),
  };
}

function amountInCents(columns: StatementColumns, cells: readonly string[]) {
  if (columns.amount !== undefined) {
    const value = parseSignedCents(cells[columns.amount] ?? "");
    return value === null ? null : columns.chargeSign === "negative" ? -value : value;
  }
  const debit = (cells[columns.debit!] ?? "").trim(), credit = (cells[columns.credit!] ?? "").trim();
  const charge = debit ? parseSignedCents(debit) : 0, refund = credit ? parseSignedCents(credit) : 0;
  if (charge === null || refund === null || charge < 0 || refund < 0 || (charge && refund)) return null;
  return charge - refund;
}

export function normalizeColumns(columns: StatementColumns, rows: readonly string[][]): NormalizedRow[] {
  return rows.slice(1).map((cells, i) => {
    const value = (index?: number) => index === undefined ? "" : (cells[index] ?? "").trim();
    const date = parseFlexibleDate(value(columns.date));
    const signedCents = amountInCents(columns, cells);
    const description = value(columns.description);
    const optional = (i?: number) => /^(?:n\/a|null|[-—–])$/i.test(value(i)) ? "" : value(i);
    const rawPoints = optional(columns.points), rawCredit = optional(columns.appliedCredit);
    const points = rawPoints ? Number(rawPoints.replace(/,/g, "")) : undefined;
    const applied = rawCredit ? parseSignedCents(rawCredit) : null;
    let error = null;
    if (cells.length !== rows[0].length) error = `Expected ${rows[0].length} columns, found ${cells.length}.`;
    else if (!date) error = `Invalid date "${value(columns.date)}".`;
    else if (signedCents === null || Math.abs(signedCents) > 10_000_000_000) error = "Invalid transaction amount.";
    else if (!signedCents) error = "Zero amount.";
    else if (!description) error = "Missing description.";
    else if (rawPoints && (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(rawPoints) || !Number.isSafeInteger(points))) error = "Invalid earned points.";
    else if (rawCredit && (applied === null || applied < 0 || applied > 10_000_000_000)) error = "Invalid applied credit.";
    else if (applied && signedCents !== null && signedCents > 0 && applied > signedCents) error = "Applied credit exceeds the charge.";
    return {line: i + 2, date, signedCents, description, type: value(columns.type),
      reference: value(columns.reference), category: value(columns.category), points,
      creditCents: signedCents !== null && signedCents > 0 && applied !== null && applied > 0 ? applied : undefined, error};
  });
}

export function normalizeRows(adapter: Adapter, rows: readonly string[][]): NormalizedRow[] {
  return normalizeColumns(issuerColumns(adapter, rows[0] ?? []), rows);
}
