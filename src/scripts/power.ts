// The home page's one chart. Six tabs share one plot area.
//   all      stacked output by fuel, last 7 days        (data/tracker/mix.json)
//   nuclear, hydro, gas   real output, last 7 days      (data/tracker/mix.json)
//   wind     my 2-day forecast vs the IESO vs actual    (data/forecaster/latest.json)
//   solar    same, for solar
// Only wind and solar are forecast. Nuclear, hydro and gas show what really happened.
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { fuels, other } from "../data/fuels";
import { chartFont, stats, textScale } from "./chart-kit.ts";

type View = "all" | "nuclear" | "hydro" | "gas" | "wind" | "solar";
type Vals = (number | null)[];
interface Row { label: string; color: string; vals: Vals; mark?: "ln" | "dash" }
interface Spec {
  title: string; sub: string; more?: [string, string]; xs: number[]; rows: Row[];
  stacked: boolean; start: number; split?: number;   // start = hour shown before hovering; split = where the forecast begins
}

const TZ = "America/Toronto";
const VIEWS: View[] = ["all", "nuclear", "hydro", "gas", "wind", "solar"];
const $ = (id: string) => document.getElementById(id)!;
const el = (tag: string, text?: string, cls?: string) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
// "var(--nuc)" -> the colour it stands for right now (canvas can't read CSS variables)
const css = (v: string) => getComputedStyle(document.body).getPropertyValue(v.replace(/^var\((.*)\)$/, "$1")).trim();
const mw = (v: number | null | undefined) => (v == null ? "n/a" : `${Math.round(v).toLocaleString("en-CA")} MW`);
const when = (s: number) => new Date(s * 1000).toLocaleString("en-CA", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const hourOf = (s: number) => Number(new Date(s * 1000).toLocaleString("en-CA", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }));
const sec = (s: string) => Date.parse(s) / 1000;

let view: View = "all";
let mix: any = null, fc: any = null;
let chart: uPlot | null = null;

function spec(v: View): Spec | null {
  if (v !== "wind" && v !== "solar") {
    if (!mix) return null;
    const xs = mix.times.map(sec);
    const last = xs.length - 1;
    if (v !== "all") {
      const f = fuels.find((x) => x.key === v)!;
      const sub = { nuclear: "Close to a flat line, because reactors run at a steady level day and night.",
        hydro: "It often rises in the day, when people use more power, and drops at night.",
        gas: "It goes up and down to help match what people are using." }[v];
      return { title: `${f.label} power made, last 7 days`, sub, more: v === "nuclear" ? ["/tracker/", "See every reactor"] : undefined,
        xs, stacked: false, start: last, rows: [{ label: f.label, color: f.c, vals: mix.mw[v] }] };
    }
    return { title: "All of Ontario's power, last 7 days", sub: "Each colour is one source, stacked up to the total.", xs, stacked: true, start: last,
      rows: [...fuels, other].map((f) => ({ label: f.label, color: f.c, vals: mix.mw[f.key] })) };
  }
  if (!fc) return null;
  const k = fc.kinds[v];
  // one time axis: the hours before the forecast, then the 48 forecast hours
  const times: string[] = [...new Set<string>([...k.actual_times, ...k.times])].sort()
    .filter((t) => Date.parse(t) >= Date.parse(fc.issued_utc) - 24 * 3600e3);
  const at = (src: string[], vals: Vals) => { const m = new Map(src.map((t, i) => [t, vals[i]])); return times.map((t) => m.get(t) ?? null); };
  const actual = at(k.actual_times, k.actual_mw);
  let start = 0; actual.forEach((x, i) => { if (x != null) start = i; });
  const what = v === "wind" ? "wind farms" : "big solar farms";
  return { title: `${v === "wind" ? "Wind" : "Solar"} forecast, 2 days`, sub: `How much power I think Ontario's ${what} will make, next to the grid operator's guess and what really happened.`,
    more: [`/forecast/?kind=${v}`, "See how accurate it is"], xs: times.map(sec), stacked: false, start, split: sec(fc.issued_utc),
    rows: [
      { label: "What really happened", color: "--c-actual", vals: actual, mark: "ln" },
      { label: "My forecast", color: v === "wind" ? "--wind" : "--sol", vals: at(k.times, k.ours_mw), mark: "ln" },
      { label: "IESO forecast", color: "--c-ieso", vals: at(k.times, k.ieso_mw), mark: "dash" },
    ] };
}

