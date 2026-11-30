// Card rule catalog. Every rule cites the official product page it was read from.
export const SOURCES = {
  amex: "https://www.americanexpress.com/us/credit-cards/card/platinum/",
  chase: "https://creditcards.chase.com/rewards-credit-cards/sapphire/reserve",
} as const;
export const CATALOG_RETRIEVED = "2026-11-30";

export type CardId = "amex_platinum" | "chase_sapphire_reserve";
export const CARD_IDS: readonly CardId[] = ["amex_platinum", "chase_sapphire_reserve"];

export type Category = "airfare" | "hotel" | "dining" | "other";
export const CATEGORIES: readonly Category[] = ["airfare", "hotel", "dining", "other"];

export const CATEGORY_LABEL: Record<Category, string> = {
  airfare: "Airfare booked directly with the airline",
  hotel: "Hotel booked directly with the hotel",
  dining: "Dining at restaurants",
  other: "Everyday purchase (everything else)",
};
export const CATEGORY_SHORT: Record<Category, string> = {
  airfare: "Direct airfare",
  hotel: "Direct hotel",
  dining: "Dining",
  other: "Everyday",
};

export interface CardDef {
  id: CardId;
  name: string;
  variant: string;
  program: string;
  source: string;
  multipliers: Record<Category, number>;
  /** Amex: 5x on direct airfare up to an annual (calendar-year) eligible spend cap, then 1x. */
  airfareCap?: { capCents: number; capMultiplier: number; overflowMultiplier: number; period: "calendar-year" };
  /** Chase: statement credit on eligible travel each account anniversary year; credited portion earns no points. */
  travelCredit?: { annualCents: number; categories: readonly Category[]; period: "account-anniversary-year" };
}

export const CARDS: Record<CardId, CardDef> = {
  amex_platinum: {
    id: "amex_platinum",
    name: "American Express Platinum",
    variant: "US personal",
    program: "Membership Rewards",
    source: SOURCES.amex,
    multipliers: { airfare: 5, hotel: 1, dining: 1, other: 1 },
    airfareCap: { capCents: 50_000_000, capMultiplier: 5, overflowMultiplier: 1, period: "calendar-year" },
  },
  chase_sapphire_reserve: {
    id: "chase_sapphire_reserve",
    name: "Chase Sapphire Reserve",
    variant: "US personal",
    program: "Ultimate Rewards",
    source: SOURCES.chase,
    multipliers: { airfare: 4, hotel: 4, dining: 3, other: 1 },
    travelCredit: { annualCents: 30_000, categories: ["airfare", "hotel"], period: "account-anniversary-year" },
  },
};

export interface TermSnippet {
  id: string;
  cardId: CardId;
  title: string;
  quote: string;
  /** How Reward Route applies it. */
  applied: string;
  url: string;
  keywords: readonly string[];
}

