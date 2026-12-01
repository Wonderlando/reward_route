// Versioned, validated wallet schema. Stored only in this browser's localStorage.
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
  history: z.array(z.object({ id: z.string().min(1).max(600), cardId: z.enum(["amex_platinum", "chase_sapphire_reserve"]), date: isoDate, description: z.string().max(200), signedCents: z.number().int().min(-100_000_000_00).max(100_000_000_00), type: z.string().max(80), creditId: z.string().max(80).optional(), points: z.number().int().min(0).optional(), creditCents: cents.optional() })).max(100_000).optional(),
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

export const DEMO_ACCOUNT = "Synthetic demo ••0000";

/** Synthetic demo: $30 confirmed Chase credit as of 10 days ago, benefit year began 60 days ago. */
export function demoWallet(today: string): Wallet {
  return {
    amex_platinum: { selected: true, cppHundredths: 100, cap: { status: "known", openingUsedCents: 0, asOf: addDays(today, -10), year: yearOf(today) } },
    chase_sapphire_reserve: {
      selected: true,
      cppHundredths: 100,
      account: DEMO_ACCOUNT,
      credit: { status: "confirmed", openingRemainingCents: 3_000, asOf: addDays(today, -10), benefitYearStart: addDays(today, -60) },
    },
    events: [],
  };
}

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
    if (parsed.success) return { store: parsed.data, warning: null };
  } catch {
    /* fall through */
  }
  return { store: defaultStore(today), warning: "Saved wallet data was unreadable or from an unsupported version, so defaults were loaded." };
}

export const EXPORT_FORMAT = "reward-route-wallet";

export function exportWallet(w: Wallet, profile: ProfileId, today: string): string {
  return JSON.stringify({ format: EXPORT_FORMAT, version: SCHEMA_VERSION, profile, exportedOn: today, wallet: w }, null, 2);
}

const exportSchema = z.object({ format: z.literal(EXPORT_FORMAT), version: z.literal(SCHEMA_VERSION), wallet: walletSchema });

export function parseWalletExport(text: string): { ok: true; wallet: Wallet } | { ok: false; error: string } {
  if (text.length > 2_000_000) return { ok: false, error: "File is too large (limit 2 MB)." };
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

export function chaseRemainingCents(w: Wallet): number | null {
  const c = w.chase_sapphire_reserve.credit;
  if (c.status !== "confirmed") return null;
  const used = creditEventsApplied(w).reduce((s, e) => s + e.amountCents, 0);
  return Math.max(0, c.openingRemainingCents - used);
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
