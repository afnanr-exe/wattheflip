import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";

type Kind = "wind" | "solar";

const TZ = "America/Toronto";
// Colours come from the site's CSS variables, so they follow the light / dark toggle.
const C = { ours: "", ieso: "", actual: "", base: "", grid: "", axis: "", ok: "" };
function readColours() {
  const cs = getComputedStyle(document.body);   // body carries data-energy
  const v = (n: string) => cs.getPropertyValue(n).trim();
  Object.assign(C, {
    ours: v("--e-ink"), ieso: v("--c-ieso"), actual: v("--c-actual"), base: v("--c-base"),
    grid: v("--line"), axis: v("--neutral"), ok: v("--ok"),
  });
}
applyKind();
readColours();
addEventListener("themechange", () => { readColours(); if (latest) { render(); renderPoll(); } });
const NAMES: Record<string, string> = {
  ours: "Watt the Flip model", ieso: "IESO forecast", persistence: "Same hour yesterday",
  lightgbm: "LightGBM", regression: "Regression",
};

let latest: any = null;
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
    el("span", `Forecast starts from: ${fmtTime(latest.issued_utc)}`), el("br"),
    el("span", `Scores updated: ${fmtTime(latest.generated_utc)}`), el("br"),
    el("span", latest.ieso_issued_est
      ? `IESO forecast used: issued ${latest.ieso_issued_est.replace("T", " ").slice(0, 16)} EST`
      : "IESO forecast for today: not found"));
  if (latest.late) {
    st.append(el("br"), el("strong", "This forecast was made late (after 8:00 AM), so it is shown but not scored."));
  }
  render();
  renderPoll();
}

function render() {
  charts.forEach((c) => c.destroy());
  charts = [];
  const k = latest.kinds[kind];
  renderStats(k);
  renderMainChart(k);
  renderScore();
  renderMatches();
  renderModelCard(k);
}

// ---------------------------------------------------------------- stats

function renderStats(k: any) {
  const box = $("stats");
  box.replaceChildren();
  const ours: number[] = k.ours_mw;
  const peak = Math.max(...ours);
  const peakAt = k.times[ours.indexOf(peak)];
  const avg = ours.reduce((s, v) => s + v, 0) / ours.length;
  const ie = k.ieso_mw.filter((v: number | null) => v != null) as number[];
  const ieAvg = ie.length ? ie.reduce((s, v) => s + v, 0) / ie.length : null;
  const card = (label: string, big: string, sub: string) => {
    const c = el("div", undefined, "card");
    c.append(el("div", label, "label"), el("div", big, "big"), el("div", sub, "sub"));
    box.append(c);
  };
  card("Our 48 h average", fmtMW(avg), `${pct((avg / k.capacity_mw) * 100, 0)} of ${fmtMW(k.capacity_mw)} available`);
  card("Our peak", fmtMW(peak), fmtTime(peakAt));
  card("IESO 48 h average", fmtMW(ieAvg), ieAvg == null ? "not available" : `difference: ${fmtMW(avg - ieAvg)}`);
}

// ---------------------------------------------------------------- main chart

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

function axes(yLabel: string): uPlot.Axis[] {
  const base = { stroke: C.axis, grid: { stroke: C.grid, width: 1 }, ticks: { stroke: C.grid, width: 1 }, font: "12px Space Mono" };
  return [
    { ...base, space: 70, incrs: [3600 * 3, 3600 * 6, 3600 * 12, 86400], values: (_u, ts) => ts.map(xLabel) },
    { ...base, label: yLabel, labelFont: "12px Space Mono", size: 70, values: (_u, vs) => vs.map((v) => v.toLocaleString("en-CA")) },
  ];
}

