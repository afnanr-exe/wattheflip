import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { chartFont, fillTable, stats, textScale } from "./chart-kit.ts";

type Kind = "wind" | "solar";

const TZ = "America/Toronto";
// Colours come from the site's CSS variables, so they follow the light / dark toggle.
const C = { ours: "", ieso: "", actual: "", base: "", grid: "", axis: "", ok: "" };
function readColours() {
  const cs = getComputedStyle(document.body);   // body carries data-energy
  const v = (n: string) => cs.getPropertyValue(n).trim();
  Object.assign(C, {
    ours: v("--e-ink"), ieso: v("--c-ieso"), actual: v("--c-actual"), base: v("--c-base"),
    grid: v("--c-base") + "66", axis: v("--neutral"), ok: v("--ok"),
  });
}
addEventListener("themechange", () => { readColours(); if (latest) { render(); renderPoll(); } });
addEventListener("comfortchange", () => { readColours(); if (latest) render(); });
const NAMES: Record<string, string> = {
  ours: "Our forecast", ieso: "IESO forecast", persistence: "Lazy guess",
  lightgbm: "LightGBM", regression: "Regression",
};

let latest: any = null;
const backtests: Record<string, any> = {};
let range = 30;
let chartView: "next" | "past" | "miss" = "next";
let board: any = null;
let kind: Kind = new URLSearchParams(location.search).get("kind") === "solar" ? "solar" : "wind";

// Wind and solar share this page. Match the colour family and the top tab to the chosen one.
function applyKind() {
  document.body.dataset.energy = kind;
  document.querySelectorAll(".tabs-e .tab.wind, .tabs-e .tab.sol").forEach((t) => {
    const on = (kind === "wind" && t.classList.contains("wind")) || (kind === "solar" && t.classList.contains("sol"));
    if (on) t.setAttribute("aria-current", "page"); else t.removeAttribute("aria-current");
  });
  document.querySelectorAll("[data-kind]").forEach((x) => x.setAttribute("aria-pressed", String((x as HTMLElement).dataset.kind === kind)));
}
// After `kind` is set: running this earlier left the page green with neither button pressed.
applyKind();
readColours();
let charts: uPlot[] = [];

const $ = (id: string) => document.getElementById(id)!;
const el = (tag: string, text?: string, cls?: string) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const fmtTime = (t: number | string, withDay = true) =>
  new Date(t).toLocaleString("en-CA", {
    timeZone: TZ, hour: "numeric", minute: "2-digit",
    ...(withDay ? { weekday: "short", month: "short", day: "numeric" } : {}),
  });
const fmtMW = (v: number | null | undefined) => (v == null ? "n/a" : `${Math.round(v).toLocaleString("en-CA")} MW`);
const pct = (v: number | null | undefined, d = 1) => (v == null || Number.isNaN(v) ? "n/a" : `${v.toFixed(d)}%`);
const toSec = (s: string) => Date.parse(s) / 1000;

async function load() {
  try {
    const [a, b] = await Promise.all([
      fetch("/data/forecaster/latest.json", { cache: "no-cache" }),
      fetch("/data/forecaster/scoreboard.json", { cache: "no-cache" }),
    ]);
    if (!a.ok) throw new Error("no forecast yet");
    latest = await a.json();
    board = b.ok ? await b.json() : null;
  } catch {
    $("stamp").textContent = "No forecast published yet. Check back after 6:00 tomorrow.";
    return;
  }
  const st = $("stamp");
  st.replaceChildren(
    el("span", `Guess made at: ${fmtTime(latest.issued_utc)}`), el("br"),
    el("span", `Real data last added: ${fmtTime(latest.generated_utc)}`), el("br"),
    el("span", latest.ieso_issued_est
      ? `IESO guess we compare with: made ${latest.ieso_issued_est.replace("T", " ").slice(0, 16)} EST`
      : "IESO forecast for today: not found"));
  if (latest.late) {
    st.append(el("br"), el("strong", "This forecast was made late (after 8:00 AM), so it is shown but not scored."));
  }
  await loadBacktest();
  render();
  renderPoll();
}

async function loadBacktest() {
  if (backtests[kind] !== undefined) return;
  try {
    const r = await fetch(`/data/forecaster/backtest_${kind}.json`, { cache: "no-cache" });
    backtests[kind] = r.ok ? await r.json() : null;
  } catch { backtests[kind] = null; }
}

