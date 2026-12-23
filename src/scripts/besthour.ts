import { cents, cheapest, cleanest, hourStart, local, windows, type Hour, type Plan, type Window } from "./besthour-core.ts";

const TZ = "America/Toronto";
const KEY = "wtf.plan.v1";
const $ = (id: string) => document.getElementById(id)!;
const el = (tag: string, text?: string, cls?: string) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const pct = (v: number) => `${Math.round(v * 100)}%`;
const pct1 = (v: number) => `${(v * 100).toFixed(1)}%`;
const price = (c: number) => `${c.toFixed(1)}¢ per kWh`;
const clock = (ms: number) => {
  const h = local(ms).hour;
  return h === 0 ? "midnight" : h === 12 ? "noon" : `${h % 12} ${h < 12 ? "a.m." : "p.m."}`;
};
const span = (w: Window) => `${clock(w.from)} to ${clock(w.to)}`;
const dayName = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: TZ, weekday: "long", month: "short", day: "numeric" });

let data: any = null;
let plan: Plan = "tou";
try { const p = localStorage.getItem(KEY); if (p === "tou" || p === "ulo" || p === "tiered") plan = p; } catch { /* storage is off */ }

function answer(label: string, w: Window, colour: string, note: string) {
  const d = el("div", undefined, "ans"), dt = el("dt"), i = el("i");
  i.style.setProperty("--c", colour);
  dt.append(i, label);
  const dd = el("dd");
  dd.append(el("div", span(w), "t"), el("div", note, "s"));
  d.append(dt, dd);
  return d;
}

function panel(title: string, day: any, now: number) {
  const hours: { start: number; share: number }[] = day.gas_share.map((share: number, h: number) => ({ start: hourStart(day.day, h), share }));
  const left = hours.filter((h) => h.start >= now);          // only hours that have not started yet
  const size = data.window_hours as number;
  // The best hours can run past midnight (Ultra-Low Overnight starts at 11 p.m.), so look a little into the next day.
  const next = data.days.find((d: any) => hourStart(d.day, 0) === hourStart(day.day, 24));
  const spill: Hour[] = Array.from({ length: size - 1 }, (_, h) => ({ start: hourStart(day.day, 24 + h), share: next?.gas_share[h] ?? null }));
  const ws = windows([...left, ...spill], size, plan);
  // For a day that hasn't started, show the locked pick, because that is the one we keep score on.
  const locked = left.length === 24 && day.pick_start != null ? ws.find((w) => w.from === hours[day.pick_start].start) : undefined;
  const clean = locked ?? cleanest(ws);
  let cheap = plan === "tiered" ? undefined : cheapest(ws);
  // If the cleanest hours already cost the least, that is the answer.
  if (clean?.cents != null && cheap && clean.cents - cheap.cents! < 0.01) cheap = clean;
  const avg = hours.reduce((s, h) => s + h.share, 0) / 24;

  const box = el("section", undefined, "day");
  const h2 = el("h2", `${title} `); h2.append(el("span", dayName(hours[12].start))); box.append(h2);

  const CLEAN = "var(--nuc)", CHEAP = "var(--sol)";
  const dl = el("dl", undefined, "answers");
  const both = clean && cheap && clean.from === cheap.from;
  if (!clean && !cheap) {
    box.append(el("p", "Today is almost over. Look at tomorrow instead."));
  } else {
    const gas = clean ? `${pct(clean.share!)} gas planned. The day's average is ${pct(avg)}.` : "";
    if (both) {
      dl.classList.add("one");
      dl.append(answer("Cleanest and cheapest", clean, CLEAN, `${gas} Electricity costs ${price(cheap.cents!)}, before delivery and tax.`));
    } else {
      if (clean) dl.append(answer("Cleanest", clean, CLEAN, gas + (clean.cents != null && plan !== "tiered" ? ` Electricity costs ${price(clean.cents)}, before delivery and tax.` : "")));
      if (cheap) dl.append(answer("Cheapest", cheap, CHEAP, `${price(cheap.cents!)} for electricity, before delivery and tax.${cheap.share == null ? "" : ` ${pct(cheap.share)} gas planned.`}`));
      else if (plan === "tiered" && clean?.cents != null) dl.append(tieredNote(clean.cents));
    }
    box.append(dl);
  }

  // Bars start at zero, and both days share one scale, so a cleaner day looks cleaner.
  const top = scaleTop;
  const bars = el("div", undefined, "bars"); bars.setAttribute("aria-hidden", "true");
  for (const h of hours) {
    const b = el("i", undefined, h.start < now ? "past" : "");
    b.style.height = `${(h.share / top) * 100}%`;
    b.title = `${clock(h.start)}: ${pct(h.share)} gas`;
    if (clean && h.start >= clean.from && h.start < clean.to) b.style.opacity = "1";
    bars.append(b);
  }
  const marks = el("div", undefined, "marks"); marks.setAttribute("aria-hidden", "true");
  const mark = (w: Window | undefined, c: string, row: number) => {
    if (!w) return;
    const i = el("i"), at = hours.findIndex((h) => h.start === w.from) + 1;
    i.style.setProperty("--c", c); i.style.gridColumn = `${at} / span ${Math.min(size, 25 - at)}`; i.style.gridRow = String(row);
    marks.append(i);
  };
  mark(clean, CLEAN, 1);
  if (!both) mark(cheap, CHEAP, 2);
  const ticks = el("div", undefined, "ticks"); ticks.setAttribute("aria-hidden", "true");
  [0, 6, 12, 18].forEach((h) => ticks.append(el("span", clock(hours[h].start))));

  const hi = hours.reduce((a, h) => (h.share > a.share ? h : a)), lo = hours.reduce((a, h) => (h.share < a.share ? h : a));
  box.append(bars, marks, ticks,
    el("p", `Planned share of gas, hour by hour. A full-height bar is ${pct(top)}, the same scale for both days. Highest at ${clock(hi.start)} (${pct(hi.share)}), lowest at ${clock(lo.start)} (${pct(lo.share)}).`, "cap"));

  const det = el("details"), wrap = el("div", undefined, "table-wrap"), table = el("table"), head = el("tr");
  head.append(el("th", "Hour starting"), el("th", "Gas planned"), el("th", "Price"));
  table.append(head);
  for (const h of hours) {
    const c = cents(h.start, plan), tr = el("tr");
    tr.append(el("td", clock(h.start)), el("td", pct(h.share)), el("td", c == null ? "n/a" : `${c.toFixed(1)}¢`));
    table.append(tr);
  }
  wrap.append(table); det.append(el("summary", "Show as a table"), wrap); box.append(det);
  return box;
}

