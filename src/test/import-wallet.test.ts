import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCsv } from "@/lib/csv/parse";
import { buildImportPlan, applyImportPlan } from "@/lib/csv/review";
import { sampleAmexCsv, sampleChaseCsv } from "@/lib/csv/sample";
import { demoWallet, emptyPersonalWallet, chaseRemainingCents, amexUsedCents, toEngineWallet, exportWallet, parseWalletExport, loadStore, defaultStore, type Wallet } from "@/lib/wallet/schema";
import { recommend } from "@/lib/engine/rank";
import { askAdvisor } from "@/lib/advisor/agent";
import { runModelAgent } from "@/lib/advisor/model-agent";

const TODAY = "2026-06-15";
const plan = (csv: string, w: Wallet, today = TODAY) => {
  const r = buildImportPlan(csv, csv.length, w, today);
  if (!r.ok) throw new Error(r.error);
  return r.plan;
};
const applyAll = (w: Wallet, csv: string, today = TODAY) => {
  const p = plan(csv, w, today);
  return applyImportPlan(w, p, new Set(p.rows.filter((r) => r.defaultSelected).map((r) => r.line)), today);
};
const header = "Transaction Date,Post Date,Description,Category,Type,Amount,Memo";

describe("CSV parser", () => {
  it("handles quoted commas, escaped quotes and CRLF", () => {
    const r = parseCsv('a,b,c\r\n"x, y","he said ""hi""",3\r\n');
    assert.deepEqual(r, { ok: true, rows: [["a", "b", "c"], ["x, y", 'he said "hi"', "3"]] });
  });
  it("handles newlines inside quotes, BOM and bare CR", () => {
    const r = parseCsv('\uFEFFa,b\r"1\n2",3\r');
    assert.deepEqual(r, { ok: true, rows: [["a", "b"], ["1\n2", "3"]] });
  });
  it("rejects an unterminated quote", () => {
    assert.equal(parseCsv('a,b\n"oops,1\n').ok, false);
  });
  it("rejects garbage after a closing quote", () => {
    assert.equal(parseCsv('a\n"x"y\n').ok, false);
  });
});

describe("import plan", () => {
  it("rejects unknown headers, empty files and oversize files", () => {
    const w = demoWallet(TODAY);
    assert.equal(buildImportPlan("foo,bar\n1,2\n", 12, w, TODAY).ok, false);
    assert.equal(buildImportPlan("   ", 3, w, TODAY).ok, false);
    assert.equal(buildImportPlan(sampleChaseCsv(TODAY), 2_000_000, w, TODAY).ok, false);
  });
  it("classifies the synthetic Chase sample: payment excluded, credit new, identical coffees distinct", () => {
    const p = plan(sampleChaseCsv(TODAY), demoWallet(TODAY));
    assert.equal(p.adapter.format, "chase_activity");
    const byDesc = (d: string) => p.rows.filter((r) => r.description.includes(d));
    assert.equal(byDesc("PAYMENT")[0]!.status, "excluded");
    assert.partialDeepStrictEqual(byDesc("TRAVEL CREDIT")[0], { kind: "travel_credit", status: "new", signedCents: -3000 });
    const coffees = byDesc("COFFEE");
    assert.equal(coffees.length, 2);
    assert.notEqual(coffees[0]!.eventId, coffees[1]!.eventId);
    assert.equal(byDesc("BISTRO")[0]!.description, "EXAMPLE BISTRO, DOWNTOWN");
  });
  it("applies Chase polarity (negative = charge) and Amex polarity (positive = charge)", () => {
    const c = plan(sampleChaseCsv(TODAY), demoWallet(TODAY));
    assert.equal(c.rows.find((r) => r.description.includes("BAG FEE"))!.signedCents, 3000);
    const a = plan(sampleAmexCsv(TODAY), demoWallet(TODAY));
    assert.partialDeepStrictEqual(a.rows.find((r) => r.description.includes("AIRLINES")), { kind: "airfare", signedCents: 21240, status: "new" });
    assert.equal(a.rows.find((r) => r.description.includes("AUTOPAY"))!.status, "excluded");
  });
  it("flags malformed rows, bad dates, bad amounts and future dates", () => {
    const csv = [header, "06/01/2026,06/01/2026,X,,Sale,-1.00", "02/30/2026,02/30/2026,BAD DATE,,Sale,-1.00,", "06/01/2026,06/01/2026,BAD AMT,,Sale,abc,", "07/01/2026,07/01/2026,FUTURE,,Sale,-1.00,"].join("\n");
    const p = plan(csv, demoWallet(TODAY));
    assert.deepEqual(p.rows.map((r) => r.status), ["error", "error", "error", "error"]);
    assert.equal(p.counts.error, 4);
  });
  it("excludes travel credits posted outside the current benefit year", () => {
    const csv = [header, "01/02/2026,01/02/2026,TRAVEL CREDIT,Travel,Adjustment,50.00,"].join("\n");
    const p = plan(csv, demoWallet(TODAY));
    assert.equal(p.rows[0]!.status, "excluded");
    assert.match(p.rows[0]!.reason, /outside the current benefit year/);
  });
  it("requires a confirmed benefit year before applying credits", () => {
    const p = plan(sampleChaseCsv(TODAY), emptyPersonalWallet());
    assert.equal(p.rows.find((r) => r.kind === "travel_credit")!.status, "excluded");
  });
});