function render() {
  charts.forEach((c) => c.destroy());
  charts = [];
  const k = latest.kinds[kind];
  renderAccuracy(backtests[kind]);
  // Only the chosen chart is drawn: a hidden one has no width to draw into.
  if (chartView === "miss") renderDaily(backtests[kind]);
  else if (chartView === "past") renderBacktest(backtests[kind]);
  else renderMainChart(k);
  renderStats(k);
  renderScore();
  renderMatches();
  renderModelCard(k);
}

// ---------------------------------------------------------------- stats

function renderStats(k: any) {
  const box = $("stats");
  box.replaceChildren();
  const ours = k.ours_mw as number[];
  const ie = k.ieso_mw as (number | null)[];
  const avg = (a: (number | null)[]) => { const v = a.filter((x) => x != null) as number[]; return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const peak = (a: (number | null)[]) => { let m = -1, at = -1; a.forEach((v, i) => { if (v != null && v > m) { m = v; at = i; } }); return at < 0 ? null : { mw: m, t: k.times[at] }; };
  const card = (label: string, a: string, b: string, sub: string) => {
    const c = el("div", undefined, "card");
    const big = el("div", undefined, "big");
    big.append(el("span", a), el("span", "  vs  ", "muted"), el("span", b));
    c.append(el("div", label, "label"), big, el("div", sub, "sub"));
    box.append(c);
  };
  card("Average, next 2 days", fmtMW(avg(ours)), fmtMW(avg(ie)), "Ours vs IESO");
  const po = peak(ours), pi = peak(ie);
  card("Highest hour, next 2 days", fmtMW(po?.mw), fmtMW(pi?.mw),
    `Ours at ${po ? fmtTime(po.t) : "n/a"}, IESO at ${pi ? fmtTime(pi.t) : "n/a"}`);
  card("Farms' full capacity", fmtMW(k.capacity_mw), "", "If every farm ran flat out (latest IESO value)");
  (box.lastChild as HTMLElement).querySelector(".big")!.replaceChildren(el("span", fmtMW(k.capacity_mw)));
}

// ---------------------------------------------------------------- main chart

const narrow = () => innerWidth < 600;
// Show values at a sensible point by default (not "n/a" until someone taps).
function showAt(u: uPlot, x: number) {
  requestAnimationFrame(() => {
    const left = u.valToPos(x, "x");
    if (Number.isFinite(left)) u.setCursor({ left, top: u.bbox.height / devicePixelRatio / 2 });
  });
}
function lastIdx(...cols: (number | null)[][]) {
  let best = 0;
  for (const c of cols) for (let i = c.length - 1; i >= 0; i--) if (c[i] != null) { best = Math.max(best, i); break; }
  return best;
}
// Plain solid axis lines on the left and bottom, like a textbook chart.
function axisLines(u: uPlot) {
  const ctx = u.ctx, b = u.bbox;
  ctx.save(); ctx.setLineDash([]); ctx.strokeStyle = C.axis; ctx.lineWidth = 1.5 * devicePixelRatio;
  ctx.beginPath(); ctx.moveTo(b.left, b.top); ctx.lineTo(b.left, b.top + b.height); ctx.lineTo(b.left + b.width, b.top + b.height); ctx.stroke();
  ctx.restore();
}

function width(id: string) {
  return Math.max(300, $(id).clientWidth);
}

// Short x labels: the weekday at midnight, otherwise the hour ("3 PM").
function xLabel(t: number) {
  const d = new Date(t * 1000);
  const hour = Number(d.toLocaleString("en-CA", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }));
  if (hour === 0) return d.toLocaleString("en-CA", { timeZone: TZ, weekday: "short", day: "numeric" });
  return d.toLocaleString("en-US", { timeZone: TZ, hour: "numeric" });
}

// Tick marks on Toronto clock hours (every 6 h, or 12 h on phones), starting at midnight.
function localSplits(_u: uPlot, _ax: number, min: number, max: number) {
  const step = (narrow() ? 12 : 6) * 3600;
  const out: number[] = [];
  let t = Math.ceil(min / 3600) * 3600;
  for (; t <= max; t += 3600) {
    const h = Number(new Date(t * 1000).toLocaleString("en-CA", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }));
    if ((h * 3600) % step === 0) { out.push(t); t += step - 3600; }
  }
  return out;
}