export const TERMS: readonly TermSnippet[] = [
  {
    id: "amex-airfare-5x",
    cardId: "amex_platinum",
    title: "5X on flights booked directly with airlines",
    quote:
      "5X Points on Flights — Booked directly with airlines or through American Express Travel®, on up to $500,000 on these purchases per calendar year.",
    applied:
      "Direct airline bookings earn 5 points per $1 until combined eligible airfare reaches $500,000 in the calendar year; the remainder earns 1 point per $1. American Express Travel bookings are out of scope.",
    url: SOURCES.amex,
    keywords: ["airfare", "flight", "flights", "airline", "5x", "cap", "500,000", "500000", "amex", "platinum"],
  },
  {
    id: "amex-base-1x",
    cardId: "amex_platinum",
    title: "1X on other purchases",
    quote:
      "The product page lists 5X only for flights (direct or via American Express Travel) and prepaid hotels booked through American Express Travel®.",
    applied:
      "Direct hotel bookings, dining and everyday purchases are modelled at the 1X base rate. The issuer lists 1X on other purchases.",
    url: SOURCES.amex,
    keywords: ["hotel", "dining", "restaurant", "base", "1x", "everyday", "other", "amex", "platinum"],
  },
  {
    id: "chase-flights-hotels-4x",
    cardId: "chase_sapphire_reserve",
    title: "4X on flights and hotels booked direct",
    quote:
      "4 points (\"4X points\") on flights and hotels booked direct: You'll earn 4 points for each $1 spent on purchases made in the following rewards category: flights and hotels booked direct.",
    applied: "Direct airfare and direct hotel purchases earn 4 points per $1 (after any travel credit).",
    url: SOURCES.chase,
    keywords: ["airfare", "flight", "hotel", "direct", "4x", "chase", "sapphire", "reserve"],
  },
  {
    id: "chase-dining-3x",
    cardId: "chase_sapphire_reserve",
    title: "3X on dining",
    quote:
      "3 points (\"3X points\") on dining at restaurants purchases: … dining at restaurants including takeout and eligible delivery services.",
    applied: "Dining earns 3 points per $1.",
    url: SOURCES.chase,
    keywords: ["dining", "restaurant", "food", "takeout", "3x", "chase"],
  },
  {
    id: "chase-base-1x",
    cardId: "chase_sapphire_reserve",
    title: "1X on all other purchases",
    quote: "1 point (\"1X points\"): You'll earn 1 point for each $1 spent on all other purchases.",
    applied: "Everyday purchases earn 1 point per $1.",
    url: SOURCES.chase,
    keywords: ["other", "everyday", "1x", "base", "chase"],
  },
  {
    id: "chase-travel-credit",
    cardId: "chase_sapphire_reserve",
    title: "$300 annual travel credit",
    quote:
      "Up to $300 in statement credits for travel purchases each account anniversary year. Purchases that qualify will not earn points. … Any portion of your purchase that qualifies for the $300 Annual Travel Credit will not earn points.",
    applied:
      "On eligible travel (direct airfare and direct hotel here), the credit covers up to your remaining balance; only the uncredited remainder earns 4X. You confirm the remaining balance and benefit-year start.",
    url: SOURCES.chase,
    keywords: ["credit", "travel credit", "300", "anniversary", "statement credit", "balance", "chase", "remaining"],
  },
  {
    id: "chase-credit-year",
    cardId: "chase_sapphire_reserve",
    title: "Benefit year and posting",
    quote:
      "Annual means the year beginning with your account open date through the first statement date after your account open date anniversary … Statement credits will be issued for the year in which the transaction posts to your account.",
    applied:
      "Reward Route treats the benefit year as 12 months from the start date you confirm. Because the true year ends on a statement date, purchases near the boundary are flagged as uncertain.",
    url: SOURCES.chase,
    keywords: ["year", "anniversary", "period", "posts", "statement date", "reset", "chase"],
  },
];

export const SUPPORTED_COVERAGE: readonly string[] = [
  "Direct airfare — Amex 5X up to $500,000 eligible airfare per calendar year, then 1X; Chase 4X",
  "Direct hotel — Amex 1X; Chase 4X",
  "Dining at restaurants — Amex 1X; Chase 3X",
  "Everyday purchases — Amex 1X; Chase 1X",
  "Chase $300 travel credit per account anniversary year on eligible direct airfare and hotel; no points on the credited portion",
  "USD purchases only",
];

export const OUT_OF_SCOPE: readonly string[] = [
  "Chase Travel (8X) and American Express Travel bookings, including Amex prepaid hotels (5X)",
  "Points Boost, transfer partners and redemption bonuses — you set a flat cents-per-point value instead",
  "Every other statement credit (Amex hotel, airline fee, Uber, CLEAR+, digital entertainment, lululemon, Walmart+, Resy; Chase dining, StubHub, The Edit)",
  "Welcome offers, annual fees, lounge access and elite status",
  "Business versions of either card, and non-USD purchases",
];
