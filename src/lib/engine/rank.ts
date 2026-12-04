// Deterministic, pure ranking engine. Inputs are never mutated; all math is integer cents.
import { addYears, daysBetween, isValidIsoDate, yearOf } from "./dates";
import { BOOKING_CHANNELS, CARDS, CARD_IDS, CHANNEL_LABEL, type BookingChannel, type CardId, type Category, SOURCES } from "./catalog";
import { formatUsd, MAX_PURCHASE_CENTS, pointsFor, pointsToCents } from "./money";

export const STALE_AFTER_DAYS = 45;

export interface Purchase {
  amountCents: number;
  category: Category;
  date: string; // ISO
  /** Whether the user is sure the merchant codes as eligible travel for the Chase credit. */
  travelEligibility?: "yes" | "unknown";
  /** How airfare or a hotel was booked; defaults to direct. */
  bookingChannel?: BookingChannel;
}

export type AmexCap = { status: "known"; usedCents: number; year: number } | { status: "unknown" };
export type ChaseCredit =
  | { status: "confirmed"; remainingCents: number; asOf: string; benefitYearStart: string }
  | { status: "unknown"; benefitYearStart?: string };

export interface EngineWallet {
  amex_platinum: { selected: boolean; cppHundredths: number; cap: AmexCap };
  chase_sapphire_reserve: { selected: boolean; cppHundredths: number; credit: ChaseCredit };
}

export interface Line {
  label: string;
  points?: number;
  cents?: number;
}

export interface CardOutcome {
  cardId: CardId;
  points: number;
  cppHundredths: number;
  pointsValueCents: number;
  creditCents: number;
  netBenefitCents: number;
  lines: Line[];
  sources: string[];
}

export interface Assumption {
  chaseCreditAvailableCents: number;
  amexCapRemainingCents: number;
}

export interface Ranking {
  status: "empty" | "single" | "winner" | "tie";
  outcomes: CardOutcome[];
  winner: CardId | null;
  differenceCents: number;
}

export interface Scenario {
  label: string;
  assumption: Assumption;
  ranking: Ranking;
}

export interface Recommendation extends Ranking {
  assumption: Assumption;
  certain: boolean;
  reasons: string[];
  flips: boolean;
  alternates: [Scenario, Scenario] | null;
}

export type ValidationResult = { ok: true } | { ok: false; errors: string[] };

export function validatePurchase(p: Purchase): ValidationResult {
  const errors: string[] = [];
  if (!Number.isSafeInteger(p.amountCents) || p.amountCents <= 0) errors.push("Amount must be a positive whole number of cents.");
  else if (p.amountCents > MAX_PURCHASE_CENTS) errors.push(`Amount must be at most ${formatUsd(MAX_PURCHASE_CENTS)}.`);
  if (!isValidIsoDate(p.date)) errors.push("Purchase date is not a valid calendar date.");
  if (!["airfare", "hotel", "dining", "other"].includes(p.category)) errors.push("Unknown purchase category.");
  if (p.bookingChannel !== undefined && !BOOKING_CHANNELS.includes(p.bookingChannel)) errors.push("Unknown booking channel.");
  return errors.length ? { ok: false, errors } : { ok: true };
}

export function evaluateCard(cardId: CardId, cppHundredths: number, p: Purchase, a: Assumption): CardOutcome {
  const def = CARDS[cardId];
  const lines: Line[] = [];
  let points = 0;
  let creditCents = 0;
  const channel = p.bookingChannel ?? "direct";
  const travel = p.category === "airfare" || p.category === "hotel";
  // Amex 5X airfare (direct or American Express Travel) shares the annual cap.
  if (cardId === "amex_platinum" && p.category === "airfare" && def.airfareCap && (channel === "direct" || channel === "amex_travel")) {
    const capped = Math.min(p.amountCents, Math.max(0, a.amexCapRemainingCents));
    const overflow = p.amountCents - capped;
    if (capped > 0) {
      const pts = pointsFor(capped, def.airfareCap.capMultiplier);
      points += pts;
      lines.push({ label: `${formatUsd(capped)} × ${def.airfareCap.capMultiplier}X airfare ${CHANNEL_LABEL[channel]}`, points: pts });
    }
    if (overflow > 0) {
      const pts = pointsFor(overflow, def.airfareCap.overflowMultiplier);
      points += pts;
      lines.push({ label: `${formatUsd(overflow)} × ${def.airfareCap.overflowMultiplier}X above the $500,000 annual cap`, points: pts });
    }
  } else {
    let earning = p.amountCents;
    if (def.travelCredit && def.travelCredit.categories.includes(p.category)) {
      creditCents = Math.min(p.amountCents, Math.max(0, a.chaseCreditAvailableCents));
      earning -= creditCents;
      if (creditCents > 0) lines.push({ label: `Travel credit covers ${formatUsd(creditCents)} (earns no points)`, cents: creditCents });
    }
    const mult = travel && channel !== "direct" ? def.channelMultipliers[channel][p.category as "airfare" | "hotel"] : def.multipliers[p.category];
    if (earning > 0) {
      const pts = pointsFor(earning, mult);
      points += pts;
      lines.push({ label: `${formatUsd(earning)} × ${mult}X${travel ? ` ${p.category} ${CHANNEL_LABEL[channel]}` : ""}`, points: pts });
    }
  }
  const pointsValueCents = pointsToCents(points, cppHundredths);
  return {
    cardId,
    points,
    cppHundredths,
    pointsValueCents,
    creditCents,
    netBenefitCents: pointsValueCents + creditCents,
    lines,
    sources: [cardId === "amex_platinum" ? SOURCES.amex : SOURCES.chase],
  };
}