function renderMainChart(k: any) {
  // one shared time axis: recent actuals + the 48 forecast hours
  const set = new Set<string>([...k.actual_times, ...k.times]);
  const times = [...set].sort();
  const idx = new Map(times.map((t, i) => [t, i]));
  const col = (src: string[], vals: (number | null)[]) => {
    const a: (number | null)[] = times.map(() => null);
    src.forEach((t, i) => { a[idx.get(t)!] = vals[i]; });
    return a;
  };
  const xs = times.map(toSec);
  const actual = col(k.actual_times, k.actual_mw);
  const ours = col(k.times, k.ours_mw);
  const ieso = col(k.times, k.ieso_mw);
  const now = Date.now() / 1000;

  $("chart-title").textContent = `${kind === "wind" ? "Wind" : "Solar"}: forecast vs IESO vs actual`;
  const opts: uPlot.Options = {
    width: width("chart"), height: 340,
    cursor: { points: { size: 8 } },
    scales: { x: { time: true }, y: { range: (_u, _lo, hi) => [0, Math.max(hi * 1.1, 10)] } },
    axes: axes("MW"),
    series: [
      { value: (_u, v) => (v == null ? "" : fmtTime(v * 1000)) },
      { label: "Actual", stroke: C.actual, width: 2, value: (_u, v) => fmtMW(v) },
      { label: NAMES.ours, stroke: C.ours, width: 2, value: (_u, v) => fmtMW(v) },
      { label: NAMES.ieso, stroke: C.ieso, width: 2, dash: [6, 4], value: (_u, v) => fmtMW(v) },
    ],
    hooks: {
      draw: [(u) => {
        // "now" line, so the reader sees where forecast meets reality
        const x = u.valToPos(now, "x", true);
        if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) return;
        const ctx = u.ctx;
        ctx.save();
        ctx.strokeStyle = C.base; ctx.setLineDash([2, 4]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, u.bbox.top); ctx.lineTo(x, u.bbox.top + u.bbox.height); ctx.stroke();
        ctx.fillStyle = C.base; ctx.font = `${12 * devicePixelRatio}px Space Mono`;
        ctx.fillText("now", x + 4 * devicePixelRatio, u.bbox.top + 14 * devicePixelRatio);
        ctx.restore();
      }],
    },
  };
  charts.push(new uPlot(opts, [xs, actual, ours, ieso] as uPlot.AlignedData, $("chart")));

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
    $("lead-chart").replaceChildren();
    return;
  }
  note.textContent = `Live, over ${live.days_scored} finished forecasts. Hour 1 is the first hour after 6:00.`;
  const xs = lead.map((r: any) => r.lead);
  const s = (n: string) => lead.map((r: any) => r[`${n}_mae`] ?? null);
  charts.push(new uPlot({
    width: width("lead-chart"), height: 260,
    scales: { x: { time: false }, y: { range: (_u, _lo, hi) => [0, Math.max(hi * 1.1, 1)] } },
    axes: [
      { stroke: C.axis, grid: { stroke: C.grid }, ticks: { stroke: C.grid }, font: "12px Space Mono", label: "Forecast hour", labelFont: "12px Space Mono", incrs: [1, 3, 6, 12], space: 40, values: (_u, vs) => vs.map((v) => String(v)) },
      { stroke: C.axis, grid: { stroke: C.grid }, ticks: { stroke: C.grid }, font: "12px Space Mono", label: "MAE, % of capacity", labelFont: "12px Space Mono", size: 60 },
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
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

// ---------------------------------------------------------------- poll ("Call it")

const PICKS_KEY = "wtf.forecast.picks.v1";
const picks = (): Record<string, "ours" | "ieso"> => {
  try { return JSON.parse(localStorage.getItem(PICKS_KEY) || "{}"); } catch { return {}; }
};

function today(): string {
  return latest.issued_utc.slice(0, 10);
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
  const m = (board?.matches ?? []).find((x: any) => x.day === today());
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
    const pk = p[x.day];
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
    if (latest) render();
  }));

// ---------------------------------------------------------------- model card

function renderModelCard(k: any) {
  const box = $("model-card");
  box.replaceChildren();
  box.append(el("div", `Model card: ${kind}`, "label"));
  const ul = el("ul");
  const li = (t: string) => ul.append(el("li", t));
  li(`Shown model: ${NAMES[k.shown_model]} (won the 6 month test).`);
  li(`Weather source: ${k.weather_model ?? "gem_seamless"} via Open-Meteo.`);
  li(`Last trained: ${k.trained_utc ? fmtTime(k.trained_utc) : "n/a"}.`);
  li(`Available capacity used: ${fmtMW(k.capacity_mw)} (latest IESO value).`);
  box.append(ul);
  if (k.top_inputs?.length) {
    box.append(el("div", "What LightGBM leans on most (share of its learning):", "sub"));
    const ol = el("ol");
    for (const t of k.top_inputs) ol.append(el("li", `${t.input.replaceAll("_", " ")}: ${(t.share * 100).toFixed(0)}%`));
    box.append(ol);
  }
}

let resizeTimer = 0;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => latest && render(), 200);
});

load();
// hourly scores: refresh the numbers every 15 minutes while the page is open
setInterval(load, 15 * 60 * 1000);

