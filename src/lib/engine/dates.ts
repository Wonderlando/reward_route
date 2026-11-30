// ISO calendar dates (YYYY-MM-DD) handled as UTC so results never depend on the viewer's time zone.
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidIsoDate(value: string): boolean {
  const m = ISO.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function toDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, d ?? 1));
}

function fromDate(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  const dt = toDate(iso);
  dt.setUTCDate(dt.getUTCDate() + days);
  return fromDate(dt);
}

/** Same month/day one year later; Feb 29 rolls to Mar 1 in non-leap years. */
export function addYears(iso: string, years: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC((y ?? 2000) + years, (m ?? 1) - 1, d ?? 1));
  return fromDate(dt);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((toDate(toIso).getTime() - toDate(fromIso).getTime()) / 86_400_000);
}

export function yearOf(iso: string): number {
  return Number(iso.slice(0, 4));
}

export function todayIso(now: Date = new Date()): string {
  // Local calendar date of the viewer.
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Parses MM/DD/YYYY (issuer exports) or YYYY-MM-DD into ISO, or null. */
export function parseFlexibleDate(raw: string): string | null {
  const s = raw.trim();
  if (isValidIsoDate(s)) return s;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (!m) return null;
  const iso = `${m[3]}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
  return isValidIsoDate(iso) ? iso : null;
}

export function formatDate(iso: string): string {
  if (!isValidIsoDate(iso)) return iso;
  return toDate(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}
