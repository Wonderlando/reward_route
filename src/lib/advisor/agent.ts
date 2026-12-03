import { creditMovement } from '../wallet/statement-credits';
// Local, deterministic advisor. A rule-based planner calls typed tools (readWallet, lookupTerms, rank);
// no language model, no network. Every claim cites a catalog term with its official source URL.
import { CARDS, CATEGORY_SHORT, TERMS, type Category, type TermSnippet } from "../engine/catalog";
import { isValidIsoDate } from "../engine/dates";
import { formatCpp, formatPoints, formatUsd, MAX_PURCHASE_CENTS } from "../engine/money";
import { recommend, type Purchase, type Recommendation } from "../engine/rank";
import { amexUsedCents, chaseRemainingCents, toEngineWallet, type Wallet } from "../wallet/schema";

export interface WalletSummary {
  cards: { id: string; name: string; selected: boolean; cpp: string }[];
  chaseCredit: { status: "confirmed" | "unknown"; remainingCents: number | null; asOf: string | null; benefitYearStart: string | null };
  amexCap: { status: "known" | "unknown"; usedCents: number | null; year: number | null };
}

export function readWallet(w: Wallet): WalletSummary {
  const c = w.chase_sapphire_reserve.credit;
  const a = w.amex_platinum.cap;
  return {
    cards: (["amex_platinum", "chase_sapphire_reserve"] as const).map((id) => ({ id, name: CARDS[id].name, selected: w[id].selected, cpp: formatCpp(w[id].cppHundredths) })),
    chaseCredit:
      c.status === "confirmed"
        ? { status: "confirmed", remainingCents: chaseRemainingCents(w), asOf: c.asOf, benefitYearStart: c.benefitYearStart }
        : { status: "unknown", remainingCents: null, asOf: null, benefitYearStart: null },
    amexCap: a.status === "known" ? { status: "known", usedCents: amexUsedCents(w), year: a.year } : { status: "unknown", usedCents: null, year: null },
  };
}

