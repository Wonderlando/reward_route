import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCsv } from "@/lib/csv/parse";
import { buildImportPlan, applyImportPlan } from "@/lib/csv/review";
import { sampleAmexCsv, sampleChaseCsv } from "@/lib/csv/sample";
import { demoWallet, emptyPersonalWallet, chaseRemainingCents, amexUsedCents, toEngineWallet, exportWallet, parseWalletExport, loadStore, defaultStore, writeStore, type Wallet } from "@/lib/wallet/schema";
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
  it("renaming the card nickname keeps imported travel credits", () => {
    const rename = (w: Wallet) => ({ ...w, chase_sapphire_reserve: { ...w.chase_sapphire_reserve, account: "CSR travel" } });
    const after = applyAll(demoWallet(TODAY), sampleChaseCsv(TODAY)).wallet;
    assert.notEqual(chaseRemainingCents(after), 3000);
    assert.equal(chaseRemainingCents(rename(after)), chaseRemainingCents(after));
    const w = demoWallet(TODAY), without = chaseRemainingCents(w)!;
    w.history = [...(w.history || []), { id: "x", cardId: "chase_sapphire_reserve", date: "2026-06-10", description: "TRAVEL CREDIT $300/YEAR", signedCents: -1000, type: "Adjustment", creditId: "travel" }];
    assert.equal(chaseRemainingCents(rename(w)), Math.max(0, without - 1000));
  });
  it("remaining credit never goes below zero", () => {
    const csv = [header, "06/10/2026,06/10/2026,TRAVEL CREDIT,Travel,Adjustment,100.00,"].join("\n");
    assert.equal(chaseRemainingCents(applyAll(demoWallet(TODAY), csv).wallet), 0);
  });
  it("Amex airfare imports add to cap usage after the as-of date", () => {
    const before = demoWallet(TODAY);
    before.amex_platinum.cap = {status:"known", openingUsedCents:9000, asOf:"2026-06-01", year:2026};
    const after = applyAll(before, sampleAmexCsv(TODAY)).wallet;
    assert.equal(amexUsedCents(after), 30240);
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
  it("restores its own export of a 10,000-transaction wallet", () => {
    const w = emptyPersonalWallet();
    w.history = Array.from({ length: 10_000 }, (_, i) => ({ id: `chase#${i}`, cardId: "chase_sapphire_reserve" as const, date: "2026-01-01", description: `SYNTHETIC ONLINE MARKETPLACE ORDER ${i}`, signedCents: 100, type: "Sale", category: "Shopping" }));
    const text = exportWallet(w, "personal", TODAY);
    assert.ok(text.length > 1_000_000, "fixture should be over 1 MB");
    assert.equal(parseWalletExport(text).ok, true);
  });
  it("refuses to report a save when browser storage is full", () => {
    const full = { setItem() { throw Object.assign(new Error("quota"), { name: "QuotaExceededError" }); } };
    assert.throws(() => writeStore(() => full, defaultStore(TODAY)), /Not saved: browser storage is full/);
  });
  it("treats blocked storage as unavailable instead of failing the save", () => {
    assert.equal(writeStore(() => { throw Object.assign(new Error("denied"), { name: "SecurityError" }); }, defaultStore(TODAY)), "unavailable");
    const saved: string[] = [];
    assert.equal(writeStore(() => ({ setItem: (_k: string, v: string) => { saved.push(v); } }), defaultStore(TODAY)), "saved");
    assert.equal(saved.length, 1);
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
    assert.match(askAdvisor("how much have I saved on dining this year", emptyPersonalWallet(), TODAY).paragraphs[0]!, /don't see/);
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

import { CREDITS } from '@/lib/credits';
import { matchPostedBenefit, benefitUsage, type Activity } from '@/lib/wallet/statement-credits';
import { recordBenefits } from '@/lib/wallet/schema';

describe('statement-driven demo balances', () => {
  const day = '2026-12-03';
  const digital = CREDITS.find(b => b.id === 'digital')!;
  function posting(description: string, signedCents: number, date = day): Activity {
    return { id: description+date, cardId:'amex_platinum', description, signedCents, date, type:'Adjustment' };
  }
  it('reproduces YTD activity on the same date including leap day and January 1', () => {
    for (const date of [day,'2028-02-29','2027-01-01']) {
      const w=demoWallet(date), rows=w.history!;
      assert.deepEqual(w,demoWallet(date));
      assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
      assert.ok(rows.every(r=>r.date<=date && r.date.slice(0,4)===date.slice(0,4)));
      assert.equal(parseWalletExport(exportWallet(w,'demo',date)).ok,true);
    }
  });
  it('retains identical purchases and missing points while reconciling a return and recapture', () => {
    const w=demoWallet(day), apparel=CREDITS.find(b=>b.id==='lululemon')!;
    assert.ok(w.history!.length>200);
    assert.equal(w.history!.filter(r=>r.description==='Davis Square Coffee Window').length,2);
    assert.equal(w.history!.find(r=>r.description.includes('PAPER TRAIL'))!.points,undefined);
    assert.equal(benefitUsage(w,apparel,day)?.usedCents,0);
    assert.equal(benefitUsage(w,digital,day)?.usedCents,1899);
    assert.equal(chaseRemainingCents(w),3000);
  });
  it('separates issuer postings from ordinary returns, opposite-card labels, pending credits, and payments', () => {
    assert.equal(matchPostedBenefit(posting('AMEX Digital Entertainment Refund',-900)),'digital');
    assert.equal(matchPostedBenefit(posting('Amex Resy Credit Reversal',765)),'resy');
    for (const row of [posting('Walmart+ merchant refund',-1295),posting('Walmart+ Credit',1295),
      posting('TRAVEL CREDIT $300/YEAR',-3000), {...posting('Amex Resy Credit',-2000),type:'Payment'},
      posting('Pending Amex Resy Credit',-2000)]) assert.equal(matchPostedBenefit(row),undefined);
  });
  it('uses only current-period postings after any balance confirmed by the user', () => {
    const wallet=emptyPersonalWallet();
    wallet.credits={digital:{periodKey:'2026-12-01',usedCents:500,confirmedOn:'2026-12-01'}};
    wallet.history=[posting('Amex Digital Entertainment Credit',-1000,'2026-11-30'),
      posting('Amex Digital Entertainment Credit',-500,'2026-12-01'),
      posting('Amex Digital Entertainment Credit',-1000,'2026-12-02'),
      posting('Amex Digital Entertainment Credit Reversal',450)];
    recordBenefits(wallet.history,wallet);
    assert.equal(benefitUsage(wallet,digital,day)?.usedCents,1050);
    assert.equal(benefitUsage(wallet,digital,'2027-01-01'),undefined);
  });
  it('nets a Chase posting and reversal once even with overlapping legacy events', () => {
    const w=demoWallet(day);
    const credit={...posting('TRAVEL CREDIT $300/YEAR',-3000),cardId:'chase_sapphire_reserve' as const};
    const reversal={...credit,id:'reverse',description:'TRAVEL CREDIT REVERSAL',signedCents:1100};
    recordBenefits([credit,reversal],w);
    w.history!.push(credit,reversal);
    w.events.push({id:'old',cardId:credit.cardId,kind:'travel_credit',date:day,amountCents:3000,
      description:credit.description,account:w.chase_sapphire_reserve.account,importedOn:day});
    assert.equal(chaseRemainingCents(w),1100);
    assert.equal(chaseRemainingCents(loadStore(JSON.stringify({...defaultStore(day),demo:w}),day).store.demo),1100);
  });
});

import {ingestStatement, mergeImportedHistory} from '@/lib/csv/ingest-statement';
import {creditMovement} from '@/lib/wallet/statement-credits';

describe('statement recognition and ingestion', () => {
  const input = (csv: string) => new File([csv], 'activity.csv');
  const csv = 'Card product,Posted on,Merchant,Debit,Credit,Points earned,Kind,Benefit applied,Category\n' +
    'Chase Sapphire Reserve,05/01/2026,PRIVATE MERCHANT,12.45,,24,Purchase,2.50,Dining\n' +
    'Chase Sapphire Reserve,05/02/2026,PRIVATE MERCHANT,,1.25,—,Refund,,Dining';
  const map = {kind:'credit_card_activity', card:'chase_sapphire_reserve', date:1,description:2,debit:3,credit:4,points:5,type:6,appliedCredit:7,category:8};
  function mock(provider:string, response:unknown, requests:string[] = []) {
    return {provider, key:'test-key',model:'test-model',fetcher:async (_url:string, r:RequestInit)=>{
      const body=String(r.body);requests.push(body);
      const text=JSON.stringify(response);
      return {ok:true,json:async()=>provider === 'parley' ? {choices:[{message:{content:text}}]} :
        provider === 'gemini' ? {candidates:[{content:{parts:[{text}]}}]} : {output:[{content:[{type:'output_text',text}]}]}};
    }};
  }
  for (const provider of ['openai','parley','gemini']) {
    it('verifies and maps with one '+provider+' request and serves the saved rows to the advisor', async()=>{
      const calls:string[]=[];
      const result=await ingestStatement(input(csv),TODAY,mock(provider,map,calls));
      assert.equal(calls.length,1);
      assert.doesNotMatch(calls[0], /PRIVATE MERCHANT|12\.45|05\/01\/2026/);
      assert.deepEqual(result.errors,[]);
      assert.deepEqual(result.rows.map(r=>[r.signedCents,r.points,r.category,creditMovement(r)]),[[1245,24,'Dining',250],[-125,undefined,'Dining',0]]);
      const wallet=emptyPersonalWallet();
      wallet.history=mergeImportedHistory([],result.rows).history;
      const saved=parseWalletExport(exportWallet(wallet,'personal',TODAY));
      assert.ok(saved.ok);
      const requests:any[]=[];
      const inquiry=await runModelAgent({provider:'parley',key:'test-key',model:'test-model',wallet:saved.wallet,today:TODAY,
        conversation:[{role:'user',paragraphs:['What points did the merchant earn?']}],
        fetcher:async (_url:string,r:RequestInit)=>{
          requests.push(JSON.parse(String(r.body)));
          return {ok:true,json:async()=>({choices:[{message:requests.length===1?
            {role:'assistant',tool_calls:[{id:'t',function:{name:'search_transactions',arguments:JSON.stringify({start_date:'2026-01-01',end_date:TODAY,card:'all'})}}]} :
            {content:'24 reported points'} }]})};
        }});
      assert.equal(inquiry.trace[0].result.total_recorded_points,24);
      assert.equal(inquiry.trace[0].result.points_missing_count,1);
      assert.equal(inquiry.trace[0].result.total_recorded_credit_cents,250);
    });
  }
  it('rejects generic CSVs, deposit ledgers and headerless data even with a selected card',async()=>{
    const calls:string[]=[];
    for(const bad of [
      'Date,Description,Amount\n05/01/2026,Groceries,125.00',
      'SKU,Cardholder,Amount\n123,Someone,19.90',
      'Account Type,Date,Description,Amount,Card Member\nChecking,05/01/2026,Lunch,13.50',
      '05/01/2026,Someone,5.00\n05/01/2026,Other,8.00',
    ]) await assert.rejects(ingestStatement(input(bad),TODAY,mock('parley',map,calls),'amex_platinum'));
    assert.equal(calls.length,0);
  });
  it('fails closed on a negative, uncertain or malformed provider classification even for a known issuer',async()=>{
    for (const result of [{kind:'other'},{kind:'uncertain'},{date:0},{...map,date:44},{...map,date:2}])
      await assert.rejects(ingestStatement(input(sampleChaseCsv(TODAY)),TODAY,mock('parley',result)));
  });
  const offline = {provider:'parley', key:'test-key', model:'test-model', fetcher:async () => {throw new TypeError('Failed to fetch')}};
  it('previews standard Amex and Chase activity during a browser fetch failure', async () => {
    const amex = 'Date,Description,Amount,Extended Details,Appears On Your Statement As,Address,City/State,Zip Code,Country,Reference,Category\r\n' +
      '05/01/2026,Test shop,18.75,,,,,,,ABC,Shopping';
    for (const statement of [amex, sampleChaseCsv(TODAY)]) {
      const result = await ingestStatement(input(statement), TODAY, offline);
      const local = await ingestStatement(input(statement), TODAY);
      assert.ok(result.rows.length > 0);
      assert.deepEqual(result.rows, local.rows);
      assert.match(result.notice, /verified the issuer format locally/);
      assert.equal(mergeImportedHistory(result.rows, local.rows).added, 0);
    }
  });
  it('requires provider verification for unfamiliar or weakly identified files during an outage', async () => {
    for (const statement of [csv, 'Date,Description,Amount,Cardholder\n05/01/2026,Test shop,18.75,Sample']) {
      await assert.rejects(ingestStatement(input(statement), TODAY, offline), /needs an API check/);
    }
  });
  it('preserves cancellation and authentication failures', async () => {
    const file = input(sampleChaseCsv(TODAY));
    const abort = new DOMException('Cancelled', 'AbortError');
    await assert.rejects(ingestStatement(file, TODAY, {...offline,fetcher:async()=>{throw abort}}), {name:'AbortError'});
    await assert.rejects(ingestStatement(file, TODAY, {...offline,fetcher:async()=>new Response('{}',{status:401})}), /401/);
  });
  it('checks actual row contents before accepting an issuer-shaped file',async()=>{
    await assert.rejects(ingestStatement(input('Date,Description,Amount,Card Member\nNA,abc,invalid,abc'),TODAY),/Most rows/);
  });
  it('preserves offline issuer imports, legacy IDs, missing fields and matching credits on reupload',async()=>{
    const simple=await ingestStatement(input(sampleChaseCsv(TODAY)),TODAY);
    const amex=await ingestStatement(input(sampleAmexCsv(TODAY)),TODAY);
    assert.equal(amex.rows.length,3);
    assert.equal(simple.rows.length,6);
    const wallet=emptyPersonalWallet();recordBenefits(simple.rows,wallet);
    assert.equal(simple.rows.filter(r=>r.creditId==='travel').length,1);
    const richer=sampleChaseCsv(TODAY).trimEnd().split('\r\n').map((line,i)=>line+(i?',0':',Points Earned')).join('\n');
    const enriched=await ingestStatement(input(richer),TODAY);
    const merged=mergeImportedHistory(simple.rows,enriched.rows);
    assert.equal(merged.added,0);
    assert.equal(merged.updated,6);
    assert.equal(mergeImportedHistory(merged.history,enriched.rows).changed.length,0);
  });
});

import {Readable} from 'node:stream';
import {createAppServer} from '../../scripts/server.js';
import {testModelConnection} from '@/lib/advisor/provider';

describe('local provider connection', () => {
  async function relay(fetcher:typeof fetch, origin='http://127.0.0.1:8000', {host='127.0.0.1:8000',localOnly=true}={}) {
    const server = createAppServer({fetcher,localOnly});
    const request = Readable.from([Buffer.from(JSON.stringify({model:'test-model',messages:[{role:'user',content:'Hi'}]}))]) as any;
    Object.assign(request,{method:'POST',url:'/api/model/parley',headers:{
      host,origin,'content-type':'application/json',authorization:'Bearer test-only-key'}});
    return new Promise<{status:number,body:any}>(resolve=>{
      let status=0;
      server.emit('request',request,{
        writeHead(code:number){status=code},
        end(body:string){resolve({status,body:JSON.parse(body)})},
      });
    });
  }
  it('forwards Parley requests to the fixed endpoint with authorization',async()=>{
    const result = await relay(async (url,options)=>{
      assert.equal(url,'https://parley.api.mit.edu/v1/chat/completions');
      assert.equal((options!.headers as any).Authorization,'Bearer test-only-key');
      assert.equal(JSON.parse(String(options!.body)).model,'test-model');
      return new Response(JSON.stringify({choices:[{message:{content:'Hi'}}]}));
    });
    assert.equal(result.status,200);
    assert.equal(result.body.choices[0].message.content,'Hi');
  });
  it('rejects requests from other websites before forwarding',async()=>{
    const result=await relay(async()=>{throw Error('Must not forward')},'https://example.org');
    assert.equal(result.status,403);
  });
  it('supports Railway HTTPS origins while rejecting other origins and public hosts in local mode',async()=>{
    const host='card-compass.up.railway.app';
    const fetcher=async()=>new Response(JSON.stringify({choices:[{message:{content:'OK'}}]}));
    assert.equal((await relay(fetcher,'https://'+host,{host,localOnly:false})).status,200);
    assert.equal((await relay(fetcher,'https://other.example',{host,localOnly:false})).status,403);
    assert.equal((await relay(fetcher,'https://'+host,{host,localOnly:true})).status,403);
  });
  it('forbids other sites from framing the app',async()=>{
    const server=createAppServer({localOnly:false});
    const request=Readable.from([]) as any;
    Object.assign(request,{method:'HEAD',url:'/health',headers:{host:'card-compass.up.railway.app'}});
    const headers=await new Promise<Record<string,string>>(resolve=>{
      server.emit('request',request,{writeHead(_code:number,h:Record<string,string>){resolve(h)},end(){}});
    });
    assert.equal(headers['X-Frame-Options'],'DENY');
    assert.equal(headers['Content-Security-Policy'],"frame-ancestors 'none'");
  });
  it('returns a useful connection diagnostic for DNS errors',async()=>{
    const result=await relay(async()=>{throw Object.assign(new Error('Failed'),{cause:{code:'ENOTFOUND'}})});
    assert.equal(result.status,502);
    assert.match(result.body.error.message,/resolve the provider address/);
  });
  it('tests the configured model through the local route and rejects an empty reply',async()=>{
    (globalThis as any).__CARD_COMPASS_LOCAL_API__=true;
    try {
      const connection={provider:'parley',key:'test',model:'test-model',fetcher:async (url:string,r:RequestInit)=>{
        assert.equal(url,'/api/model/parley');
        assert.equal(JSON.parse(String(r.body)).model,'test-model');
        return new Response(JSON.stringify({choices:[{message:{content:'OK'}}]}));
      }};
      await testModelConnection(connection);
      await assert.rejects(testModelConnection({...connection,fetcher:async()=>new Response('{}')}),/empty response/);
    } finally {delete (globalThis as any).__CARD_COMPASS_LOCAL_API__}
  });
});

import {spendingSummary,spendingCategory} from '@/lib/advisor/spending';

describe('category spending totals',()=>{
  const date='2026-05-01', cardId='amex_platinum' as const;
  const row=(id:string,signedCents:number,category?:string,type='Purchase')=>({
    id,cardId,date,description:'Sarma',signedCents,type,category,
  });
  it('counts opaque merchant names across every row, nets refunds and excludes payments and issuer benefits',()=>{
    const w=emptyPersonalWallet();
    w.history=[
      ...Array.from({length:65},(_,i)=>row(String(i),1000,'Restaurant-Restaurant')),
      row('groceries',2000,'Merchandise & Supplies-Groceries'),
      row('return',-1000,'Restaurant-Restaurant','Refund'),
      row('autopay',-50000,undefined,'Payment'),
      {...row('benefit',-3000,'Restaurant-Restaurant','Adjustment'),creditId:'resy'},
      row('missing',500),
      row('unrecognized',700,'Foreign category'),
    ];
    const args={start_date:'2025-12-03',end_date:'2026-12-03',card:'all',categories:['dining','groceries']};
    const summary=spendingSummary(w,args);
    assert.equal(summary.charges_cents,67000);
    assert.equal(summary.refunds_and_other_credits_cents,1000);
    assert.equal(summary.net_spending_cents,66000);
    assert.equal(summary.transaction_count,67);
    assert.equal(summary.excluded_payment_and_benefit_count,2);
    assert.equal(summary.uncategorized_in_period.net_spending_cents,500);
    assert.equal(summary.by_card.find(c=>c.card==='chase_sapphire_reserve').imported_rows_in_period,0);
    assert.equal(summary.imported_history_range.start,date);
    assert.equal(spendingCategory(row('overlap',200,'Food & Drink-Grocery Stores')),'groceries');
    assert.equal(spendingSummary(w,{...args,categories:[]}).net_spending_cents,67200);
    w.amex_platinum.selected=false;
    assert.equal(spendingSummary(w,args).net_spending_cents,0);
    assert.match(spendingSummary(w,{...args,start_date:'2026-02-30'}).error,/valid/);
  });
  it('passes category totals and coverage to the model through the normal advisor loop',async()=>{
    const w=emptyPersonalWallet();
    w.history=[row('1',12345,'Restaurant-Restaurant'),row('2',5000,'Groceries')];
    const requests:any[]=[];
    const result=await runModelAgent({provider:'parley',key:'test',model:'test-model',wallet:w,today:'2026-12-03',
      conversation:[{role:'user',paragraphs:['How much did I spend on food in the past year?']}],
      fetcher:async(_url:string,r:RequestInit)=>{
        const body=JSON.parse(String(r.body));requests.push(body);
        assert.match(body.messages[0].content,/always call summarize_spending/);
        const tool=body.tools.find(t=>t.function.name==='summarize_spending');
        assert.ok(tool.function.parameters.properties.categories);
        return new Response(JSON.stringify({choices:[{message:requests.length===1
          ? {role:'assistant',tool_calls:[{id:'sum',function:{name:'summarize_spending',arguments:JSON.stringify({start_date:'2025-12-03',end_date:'2026-12-03',card:'all',categories:['dining','groceries']})}}]}
          : {content:'Recorded net food spending was $173.45.'}}]}));
      }});
    assert.equal(result.trace[0].name,'summarize_spending');
    assert.equal(result.trace[0].result.net_spending_cents,17345);
    assert.equal(JSON.parse(requests[1].messages.at(-1).content).by_category.length,2);
  });
});

import {overCapPostings} from '@/lib/wallet/statement-credits';

describe('red-team import cases', () => {
  const file = (csv: string) => new File([csv], 'activity.csv');
  const AMEX = 'Date,Description,Card Member,Amount,Category,Reference\n';
  const CHASE = 'Transaction Date,Post Date,Description,Category,Type,Amount,Memo\n';
  it('reports an Amex export uploaded as Chase as a card mismatch', async () => {
    await assert.rejects(ingestStatement(file(AMEX + '03/01/2026,STARBUCKS,M SAMPLE,5.00,Food & Drink,R1'), TODAY, undefined, 'chase_sapphire_reserve'), /Amex activity columns/);
  });
  it('asks for a provider when an unknown layout is uploaded without one', async () => {
    await assert.rejects(ingestStatement(file('When,Payee,Holder,Total,Kind,Id\n03/01/2026,Shop,Sample,5.00,Sale,1'), TODAY), /Connect an AI provider/);
  });
  it('rejects a file with two columns of the same mapped name', async () => {
    const csv = 'Transaction Date,Post Date,Description,Category,Type,Amount,Reference,Amount\n2026-01-01,2026-01-01,SYNTHETIC,Shopping,Sale,-10.00,SYN-HEAD,999.00';
    await assert.rejects(ingestStatement(file(csv), TODAY), /more than one "Amount" column/);
  });
  it('rejects statements in a currency other than USD', async () => {
    const csv = 'Transaction Date,Post Date,Description,Category,Type,Amount,Reference,Points Earned,Currency\n2026-01-01,2026-01-01,SYNTHETIC EURO PURCHASE,Shopping,Sale,-10.00,SYN-EUR,10,EUR';
    await assert.rejects(ingestStatement(file(csv), TODAY), /Only USD statements are supported/);
  });
  it('flags an applied benefit credit larger than its charge', async () => {
    const r = await ingestStatement(file('Date,Description,Card Member,Amount,Category,Reference,Benefit Credit Applied\n05/02/2026,SAKS FIFTH AVENUE,M SAMPLE,10.00,Shopping,R2,500.00\n05/03/2026,SAKS FIFTH AVENUE,M SAMPLE,60.00,Shopping,R3,50.00'), TODAY);
    assert.equal(r.rows.length, 1);
    assert.match(r.errors.join(), /Applied credit exceeds the charge/);
  });
  it("keeps another card's charges out of this card's statement", async () => {
    const r = await ingestStatement(file(CHASE + '05/01/2026,05/01/2026,AMEX PLATINUM ANNUAL FEE,Fees,Fee,-695.00,\n05/02/2026,05/02/2026,SAPPHIRE RESERVE ANNUAL FEE,Fees,Fee,-550.00,'), TODAY);
    assert.deepEqual(r.rows.map(x => x.description), ['SAPPHIRE RESERVE ANNUAL FEE']);
    assert.match(r.errors.join(), /names American Express Platinum/);
  });
  it('treats repeated issuer references as one transaction and flags conflicting ones', async () => {
    const shell = '04/14/2026,SHELL OIL,M SAMPLE,800.44,Gas,REF100000\n';
    const r = await ingestStatement(file(AMEX + shell.repeat(5) + '04/15/2026,DELTA,M SAMPLE,450.00,Travel,SAME1\n04/16/2026,WHOLE FOODS,M SAMPLE,80.00,Groceries,SAME1'), TODAY);
    assert.deepEqual(r.rows.map(x => x.description), ['SHELL OIL', 'DELTA']);
    assert.equal(r.repeated, 4);
    assert.match(r.errors.join(), /Reference SAME1 is also used by a different transaction/);
  });
  it('keeps identical rows without a reference but counts them for a warning', async () => {
    const r = await ingestStatement(file(AMEX.replace(',Reference', '') + '05/01/2026,COFFEE,M SAMPLE,4.00,Dining\n05/01/2026,COFFEE,M SAMPLE,4.00,Dining'), TODAY);
    assert.equal(r.rows.length, 2);
    assert.equal(r.identical, 1);
  });
  it('recognizes a re-import that adds a Reference column', async () => {
    const before = await ingestStatement(file('Date,Description,Card Member,Amount,Category\n03/01/2026,STARBUCKS,M SAMPLE,5.00,Food & Drink\n03/02/2026,WHOLE FOODS,M SAMPLE,42.10,Groceries'), TODAY);
    const after = await ingestStatement(file(AMEX + '03/01/2026,STARBUCKS,M SAMPLE,5.00,Food & Drink,320001\n03/02/2026,WHOLE FOODS,M SAMPLE,42.10,Groceries,320002'), TODAY);
    assert.equal(mergeImportedHistory(before.rows, after.rows).added, 0);
    assert.equal(mergeImportedHistory(after.rows, before.rows).added, 0);
  });
  it('lists benefit postings above what the credit allows', () => {
    const posting = (id: string, cardId: 'amex_platinum'|'chase_sapphire_reserve', date: string, cents: number, creditId: string) => ({id, cardId, date, description: 'credit', signedCents: -cents, type: 'Adjustment', creditId});
    const existing = [posting('a', 'amex_platinum', '2026-07-02', 20000, 'amex-hotel')];
    const over = overCapPostings(existing, [posting('b', 'amex_platinum', '2026-07-12', 15000, 'amex-hotel'), posting('c', 'chase_sapphire_reserve', '2026-02-01', 45000, 'travel'), posting('d', 'amex_platinum', '2026-07-12', 1000, 'uber')]);
    assert.deepEqual(over.map(o => [o.row.id, o.totalCents, o.limitCents]), [['b', 35000, 30000], ['c', 45000, 30000]]);
  });
});

import {creditAmount} from '@/lib/credits';
import {baselinesCoveredBy} from '@/lib/wallet/statement-credits';

describe('red-team credit balance cases', () => {
  const row = (id: string, cardId: 'amex_platinum'|'chase_sapphire_reserve', date: string, description: string, signedCents: number, extra: Partial<Activity> = {}): Activity =>
    ({id, cardId, date, description, signedCents, type: 'Adjustment', ...extra});
  const benefit = (id: string) => CREDITS.find(c => c.id === id)!;
  it('gives Uber Cash $35 in December and $15 in other months', () => {
    assert.equal(creditAmount(benefit('uber'), '2026-12-04'), 3500);
    assert.equal(creditAmount(benefit('uber'), '2026-11-30'), 1500);
    const w = emptyPersonalWallet();
    w.history = [row('u', 'amex_platinum', '2026-12-01', 'Uber Cash credit', -3500)];
    recordBenefits(w.history, w);
    assert.equal(benefitUsage(w, benefit('uber'), '2026-12-04')?.usedCents, 3500);
  });
  it('marks Global Entry used from an imported posting', () => {
    const w = emptyPersonalWallet();
    w.history = [row('g', 'amex_platinum', '2026-03-10', 'Global Entry credit', -12000)];
    recordBenefits(w.history, w);
    const usage = benefitUsage(w, benefit('amex-entry'), '2026-06-15');
    assert.equal(usage?.usedCents, 12000);
    assert.equal(usage?.periodKey, '2030-03-10');
  });
  it('counts a Benefit Credit Applied column toward the matching credit', () => {
    const w = emptyPersonalWallet();
    w.history = [row('t', 'amex_platinum', '2026-12-01', 'UBER TRIP', 2000, {type: 'Sale', creditCents: 1500})];
    recordBenefits(w.history, w);
    assert.equal(w.history[0].creditId, 'uber');
    assert.equal(benefitUsage(w, benefit('uber'), '2026-12-04')?.usedCents, 1500);
  });
  it('finds manual amounts that an imported posting in the same period would be hidden behind', () => {
    const w = emptyPersonalWallet();
    w.credits = {resy: {usedCents: 0, periodKey: '2026-10-01', confirmedOn: '2026-12-04'}, uber: {usedCents: 0, periodKey: '2026-12-01', confirmedOn: '2026-12-04'}};
    const incoming = [row('r', 'amex_platinum', '2026-11-15', 'Resy credit', -10000, {creditId: 'resy'})];
    assert.deepEqual(baselinesCoveredBy(w, incoming), ['resy']);
    const { resy, ...rest } = w.credits;
    w.credits = rest; w.history = incoming;
    assert.equal(benefitUsage(w, benefit('resy'), '2026-12-04')?.usedCents, 10000);
  });
});

describe('red-team advisor cases', () => {
  const reply = (...messages: unknown[]) => { let i = 0; return async () => ({ ok: true, json: async () => ({ choices: [messages[Math.min(i++, messages.length - 1)]] }) }); };
  const ask = (fetcher: unknown, question = 'Which card?') => runModelAgent({ provider: 'parley', key: 'k', model: 'm', wallet: demoWallet(TODAY), today: TODAY, conversation: [{ role: 'user', paragraphs: [question] }], fetcher });
  it('explains a content-filter refusal instead of blaming the model ID', async () => {
    await assert.rejects(ask(reply({ message: { content: null }, finish_reason: 'content_filter' })), (e: Error) => /declined to answer/.test(e.message) && !/model ID/.test(e.message));
    await assert.rejects(ask(reply({ message: { content: '' }, finish_reason: 'length' })), /cut off/);
  });
  it('passes the booking channel to compare_cards', async () => {
    const call = { message: { role: 'assistant', tool_calls: [{ id: 't', function: { name: 'compare_cards', arguments: JSON.stringify({ amount_cents: 150000, category: 'hotel', booking_channel: 'amex_travel', date: TODAY, travel_eligibility: 'yes' }) } }] } };
    const result = await ask(reply(call, { message: { content: 'Amex' } }));
    assert.equal(result.trace[0].result.winner, 'amex_platinum');
  });
});
