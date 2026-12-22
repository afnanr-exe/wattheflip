import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import refurb from "../data/refurb.json";

const TZ = "America/Toronto";
const ORDER = ["Bruce", "Darlington", "Pickering"];

type Unit = {
  id: string; station: string; unit: number | null; ref_mw: number; ref_basis: string;
  status: string; status_since_utc: string | null; status_whole_window: boolean;
  now_mw: number | null; now_cap_mw: number | null; ieso_above_rating?: boolean;
  output: (number | null)[]; capability: (number | null)[];
};
type MUnit = {
  id: string; station: string; unit: number | null; ref_mw: number[];
  output_mwh: (number | null)[]; hours: number[];
};

let latest: any = null;
let monthly: any = null;
let station = "All";
let reactor = "";            // unit id, or "" for all reactors in the station
let range: "week" | "years" = "week";
let chart: uPlot | null = null;

const $ = (id: string) => document.getElementById(id)!;
const el = (tag: string, text?: string, cls?: string) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const css = (n: string) => getComputedStyle(document.body).getPropertyValue(n).trim();
const fmtTime = (t: number | string) =>
  new Date(t).toLocaleString("en-CA", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const fmtDay = (t: number | string) => new Date(t).toLocaleString("en-CA", { timeZone: TZ, month: "short", day: "numeric" });
const fmtMW = (v: number | null | undefined) => (v == null ? "n/a" : `${Math.round(v).toLocaleString("en-CA")} MW`);
const pct = (v: number | null) => (v != null && Number.isFinite(v) ? `${Math.round(v * 100)}%` : "n/a");
const sum = (a: (number | null)[]) => a.reduce<number>((s, v) => s + (v ?? 0), 0);
const toSec = (s: string) => Date.parse(s) / 1000;
const name = (u: { station: string; unit: number | null; id: string }) => (u.unit == null ? u.id : `${u.station} ${u.unit}`);
const slug = (u: Unit) => name(u).toLowerCase().replace(/\s+/g, "-");
const running = (u: Unit) => u.status === "online" || u.status === "reduced";
// Planned multi-year refurbishment (src/data/refurb.json, sourced). Only applies while IESO shows the unit off,
// so a unit that comes back shows its real status even if the list is out of date.
type Refurb = (typeof refurb.units)[number];
const refurbOf = (u: Unit): Refurb | null =>
  u.status !== "offline" ? null : refurb.units.find((r) => r.station === u.station && r.unit === u.unit) ?? null;
const inService = (us: Unit[]) => us.filter((u) => !refurbOf(u));

function ordered(): Unit[] {
  const us = latest.units as Unit[];
  const rank = (s: string) => (ORDER.includes(s) ? ORDER.indexOf(s) : 99);
  return [...us].sort((a, b) => rank(a.station) - rank(b.station) || a.station.localeCompare(b.station) || (a.unit ?? 0) - (b.unit ?? 0));
}
const inStation = (): Unit[] => ordered().filter((u) => station === "All" || u.station === station);
const selected = (): Unit[] => (reactor ? ordered().filter((u) => u.id === reactor) : inStation());

function statusOf(u: Unit) {
  if (refurbOf(u)) return { cls: "refurb", label: "Refurbishing" };
  if (u.status === "online") return { cls: "on", label: "Running" };
  if (u.status === "reduced") return { cls: "low", label: "Running below full power" };
  if (u.status === "offline") return { cls: "off", label: "Switched off" };
  return { cls: "off", label: "No data this hour" };
}

// ---------------------------------------------------------------- state and controls

function setSelection(st: string, re: string, push = true) {
  station = st;
  reactor = re;
  const u = ordered().find((x) => x.id === re);
  if (u) station = u.station;
  ($("station") as HTMLSelectElement).value = station;
  fillReactorSelect();
  if (push) history.replaceState(null, "", u ? `#${slug(u)}` : station !== "All" ? `#${station.toLowerCase()}` : location.pathname);
  render();
}

function fillReactorSelect() {
  const sel = $("reactor") as HTMLSelectElement;
  sel.replaceChildren(new Option(station === "All" ? "All reactors" : `All ${station} reactors`, ""));
  let group: HTMLOptGroupElement | null = null;
  for (const u of inStation()) {
    if (station === "All" && group?.label !== u.station) { group = document.createElement("optgroup"); group.label = u.station; sel.append(group); }
    const o = new Option(`${name(u)}${running(u) ? "" : refurbOf(u) ? " (refurbishing)" : " (off)"}`, u.id);
    (station === "All" ? group! : sel).append(o);
  }
  sel.value = reactor;
}

function step(dir: 1 | -1) {
  // Steps through every reactor in order (Bruce 1 ... Pickering 8), crossing stations.
  const all = ordered();
  const i = all.findIndex((u) => u.id === reactor);
  const next = i < 0 ? (dir > 0 ? all[0] : all[all.length - 1]) : all[(i + dir + all.length) % all.length];
  setSelection(next.station, next.id);
}

function fromHash() {
  const h = decodeURIComponent(location.hash.slice(1)).toLowerCase();
  const u = ordered().find((x) => slug(x) === h);
  if (u) return setSelection(u.station, u.id, false);
  const st = ORDER.find((s) => s.toLowerCase() === h);
  setSelection(st ?? "All", "", false);
}

async function load() {
  try {
    const [a, b] = await Promise.all([
      fetch("/data/tracker/latest.json", { cache: "no-cache" }),
      fetch("/data/tracker/monthly.json", { cache: "no-cache" }),
    ]);
    if (!a.ok) throw new Error("no data");
    latest = await a.json();
    monthly = b.ok ? await b.json() : null;
  } catch {
    $("h-text").textContent = "No data yet. Check back in an hour.";
    return;
  }
  $("station").addEventListener("change", (e) => setSelection((e.target as HTMLSelectElement).value, ""));
  $("reactor").addEventListener("change", (e) => setSelection(station, (e.target as HTMLSelectElement).value));
  $("prev").addEventListener("click", () => step(-1));
  $("next").addEventListener("click", () => step(1));
  document.querySelectorAll<HTMLButtonElement>("[data-range]").forEach((b) =>
    b.addEventListener("click", () => {
      range = b.dataset.range as "week" | "years";
      document.querySelectorAll("[data-range]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      renderChart();
    }));
  if (!monthly) (document.querySelector('[data-range="years"]') as HTMLElement).hidden = true;
  addEventListener("hashchange", fromHash);
  $("stamp").textContent = `Updated hourly · Latest: ${fmtTime(latest.last_hour_end_utc)} · Data: IESO`;
  fromHash();
}

// ---------------------------------------------------------------- page

function gridShare(mw: number): number | null {
  const tot: (number | null)[] = latest.grid_total_mw ?? [];
  const last = tot[tot.length - 1];
  return last ? mw / last : null;
}

function weekCF(us: Unit[]) {
  let out = 0, full = 0;
  for (const u of us) u.output.forEach((o) => { if (o != null) { out += o; full += u.ref_mw; } });
  return full ? out / full : null;
}

function render() {
  const us = selected();
  const now = sum(us.map((u) => u.now_mw));
  const max = sum(us.map((u) => u.ref_mw));
  const share = gridShare(now);
  const stat = (big: string, small: string) => { const d = el("div", undefined, "stat"); d.append(el("b", big), el("span", small)); return d; };
  const hero = (num: string, text: string, frac: number | null) => {
    $("h-num").textContent = num;
    $("h-text").textContent = text;
    ($("h-bar") as HTMLElement).style.width = `${Math.max(0, Math.min(1, frac ?? 0)) * 100}%`;
  };

  if (reactor && us.length === 1) {
    const u = us[0], st = statusOf(u);
    const frac = u.ref_mw ? (u.now_mw ?? 0) / u.ref_mw : null;
    const r = refurbOf(u);
    const since = r ? `since ${r.since}` : u.status_whole_window ? "7+ days" : u.status_since_utc ? `since ${fmtDay(u.status_since_utc)}` : "";
    hero(pct(frac), running(u) ? `of ${name(u)}'s full power, right now.` : r ? `${name(u)} is being refurbished, a planned rebuild.` : `${name(u)} is off right now.`, frac);
    $("chart-title").textContent = `${name(u)}: power made`;
    $("stats").replaceChildren(
      stat(fmtMW(u.now_mw), `now (max ${fmtMW(u.ref_mw)})`),
      stat(st.label.replace("Running below full power", "Low power").replace("Running", "On").replace("Switched off", "Off"), since),
      stat(pct(weekCF([u])), "worked, last 7 days"),
    );
    if (r) {
      const p = el("p", `${r.what}. Off since ${r.since}. Source: `, "src");
      const a = el("a", r.source) as HTMLAnchorElement; a.href = r.url;
      p.append(a, ` (${r.date}).`);
      $("stats").append(p);
    }
  } else {
    const n = us.filter(running).length;
    const svc = inService(us), nRef = us.length - svc.length;
    const where = station === "All" ? "nuclear" : station;
    hero(pct(share), `of power made on Ontario's grid is coming from ${where} right now.`, share);
    $("chart-title").textContent = station === "All" ? "Nuclear power made" : `${station}: power made`;
    if (!nRef) {
      $("stats").replaceChildren(
        stat(fmtMW(now), `now (max ${fmtMW(max)})`),
        stat(`${n} of ${us.length}`, "reactors on"),
        stat(pct(weekCF(us)), "worked, last 7 days"),
      );
    } else {
      $("stats").replaceChildren(
        stat(fmtMW(now), `now (max ${fmtMW(sum(svc.map((u) => u.ref_mw)))} in service)`),
        stat(`${n} of ${svc.length}`, `in-service reactors on · ${nRef} refurbishing`),
        stat(pct(weekCF(svc)), "worked, last 7 days (in service)"),
        stat(pct(weekCF(us)), "whole fleet, incl. refurbishing"),
      );
    }
  }
  const all = ordered(), i = all.findIndex((u) => u.id === reactor);
  ($("prev") as HTMLButtonElement).title = i > 0 ? name(all[i - 1]) : name(all[all.length - 1]);
  ($("next") as HTMLButtonElement).title = i >= 0 ? name(all[(i + 1) % all.length]) : name(all[0]);
  renderDots();
  renderChart();
}

function renderDots() {
  const box = $("dots");
  box.replaceChildren();
  $("dots-title").textContent = station === "All" ? "Every reactor" : `${station} reactors`;
  const groups = [...new Set(inStation().map((u) => u.station))];
  for (const s of groups) {
    const us = inStation().filter((u) => u.station === s);
    const g = el("div", undefined, "grp");
    const row = el("div", undefined, "row");
    for (const u of us) {
      const st = statusOf(u);
      const word = st.cls === "on" ? "Running" : st.cls === "low" ? "Reduced" : st.cls === "refurb" ? "Refurbishing" : "Off";
      const frac = u.ref_mw ? Math.max(0, Math.min(1, (u.now_mw ?? 0) / u.ref_mw)) : 0;
      const b = el("button", undefined, `tile ${st.cls}`) as HTMLButtonElement;
      b.type = "button";
      b.setAttribute("aria-label", `${name(u)}: ${st.label}, ${fmtMW(u.now_mw)}, ${Math.round(frac * 100)}% of full power`);
      b.setAttribute("aria-pressed", String(reactor === u.id));
      const fb = el("span", undefined, "fb"); const fill = el("i"); fill.style.width = `${frac * 100}%`; fb.append(fill);
      b.append(el("span", u.unit == null ? u.id : `Unit ${u.unit}`, "nm"), el("span", word, "st"), fb,
        el("span", running(u) ? `${fmtMW(u.now_mw)} · ${Math.round(frac * 100)}%` : fmtMW(0), "mw"));
      b.addEventListener("click", () => setSelection(u.station, reactor === u.id ? "" : u.id));
      row.append(b);
    }
    g.append(el("span", `${s} · ${fmtMW(sum(us.map((u) => u.now_mw)))}`), row);
    box.append(g);
  }
}

// ---------------------------------------------------------------- chart

function series() {
  const ids = new Set(selected().map((u) => u.id));
  if (range === "week" || !monthly) {
    const us = selected();
    const cap = reactor ? us : inService(us);
    const times: string[] = latest.times;
    return {
      xs: times.map(toSec),
      out: times.map((_, i) => (us.every((u) => u.output[i] == null) ? null : sum(us.map((u) => u.output[i])))),
      full: times.map((_, i) => sum(cap.map((u) => (u.output[i] == null ? null : u.ref_mw)))),
      monthly: false,
      excl: !reactor && cap.length < us.length,
    };
  }
  const months: string[] = monthly.months;
  // Station view includes units no longer in hourly reports (e.g. retired Pickering 1 and 4).
  const us = (monthly.units as MUnit[]).filter((u) => (reactor ? ids.has(u.id) : station === "All" || u.station === station));
  const out: (number | null)[] = [], full: (number | null)[] = [];
  months.forEach((_, i) => {
    let mwh = 0, ref = 0, hrs = 0;
    for (const u of us) {
      if (!u.hours[i]) continue;
      mwh += u.output_mwh[i] ?? 0; ref += u.ref_mw[i]; hrs = Math.max(hrs, u.hours[i]);
    }
    out.push(hrs ? mwh / hrs : null);
    full.push(hrs ? ref : null);
  });
  return { xs: months.map((m) => Date.UTC(+m.slice(0, 4), +m.slice(5) - 1, 15) / 1000), out, full, monthly: true, excl: false };
}

/** The chart in one or two sentences, and as a table. */
function renderWords(d: ReturnType<typeof series>) {
  const when = (i: number) => d.monthly
    ? new Date(d.xs[i] * 1000).toLocaleString("en-CA", { timeZone: "UTC", month: "long", year: "numeric" })
    : fmtTime(d.xs[i] * 1000);
  const u = ordered().find((x) => x.id === reactor);
  const who = u ? name(u) : station === "All" ? "Ontario's reactors" : `${station}'s reactors`;
  const idx = d.out.map((_, i) => i).filter((i) => d.out[i] != null);
  let text = "No numbers for this period.";
  if (idx.length) {
    const lo = idx.reduce((a, i) => (d.out[i]! < d.out[a]! ? i : a)), hi = idx.reduce((a, i) => (d.out[i]! > d.out[a]! ? i : a));
    const avg = idx.reduce((s, i) => s + d.out[i]!, 0) / idx.length, last = idx[idx.length - 1];
    const span = d.monthly ? `Since ${when(idx[0])}` : "Over the last 7 days";
    if (d.out[hi]! < 1) text = `${span}, ${who} made no power.`;
    else {
      text = `${span}, ${who} made ${fmtMW(avg)} on average. `
        + `The low was ${fmtMW(d.out[lo])} (${when(lo)}) and the high was ${fmtMW(d.out[hi])} (${when(hi)}). `
        + `The newest ${d.monthly ? "month" : "hour"} is ${fmtMW(d.out[last])}.`;
    }
  }
  $("chart-words").textContent = text;
  const head = el("tr");
  head.append(el("th", d.monthly ? "Month (average)" : "Hour ending (Toronto)"), el("th", "Power made"), el("th", "Most it could make"));
  $("chart-table").replaceChildren(head, ...idx.slice().reverse().map((i) => {
    const tr = el("tr");
    tr.append(el("td", when(i)), el("td", fmtMW(d.out[i])), el("td", fmtMW(d.full[i])));
    return tr;
  }));
}

function renderChart() {
  chart?.destroy();
  const d = series();
  renderWords(d);
  $("lg-full").textContent = d.excl ? "Most it could make (reactors not in refurbishment)" : "Most it could make";
  const w = Math.max(280, $("chart").clientWidth);
  const small = w < 520;
  const fmtX = d.monthly
    ? (t: number) => new Date(t * 1000).toLocaleString("en-CA", { timeZone: "UTC", year: "numeric" })
    : (t: number) => fmtDay(t * 1000);
  const base = { stroke: css("--neutral"), grid: { stroke: css("--line"), width: 1 }, ticks: { show: false }, font: "12px Digits, 'Atkinson Hyperlegible', system-ui, sans-serif" };
  const step = reactor ? 200 : 1000;
  chart = new uPlot({
    width: w, height: small ? 240 : 320,
    legend: { show: false },
    cursor: { points: { size: 7 }, drag: { x: false, y: false } },
    scales: { x: { time: true }, y: { range: (_u, _lo, hi) => [0, Math.max(step, Math.ceil((hi * 1.08) / step) * step)] } },
    axes: [
      { ...base, space: small ? 60 : 80, incrs: d.monthly ? [86400 * 365, 86400 * 730, 86400 * 1095] : [86400, 86400 * 2], values: (_u, ts) => ts.map(fmtX) },
      { ...base, size: small ? 48 : 60, values: (_u, vs) => vs.map((v) => (v >= 1000 ? `${v / 1000}k` : `${v}`)) },
    ],
    series: [
      {},
      { label: "Power made", stroke: css("--e"), width: 2, fill: css("--e") + "33" },
      { label: "Flat out", stroke: css("--text"), width: 1.5, dash: [6, 5] },
    ],
    hooks: {
      setCursor: [(u) => {
        const i = u.cursor.idx;
        if (i == null || d.out[i] == null) return showReadout(null);
        const when = d.monthly
          ? new Date(d.xs[i] * 1000).toLocaleString("en-CA", { timeZone: "UTC", month: "long", year: "numeric" }) + " (average)"
          : fmtTime(d.xs[i] * 1000);
        showReadout(`${when}: ${fmtMW(d.out[i])} (max ${fmtMW(d.full[i])})`);
      }],
    },
  }, [d.xs, d.out, d.full] as uPlot.AlignedData, $("chart"));
  showReadout(null);
}

function showReadout(text: string | null) {
  let r = document.getElementById("readout");
  if (!r) {
    r = el("div", undefined, "readout");
    r.id = "readout";
    r.style.cssText = "font-size:0.8rem;padding:0.2rem 0.75rem;min-height:1.4em;color:var(--text)";
    r.setAttribute("aria-live", "polite");
    document.querySelector(".chart-card")!.append(r);
  }
  r.textContent = text ?? "Tap or hover the chart for exact numbers.";
}

let t = 0;
addEventListener("resize", () => { clearTimeout(t); t = window.setTimeout(() => latest && renderChart(), 200); });
addEventListener("themechange", () => latest && renderChart());

load();
