// Builds a reviewable import plan from a CSV file, then applies selected rows to a wallet (pure).
import { addYears, formatDate, yearOf } from "../engine/dates";
import { formatUsd } from "../engine/money";
import type { CardId } from "../engine/catalog";
import type { ImportedEvent, Wallet } from "../wallet/schema";
import { detectAdapter, normalizeRows, type Adapter } from "./adapters";
import { MAX_CSV_BYTES, parseCsv } from "./parse";

export type RowStatus = "new" | "duplicate" | "excluded" | "error";
export type RowKind = "travel_credit" | "airfare" | "purchase" | "payment" | "credit" | "unknown";

export interface ReviewRow {
  line: number;
  date: string | null;
  description: string;
  signedCents: number | null;
  kind: RowKind;
  status: RowStatus;
  reason: string;
  eventId: string | null;
  /** Rows a user may include/exclude before applying. */
  selectable: boolean;
  defaultSelected: boolean;
}

export interface ImportPlan {
  adapter: Adapter;
  cardId: CardId;
  account: string;
  period: { start: string; end: string } | null;
  rows: ReviewRow[];
  counts: Record<RowStatus, number>;
}

export type PlanResult = { ok: true; plan: ImportPlan } | { ok: false; error: string };

const AIRLINE = /\b(airline|airlines|airways|air lines|airfare|flight|aviation)\b/i;
const TRAVEL_CREDIT = /travel credit/i;
const PAYMENT = /\b(payment|autopay|thank you)\b/i;

export function normalizeDescription(d: string): string {
  return d.toUpperCase().replace(/\s+/g, " ").trim();
}