function tieredNote(c: number) {
  const d = el("div", undefined, "ans"), dd = el("dd");
  dd.append(el("div", "Any hour", "t"), el("div", `Your price doesn't change by the hour. It's ${price(c)} until you pass the monthly limit.`, "s"));
  d.append(el("dt", "Cheapest"), dd);
  return d;
}

let scaleTop = 0.1;

function render() {
  const now = Date.now(), today = local(now).date;
  const box = $("days"), days: any[] = data?.days ?? [];
  // A day is shown by its Toronto date at noon, so an old file never calls yesterday "today".
  const at = (d: any) => local(hourStart(d.day, 12)).date;
  const t = days.find((d) => at(d) === today), n = days.find((d) => at(d) > today);
  const out: HTMLElement[] = [];
  // One scale for every day shown: the highest hour, rounded up to the next 10%.
  const shares = [t, n].filter(Boolean).flatMap((d: any) => d.gas_share.filter((v: any) => v != null) as number[]);
  scaleTop = Math.max(0.1, Math.ceil(Math.max(...shares, 0) * 10) / 10);
  if (t) out.push(panel("Today", t, now));
  if (n) out.push(panel("Tomorrow", n, now));
  else {
    const w = el("section", undefined, "day");
    w.append(el("h2", "Tomorrow"), el("p", "Not out yet. The IESO usually publishes tomorrow's plan in the early afternoon, and it shows up here at my next update."));
    out.push(w);
  }
  if (!t) out.unshift(Object.assign(el("section", undefined, "day"), { innerHTML: "<h2>Today</h2><p>The newest plan hasn't loaded, so there's no pick for today yet. Try again later.</p>" }));
  box.replaceChildren(...out);
}

function renderScore(p: any) {
  const done = p.picks.filter((x: any) => x.real != null);
  if (!done.length) { $("score").textContent = "No finished days yet."; return; }
  const m = (k: string) => done.reduce((s: number, x: any) => s + x[k], 0) / done.length;
  const wins = done.filter((x: any) => x.real < x.day_avg).length;
  const live = done.filter((x: any) => x.ahead).length;
  $("score").textContent = `My cleanest pick had less gas than the day's average on ${wins} of ${done.length} days. `
    + `The picks averaged ${pct1(m("real"))} gas, next to ${pct1(m("day_avg"))} for the whole day and ${pct1(m("best"))} for a perfect pick. `
    + (live ? `${live} of those picks ${live === 1 ? "was" : "were"} made live. The rest are` : "So far these are all")
    + " replays of past days, using only the plan published the day before.";
  $("bias").textContent = `Plans change. In my picked hours, the plan said ${pct1(m("planned"))} gas on average, and ${pct1(m("real"))} is what really ran.`;
  const t = $("picks"), head = el("tr");
  ["Day", "My pick", "Gas in my pick", "Day's average", "Result"].forEach((h) => head.append(el("th", h)));
  t.replaceChildren(head, ...done.slice(-14).reverse().map((x: any) => {
    const from = hourStart(x.day, x.start), tr = el("tr");
    tr.append(el("td", new Date(from).toLocaleDateString("en-CA", { timeZone: TZ, month: "short", day: "numeric" }) + (x.ahead ? "" : " (replay)")),
      el("td", `${clock(from)} to ${clock(from + p.window_hours * 3600e3)}`), el("td", pct1(x.real)), el("td", pct1(x.day_avg)),
      el("td", x.real < x.day_avg ? "cleaner" : "not cleaner"));
    return tr;
  }));
}

const radios = document.querySelectorAll<HTMLInputElement>('input[name="plan"]');
radios.forEach((r) => {
  r.checked = r.value === plan;
  r.addEventListener("change", () => {
    plan = r.value as Plan;
    try { localStorage.setItem(KEY, plan); } catch { /* storage is off */ }
    if (data) render();
  });
});

const get = (u: string) => fetch(u, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
get("/data/besthour/latest.json").then((d) => {
  data = d;
  render();
  if (d) $("stamp").textContent = `Last updated ${new Date(d.generated_utc).toLocaleString("en-CA", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}, Toronto time. Plan: IESO.`;
});
get("/data/besthour/picks.json").then((p) => { if (p) renderScore(p); else $("score").textContent = "The score didn't load. Try again later."; });
// Keep "hours left today" right while the page stays open.
setInterval(() => data && render(), 10 * 60e3);
