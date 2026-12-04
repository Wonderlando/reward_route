import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { recommend, rankWith, evaluateCard, validatePurchase, type EngineWallet, type Purchase } from "@/lib/engine/rank";
import { parseUsdToCents, parseCentsPerPoint, pointsToCents, pointsFor, parseSignedCents, formatUsd } from "@/lib/engine/money";
import { addYears, isValidIsoDate, parseFlexibleDate } from "@/lib/engine/dates";

const T = "2026-06-15";
function wallet(over: Partial<{ credit: EngineWallet["chase_sapphire_reserve"]["credit"]; cap: EngineWallet["amex_platinum"]["cap"]; amexCpp: number; chaseCpp: number; amexSel: boolean; chaseSel: boolean }> = {}): EngineWallet {
  return {
    amex_platinum: { selected: over.amexSel ?? true, cppHundredths: over.amexCpp ?? 100, cap: over.cap ?? { status: "known", usedCents: 0, year: 2026 } },
    chase_sapphire_reserve: {
      selected: over.chaseSel ?? true,
      cppHundredths: over.chaseCpp ?? 100,
      credit: over.credit ?? { status: "confirmed", remainingCents: 3000, asOf: "2026-06-05", benefitYearStart: "2026-04-16" },
    },
  };
}
const air = (amountCents: number, date = T): Purchase => ({ amountCents, category: "airfare", date, travelEligibility: "yes" });
const deepFreeze = <X,>(o: X): X => { Object.values(o as object).forEach((v) => v && typeof v === "object" && deepFreeze(v)); return Object.freeze(o); };

describe("money parsing", () => {
  it("parses dollars into integer cents", () => {
    assert.deepEqual(parseUsdToCents("$1,234.56"), { ok: true, value: 123456 });
    assert.deepEqual(parseUsdToCents("400"), { ok: true, value: 40000 });
    assert.deepEqual(parseUsdToCents("0.5"), { ok: true, value: 50 });
  });
  it("rejects invalid, negative, zero, non-USD and over-precise amounts", () => {
    for (const bad of ["", "-5", "0", "12.345", "abc", "€40", "1,00", "1000000.01"]) assert.equal(parseUsdToCents(bad).ok, false);
  });
  it("accepts the maximum amount exactly", () => {
    assert.deepEqual(parseUsdToCents("1,000,000.00"), { ok: true, value: 100_000_000 });
  });
  it("parses signed CSV amounts", () => {
    assert.equal(parseSignedCents("-30.00"), -3000);
    assert.equal(parseSignedCents("(12.5)"), -1250);
    assert.equal(parseSignedCents("$1,200.00"), 120000);
    assert.equal(parseSignedCents("12.3.4"), null);
  });
  it("parses cents-per-point within bounds", () => {
    assert.deepEqual(parseCentsPerPoint("1.25"), { ok: true, value: 125 });
    assert.equal(parseCentsPerPoint("0").ok, false);
    assert.equal(parseCentsPerPoint("5.01").ok, false);
  });
  it("rounds point value half up and floors fractional points", () => {
    assert.equal(pointsToCents(1, 150), 2); // 1.5¢ -> 2¢
    assert.equal(pointsToCents(3, 133), 4); // 3.99¢ -> 4¢
    assert.equal(pointsFor(199, 1), 1); // $1.99 -> 1 pt
    assert.equal(formatUsd(-1480), "−$14.80");
  });
});

describe("dates", () => {
  it("validates real calendar dates", () => {
    assert.equal(isValidIsoDate("2026-02-29"), false);
    assert.equal(isValidIsoDate("2028-02-29"), true);
    assert.equal(isValidIsoDate("2026-13-01"), false);
    assert.equal(parseFlexibleDate("7/4/2026"), "2026-07-04");
    assert.equal(parseFlexibleDate("02/30/2026"), null);
  });
  it("rolls Feb 29 anniversaries to Mar 1", () => {
    assert.equal(addYears("2028-02-29", 1), "2029-03-01");
  });
});

describe("headline demo: $400 direct airfare at 1¢/pt", () => {
  it("before import: Chase $30 + $14.80 = $44.80 beats Amex $20", () => {
    const r = recommend(wallet(), air(40000));
    assert.equal(r.status, "winner");
    assert.equal(r.winner, "chase_sapphire_reserve");
    const chase = r.outcomes.find((o) => o.cardId === "chase_sapphire_reserve")!;
    const amex = r.outcomes.find((o) => o.cardId === "amex_platinum")!;
    assert.partialDeepStrictEqual(chase, { creditCents: 3000, points: 1480, pointsValueCents: 1480, netBenefitCents: 4480 });
    assert.partialDeepStrictEqual(amex, { points: 2000, netBenefitCents: 2000 });
    assert.equal(r.differenceCents, 2480);
    assert.equal(r.certain, true);
  });
  it("after $30 posted credit (remaining $0): Amex $20 beats Chase $16", () => {
    const r = recommend(wallet({ credit: { status: "confirmed", remainingCents: 0, asOf: "2026-06-05", benefitYearStart: "2026-04-16" } }), air(40000));
    assert.equal(r.winner, "amex_platinum");
    assert.deepEqual(r.outcomes.map((o) => o.netBenefitCents), [2000, 1600]);
    assert.equal(r.differenceCents, 400);
  });
});