/** What the chart shows, in a sentence, for people who can't see it or don't read charts. */
function words(s: Spec): string {
  if (s.stacked) {
    const total = s.xs.map((_, i) => s.rows.reduce((a, r) => a + (r.vals[i] ?? 0), 0)), t = stats(total);
    if (!t) return "";
    const top = s.rows.map((r) => ({ label: r.label.toLowerCase(), avg: stats(r.vals)?.avg ?? 0 })).sort((a, b) => b.avg - a.avg)[0];
    return `The total ran between ${mw(total[t.lo])} and ${mw(total[t.hi])}. The biggest source this week was ${top.label}, at ${Math.round((top.avg / t.avg) * 100)}%.`;
  }
  if (s.split == null) {
    const r = s.rows[0], t = stats(r.vals);
    return t ? `It ran between ${mw(r.vals[t.lo])} and ${mw(r.vals[t.hi])}, and averaged ${mw(t.avg)}.` : "";
  }
  const mine = s.rows[1], t = stats(mine.vals), ieso = stats(s.rows[2].vals);
  if (!t) return "";
  return `I expect ${mw(t.avg)} on average, with a high of ${mw(mine.vals[t.hi])} (${when(s.xs[t.hi])}).${ieso ? ` The IESO expects ${mw(ieso.avg)} on average.` : ""}`;
}

function key(s: Spec, i: number) {
  const items = [el("li", when(s.xs[i]), "when")];
  for (const r of s.rows) {
    const li = el("li"), sw = el("i", undefined, r.mark === "dash" ? "ln dash" : r.mark ?? "");
    sw.style.setProperty("--c", r.color.startsWith("var") ? r.color : `var(${r.color})`);
    li.append(sw, r.label, el("b", mw(r.vals[i])));
    items.push(li);
  }
  if (s.stacked) { const li = el("li", "Total"); li.append(el("b", mw(s.rows.reduce((a, r) => a + (r.vals[i] ?? 0), 0)))); items.push(li); }
  $("pc-key").replaceChildren(...items);
}

