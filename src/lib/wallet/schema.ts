// Versioned, validated wallet schema. Stored only in this browser's localStorage.
import { demoWallet } from './demo';
import { matchPostedBenefit, type Activity } from './statement-credits';
export { demoWallet, DEMO_ACCOUNT } from './demo';
import { z } from "zod";
import { addDays, addYears, isValidIsoDate, yearOf } from "../engine/dates";
import type { EngineWallet } from "../engine/rank";
import { CARDS } from "../engine/catalog";

export const STORAGE_KEY = "reward-route:store";
export const SCHEMA_VERSION = 1;

const isoDate = z.string().refine(isValidIsoDate, "Invalid date");
const cents = z.number().int().min(0).max(100_000_000_00);
const cpp = z.number().int().min(1).max(500);

export const eventSchema = z.object({
  id: z.string().min(1).max(400),
  cardId: z.enum(["amex_platinum", "chase_sapphire_reserve"]),
  kind: z.enum(["travel_credit", "airfare"]),
  date: isoDate,
  amountCents: cents.refine((v) => v > 0, "Must be positive"),
  description: z.string().max(200),
  account: z.string().max(40),
  importedOn: isoDate,
});
export type ImportedEvent = z.infer<typeof eventSchema>;

export const walletSchema = z.object({
  demoAsOf: isoDate.optional(),
  amex_platinum: z.object({
    selected: z.boolean(),
    cppHundredths: cpp,
    cap: z.discriminatedUnion("status", [
      z.object({ status: z.literal("known"), openingUsedCents: cents.max(CARDS.amex_platinum.airfareCap!.capCents), asOf: isoDate, year: z.number().int().min(2000).max(2100) }),
      z.object({ status: z.literal("unknown") }),
    ]),
  }),
  chase_sapphire_reserve: z.object({
    selected: z.boolean(),
    cppHundredths: cpp,
    account: z.string().trim().min(1).max(40),
    credit: z.discriminatedUnion("status", [
      z.object({ status: z.literal("confirmed"), openingRemainingCents: cents.max(30_000), asOf: isoDate, benefitYearStart: isoDate }),
      z.object({ status: z.literal("unknown") }),
    ]),
  }),
  events: z.array(eventSchema).max(10_000),
  credits: z.record(z.string(), z.object({ usedCents: cents, periodKey: z.string().max(40), confirmedOn: isoDate })).optional(),
  history: z.array(z.object({ id: z.string().min(1).max(600), cardId: z.enum(["amex_platinum", "chase_sapphire_reserve"]), date: isoDate, description: z.string().max(200), signedCents: z.number().int().min(-100_000_000_00).max(100_000_000_00), type: z.string().max(80), category: z.string().max(100).optional(), creditId: z.string().max(80).optional(), account: z.string().max(40).optional(), points: z.number().int().optional(), creditCents: cents.optional() })).max(100_000).optional(),
});
export type Wallet = z.infer<typeof walletSchema>;

export const storeSchema = z.object({
  version: z.literal(SCHEMA_VERSION),
  active: z.enum(["demo", "personal"]),
  demo: walletSchema,
  personal: walletSchema,
});
export type Store = z.infer<typeof storeSchema>;
export type ProfileId = Store["active"];

export function emptyPersonalWallet(): Wallet {
  return {
    amex_platinum: { selected: true, cppHundredths: 100, cap: { status: "unknown" } },
    chase_sapphire_reserve: { selected: true, cppHundredths: 100, account: "My Sapphire Reserve", credit: { status: "unknown" } },
    events: [],
  };
}

export function defaultStore(today: string): Store {
  return { version: SCHEMA_VERSION, active: "demo", demo: demoWallet(today), personal: emptyPersonalWallet() };
}

export function loadStore(raw: string | null, today: string): { store: Store; warning: string | null } {
  if (!raw) return { store: defaultStore(today), warning: null };
  try {
    const parsed = storeSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      for (const wallet of [parsed.data.demo,parsed.data.personal]) recordBenefits(wallet.history || [],wallet);
      return { store: parsed.data, warning: null };
    }
  } catch {
    /* fall through */
  }
  return { store: defaultStore(today), warning: "Saved wallet data was unreadable or from an unsupported version, so defaults were loaded." };
}

// Writes the store to browser storage. Blocked storage is reported as "unavailable" (the app keeps working
// in memory); a full quota throws, so callers never report a save that did not happen.
export function writeStore(getStorage: () => Pick<Storage, "setItem">, value: Store): "saved" | "unavailable" {
  try {
    getStorage().setItem(STORAGE_KEY, JSON.stringify(value));
    return "saved";
  } catch (error) {
    const name = (error as { name?: string })?.name;
    if (name !== "QuotaExceededError" && name !== "NS_ERROR_DOM_QUOTA_REACHED") return "unavailable";
    const rows = (value.demo.history?.length ?? 0) + (value.personal.history?.length ?? 0);
    throw Error(`Not saved: browser storage is full (${rows.toLocaleString("en-US")} transactions stored). Export a backup or reset a wallet, then try again.`);
  }
}

