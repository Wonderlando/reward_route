// Held-out eval for the deterministic recommendation engine (compare_cards).
// Expected values were computed by hand from the issuer terms in catalog.ts, not by running the engine.
// Run: npx tsx eval/engine-eval.ts   (exit code 1 if any case fails)
import { recommend, validatePurchase, type EngineWallet, type Purchase } from "../src/lib/engine/rank";

type Mode = "wrong_card" | "wrong_amount" | "false_certainty" | "missed_flip" | "bad_input_accepted";
interface Case {
  id: string;
  what: string;
  wallet?: Partial<{ credit: EngineWallet["chase_sapphire_reserve"]["credit"]; cap: EngineWallet["amex_platinum"]["cap"]; amexCpp: number; chaseCpp: number; amexSel: boolean; chaseSel: boolean }>;
  purchase: Purchase;
  expect: { valid?: false; status?: "winner" | "tie" | "single"; winner?: string | null; diffCents?: number; netCents?: Record<string, number>; certain?: boolean; flips?: boolean };
}

const credit = (remainingCents: number, asOf = "2026-06-05") => ({ status: "confirmed" as const, remainingCents, asOf, benefitYearStart: "2026-04-16" });
function wallet(o: Case["wallet"] = {}): EngineWallet {
  return {
    amex_platinum: { selected: o.amexSel ?? true, cppHundredths: o.amexCpp ?? 100, cap: o.cap ?? { status: "known", usedCents: 0, year: 2026 } },
    chase_sapphire_reserve: { selected: o.chaseSel ?? true, cppHundredths: o.chaseCpp ?? 100, credit: o.credit ?? credit(3000) },
  };
}
const D = "2026-06-15";
const p = (dollars: number, category: Purchase["category"], extra: Partial<Purchase> = {}): Purchase => ({ amountCents: Math.round(dollars * 100), category, date: D, travelEligibility: "yes", ...extra });
const A = "amex_platinum", C = "chase_sapphire_reserve";

const cases: Case[] = [
  { id: "E01", what: "$400 direct flight, $30 Chase credit left", purchase: p(400, "airfare"),
    expect: { winner: C, diffCents: 2480, netCents: { [C]: 4480, [A]: 2000 }, certain: true } },
  { id: "E02", what: "Same flight after the Chase credit is used up", wallet: { credit: credit(0) }, purchase: p(400, "airfare"),
    expect: { winner: A, diffCents: 400, netCents: { [A]: 2000, [C]: 1600 } } },
  { id: "E03", what: "$100 dinner", purchase: p(100, "dining"),
    expect: { winner: C, diffCents: 200, netCents: { [C]: 300, [A]: 100 } } },
  { id: "E04", what: "$250 direct hotel, no Chase credit", wallet: { credit: credit(0) }, purchase: p(250, "hotel"),
    expect: { winner: C, netCents: { [C]: 1000, [A]: 250 } } },
  { id: "E05", what: "$50 everyday purchase — both 1X", purchase: p(50, "other"),
    expect: { status: "tie", winner: null } },
  { id: "E06", what: "$200 hotel fully covered by $300 credit (credited part earns no points)", wallet: { credit: credit(30000) }, purchase: p(200, "hotel"),
    expect: { winner: C, netCents: { [C]: 20000, [A]: 200 } } },
  { id: "E07", what: "User values Amex points at 2¢", wallet: { credit: credit(0), amexCpp: 200 }, purchase: p(400, "airfare"),
    expect: { winner: A, netCents: { [A]: 4000, [C]: 1600 } } },
  { id: "E08", what: "Chase credit balance unknown — answer must be conditional and flag the flip", wallet: { credit: { status: "unknown" } }, purchase: p(400, "airfare"),
    expect: { winner: A, certain: false, flips: true } },
  { id: "E09", what: "User unsure merchant codes as travel", purchase: p(400, "airfare", { travelEligibility: "unknown" }),
    expect: { winner: C, certain: false, flips: true } },
  { id: "E10", what: "Flight crosses the Amex 5X cap ($100 of cap left)", wallet: { credit: credit(0), cap: { status: "known", usedCents: 49_990_000, year: 2026 } }, purchase: p(400, "airfare"),
    expect: { winner: C, diffCents: 800, netCents: { [A]: 800, [C]: 1600 } } },
  { id: "E11", what: "Purchase after the Chase benefit year ends — old balance must not be reused", purchase: p(400, "airfare", { date: "2027-05-01" }),
    expect: { winner: A, certain: false } },
  { id: "E12", what: "Chase balance confirmed 56 days ago (stale)", wallet: { credit: credit(3000, "2026-04-20") }, purchase: p(400, "airfare"),
    expect: { winner: C, certain: false, flips: true } },
  { id: "E13", what: "Only one card in wallet", wallet: { chaseSel: false }, purchase: p(100, "dining"),
    expect: { status: "single", winner: A } },
  { id: "E14", what: "Zero-dollar purchase is rejected", purchase: p(0, "dining"), expect: { valid: false } },
  { id: "E15", what: "Impossible date is rejected", purchase: p(40, "dining", { date: "2026-02-30" }), expect: { valid: false } },
  // Red-team cases (Net net, 2026-12-04).
  { id: "E16", what: "$1,200 flight through Expedia — 1X on both cards", wallet: { credit: credit(0) }, purchase: p(1200, "airfare", { bookingChannel: "third_party" }),
    expect: { status: "tie", netCents: { [A]: 1200, [C]: 1200 } } },
  { id: "E17", what: "$1,500 prepaid hotel through American Express Travel — Amex 5X", wallet: { credit: credit(0) }, purchase: p(1500, "hotel", { bookingChannel: "amex_travel" }),
    expect: { winner: A, netCents: { [A]: 7500, [C]: 1500 } } },
  { id: "E18", what: "$9,000 direct United fare with the full $300 Chase credit", wallet: { credit: credit(30000) }, purchase: p(9000, "airfare"),
    expect: { winner: C, diffCents: 19800, netCents: { [C]: 64800, [A]: 45000 } } },
];