describe("applying imports to the wallet", () => {
  it("demo flow: $30 posted credit flips the $400 airfare winner to Amex ($20 vs $16)", () => {
    const before = demoWallet(TODAY);
    const p = { amountCents: 40000, category: "airfare" as const, date: TODAY, travelEligibility: "yes" as const };
    assert.deepEqual(recommend(toEngineWallet(before), p).outcomes.map((o) => [o.cardId, o.netBenefitCents]), [["chase_sapphire_reserve", 4480], ["amex_platinum", 2000]]);
    const { wallet: after, added } = applyAll(before, sampleChaseCsv(TODAY));
    assert.equal(added, 1);
    assert.equal(chaseRemainingCents(after), 0);
    assert.deepEqual(recommend(toEngineWallet(after), p).outcomes.map((o) => [o.cardId, o.netBenefitCents]), [["amex_platinum", 2000], ["chase_sapphire_reserve", 1600]]);
    assert.equal(before.events.length, 0); // input not mutated
  });
  it("re-import is idempotent", () => {
    const once = applyAll(demoWallet(TODAY), sampleChaseCsv(TODAY)).wallet;
    const twice = applyAll(once, sampleChaseCsv(TODAY));
    assert.equal(twice.added, 0);
    assert.deepEqual(twice.wallet.events, once.events);
    assert.equal(plan(sampleChaseCsv(TODAY), once).rows.find((r) => r.kind === "travel_credit")!.status, "duplicate");
  });
  it("two identical posted credits both count; overlapping re-export of one is a duplicate", () => {
    const row = "06/10/2026,06/10/2026,TRAVEL CREDIT,Travel,Adjustment,10.00,";
    const w = { ...demoWallet(TODAY) };
    const first = applyAll(w, [header, row, row].join("\n")).wallet;
    assert.equal(chaseRemainingCents(first), 1000);
    const again = applyAll(first, [header, row].join("\n"));
    assert.equal(again.added, 0);
    const third = applyAll(first, [header, row, row, row].join("\n"));
    assert.equal(third.added, 1);
    assert.equal(chaseRemainingCents(third.wallet), 0);
  });
  it("credits on or before the as-of date are recorded but not subtracted twice", () => {
    const w = demoWallet(TODAY); // asOf = 2026-06-05
    const csv = [header, "06/05/2026,06/05/2026,TRAVEL CREDIT,Travel,Adjustment,20.00,"].join("\n");
    const after = applyAll(w, csv).wallet;
    assert.equal(after.events.length, 1);
    assert.equal(chaseRemainingCents(after), 3000);
  });
  it("credits for a different account label do not reduce this account", () => {
    const after = applyAll(demoWallet(TODAY), sampleChaseCsv(TODAY)).wallet;
    const renamed = { ...after, chase_sapphire_reserve: { ...after.chase_sapphire_reserve, account: "Other ••1111" } };
    assert.equal(chaseRemainingCents(renamed), 3000);
  });
  it("remaining credit never goes below zero", () => {
    const csv = [header, "06/10/2026,06/10/2026,TRAVEL CREDIT,Travel,Adjustment,100.00,"].join("\n");
    assert.equal(chaseRemainingCents(applyAll(demoWallet(TODAY), csv).wallet), 0);
  });
  it("Amex airfare imports add to cap usage after the as-of date", () => {
    const after = applyAll(demoWallet(TODAY), sampleAmexCsv(TODAY)).wallet;
    assert.equal(amexUsedCents(after), 21240);
  });
  it("respects only selected rows", () => {
    const w = demoWallet(TODAY);
    const p = plan(sampleChaseCsv(TODAY), w);
    assert.equal(applyImportPlan(w, p, new Set(), TODAY).added, 0);
  });
});