export const EXPORT_FORMAT = "reward-route-wallet";
// Browser storage holds roughly 5 MB, so any wallet the app can keep exports well under this limit.
export const MAX_BACKUP_BYTES = 10_000_000;

export function exportWallet(w: Wallet, profile: ProfileId, today: string): string {
  return JSON.stringify({ format: EXPORT_FORMAT, version: SCHEMA_VERSION, profile, exportedOn: today, wallet: w });
}

const exportSchema = z.object({ format: z.literal(EXPORT_FORMAT), version: z.literal(SCHEMA_VERSION), wallet: walletSchema });

export function parseWalletExport(text: string): { ok: true; wallet: Wallet } | { ok: false; error: string } {
  if (text.length > MAX_BACKUP_BYTES) return { ok: false, error: "File is too large (limit 10 MB)." };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: "This file is not valid JSON." };
  }
  const r = exportSchema.safeParse(json);
  if (!r.success) {
    const issue = r.error.issues[0];
    return { ok: false, error: `Not a valid Card Compass wallet file${issue ? ` (${issue.path.join(".") || "root"}: ${issue.message})` : ""}.` };
  }
  recordBenefits(r.data.wallet.history || [],r.data.wallet);
  return { ok: true, wallet: r.data.wallet };
}

// ---- Derivation: opening balance + events strictly after the as-of date, within the period ----

export function creditEventsApplied(w: Wallet): ImportedEvent[] {
  const c = w.chase_sapphire_reserve;
  if (c.credit.status !== "confirmed") return [];
  const { asOf, benefitYearStart } = c.credit;
  const end = addYears(benefitYearStart, 1);
  return w.events.filter(
    (e) => e.kind === "travel_credit" && e.cardId === "chase_sapphire_reserve" && e.account === c.account && e.date > asOf && e.date >= benefitYearStart && e.date < end,
  );
}

export function airfareEventsApplied(w: Wallet): ImportedEvent[] {
  const a = w.amex_platinum;
  if (a.cap.status !== "known") return [];
  const { asOf, year } = a.cap;
  return w.events.filter((e) => e.kind === "airfare" && e.cardId === "amex_platinum" && e.date > asOf && yearOf(e.date) === year);
}

export function recordBenefits(rows: Activity[], wallet: Wallet) {
  for (const row of rows) {
    const matched = row.creditId ?? matchPostedBenefit(row);
    if (!matched) continue;
    row.creditId = matched;
    if (row.creditId === 'travel' && row.creditCents === undefined) row.account ??= wallet.chase_sapphire_reserve.account;
  }
}

export function chaseRemainingCents(w: Wallet): number | null {
  const card = w.chase_sapphire_reserve, c = card.credit;
  if (c.status !== "confirmed") return null;
  const events = creditEventsApplied(w);
  let used = events.reduce((s,e) => s + e.amountCents, 0);
  // Older backups can represent a single posting in both events and statement history.
  // Consume matches one at a time so two genuine identical postings still count twice.
  const key = (date: string, amount: number, label: string) => JSON.stringify([date, amount, label.trim().toLowerCase()]);
  const existing = new Map<string, number>();
  for (const e of events) {
    const k = key(e.date,e.amountCents,e.description);
    existing.set(k,(existing.get(k) ?? 0) + 1);
  }
  const end = addYears(c.benefitYearStart,1);
  for (const r of w.history || []) {
    if (r.cardId !== 'chase_sapphire_reserve' || r.creditId !== 'travel' || r.creditCents !== undefined ||
        r.account !== card.account || r.date <= c.asOf || r.date < c.benefitYearStart || r.date >= end) continue;
    const k = key(r.date,-r.signedCents,r.description), count = existing.get(k) ?? 0;
    if (count) existing.set(k,count-1);
    else used -= r.signedCents;
  }
  return Math.max(0, Math.min(30000, c.openingRemainingCents - used));
}

export function amexUsedCents(w: Wallet): number | null {
  const a = w.amex_platinum.cap;
  if (a.status !== "known") return null;
  return a.openingUsedCents + airfareEventsApplied(w).reduce((s, e) => s + e.amountCents, 0);
}

export function toEngineWallet(w: Wallet): EngineWallet {
  const c = w.chase_sapphire_reserve.credit;
  const a = w.amex_platinum.cap;
  return {
    amex_platinum: {
      selected: w.amex_platinum.selected,
      cppHundredths: w.amex_platinum.cppHundredths,
      cap: a.status === "known" ? { status: "known", usedCents: amexUsedCents(w) ?? 0, year: a.year } : { status: "unknown" },
    },
    chase_sapphire_reserve: {
      selected: w.chase_sapphire_reserve.selected,
      cppHundredths: w.chase_sapphire_reserve.cppHundredths,
      credit:
        c.status === "confirmed"
          ? { status: "confirmed", remainingCents: chaseRemainingCents(w) ?? 0, asOf: c.asOf, benefitYearStart: c.benefitYearStart }
          : { status: "unknown" as const },
    },
  };
}