describe("category earn rates", () => {
  const plain = wallet({ credit: { status: "confirmed", remainingCents: 0, asOf: "2026-06-05", benefitYearStart: "2026-04-16" } });
  it("direct hotel: Amex 1x, Chase 4x", () => {
    const r = recommend(plain, { amountCents: 25000, category: "hotel", date: T });
    assert.deepEqual(r.outcomes.map((o) => [o.cardId, o.points]), [["chase_sapphire_reserve", 1000], ["amex_platinum", 250]]);
  });
  it("dining: Amex 1x, Chase 3x, and the travel credit never applies", () => {
    const r = recommend(wallet(), { amountCents: 10000, category: "dining", date: T });
    const chase = r.outcomes[0]!;
    assert.partialDeepStrictEqual(chase, { cardId: "chase_sapphire_reserve", points: 300, creditCents: 0 });
    assert.equal(r.outcomes[1]!.points, 100);
  });
  it("ordinary purchases tie at 1x/1x with equal point values", () => {
    const r = recommend(wallet(), { amountCents: 5000, category: "other", date: T });
    assert.equal(r.status, "tie");
    assert.equal(r.winner, null);
    assert.equal(r.differenceCents, 0);
  });
  it("user-edited cents/point breaks a tie", () => {
    const r = recommend(wallet({ amexCpp: 150 }), { amountCents: 5000, category: "other", date: T });
    assert.equal(r.winner, "amex_platinum");
    assert.equal(r.differenceCents, 25);
  });
});

describe("Amex $500,000 airfare cap boundaries", () => {
  const cap = (usedCents: number) => wallet({ cap: { status: "known", usedCents, year: 2026 }, chaseSel: false });
  it("exactly at the remaining cap earns all 5x", () => {
    const o = recommend(cap(49_990_000), air(10_000)).outcomes[0]!;
    assert.equal(o.points, 500);
  });
  it("one cent past the cap earns 1x on the overflow", () => {
    const o = evaluateCard("amex_platinum", 100, air(10_100), { chaseCreditAvailableCents: 0, amexCapRemainingCents: 10_000 });
    assert.equal(o.points, 500 + 1);
  });
  it("splits a purchase straddling the cap", () => {
    const o = recommend(cap(49_980_000), air(50_000)).outcomes[0]!;
    assert.equal(o.points, 20_000 * 5 / 100 + 30_000 / 100);
  });
  it("fully exhausted cap earns 1x", () => {
    assert.equal(recommend(cap(50_000_000), air(40_000)).outcomes[0]!.points, 400);
  });
  it("a $1,000,000 purchase with no usage earns 2.5M + 500k points", () => {
    assert.equal(recommend(cap(0), air(100_000_000)).outcomes[0]!.points, 2_500_000 + 500_000);
  });
});

describe("Chase travel credit", () => {
  it("credit larger than the purchase covers it fully and earns zero points", () => {
    const w = wallet({ credit: { status: "confirmed", remainingCents: 30000, asOf: "2026-06-05", benefitYearStart: "2026-04-16" }, amexSel: false });
    const o = recommend(w, air(12000)).outcomes[0]!;
    assert.partialDeepStrictEqual(o, { creditCents: 12000, points: 0, netBenefitCents: 12000 });
  });
  it("single-card state reports zero difference", () => {
    const r = recommend(wallet({ amexSel: false }), air(40000));
    assert.equal(r.status, "single");
    assert.equal(r.differenceCents, 0);
  });
  it("no cards selected yields the empty state", () => {
    assert.equal(recommend(wallet({ amexSel: false, chaseSel: false }), air(40000)).status, "empty");
  });
});

describe("uncertainty and conditional recommendations", () => {
  it("unknown balance flips the winner and offers two alternates", () => {
    const r = recommend(wallet({ credit: { status: "unknown" } }), air(40000));
    assert.equal(r.certain, false);
    assert.equal(r.winner, "amex_platinum"); // base assumes $0
    assert.equal(r.flips, true);
    assert.deepEqual(r.alternates!.map((s) => s.ranking.winner), ["chase_sapphire_reserve", "amex_platinum"]);
    assert.equal(r.alternates![0].ranking.outcomes[0]!.netBenefitCents, 30000 + 4 * 100 * 1); // $300 credit + 100 pts on $100
  });
  it("stale balance uses the last known value but flags it", () => {
    const r = recommend(wallet({ credit: { status: "confirmed", remainingCents: 3000, asOf: "2026-03-01", benefitYearStart: "2026-01-10" } }), air(40000));
    assert.equal(r.certain, false);
    assert.equal(r.winner, "chase_sapphire_reserve");
    assert.match(r.reasons.join(" "), /stale/);
    assert.equal(r.flips, true);
  });
  it("purchase outside the confirmed benefit year is treated as unknown", () => {
    const r = recommend(wallet(), air(40000, "2027-04-16"));
    assert.equal(r.certain, false);
    assert.match(r.reasons.join(" "), /outside the Chase benefit year/);
  });
  it("unsure eligibility with a winner that holds either way does not flip", () => {
    const r = recommend(wallet(), { amountCents: 20000, category: "hotel", date: T, travelEligibility: "unknown" });
    assert.equal(r.certain, false);
    assert.equal(r.flips, false);
    assert.equal(r.winner, "chase_sapphire_reserve");
  });
  it("unknown Amex cap usage is uncertain only for airfare", () => {
    assert.equal(recommend(wallet({ cap: { status: "unknown" } }), { amountCents: 1000, category: "dining", date: T }).certain, true);
    assert.equal(recommend(wallet({ cap: { status: "unknown" } }), air(1000)).certain, false);
  });
});