function axes(yLabel: string): uPlot.Axis[] {
  const base = { stroke: C.axis, grid: { stroke: C.grid, width: 1 }, ticks: { stroke: C.grid, width: 1 }, font: chartFont() };
  return [
    { ...base, splits: localSplits, values: (_u, ts) => ts.map(xLabel) },
    { ...base, size: (narrow() ? 44 : 56) * textScale(), space: 28, values: (_u, vs) => vs.map((v) => v.toLocaleString("en-CA")) },
  ];
}

function renderMainChart(k: any) {
  // one shared time axis: recent actuals + the 48 forecast hours
  const keepFrom = Date.parse(latest.issued_utc) - (narrow() ? 24 : 48) * 3600e3;
  const set = new Set<string>([...k.actual_times.filter((t: string) => Date.parse(t) >= keepFrom), ...k.times]);
  const times = [...set].sort();
  const idx = new Map(times.map((t, i) => [t, i]));
  const col = (src: string[], vals: (number | null)[]) => {
    const a: (number | null)[] = times.map(() => null);
    src.forEach((t, i) => { const j = idx.get(t); if (j != null) a[j] = vals[i]; });
    return a;
  };
  const xs = times.map(toSec);
  const actual = col(k.actual_times, k.actual_mw);
  // before the forecast starts, show what the earlier forecasts said for those hours
  const ours = col(k.times, k.ours_mw);
  const ieso = col(k.times, k.ieso_mw);
  (k.past_ours_mw ?? []).forEach((v: number | null, i: number) => { const j = idx.get(k.actual_times[i]); if (j != null && ours[j] == null) ours[j] = v; });
  (k.past_ieso_mw ?? []).forEach((v: number | null, i: number) => { const j = idx.get(k.actual_times[i]); if (j != null && ieso[j] == null) ieso[j] = v; });
  const now = Date.now() / 1000;
  const issue = toSec(latest.issued_utc);

  $("chart-title").textContent = `${cap(kind)} forecast, next 2 days (power in MW)`;
  const opts: uPlot.Options = {
    width: width("chart"), height: narrow() ? 320 : 360,
    cursor: { y: false, points: { size: 8 } },
    scales: { x: { time: true }, y: { range: (_u, _lo, hi) => [0, Math.max(hi * 1.1, 10)] } },
    axes: axes("MW"),
    series: [
      { value: (_u, v) => (v == null ? "" : fmtTime(v * 1000)) },
      { label: "Actual", stroke: C.actual, width: 2.5, value: (_u, v) => fmtMW(v) },
      { label: "Ours", stroke: C.ours, width: 3, value: (_u, v) => fmtMW(v) },
      { label: "IESO", stroke: C.ieso, width: 2.5, dash: [8, 5], value: (_u, v) => fmtMW(v) },
    ],
    hooks: {
      draw: [(u) => {
        // Shade the forecast part, and label both sides of the line.
        const ctx = u.ctx;
        const dpr = devicePixelRatio;
        const fx = Math.max(u.bbox.left, u.valToPos(issue, "x", true));
        ctx.save();
        ctx.fillStyle = C.grid; ctx.globalAlpha = 0.35;
        ctx.fillRect(fx, u.bbox.top, u.bbox.left + u.bbox.width - fx, u.bbox.height);
        ctx.globalAlpha = 1; ctx.fillStyle = C.axis; ctx.font = `${12 * dpr * textScale()}px 'Atkinson Hyperlegible', sans-serif`;
        ctx.textAlign = "right"; ctx.fillText("happened  ", fx, u.bbox.top + 14 * dpr * textScale());
        ctx.textAlign = "left"; ctx.fillText("  forecast", fx, u.bbox.top + 14 * dpr * textScale());
        ctx.restore();
        // "now" line, so the reader sees where forecast meets reality
        const x = u.valToPos(now, "x", true);
        if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) return;
        ctx.save();
        ctx.strokeStyle = C.base; ctx.setLineDash([2, 4]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, u.bbox.top); ctx.lineTo(x, u.bbox.top + u.bbox.height); ctx.stroke();
        ctx.restore();
      }],
    },
  };
  (opts.hooks!.draw as any[]).push(axisLines);
  const u = new uPlot(opts, [xs, actual, ours, ieso] as uPlot.AlignedData, $("chart"));
  charts.push(u);
  // default readout: the latest hour with a real Actual value
  showAt(u, xs[lastIdx(actual)]);

  const mine = stats(k.ours_mw), theirs = stats(k.ieso_mw);
  $("chart-words").textContent = !mine ? "" : `Over the next 2 days we expect ${fmtMW(mine.avg)} on average. `
    + `The high is ${fmtMW(k.ours_mw[mine.hi])} (${fmtTime(k.times[mine.hi])}) and the low is ${fmtMW(k.ours_mw[mine.lo])} (${fmtTime(k.times[mine.lo])}).`
    + (theirs ? ` The IESO expects ${fmtMW(theirs.avg)} on average.` : "");

  const t = $("chart-table");
  t.replaceChildren();
  const head = el("tr");
  ["Hour ending (Toronto)", "Actual", NAMES.ours, NAMES.ieso].forEach((h) => head.append(el("th", h)));
  t.append(head);
  times.forEach((tm, i) => {
    const r = el("tr");
    r.append(el("td", fmtTime(tm)), el("td", fmtMW(actual[i])), el("td", fmtMW(ours[i])), el("td", fmtMW(ieso[i])));
    t.append(r);
  });
}

