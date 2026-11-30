// All money is integer cents. Point values are integer hundredths of a cent per point (100 = 1.00¢).

export const MAX_PURCHASE_CENTS = 100_000_000; // $1,000,000.00

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Strict USD parser: "$1,234.56", "400", "400.5". Rejects negatives, >2 decimals, other currencies. */
export function parseUsdToCents(raw: string, opts: { allowZero?: boolean; max?: number } = {}): ParseResult<number> {
  const s = raw.trim();
  if (s === "") return { ok: false, error: "Enter an amount in US dollars." };
  if (/[€£¥₹]|eur|gbp|cad|aud|jpy/i.test(s)) return { ok: false, error: "Only US dollars (USD) are supported." };
  if (s.startsWith("-") || s.startsWith("(")) return { ok: false, error: "Amount must be positive." };
  const cleaned = s.replace(/^\$/, "").replace(/^usd\s*/i, "");
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{0,2})?$/.test(cleaned)) {
    if (/\.\d{3,}$/.test(cleaned)) return { ok: false, error: "Use at most two decimal places (cents)." };
    return { ok: false, error: "Enter a number like 400 or 1,250.00." };
  }
  const [whole, frac = ""] = cleaned.replace(/,/g, "").split(".");
  const cents = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  if (!Number.isSafeInteger(cents)) return { ok: false, error: "Amount is too large." };
  if (cents === 0 && !opts.allowZero) return { ok: false, error: "Amount must be greater than $0." };
  const max = opts.max ?? MAX_PURCHASE_CENTS;
  if (cents > max) return { ok: false, error: `Amount must be at most ${formatUsd(max)}.` };
  return { ok: true, value: cents };
}

/** Signed parser for CSV cells: "-12.34", "(12.34)", "$1,200.00". Returns cents or null. */
export function parseSignedCents(raw: string): number | null {
  let s = raw.trim().replace(/\s/g, "");
  if (s === "") return null;
  let neg = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  } else if (s.startsWith("+")) s = s.slice(1);
  s = s.replace(/^\$/, "");
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.replace(/,/g, "").split(".");
  const cents = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  if (!Number.isSafeInteger(cents)) return null;
  return neg ? -cents : cents;
}

export function formatUsd(cents: number, opts: { signed?: boolean } = {}): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const s = `$${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
  if (neg) return `−${s}`;
  return opts.signed && cents > 0 ? `+${s}` : s;
}

export function formatPoints(points: number): string {
  return points.toLocaleString("en-US");
}

/** "1.25" -> 125 hundredths of a cent. Range 0.01¢–5.00¢. */
export function parseCentsPerPoint(raw: string): ParseResult<number> {
  const s = raw.trim().replace(/¢$/, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return { ok: false, error: "Use a value like 1 or 1.25 (cents per point)." };
  const [w, f = ""] = s.split(".");
  const v = Number(w) * 100 + Number((f + "00").slice(0, 2));
  if (v < 1 || v > 500) return { ok: false, error: "Point value must be between 0.01¢ and 5.00¢." };
  return { ok: true, value: v };
}

export function formatCpp(hundredths: number): string {
  return `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}¢`;
}

/** points × (hundredths of a cent) → cents, rounded half up. */
export function pointsToCents(points: number, cppHundredths: number): number {
  return Math.floor((points * cppHundredths + 50) / 100);
}

/** Points earned on a cents amount at a whole-number multiplier; fractional points are dropped. */
export function pointsFor(cents: number, multiplier: number): number {
  return Math.floor((cents * multiplier) / 100);
}
