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

export function normalizeRows(adapter: Adapter, rows: readonly string[][]): NormalizedRow[] {
  const header = (rows[0] ?? []).map(norm);
  const col = (name: string) => header.indexOf(name);
  const dateCol = adapter.format === "chase_activity" ? col("transaction date") : col("date");
  const postCol = col("post date");
  const descCol = col("description");
  const amtCol = col("amount");
  const typeCol = col("type");
  const refCol = col("reference");
  const out: NormalizedRow[] = [];
  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2;
    if (r.length !== header.length) {
      out.push({ line, date: null, description: r.join(",").slice(0, 80), signedCents: null, type: "", reference: "", error: `Expected ${header.length} columns, found ${r.length}.` });
      return;
    }
    const rawDate = adapter.format === "chase_activity" && postCol >= 0 ? (r[postCol] ?? "") : (r[dateCol] ?? "");
    const date = parseFlexibleDate(rawDate);
    const amount = parseSignedCents(r[amtCol] ?? "");
    const description = (r[descCol] ?? "").trim();
    let error: string | null = null;
    if (!date) error = `Invalid date "${rawDate}".`;
    else if (amount === null) error = `Invalid amount "${r[amtCol] ?? ""}".`;
    else if (amount === 0) error = "Zero amount.";
    else if (!description) error = "Missing description.";
    const signed = amount === null ? null : adapter.format === "chase_activity" ? -amount : amount;
    out.push({
      line,
      date,
      description,
      signedCents: signed,
      type: typeCol >= 0 ? (r[typeCol] ?? "").trim() : "",
      reference: refCol >= 0 ? (r[refCol] ?? "").trim() : "",
      error,
    });
  });
  return out;
}
