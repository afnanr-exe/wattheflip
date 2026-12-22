// The maths behind the "Best hour" page. No page code here, so it can be tested on its own.
import prices from "../data/prices.json" with { type: "json" };

export type Plan = "tou" | "ulo" | "tiered";
export interface Hour { start: number; share: number | null }          // start = ms, when the hour begins; share = null when not planned yet
export interface Window { from: number; to: number; share: number | null; cents: number | null }

const TZ = "America/Toronto";
const HOUR = 3600e3;

/** IESO hours run on Eastern Standard Time all year (UTC-5). */
export const hourStart = (day: string, h: number) => Date.parse(`${day}T05:00:00Z`) + h * HOUR;

export function local(ms: number) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(ms).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, hour: Number(p.hour), weekday: new Date(`${date}T12:00:00Z`).getUTCDay() };
}

/** Electricity price for the hour, in cents per kWh. Null once the saved OEB prices are out of date. */
export function cents(ms: number, plan: Plan): number | null {
  const { date, hour: h, weekday } = local(ms);
  if (date < prices.from || date > prices.to) return null;
  if (plan === "tiered") return prices.cents.tiered.tier1;
  const free = weekday === 0 || weekday === 6 || prices.holidays.includes(date);
  if (plan === "ulo") {
    const c = prices.cents.ulo;
    if (h >= 23 || h < 7) return c.night;
    if (free) return c.weekend;
    return h >= 16 && h < 21 ? c.on : c.mid;
  }
  // Time-of-Use, winter hours (Nov 1 to Apr 30). Summer swaps mid and on: add it with the summer prices.
  const c = prices.cents.tou;
  if (free || h >= 19 || h < 7) return c.off;
  return h >= 11 && h < 17 ? c.mid : c.on;
}

/** Every run of `size` hours in a row. */
export function windows(hours: Hour[], size: number, plan: Plan): Window[] {
  const out: Window[] = [];
  for (let i = 0; i + size <= hours.length; i++) {
    const w = hours.slice(i, i + size);
    if (w[size - 1].start - w[0].start !== (size - 1) * HOUR) continue;
    const c = w.map((x) => cents(x.start, plan));
    out.push({
      from: w[0].start, to: w[size - 1].start + HOUR,
      share: w.some((x) => x.share == null) ? null : w.reduce((s, x) => s + x.share!, 0) / size,
      cents: c.includes(null) ? null : (c as number[]).reduce((s, x) => s + x, 0) / size,
    });
  }
  return out;
}

const least = (ws: Window[], by: (w: Window) => number[]) =>
  [...ws].sort((a, b) => { const x = by(a), y = by(b); for (let i = 0; i < x.length; i++) if (Math.abs(x[i] - y[i]) > 1e-6) return x[i] - y[i]; return 0; })[0];

/** Least gas. Ties go to the earlier window. */
export const cleanest = (ws: Window[]) => least(ws.filter((w) => w.share != null), (w) => [w.share!, w.from]);
/** Lowest price, then least gas. Hours with no plan yet lose ties. */
export const cheapest = (ws: Window[]) => (ws.some((w) => w.cents == null) ? undefined : least(ws, (w) => [w.cents!, w.share ?? 9, w.from]));