// ---------------------------------------------------------------- scoreboard

function renderScore() {
  const k = latest.kinds[kind];
  const t = $("score-table");
  t.replaceChildren();
  const head = el("tr");
  ["Forecast", "Period", "MAE", "RMSE", "Skill"].forEach((h) => head.append(el("th", h)));
  t.append(head);
  const row = (name: string, period: string, s: any) => {
    if (!s) return;
    const r = el("tr");
    r.append(el("td", name), el("td", period), el("td", pct(s.mae)), el("td", pct(s.rmse)),
      el("td", s.skill_vs_persistence == null ? "baseline" : s.skill_vs_persistence.toFixed(2)));
    t.append(r);
  };
  const live = board?.by_lead?.[kind];
  if (live?.days_scored) {
    const s = live.all.summary;
    const p = `live, ${live.days_scored} day${live.days_scored === 1 ? "" : "s"}`;
    row(NAMES.ours, p, s.ours);
    row(NAMES.ieso, p, s.ieso);
    row(NAMES.persistence, p, s.persistence);
  }
  const bt = k.backtest;
  const per = `test ${k.backtest_test[0]} to ${k.backtest_test[1]}`;
  row(`${NAMES.lightgbm}${k.shown_model === "lightgbm" ? " (shown)" : ""}`, per, bt.lightgbm);
  row(`${NAMES.regression}${k.shown_model === "regression" ? " (shown)" : ""}`, per, bt.regression);
  row(NAMES.persistence, per, bt.persistence);

  // MAE by forecast hour: live if we have it, else backtest
  const lead = live?.days_scored ? live.all.by_lead : null;
  const note = $("lead-note");
  if (!lead) {
    note.textContent = "The live chart by forecast hour appears after the first full 48 hour forecast is scored (about 2 days after launch).";
    $("lead-chart").replaceChildren(); $("lead-table").replaceChildren();
    return;
  }
  note.textContent = `Live, over ${live.days_scored} finished forecasts. Hour 1 is the first hour after 6:00.`;
  const xs = lead.map((r: any) => r.lead);
  const s = (n: string) => lead.map((r: any) => r[`${n}_mae`] ?? null);
  fillTable($("lead-table"), ["Forecast hour", NAMES.ours, NAMES.ieso, NAMES.persistence],
    xs.map((x: number, i: number) => [String(x), pct(s("ours")[i]), pct(s("ieso")[i]), pct(s("persistence")[i])]));
  charts.push(new uPlot({
    width: width("lead-chart"), height: 260,
    scales: { x: { time: false }, y: { range: (_u, _lo, hi) => [0, Math.max(hi * 1.1, 1)] } },
    axes: [
      { stroke: C.axis, grid: { stroke: C.grid }, ticks: { stroke: C.grid }, font: chartFont(), label: "Forecast hour", labelFont: chartFont(), incrs: [1, 3, 6, 12], space: 40, values: (_u, vs) => vs.map((v) => String(v)) },
      { stroke: C.axis, grid: { stroke: C.grid }, ticks: { stroke: C.grid }, font: chartFont(), label: "MAE, % of capacity", labelFont: chartFont(), size: 60 * textScale() },
    ],
    series: [
      { label: "Hour" },
      { label: NAMES.ours, stroke: C.ours, width: 2, value: (_u, v) => pct(v) },
      { label: NAMES.ieso, stroke: C.ieso, width: 2, dash: [6, 4], value: (_u, v) => pct(v) },
      { label: NAMES.persistence, stroke: C.base, width: 2, dash: [2, 4], value: (_u, v) => pct(v) },
    ],
  }, [xs, s("ours"), s("ieso"), s("persistence")] as uPlot.AlignedData, $("lead-chart")));
}