describe("purity and validation", () => {
  it("previews never mutate the wallet or purchase", () => {
    const w = deepFreeze(wallet());
    const p = deepFreeze(air(40000));
    const snapshot = JSON.stringify(w);
    for (let i = 0; i < 3; i++) recommend(w, p);
    assert.equal(JSON.stringify(w), snapshot);
    assert.equal(recommend(w, p).outcomes[0]!.netBenefitCents, 4480); // identical on repeat
  });
  it("rankWith is deterministic for ties regardless of order", () => {
    const a = rankWith(wallet(), { amountCents: 100, category: "other", date: T }, { chaseCreditAvailableCents: 0, amexCapRemainingCents: 0 });
    assert.deepEqual(a.outcomes.map((o) => o.cardId), ["amex_platinum", "chase_sapphire_reserve"]);
  });
  it("validatePurchase rejects bad amounts and dates", () => {
    assert.equal(validatePurchase({ amountCents: 0, category: "other", date: T }).ok, false);
    assert.equal(validatePurchase({ amountCents: 100, category: "other", date: "2026-02-30" }).ok, false);
    assert.equal(validatePurchase({ amountCents: 100_000_001, category: "other", date: T }).ok, false);
    assert.equal(validatePurchase({ amountCents: 1.5, category: "other", date: T }).ok, false);
  });
});

describe("booking channel (red-team advisor cases)", () => {
  const none = wallet({ credit: { status: "confirmed", remainingCents: 0, asOf: "2026-06-05", benefitYearStart: "2026-04-16" } });
  const points = (r: ReturnType<typeof recommend>) => Object.fromEntries(r.outcomes.map((o) => [o.cardId, o.points]));
  it("a third-party (Expedia) flight earns 1X on both cards", () => {
    const r = recommend(none, { amountCents: 120000, category: "airfare", date: T, bookingChannel: "third_party" });
    assert.deepEqual(points(r), { amex_platinum: 1200, chase_sapphire_reserve: 1200 });
    assert.equal(r.status, "tie");
  });
  it("a prepaid hotel through American Express Travel earns Amex 5X and Chase 1X", () => {
    const r = recommend(none, { amountCents: 150000, category: "hotel", date: T, bookingChannel: "amex_travel" });
    assert.equal(r.winner, "amex_platinum");
    assert.deepEqual(points(r), { amex_platinum: 7500, chase_sapphire_reserve: 1500 });
  });
  it("Chase Travel bookings earn Chase 8X and Amex 1X", () => {
    const r = recommend(none, { amountCents: 50000, category: "hotel", date: T, bookingChannel: "chase_travel" });
    assert.deepEqual(points(r), { amex_platinum: 500, chase_sapphire_reserve: 4000 });
  });
  it("Amex Travel flights count toward the 5X airfare cap", () => {
    const r = recommend(wallet({ cap: { status: "known", usedCents: 49_990_000, year: 2026 } }), { amountCents: 20000, category: "airfare", date: T, bookingChannel: "amex_travel" });
    assert.equal(points(r).amex_platinum, 500 + 100);
  });
  it("the channel does not change dining or everyday rates, and direct stays the default", () => {
    assert.deepEqual(points(recommend(none, { amountCents: 9000, category: "dining", date: T, bookingChannel: "third_party" })), { amex_platinum: 90, chase_sapphire_reserve: 270 });
    assert.deepEqual(points(recommend(none, { amountCents: 25000, category: "hotel", date: T })), { amex_platinum: 250, chase_sapphire_reserve: 1000 });
  });
  it("$9,000 direct United fare with a full $300 credit: Chase $648 beats Amex $450", () => {
    const r = recommend(wallet({ credit: { status: "confirmed", remainingCents: 30000, asOf: "2026-06-05", benefitYearStart: "2026-04-16" } }), air(900000));
    assert.equal(r.winner, "chase_sapphire_reserve");
    assert.deepEqual(r.outcomes.map((o) => o.netBenefitCents), [64800, 45000]);
  });
  it("rejects an unknown booking channel", () => {
    assert.equal(validatePurchase({ amountCents: 100, category: "hotel", date: T, bookingChannel: "kayak" as never }).ok, false);
  });
});