describe("wallet persistence", () => {
  it("export/import round-trips", () => {
    const w = applyAll(demoWallet(TODAY), sampleChaseCsv(TODAY)).wallet;
    const r = parseWalletExport(exportWallet(w, "demo", TODAY));
    assert.deepEqual(r, { ok: true, wallet: w });
  });
  it("rejects invalid wallet files", () => {
    assert.equal(parseWalletExport("{nope").ok, false);
    assert.equal(parseWalletExport(JSON.stringify({ format: "reward-route-wallet", version: 2, wallet: {} })).ok, false);
    const bad = JSON.parse(exportWallet(demoWallet(TODAY), "demo", TODAY));
    bad.wallet.chase_sapphire_reserve.credit.openingRemainingCents = 40000; // > $300
    assert.equal(parseWalletExport(JSON.stringify(bad)).ok, false);
  });
  it("loads defaults with a warning for corrupt or old-version storage", () => {
    assert.notEqual(loadStore("garbage", TODAY).warning, null);
    assert.deepEqual(loadStore(JSON.stringify({ version: 0 }), TODAY).store, defaultStore(TODAY));
    assert.deepEqual(loadStore(null, TODAY), { store: defaultStore(TODAY), warning: null });
  });
  it("demo dates are rolling relative to today", () => {
    const w = demoWallet("2027-01-03");
    assert.partialDeepStrictEqual(w.chase_sapphire_reserve.credit, { asOf: "2026-12-24", benefitYearStart: "2026-11-04" });
  });
});

describe("advisor tools", () => {
  it("lets the model call tools and uses the tool results in a follow-up request", async () => {
    const wallet = demoWallet(TODAY);
    wallet.history = [{ id:"1",cardId:"amex_platinum",date:"2026-05-01",description:"Resy credit",signedCents:-3000,type:"credit",creditId:"resy" }];
    const requests: any[] = [];
    const fetcher = async (_url: string, request: any) => {
      requests.push(JSON.parse(request.body));
      return { ok:true, json:async()=>requests.length===1
        ? { choices:[{message:{role:"assistant",content:null,tool_calls:[{ id:"call-1",type:"function",function:{name:"search_transactions",arguments:JSON.stringify({start_date:"2026-01-01",end_date:TODAY,card:"all",credit_id:"resy"})} }]}}] }
        : { choices:[{message:{role:"assistant",content:"You saved $30 in recorded Resy credits."}}] } };
    };
    const result = await runModelAgent({provider:"parley",key:"test-key",model:"test-model",conversation:[{role:"user",paragraphs:["How much did I save on Resy?"]}],wallet,today:TODAY,fetcher});
    assert.equal(result.text, "You saved $30 in recorded Resy credits.");
    assert.equal(result.trace[0].name, "search_transactions");
    assert.equal(JSON.parse(requests[1].messages.at(-1).content).total_recorded_credit_cents, 3000);
  });
  it("reports recorded dining credits for the current year", () => {
    const wallet = demoWallet(TODAY);
    wallet.history = [
      { id: "1", cardId: "amex_platinum", date: "2026-04-01", description: "Resy", signedCents: -3000, type: "credit", creditId: "resy" },
      { id: "2", cardId: "chase_sapphire_reserve", date: "2026-04-02", description: "DoorDash", signedCents: 2000, type: "Purchase", creditId: "doordash-15", creditCents: 1500 },
      { id: "3", cardId: "amex_platinum", date: "2025-04-01", description: "Resy", signedCents: -9000, type: "credit", creditId: "resy" },
    ];
    const answer = askAdvisor("how much have I saved on dining this year", wallet, TODAY);
    assert.equal(answer.kind, "info");
    assert.match(answer.paragraphs[0]!, /\$45\.00/);
    assert.match(askAdvisor("how much have I saved on dining this year", demoWallet(TODAY), TODAY).paragraphs[0]!, /don't see/);
  });
  it("answers the demo question with the deterministic ranking and citations", () => {
    const a = askAdvisor("Which card for a $400 flight?", demoWallet(TODAY), TODAY);
    assert.equal(a.kind, "recommendation");
    assert.equal(a.recommendation!.winner, "chase_sapphire_reserve");
    assert.deepEqual(a.trace.map((t) => t.tool), ["readWallet", "rank", "lookupTerms"]);
    assert.equal(a.citations.every((c) => c.url.startsWith("https://")), true);
  });
  it("declines unsupported portal and currency questions", () => {
    assert.equal(askAdvisor("Should I book $400 via Chase Travel?", demoWallet(TODAY), TODAY).kind, "unsupported");
    assert.equal(askAdvisor("Dinner for €80", demoWallet(TODAY), TODAY).kind, "unsupported");
  });
  it("asks for a category when missing and rejects invalid amounts", () => {
    assert.equal(askAdvisor("Which card for $90?", demoWallet(TODAY), TODAY).kind, "clarify");
    assert.equal(askAdvisor("Which card for a $2,000,000 flight?", demoWallet(TODAY), TODAY).kind, "clarify");
  });
  it("reads the remaining credit from the wallet", () => {
    const a = askAdvisor("How much travel credit do I have left?", demoWallet(TODAY), TODAY);
    assert.match(a.paragraphs[0], /\$30\.00/);
  });
});