function renderMatches() {
  const t = $("matches-table");
  t.replaceChildren();
  const ms: any[] = (board?.matches ?? []).slice().reverse().slice(0, 14);
  if (!ms.length) {
    t.append(el("tr", "No matches yet."));
    return;
  }
  const head = el("tr");
  ["Forecast day", "Status", `${cap(kind)} miss: ours`, `${cap(kind)} miss: IESO`, "Leader (wind + solar)"].forEach((h) => head.append(el("th", h)));
  t.append(head);
  for (const m of ms) {
    const r = el("tr");
    const k = m[kind] ?? {};
    r.append(
      el("td", m.day),
      el("td", m.done ? "final" : `${k.hours_scored ?? 0} of ${k.hours_total ?? 48} h`),
      el("td", pct(k.ours_mae)), el("td", pct(k.ieso_mae)),
      el("td", m.leader ? (m.leader === "tie" ? "tie" : NAMES[m.leader]) : "not started"),
    );
    t.append(r);
  }
}
function cap(s: string) { return s[0].toUpperCase() + s.slice(1); }

// ---------------------------------------------------------------- poll ("Call it")

const PICKS_KEY = "wtf.forecast.picks.v1";
const picks = (): Record<string, "ours" | "ieso"> => {
  try { return JSON.parse(localStorage.getItem(PICKS_KEY) || "{}"); } catch { return {}; }
};

// One match per issued forecast, keyed by its issue time (shared with the home page).
function today(): string {
  return latest.issued_utc;
}

function renderPoll() {
  const p = picks();
  const mine = p[today()];
  document.querySelectorAll<HTMLButtonElement>("[data-pick]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.pick === mine));
  });
  const box = $("match");
  box.replaceChildren();
  if (latest.late) {
    box.append(el("p", "No match today: this forecast was made late, so it can't be scored fairly. The next match starts with tomorrow's 6:00 AM forecast."));
    document.querySelectorAll<HTMLButtonElement>("[data-pick]").forEach((b) => { b.disabled = true; });
    return;
  }
  document.querySelectorAll<HTMLButtonElement>("[data-pick]").forEach((b) => { b.disabled = false; });
  const m = (board?.matches ?? []).find((x: any) => x.issued_utc === today());
  const scoreCard = (who: "ours" | "ieso") => {
    const c = el("div", undefined, "card");
    const w = m?.wind?.[`${who}_mae`], s = m?.solar?.[`${who}_mae`];
    const both = w != null && s != null ? (w + s) / 2 : null;
    const lead = m?.leader === who;
    c.append(el("div", NAMES[who] + (mine === who ? " (your pick)" : ""), "label"),
      el("div", both == null ? "waiting" : `${both.toFixed(1)}% miss`, "big"),
      el("div", both == null ? "first real hours arrive within about an hour" :
        `wind ${pct(w)}, solar ${pct(s)}${lead ? ". Leading now" : ""}`, "sub"));
    if (lead) c.style.borderColor = C.ok;
    box.append(c);
  };
  scoreCard("ours");
  scoreCard("ieso");
  const hrs = m?.wind?.hours_scored ?? 0;
  const prog = el("div", undefined, "card");
  prog.append(el("div", "Match progress", "label"), el("div", `${hrs} / 48 h`, "big"),
    el("div", m?.done ? "Final" : "Updates every hour from IESO data", "sub"));
  box.append(prog);

  // your record over finished matches
  let win = 0, loss = 0;
  for (const x of board?.matches ?? []) {
    const pk = p[x.issued_utc];
    if (!pk || !x.done || !x.leader || x.leader === "tie") continue;
    if (pk === x.leader) win++; else loss++;
  }
  $("record").textContent = win + loss ? `Your record on finished matches: ${win} right, ${loss} wrong.` : "";
}

document.querySelectorAll<HTMLButtonElement>("[data-pick]").forEach((b) =>
  b.addEventListener("click", () => {
    if (!latest) return;
    const p = picks();
    p[today()] = b.dataset.pick as "ours" | "ieso";
    localStorage.setItem(PICKS_KEY, JSON.stringify(p));
    renderPoll();
  }));

document.querySelectorAll<HTMLButtonElement>("[data-kind]").forEach((b) =>
  b.addEventListener("click", () => {
    kind = b.dataset.kind as Kind;
    history.replaceState(null, "", `?kind=${kind}`);
    applyKind();
    readColours();
    if (latest) loadBacktest().then(render);
  }));