function draw(animate: boolean) {
  chart?.destroy(); chart = null;
  const box = $("pc-plot");
  const s = spec(view);
  if (!s) {
    $("pc-title").textContent = "No data right now";
    $("pc-sub").textContent = "The newest numbers didn't load. Try again in a few minutes.";
    $("pc-key").replaceChildren(); $("pc-table").replaceChildren(); $("pc-more").hidden = true;
    return;
  }
  $("pc-title").textContent = s.title;
  $("pc-sub").textContent = `${s.sub} ${words(s)}`;
  const more = $("pc-more") as HTMLAnchorElement;
  more.hidden = !s.more;
  if (s.more) { more.href = s.more[0]; more.textContent = `${s.more[1]} ›`; }

  const w = Math.max(260, box.clientWidth), small = w < 520;
  const axis = { stroke: css("--neutral"), grid: { stroke: css("--line"), width: 1 }, ticks: { show: false }, font: chartFont() };
  const week = s.split == null;
  const step = week ? 24 : small ? 12 : 6;
  let cols: Vals[], series: uPlot.Series[];
  if (s.stacked) {
    // Running totals, drawn tallest first so each lower layer covers the one behind it.
    const run = new Array(s.xs.length).fill(0);
    const layers = s.rows.map((r) => { r.vals.forEach((v, i) => { run[i] += Math.max(0, v ?? 0); }); return [...run]; }).reverse();
    cols = layers;
    series = [...s.rows].reverse().map((r) => ({ stroke: css("--panel"), width: 1.5, fill: css(r.color), points: { show: false } }));
  } else {
    cols = s.rows.map((r) => r.vals);
    series = s.rows.map((r) => ({ stroke: css(r.color), width: r.mark === "dash" ? 2 : 2.5, dash: r.mark === "dash" ? [7, 5] : undefined,
      fill: week || r.label === "My forecast" ? css(r.color) + "22" : undefined, points: { show: false } }));
  }
  chart = new uPlot({
    width: w, height: small ? 280 : 340,
    legend: { show: false },
    cursor: { y: false, drag: { x: false, y: false }, points: { show: !s.stacked, size: 8 } },
    scales: { x: { time: true }, y: { range: (_u, _lo, hi) => [0, Math.max(hi * (s.split == null ? 1.08 : 1.22), 10)] } },
    axes: [
      { ...axis, splits: (_u, _a, lo, hi) => { const out: number[] = []; for (let t = Math.ceil(lo / 3600) * 3600; t <= hi; t += 3600) if (hourOf(t) % step === 0) out.push(t); return small && week ? out.filter((_, i) => i % 2 === 0) : out; },
        values: (_u, ts) => ts.map((t) => hourOf(t) === 0 ? new Date(t * 1000).toLocaleString("en-CA", { timeZone: TZ, weekday: "short", day: "numeric" }) : new Date(t * 1000).toLocaleString("en-US", { timeZone: TZ, hour: "numeric" })) },
      { ...axis, size: (small ? 58 : 76) * textScale(), space: 45, values: (_u, vs) => vs.map((v, i) => v.toLocaleString("en-CA") + (i === vs.length - 1 ? " MW" : "")) },
    ],
    series: [{}, ...series],
    hooks: {
      drawClear: [(u) => {
        if (s.split == null) return;
        // light band = the forecast hours
        const x = Math.max(u.bbox.left, u.valToPos(s.split, "x", true));
        u.ctx.fillStyle = css("--sunk");
        u.ctx.fillRect(x, u.bbox.top, u.bbox.left + u.bbox.width - x, u.bbox.height);
      }],
      draw: [(u) => {
        if (s.split == null) return;
        const x = u.valToPos(s.split, "x", true), r = devicePixelRatio;
        u.ctx.save(); u.ctx.fillStyle = css("--neutral"); u.ctx.font = `${12 * r * textScale()}px 'Atkinson Hyperlegible', sans-serif`; u.ctx.textAlign = "left";
        u.ctx.fillText("Forecast hours", x + 8 * r, u.bbox.top + 16 * r * textScale()); u.ctx.restore();
      }],
      setCursor: [(u) => key(s, u.cursor.idx ?? s.start)],
    },
  }, [s.xs, ...cols] as uPlot.AlignedData, box);
  key(s, s.start);
  box.classList.remove("draw");
  if (animate) { void box.offsetWidth; box.classList.add("draw"); }

  const head = el("tr"); head.append(el("th", "Hour ending (Toronto)"), ...s.rows.map((r) => el("th", r.label)));
  // newest hour first
  $("pc-table").replaceChildren(head, ...s.xs.map((x, i) => { const tr = el("tr"); tr.append(el("td", when(x)), ...s.rows.map((r) => el("td", mw(r.vals[i])))); return tr; }).reverse());
}

function show(v: View, focus = false) {
  view = v;
  document.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((b) => {
    const on = b.dataset.view === v;
    b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  });
  document.querySelectorAll<HTMLElement>("[data-story]").forEach((x) => { x.hidden = x.dataset.story !== v; });
  $("pc-panel").setAttribute("aria-labelledby", `pc-tab-${v}`);
  draw(true);
}

document.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((b) => {
  b.addEventListener("click", () => show(b.dataset.view as View));
  b.addEventListener("keydown", (e) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    show(VIEWS[(VIEWS.indexOf(view) + d + VIEWS.length) % VIEWS.length], true);
  });
});
let t = 0, lastW = innerWidth;
addEventListener("resize", () => { if (innerWidth === lastW) return; lastW = innerWidth; clearTimeout(t); t = window.setTimeout(() => draw(false), 200); });
addEventListener("themechange", () => draw(false));
addEventListener("comfortchange", () => draw(false));

const get = (u: string) => fetch(u, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
Promise.all([get("/data/tracker/mix.json"), get("/data/forecaster/latest.json"), document.fonts?.ready]).then(([a, b]) => {
  mix = a; fc = b;
  // Draw when the chart scrolls into view, so the animation is seen.
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); draw(true); } }, { threshold: 0.15 });
  io.observe($("power"));
});