export function lookupTerms(query: string, limit = 3): TermSnippet[] {
  const q = query.toLowerCase();
  const words = new Set(q.split(/[^a-z0-9$,]+/).filter(Boolean));
  return TERMS.map((t) => ({ t, score: t.keywords.reduce((s, k) => s + (k.includes(" ") ? (q.includes(k) ? 2 : 0) : words.has(k) ? 1 : 0), 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.t.id.localeCompare(b.t.id))
    .slice(0, limit)
    .map((x) => x.t);
}

export function rankTool(w: Wallet, p: Purchase): Recommendation {
  return recommend(toEngineWallet(w), p);
}

export interface ToolCall {
  tool: "readWallet" | "lookupTerms" | "rank";
  input: string;
  output: string;
}

export interface AdvisorAnswer {
  kind: "recommendation" | "info" | "unsupported" | "clarify";
  paragraphs: string[];
  citations: TermSnippet[];
  trace: ToolCall[];
  purchase: Purchase | null;
  recommendation: Recommendation | null;
}

const UNSUPPORTED: [RegExp, string][] = [
  [/chase travel|amex travel|american express travel|amextravel|portal|travel designer/i, "bookings through Chase Travel or American Express Travel"],
  [/prepaid hotel|fine hotels|hotel collection|the edit/i, "issuer hotel programs and prepaid hotel bookings"],
  [/points boost|transfer partner|transfer/i, "transfer partners and Points Boost redemptions"],
  [/lounge|clear\+?|uber|stubhub|resy|lululemon|walmart|digital entertainment|airline fee/i, "other card benefits and statement credits"],
  [/welcome|sign[- ]?up bonus|annual fee/i, "welcome offers and annual fees"],
  [/business (card|platinum|reserve)/i, "business card versions"],
  [/€|£|¥|\beur\b|\bgbp\b|\bcad\b|foreign currency|euros?|pounds/i, "non-USD purchases"],
];

export function parseAmount(q: string): number | null | "invalid" {
  const m = /\$\s?(-?\d[\d,]*(?:\.\d+)?)|(-?\d[\d,]*(?:\.\d+)?)\s?(?:dollars|usd|bucks)/i.exec(q) ?? /(?:^|\s)(-?\d[\d,]*(?:\.\d{1,2})?)(?![\dx%,.]|\s?(?:x|%|points|pts|cents|¢))/i.exec(q);
  if (!m) return null;
  const raw = (m[1] ?? m[2] ?? "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return "invalid";
  const [w, f = ""] = raw.split(".");
  const cents = Number(w) * 100 + Number((f + "00").slice(0, 2));
  if (cents <= 0 || cents > MAX_PURCHASE_CENTS) return "invalid";
  return cents;
}

export function parseCategory(q: string): Category | null {
  if (/\b(flight|flights|airfare|airline|plane|fly|ticket to)\b/i.test(q)) return "airfare";
  if (/\b(hotel|hotels|resort|room|stay)\b/i.test(q)) return "hotel";
  if (/\b(dining|dinner|lunch|breakfast|restaurant|restaurants|takeout|brunch|meal)\b/i.test(q)) return "dining";
  if (/\b(grocer|groceries|gas|everyday|other|purchase|shopping|clothes|electronics|laptop|furniture)\b/i.test(q)) return "other";
  return null;
}

const cite = (ids: string[]) => TERMS.filter((t) => ids.includes(t.id));

export function askAdvisor(question: string, w: Wallet, today: string): AdvisorAnswer {
  const q = question.trim();
  const trace: ToolCall[] = [];
  const empty = { citations: [] as TermSnippet[], purchase: null, recommendation: null };
  if (q.length === 0) return { ...empty, kind: "clarify", paragraphs: ["Ask a question, for example: “Which card for a $400 flight?”"], trace };
  if (q.length > 500) return { ...empty, kind: "clarify", paragraphs: ["Please keep questions under 500 characters."], trace };

  if (/\b(dining|dinner|restaurant|restaurants|resy|doordash)\b/i.test(q) &&
      /\b(saved|savings|save|saving|received|earned|used)\b/i.test(q)) {
    const diningIds = new Set(["resy", "chase-dining", "doordash-15"]);
    const rows = (w.history ?? []).filter((row) =>
      row.date.slice(0, 4) === today.slice(0, 4) && row.date <= today &&
      row.creditId && diningIds.has(row.creditId) && w[row.cardId].selected
    );
    const total = rows.reduce((sum, row) =>
      sum + creditMovement(row), 0);
    const paragraphs = rows.length
      ? [`Your recorded dining-related credits total ${formatUsd(total)} in ${today.slice(0, 4)}, across ${rows.length} transaction${rows.length === 1 ? "" : "s"}.`]
      : [`I don't see any recorded dining-related credits for ${today.slice(0, 4)} in this wallet.`];
    paragraphs.push("This uses matched statement credits and recorded demo credits for Resy, Exclusive Tables and eligible DoorDash orders. Other savings or missing transactions aren't included.");
    paragraphs.push("Import year-to-date statements and review their credit matches in Configuration to improve the total.");
    return { ...empty, kind: "info", paragraphs, trace: [] };
  }

  for (const [re, what] of UNSUPPORTED) {
    if (re.test(q)) {
      return {
        ...empty,
        kind: "unsupported",
        paragraphs: [
          `Card Compass doesn't cover ${what}, so it won't guess. Supported: direct airfare, direct hotels, dining and everyday purchases in USD, plus the Chase $300 travel credit.`,
          "See Card rules under each card in Wallet for supported terms and official sources.",
        ],
        trace,
      };
    }
  }

  const amount = parseAmount(q);
  const category = parseCategory(q);
  const dateMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(q);
  const date = dateMatch?.[1] ?? today;
  if (dateMatch && !isValidIsoDate(date)) return { ...empty, kind: "clarify", paragraphs: [`“${dateMatch[1]}” isn't a valid date. Use YYYY-MM-DD.`], trace };

  if (amount === "invalid") {
    return { ...empty, kind: "clarify", paragraphs: [`Amounts must be positive US dollars up to ${formatUsd(MAX_PURCHASE_CENTS)}, with at most two decimals.`], trace };
  }

  if (amount !== null) {
    if (!category) {
      return { ...empty, kind: "clarify", paragraphs: [`What kind of ${formatUsd(amount)} purchase is it — a direct flight, a direct hotel stay, dining, or an everyday purchase?`], trace };
    }
    const summary = readWallet(w);
    trace.push({ tool: "readWallet", input: "{}", output: `${summary.cards.filter((c) => c.selected).length} card(s) selected; Chase credit ${summary.chaseCredit.status}${summary.chaseCredit.remainingCents !== null ? ` (${formatUsd(summary.chaseCredit.remainingCents)})` : ""}` });
    const unsure = /\b(not sure|unsure|might not|maybe)\b/i.test(q);
    const purchase: Purchase = { amountCents: amount, category, date, travelEligibility: unsure ? "unknown" : "yes" };
    const rec = rankTool(w, purchase);
    trace.push({ tool: "rank", input: JSON.stringify(purchase), output: `${rec.status}${rec.winner ? `: ${CARDS[rec.winner].name}` : ""}` });
    const termIds =
      category === "airfare" ? ["amex-airfare-5x", "chase-flights-hotels-4x", "chase-travel-credit"]
      : category === "hotel" ? ["amex-base-1x", "chase-flights-hotels-4x", "chase-travel-credit"]
      : category === "dining" ? ["amex-base-1x", "chase-dining-3x"]
      : ["amex-base-1x", "chase-base-1x"];
    trace.push({ tool: "lookupTerms", input: category, output: termIds.join(", ") });
    const paragraphs: string[] = [];
    const head = `${formatUsd(amount)} ${CATEGORY_SHORT[category].toLowerCase()} on ${date}`;
    if (rec.status === "empty") paragraphs.push("No cards are selected in your wallet. Turn on at least one card in Wallet.");
    else if (rec.status === "tie") paragraphs.push(`For ${head}, both cards tie at ${formatUsd(rec.outcomes[0]!.netBenefitCents)} estimated value.`);
    else {
      const top = rec.outcomes[0]!;
      paragraphs.push(
        rec.status === "single"
          ? `For ${head}, your only selected card, ${CARDS[top.cardId].name}, returns ${formatUsd(top.netBenefitCents)}.`
          : `For ${head}, use ${CARDS[top.cardId].name}: ${formatUsd(top.netBenefitCents)} vs ${formatUsd(rec.outcomes[1]!.netBenefitCents)} — ${formatUsd(rec.differenceCents)} more.`,
      );
    }
    for (const o of rec.outcomes) {
      paragraphs.push(`${CARDS[o.cardId].name}: ${formatPoints(o.points)} pts × ${formatCpp(o.cppHundredths)} = ${formatUsd(o.pointsValueCents)}${o.creditCents ? ` + ${formatUsd(o.creditCents)} travel credit` : ""}.`);
    }
    if (!rec.certain) {
      paragraphs.push(rec.flips ? "This is conditional — the winner changes depending on what's uncertain:" : "Some inputs are uncertain, but the recommendation holds either way.");
      for (const r of rec.reasons) paragraphs.push(`• ${r}`);
      if (rec.flips && rec.alternates) for (const s of rec.alternates) paragraphs.push(`• ${s.label}: ${s.ranking.winner ? CARDS[s.ranking.winner].name : "tie"} wins.`);
    }
    return { kind: "recommendation", paragraphs, citations: cite(termIds), trace, purchase, recommendation: rec };
  }

  if (/\b(credit|balance|remaining|left)\b/i.test(q)) {
    const s = readWallet(w);
    trace.push({ tool: "readWallet", input: "{}", output: `Chase credit ${s.chaseCredit.status}` });
    const terms = cite(["chase-travel-credit", "chase-credit-year"]);
    trace.push({ tool: "lookupTerms", input: "travel credit", output: terms.map((t) => t.id).join(", ") });
    const c = s.chaseCredit;
    return {
      ...empty,
      kind: "info",
      paragraphs: [
        c.status === "confirmed"
          ? `You have ${formatUsd(c.remainingCents ?? 0)} of Chase travel credit left (confirmed ${c.asOf}, minus imported credits posted after that date) in the benefit year starting ${c.benefitYearStart}.`
          : "Your Chase travel credit balance isn't confirmed yet. Set it in Wallet; until then recommendations treat it as unknown and show both outcomes.",
        "The credit covers eligible travel up to $300 each account anniversary year, and the credited portion earns no points.",
      ],
      citations: terms,
      trace,
    };
  }

  if (/\b(cap|500,?000|limit)\b/i.test(q)) {
    const s = readWallet(w);
    trace.push({ tool: "readWallet", input: "{}", output: `Amex cap ${s.amexCap.status}` });
    const terms = cite(["amex-airfare-5x"]);
    trace.push({ tool: "lookupTerms", input: "airfare cap", output: terms.map((t) => t.id).join(", ") });
    return {
      ...empty,
      kind: "info",
      paragraphs: [
        "Amex Platinum earns 5X on up to $500,000 of eligible airfare per calendar year; anything above earns 1X.",
        s.amexCap.status === "known"
          ? `You've recorded ${formatUsd(s.amexCap.usedCents ?? 0)} of eligible airfare in ${s.amexCap.year}, leaving ${formatUsd(Math.max(0, 50_000_000 - (s.amexCap.usedCents ?? 0)))}.`
          : "Your usage this year isn't set, so recommendations assume none used and show the alternative when it matters.",
      ],
      citations: terms,
      trace,
    };
  }

  const terms = lookupTerms(q);
  trace.push({ tool: "lookupTerms", input: q.slice(0, 60), output: terms.map((t) => t.id).join(", ") || "no match" });
  if (terms.length === 0) {
    return {
      ...empty,
      kind: "clarify",
      paragraphs: ["I can answer questions about direct airfare, direct hotels, dining and everyday purchases on these two cards, the Chase travel credit and the Amex airfare cap. Try “Which card for a $250 hotel?”"],
      trace,
    };
  }
  return { ...empty, kind: "info", paragraphs: terms.map((t) => `${CARDS[t.cardId].name} — ${t.title}: ${t.applied}`), citations: terms, trace };
}