document.querySelectorAll<HTMLButtonElement>("[data-chart]").forEach((b) =>
  b.addEventListener("click", () => {
    chartView = b.dataset.chart as typeof chartView;
    document.querySelectorAll("[data-chart]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    document.querySelectorAll<HTMLElement>("[data-panel]").forEach((p) => { p.hidden = p.dataset.panel !== chartView; });
    if (latest) render();
  }));

document.querySelectorAll<HTMLButtonElement>("[data-range]").forEach((b) =>
  b.addEventListener("click", () => {
    range = Number(b.dataset.range);
    document.querySelectorAll("[data-range]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    if (latest) render();
  }));

// ---------------------------------------------------------------- model card

function renderModelCard(k: any) {
  const box = $("model-card");
  box.replaceChildren();
  box.append(el("div", `Model card: ${kind}`, "label"));
  const ul = el("ul");
  const li = (t: string) => ul.append(el("li", t));
  li(`Model in use: ${NAMES[k.shown_model]} (smaller miss in testing).`);
  li(`Weather source: ${k.weather_model ?? "gem_seamless"} via Open-Meteo.`);
  li(`Last trained: ${k.trained_utc ? fmtTime(k.trained_utc) : "n/a"}.`);
  li(`Available capacity used: ${fmtMW(k.capacity_mw)} (latest IESO value).`);
  box.append(ul);
  if (k.top_inputs?.length) {
    box.append(el("div", "What the model leans on most:", "sub"));
    const groups = new Map<string, number>();
    for (const t of k.top_inputs) groups.set(plainInput(t.input), (groups.get(plainInput(t.input)) ?? 0) + t.share);
    const ol = el("ol");
    [...groups].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .forEach(([n, v]) => ol.append(el("li", `${n}: ${Math.max(1, Math.round(v * 100))}%`)));
    box.append(ol);
  }
}

// Model input names, in plain words (regions are merged into one line).
function plainInput(name: string): string {
  const rules: [RegExp, string][] = [
    [/^mean_pc_rho$/, "Wind power estimate, adjusted for air density"],
    [/^mean_pc$|_pc$/, "Wind power estimate (from the turbine curve)"],
    [/_ws100$/, "Wind speed at turbine height"],
    [/_gust10$/, "Wind gusts"],
    [/_shear$/, "Calm vs mixed air (wind speed high up vs at ground)"],
    [/_dir_(sin|cos)$/, "Wind direction"],
    [/^density$/, "Air density"],
    [/^icing_share$/, "Icing weather"],
    [/^mean_temp$|_temp$/, "Temperature"],
    [/^mean_ghi$|_ghi$/, "Sunlight reaching the ground"],
    [/_dir$/, "Direct sunlight"],
    [/_dif$/, "Hazy (diffuse) sunlight"],
    [/_cloud$/, "Cloud cover"],
    [/^sun_(elev|up)$/, "Height of the sun"],
    [/^hour_/, "Time of day"],
    [/^doy_/, "Time of year"],
  ];
  for (const [re, label] of rules) if (re.test(name)) return label;
  return name.replaceAll("_", " ");
}

// ---------------------------------------------------------------- accuracy (year test + live)

function renderAccuracy(bt: any) {
  const box = $("acc");
  box.replaceChildren();
  $("acc-title").textContent = `How accurate is our ${kind} forecast?`;
  const card = (label: string, big: string, sub: string) => {
    const c = el("div", undefined, "card");
    c.append(el("div", label, "label"), el("div", big, "big"), el("div", sub, "sub"));
    box.append(c);
  };
  const ex = $("acc-explain");
  if (bt?.honest) {
    // Fair test: every forecast hour used weather exactly as old as it would be live.
    const h = bt.honest_12m, w = bt.winner;
    const ours = h[w]?.mae, lazy = h.persistence?.mae;
    card("Past 12 months: our miss", pct(ours),
      `Lazy guess missed by ${pct(lazy)}. Ours is ${((1 - ours / lazy) * 100).toFixed(0)}% smaller.`);
    const v = bt.vs_ieso?.summary;
    if (v?.ours && v?.ieso) {
      const who = v.ours.mae < v.ieso.mae ? "We were closer." : v.ours.mae > v.ieso.mae ? "The IESO was closer." : "A tie.";
      card(`Last ${bt.vs_ieso.days} days: us vs IESO`, `${pct(v.ours.mae)} vs ${pct(v.ieso.mae)}`, `Same 48 hours, both made at 6 AM. ${who}`);
    }
    ex.textContent = "Fair test: we replayed every day as if live. Each forecast only used weather forecasts that were available at 6 AM that day, and a model that only learned from earlier months. Head to head with the IESO covers the last month only, because the IESO deletes its old forecasts after about 30 days."
      + (kind === "solar" ? " Night hours (always zero) count too, which makes every number look a bit smaller." : "");
  } else if (bt?.overall_12m) {
    ex.textContent = "Us vs the IESO is scored live only (see Call it and the full scoreboard).";
    const o = bt.overall_12m;
    const better = (1 - o.ours / o.persistence) * 100;
    card("Past 12 months: our miss", pct(o.ours),
      `Lazy guess missed by ${pct(o.persistence)}. Ours is ${better.toFixed(0)}% smaller.`);
  } else {
    card("Past 12 months", "loading", "Year test results are not published yet.");
  }
  const live = board?.by_lead?.[kind];
  if (live?.days_scored) {
    const s = live.all.summary;
    card(`Live: ${live.days_scored} finished forecast${live.days_scored === 1 ? "" : "s"}`,
      `${pct(s.ours?.mae)} vs ${pct(s.ieso?.mae)}`, "Our miss vs the IESO's, scored on real data after launch.");
  } else {
    const m = (board?.matches ?? []).slice(-1)[0];
    const k = m?.[kind];
    card("Live since launch",
      k?.ours_mae != null ? `${pct(k.ours_mae)} vs ${pct(k.ieso_mae)}` : "starting",
      k?.ours_mae != null ? `Our miss vs the IESO's so far (${k.hours_scored} of 48 hours scored).`
        : "The first live match started Dec 19, 2026. Scores come in every hour.");
  }
  $("acc-note").textContent = bt?.range ? `Year test: ${bt.range[0]} to ${bt.range[1]}.` : "";
}

const daySec = (d: string) => Date.parse(`${d}T17:00:00Z`) / 1000;   // noon in Toronto
function rolling(a: (number | null)[], n = 7) {
  return a.map((_, i) => {
    const w = a.slice(Math.max(0, i - n + 1), i + 1).filter((v) => v != null) as number[];
    return w.length >= Math.min(4, i + 1) ? w.reduce((s, v) => s + v, 0) / w.length : null;
  });
}

function dateAxes(yLabel: string, yFmt: (v: number) => string): uPlot.Axis[] {
  const base = { stroke: C.axis, grid: { stroke: C.grid, width: 1 }, ticks: { stroke: C.grid, width: 1 }, font: chartFont() };
  return [
    { ...base, space: 60, values: (_u, ts) => ts.map((t) => new Date(t * 1000).toLocaleDateString("en-CA", { timeZone: TZ, month: "short", day: "numeric" })) },
    { ...base, size: (narrow() ? 44 : 56) * textScale(), space: 28, values: (_u, vs) => vs.map(yFmt) },
  ];
}

function renderDaily(bt: any) {
  const box = $("daily-chart");
  box.replaceChildren();
  if (!bt?.daily_mae) return;
  const d = bt.daily_mae;
  const xs = d.dates.map(daySec);
  const ieso = bt.honest ? d.ieso : [];
  const o = stats(d.ours), l = stats(d.persistence);
  $("daily-words").textContent = !o ? "" : `Our forecast missed by ${pct(o.avg)} of full capacity on an average day${l ? `, and the lazy guess by ${pct(l.avg)}` : ""}. `
    + `Our best day was ${pct(d.ours[o.lo])} (${d.dates[o.lo]}) and our worst was ${pct(d.ours[o.hi])} (${d.dates[o.hi]}).`
    + (kind === "solar" ? " Daylight hours only, so these misses are bigger than the all-hours number below." : "");
  // A row per month: 365 daily rows would be no easier to read than the chart.
  const months = [...new Set<string>(d.dates.map((x: string) => x.slice(0, 7)))];
  const avg = (a: (number | null)[], m: string) => stats(d.dates.map((x: string, i: number) => (x.startsWith(m) ? a[i] : null)))?.avg;
  fillTable($("daily-table"), ["Month", "Our miss", "IESO miss", "Lazy guess miss"],
    months.reverse().map((m) => [m, pct(avg(d.ours, m)), pct(avg(ieso, m)), pct(avg(d.persistence, m))]));
  charts.push(new uPlot({
    width: width("daily-chart"), height: narrow() ? 240 : 280,
    cursor: { y: false, points: { size: 8 } },
    scales: { x: { time: true }, y: { range: (_u, _lo, hi) => [0, Math.max(hi * 1.1, 1)] } },
    axes: dateAxes("Miss, % of capacity", (v) => `${v}%`),
    series: [
      { value: (_u, v) => (v == null ? "" : new Date(v * 1000).toLocaleDateString("en-CA", { timeZone: TZ, month: "short", day: "numeric", year: "numeric" })) },
      { label: "Ours", stroke: C.ours, width: 3, value: (_u, v) => pct(v) },
      { label: "IESO", stroke: C.ieso, width: 2.5, dash: [8, 5], value: (_u, v) => pct(v) },
      { label: "Lazy guess", stroke: C.base, width: 2.5, dash: [3, 4], value: (_u, v) => pct(v) },
    ],
    hooks: { draw: [axisLines] },
  }, [xs, rolling(d.ours), rolling(bt.honest ? d.ieso : []), rolling(d.persistence)] as uPlot.AlignedData, box));
  showAt(charts[charts.length - 1], xs[xs.length - 1]);
}

function renderBacktest(bt: any) {
  const box = $("bt-chart");
  box.replaceChildren();
  if (!bt?.hourly) { box.append(el("p", "Year test results are not published yet.", "muted")); return; }
  const h = bt.hourly;
  const n = h.actual.length;
  const from = Math.max(0, n - range * 24);
  const t0 = toSec(h.start);
  const xs: number[] = [];
  for (let i = from; i < n; i++) xs.push(t0 + i * h.step_s);
  const cut = (a: (number | null)[]) => a.slice(from).map((v) => (v == null ? null : v * 100));
  $("bt-title").textContent = `${cap(kind)}: forecast vs Actual, hour by hour (% of full capacity)`;
  const act = cut(h.actual), our = cut(h.ours);
  const gap = stats(act.map((v, i) => (v == null || our[i] == null ? null : Math.abs(v - our[i]!)))), real = stats(act);
  const span = range === 7 ? "week" : range === 30 ? "month" : "year";
  $("bt-words").textContent = !gap || !real ? "" : `In the last ${span} of the test, the farms ran at ${pct(real.avg, 0)} of full capacity on average, `
    + `anywhere from ${pct(act[real.lo], 0)} to ${pct(act[real.hi], 0)}. Our forecast was off by ${pct(gap.avg)} on average.`;
  // A row per day (Toronto), averaged.
  const iesoCut = cut(bt.honest ? h.ieso : []), days = new Map<string, number[]>();
  xs.forEach((x, i) => { const day = new Date(x * 1000).toLocaleDateString("en-CA", { timeZone: TZ }); days.set(day, [...(days.get(day) ?? []), i]); });
  const mean = (a: (number | null)[], ix: number[]) => pct(stats(ix.map((i) => a[i]))?.avg, 0);
  fillTable($("bt-table"), ["Day (average)", "Actual", NAMES.ours, NAMES.ieso],
    [...days].reverse().map(([day, ix]) => [day, mean(act, ix), mean(our, ix), mean(iesoCut, ix)]));
  charts.push(new uPlot({
    width: width("bt-chart"), height: narrow() ? 280 : 320,
    cursor: { y: false, points: { size: 8 } },
    scales: { x: { time: true }, y: { range: [0, 100] } },
    axes: dateAxes("% of capacity", (v) => `${v}%`),
    series: [
      { value: (_u, v) => (v == null ? "" : fmtTime(v * 1000)) },
      { label: "Actual", stroke: C.actual, width: range > 60 ? 1 : 2.5, value: (_u, v) => pct(v, 0) },
      { label: "Ours", stroke: C.ours, width: range > 60 ? 1 : 3, value: (_u, v) => pct(v, 0) },
      { label: "IESO", stroke: C.ieso, width: range > 60 ? 1 : 2.5, dash: [8, 5], value: (_u, v) => pct(v, 0) },
    ],
    hooks: { draw: [axisLines] },
  }, [xs, cut(h.actual), cut(h.ours), cut(bt.honest ? h.ieso : [])] as uPlot.AlignedData, box));
  showAt(charts[charts.length - 1], xs[xs.length - 1]);
}

let resizeTimer = 0;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => latest && render(), 200);
});

load();
// hourly scores: refresh the numbers every 15 minutes while the page is open
setInterval(load, 15 * 60 * 1000);