export function rankWith(w: EngineWallet, p: Purchase, a: Assumption): Ranking {
  const outcomes = CARD_IDS.filter((id) => w[id].selected)
    .map((id) => evaluateCard(id, w[id].cppHundredths, p, a))
    .sort((x, y) => y.netBenefitCents - x.netBenefitCents || x.cardId.localeCompare(y.cardId));
  const [first, second] = outcomes;
  if (!first) return { status: "empty", outcomes, winner: null, differenceCents: 0 };
  if (!second) return { status: "single", outcomes, winner: first.cardId, differenceCents: 0 };
  const diff = first.netBenefitCents - second.netBenefitCents;
  if (diff === 0) return { status: "tie", outcomes, winner: null, differenceCents: 0 };
  return { status: "winner", outcomes, winner: first.cardId, differenceCents: diff };
}

interface Range {
  low: number;
  base: number;
  high: number;
}

export function chaseCreditRange(credit: ChaseCredit, p: Purchase, reasons: string[]): Range {
  const max = CARDS.chase_sapphire_reserve.travelCredit!.annualCents;
  if (!CARDS.chase_sapphire_reserve.travelCredit!.categories.includes(p.category)) return { low: 0, base: 0, high: 0 };
  let r: Range;
  if (credit.status === "unknown") {
    reasons.push("Your remaining Chase travel credit is unknown — assumed $0 until you confirm it.");
    r = { low: 0, base: 0, high: max };
  } else {
    const end = addYears(credit.benefitYearStart, 1);
    const remaining = Math.min(max, Math.max(0, credit.remainingCents));
    if (p.date < credit.benefitYearStart || p.date >= end) {
      reasons.push("The purchase date falls outside the Chase benefit year you confirmed, so that year's credit balance is unknown.");
      r = { low: 0, base: 0, high: max };
    } else if (daysBetween(credit.asOf, p.date) > STALE_AFTER_DAYS) {
      reasons.push(`Your Chase credit balance was confirmed more than ${STALE_AFTER_DAYS} days before this purchase and may be stale.`);
      r = { low: 0, base: remaining, high: remaining };
    } else {
      r = { low: remaining, base: remaining, high: remaining };
    }
  }
  if (p.travelEligibility === "unknown" && r.high > 0) {
    reasons.push("You're unsure this merchant codes as eligible travel for the Chase credit.");
    r = { low: 0, base: r.base, high: r.high };
  }
  return r;
}

export function amexCapRange(cap: AmexCap, p: Purchase, reasons: string[]): Range {
  const capCents = CARDS.amex_platinum.airfareCap!.capCents;
  if (p.category !== "airfare") return { low: capCents, base: capCents, high: capCents };
  if (cap.status === "known" && cap.year === yearOf(p.date)) {
    const rem = Math.max(0, capCents - cap.usedCents);
    return { low: rem, base: rem, high: rem };
  }
  reasons.push(
    cap.status === "unknown"
      ? "Your Amex eligible-airfare usage this calendar year is unknown — assumed none used."
      : "Your recorded Amex airfare usage is for a different calendar year — assumed none used.",
  );
  return { low: 0, base: capCents, high: capCents };
}

function sameOutcome(a: Ranking, b: Ranking): boolean {
  return a.status === b.status && a.winner === b.winner;
}

export function recommend(w: EngineWallet, p: Purchase): Recommendation {
  const reasons: string[] = [];
  const chaseSel = w.chase_sapphire_reserve.selected;
  const amexSel = w.amex_platinum.selected;
  const credit = chaseSel ? chaseCreditRange(w.chase_sapphire_reserve.credit, p, reasons) : { low: 0, base: 0, high: 0 };
  const capFull = CARDS.amex_platinum.airfareCap!.capCents;
  const cap = amexSel ? amexCapRange(w.amex_platinum.cap, p, reasons) : { low: capFull, base: capFull, high: capFull };
  const base: Assumption = { chaseCreditAvailableCents: credit.base, amexCapRemainingCents: cap.base };
  const ranking = rankWith(w, p, base);
  const certain = credit.low === credit.high && cap.low === cap.high;
  let alternates: [Scenario, Scenario] | null = null;
  let flips = false;
  if (!certain) {
    const favor: Assumption = { chaseCreditAvailableCents: credit.high, amexCapRemainingCents: cap.low };
    const against: Assumption = { chaseCreditAvailableCents: credit.low, amexCapRemainingCents: cap.high };
    const a = rankWith(w, p, favor);
    const b = rankWith(w, p, against);
    flips = !sameOutcome(a, b);
    alternates = [
      { label: describe(favor, p, "If"), assumption: favor, ranking: a },
      { label: describe(against, p, "If"), assumption: against, ranking: b },
    ];
  }
  return { ...ranking, assumption: base, certain, reasons, flips, alternates };
}

function describe(a: Assumption, p: Purchase, prefix: string): string {
  const parts: string[] = [];
  if (CARDS.chase_sapphire_reserve.travelCredit!.categories.includes(p.category)) {
    parts.push(
      a.chaseCreditAvailableCents > 0
        ? `${formatUsd(a.chaseCreditAvailableCents)} Chase credit applies`
        : "no Chase credit applies",
    );
  }
  if (p.category === "airfare") {
    parts.push(
      a.amexCapRemainingCents >= p.amountCents
        ? "the full purchase is within the Amex 5X cap"
        : a.amexCapRemainingCents === 0
          ? "the Amex 5X cap is used up"
          : `${formatUsd(a.amexCapRemainingCents)} of Amex 5X cap remains`,
    );
  }
  return `${prefix} ${parts.join(" and ")}`;
}