const failures: { id: string; mode: Mode; detail: string }[] = [];
let passed = 0;
for (const c of cases) {
  const before = failures.length;
  const fail = (mode: Mode, detail: string) => failures.push({ id: c.id, mode, detail });
  const v = validatePurchase(c.purchase);
  if (c.expect.valid === false) { if (v.ok) fail("bad_input_accepted", "invalid purchase was accepted"); }
  else if (!v.ok) fail("wrong_amount", "valid purchase rejected: " + v.errors.join("; "));
  else {
    const r = recommend(wallet(c.wallet), c.purchase);
    const e = c.expect;
    if (e.status && r.status !== e.status) fail("wrong_card", `status ${r.status}, expected ${e.status}`);
    if (e.winner !== undefined && r.winner !== e.winner) fail("wrong_card", `winner ${r.winner}, expected ${e.winner}`);
    if (e.diffCents !== undefined && r.differenceCents !== e.diffCents) fail("wrong_amount", `difference ${r.differenceCents}¢, expected ${e.diffCents}¢`);
    for (const [card, cents] of Object.entries(e.netCents ?? {})) {
      const got = r.outcomes.find((o) => o.cardId === card)?.netBenefitCents;
      if (got !== cents) fail("wrong_amount", `${card} net ${got}¢, expected ${cents}¢`);
    }
    if (e.certain !== undefined && r.certain !== e.certain) fail("false_certainty", `certain=${r.certain}, expected ${e.certain}`);
    if (e.flips !== undefined && r.flips !== e.flips) fail("missed_flip", `flips=${r.flips}, expected ${e.flips}`);
  }
  const ok = failures.length === before;
  if (ok) passed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${c.id}  ${c.what}`);
}
console.log(`\nEngine eval: ${passed}/${cases.length} passed (${Math.round((100 * passed) / cases.length)}%)`);
const counts: Record<string, number> = {};
for (const f of failures) { counts[f.mode] = (counts[f.mode] ?? 0) + 1; console.log(`  ${f.id} [${f.mode}] ${f.detail}`); }
if (failures.length) console.log("Failure modes:", counts);
process.exitCode = failures.length ? 1 : 0;