export function buildImportPlan(text: string, byteSize: number, wallet: Wallet, today: string): PlanResult {
  if (byteSize > MAX_CSV_BYTES) return { ok: false, error: `File is larger than ${Math.round(MAX_CSV_BYTES / 1000)} KB. Export a shorter date range.` };
  if (text.trim() === "") return { ok: false, error: "The file is empty." };
  const parsed = parseCsv(text);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const header = parsed.rows[0];
  if (!header) return { ok: false, error: "The file has no header row." };
  const adapter = detectAdapter(header);
  if (!adapter) return { ok: false, error: "Unrecognized columns. Expected a Chase activity export (Transaction Date, Post Date, Description, Category, Type, Amount, Memo) or an American Express activity export (Date, Description, Amount)." };
  if (parsed.rows.length < 2) return { ok: false, error: "The file has a header but no transactions." };

  const chase = wallet.chase_sapphire_reserve;
  const amex = wallet.amex_platinum;
  const account = adapter.cardId === "chase_sapphire_reserve" ? chase.account : "Amex Platinum";
  const period =
    adapter.cardId === "chase_sapphire_reserve" && chase.credit.status === "confirmed"
      ? { start: chase.credit.benefitYearStart, end: addYears(chase.credit.benefitYearStart, 1) }
      : null;
  const existing = new Set(wallet.events.map((e) => e.id));
  const occurrences = new Map<string, number>();

  const rows: ReviewRow[] = normalizeRows(adapter, parsed.rows).map((r) => {
    const base = { line: r.line, date: r.date, description: r.description, signedCents: r.signedCents, eventId: null, selectable: false, defaultSelected: false };
    if (r.error || r.date === null || r.signedCents === null) return { ...base, kind: "unknown", status: "error", reason: r.error ?? "Unreadable row." };
    if (r.date > today) return { ...base, kind: "unknown", status: "error", reason: "Date is in the future." };

    const type = r.type.toLowerCase();
    const isCredit = r.signedCents < 0;
    let kind: RowKind;
    if (type === "payment" || (isCredit && PAYMENT.test(r.description))) kind = "payment";
    else if (isCredit && adapter.cardId === "chase_sapphire_reserve" && TRAVEL_CREDIT.test(r.description)) kind = "travel_credit";
    else if (isCredit) kind = "credit";
    else if (adapter.cardId === "amex_platinum" && AIRLINE.test(r.description)) kind = "airfare";
    else kind = "purchase";

    // Occurrence-aware fingerprint: identical rows in one file are distinct charges (#1, #2…);
    // re-importing the same file reproduces the same ids, so it is idempotent.
    const fp = [adapter.format, account, r.date, r.signedCents, normalizeDescription(r.description), r.reference].join("|");
    const n = (occurrences.get(fp) ?? 0) + 1;
    occurrences.set(fp, n);
    const eventId = `${fp}#${n}`;

    if (kind === "payment") return { ...base, kind, status: "excluded", reason: "Payment — not a purchase or benefit." };
    if (kind === "credit") return { ...base, kind, status: "excluded", reason: "Refund or other credit — not tracked." };
    if (kind === "purchase") return { ...base, kind, eventId, status: "excluded", reason: "Purchase — doesn't change a tracked balance." };

    if (existing.has(eventId)) return { ...base, kind, eventId, status: "duplicate", reason: "Already imported." };

    if (kind === "travel_credit") {
      if (chase.credit.status !== "confirmed" || !period) return { ...base, kind, eventId, status: "excluded", reason: "Confirm your Chase benefit year and balance in Wallet first." };
      if (r.date < period.start || r.date >= period.end)
        return { ...base, kind, eventId, status: "excluded", reason: `Posted outside the current benefit year (${formatDate(period.start)} – ${formatDate(addDaysMinus1(period.end))}).` };
      const reflected = r.date <= chase.credit.asOf;
      return {
        ...base,
        kind,
        eventId,
        status: "new",
        selectable: true,
        defaultSelected: true,
        reason: reflected
          ? `Posted on/before your confirmed balance date (${formatDate(chase.credit.asOf)}) — recorded, not subtracted again.`
          : `Posted travel credit of ${formatUsd(-r.signedCents)} — will reduce remaining credit.`,
      };
    }
    // airfare (Amex)
    if (amex.cap.status !== "known") return { ...base, kind, eventId, status: "excluded", reason: "Set your Amex airfare usage in Wallet first." };
    if (yearOf(r.date) !== amex.cap.year) return { ...base, kind, eventId, status: "excluded", reason: `Not in tracked calendar year ${amex.cap.year}.` };
    const reflected = r.date <= amex.cap.asOf;
    return {
      ...base,
      kind,
      eventId,
      status: "new",
      selectable: true,
      defaultSelected: true,
      reason: reflected ? "On/before your usage as-of date — recorded, not added again." : "Looks like direct airfare — counts toward the 5X cap. Untick if not.",
    };
  });

  const counts: Record<RowStatus, number> = { new: 0, duplicate: 0, excluded: 0, error: 0 };
  for (const r of rows) counts[r.status]++;
  return { ok: true, plan: { adapter, cardId: adapter.cardId, account, period, rows, counts } };
}

function addDaysMinus1(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Returns a new wallet with selected new rows recorded as events. Never mutates the input. */
export function applyImportPlan(wallet: Wallet, plan: ImportPlan, selectedLines: ReadonlySet<number>, today: string): { wallet: Wallet; added: number } {
  const existing = new Set(wallet.events.map((e) => e.id));
  const added: ImportedEvent[] = [];
  for (const r of plan.rows) {
    if (r.status !== "new" || !r.selectable || !selectedLines.has(r.line) || !r.eventId || existing.has(r.eventId)) continue;
    if ((r.kind !== "travel_credit" && r.kind !== "airfare") || r.date === null || r.signedCents === null) continue;
    existing.add(r.eventId);
    added.push({
      id: r.eventId,
      cardId: plan.cardId,
      kind: r.kind,
      date: r.date,
      amountCents: Math.abs(r.signedCents),
      description: r.description.slice(0, 200),
      account: plan.account,
      importedOn: today,
    });
  }
  return { wallet: { ...wallet, events: [...wallet.events, ...added] }, added: added.length };
}
