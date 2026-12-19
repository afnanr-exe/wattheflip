import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";

const TZ = "America/Toronto";
const ORDER = ["Bruce", "Darlington", "Pickering"];

type Unit = {
  id: string; station: string; unit: number | null; ref_mw: number; ref_basis: string;
  status: string; status_since_utc: string | null; status_whole_window: boolean;
  now_mw: number | null; now_cap_mw: number | null;
  output: (number | null)[]; capability: (number | null)[];
};
type MUnit = {
  id: string; station: string; unit: number | null; ref_mw: number[];
  output_mwh: (number | null)[]; hours: number[];
};

let latest: any = null;
let monthly: any = null;
let station = "All";
let range: "week" | "years" = "week";
let chart: uPlot | null = null;
let picked: string | null = null;

const $ = (id: string) => document.getElementById(id)!;
const el = (tag: string, text?: string, cls?: string) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const fmtTime = (t: number | string) =>
  new Date(t).toLocaleString("en-CA", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const fmtDay = (t: number | string) =>
  new Date(t).toLocaleString("en-CA", { timeZone: TZ, month: "short", day: "numeric" });
const fmtMW = (v: number | null | undefined) => (v == null ? "n/a" : `${Math.round(v).toLocaleString("en-CA")} MW`);
const pct = (v: number) => (Number.isFinite(v) ? `${Math.round(v * 100)}%` : "n/a");
const sum = (a: (number | null)[]) => a.reduce<number>((s, v) => s + (v ?? 0), 0);
const toSec = (s: string) => Date.parse(s) / 1000;
const name = (u: { station: string; unit: number | null; id: string }) => (u.unit == null ? u.id : `${u.station} ${u.unit}`);
const pickUnits = <T extends { station: string }>(us: T[]) => (station === "All" ? us : us.filter((u) => u.station === station));
const place = () => (station === "All" ? "Ontario's nuclear reactors" : `${station}`);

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
    $("lede").textContent = "No data yet. Check back in an hour.";
    return;
  }
  $("station").addEventListener("change", (e) => { station = (e.target as HTMLSelectElement).value; picked = null; render(); });
  document.querySelectorAll<HTMLButtonElement>("[data-range]").forEach((b) =>
    b.addEventListener("click", () => {
      range = b.dataset.range as "week" | "years";
      document.querySelectorAll("[data-range]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      renderChart();
    }));
  if (!monthly) (document.querySelector('[data-range="years"]') as HTMLElement).hidden = true;
  $("stamp").textContent = `Latest hour ended ${fmtTime(latest.last_hour_end_utc)} · Updated every hour from IESO public data`;
  render();
}

function render() {
  const us = pickUnits(latest.units as Unit[]);
  const now = sum(us.map((u) => u.now_mw));
  const running = us.filter((u) => u.status === "online" || u.status === "reduced").length;
  const share = gridShare(now);
  const lede = $("lede");
  lede.replaceChildren(
    document.createTextNode(`Right now ${place()} ${station === "All" ? "are" : "is"} making `),
    el("strong", fmtMW(now)),
    document.createTextNode(share == null ? "" : `, about `),
    ...(share == null ? [] : [el("strong", pct(share))]),
    document.createTextNode(`${share == null ? "" : " of the power on Ontario's grid"}. ${running} of ${us.length} reactors are running.`),
  );
  renderStats(us);
  renderDots();
  renderChart();
}

function gridShare(mw: number): number | null {
  const tot: (number | null)[] = latest.grid_total_mw ?? [];
  const last = tot[tot.length - 1];
  return last ? mw / last : null;
}

function renderStats(us: Unit[]) {
  let out = 0, full = 0;
  for (const u of us) u.output.forEach((o) => { if (o != null) { out += o; full += u.ref_mw; } });
  const now = sum(us.map((u) => u.now_mw));
  const max = sum(us.map((u) => u.ref_mw));
  const stat = (big: string, small: string) => { const d = el("div", undefined, "stat"); d.append(el("b", big), el("span", small)); return d; };
  const running = us.filter((u) => u.status === "online" || u.status === "reduced").length;
  const share = gridShare(now);
  $("stats").replaceChildren(
    stat(fmtMW(now), `making now, of ${fmtMW(max)} flat out`),
    stat(share == null ? "n/a" : pct(share), "of Ontario's grid power now"),
    stat(`${running} of ${us.length}`, "reactors running"),
    stat(pct(full ? out / full : NaN), "capacity factor, last 7 days"),
  );
}

function statusOf(u: Unit) {
  if (u.status === "online") return { cls: "on", label: "Running" };
  if (u.status === "reduced") return { cls: "low", label: "Running below full power" };
  if (u.status === "offline") return { cls: "off", label: "Switched off" };
  return { cls: "off", label: "No data this hour" };
}

function renderDots() {
  const box = $("dots");
  box.replaceChildren();
  const all = latest.units as Unit[];
  const stations = [...ORDER, ...new Set(all.map((u) => u.station).filter((s) => !ORDER.includes(s)))]
    .filter((s) => station === "All" || s === station);
  $("dots-title").textContent = station === "All" ? "Reactors" : `${station} reactors`;
  for (const s of stations) {
    const us = all.filter((u) => u.station === s).sort((a, b) => (a.unit ?? 0) - (b.unit ?? 0));
    if (!us.length) continue;
    const g = el("div", undefined, "grp");
    const row = el("div", undefined, "row");
    for (const u of us) {
      const st = statusOf(u);
      const b = el("button", undefined, st.cls) as HTMLButtonElement;
      b.type = "button";
      b.setAttribute("aria-label", `${name(u)}: ${st.label}`);
      b.title = `${name(u)}: ${st.label}`;
      b.setAttribute("aria-pressed", String(picked === u.id));
      b.addEventListener("click", () => { picked = u.id; renderDots(); });
      row.append(b);
    }
    const mw = sum(us.map((u) => u.now_mw)), mx = sum(us.map((u) => u.ref_mw));
    g.append(el("span", `${s} · ${fmtMW(mw)} of ${fmtMW(mx)}`), row);
    box.append(g);
  }
  const u = all.find((x) => x.id === picked);
  const d = $("dot-detail");
  if (!u) { d.textContent = "Tap a dot to see that reactor."; return; }
  const st = statusOf(u);
  const since = u.status_whole_window ? "for at least 7 days" : u.status_since_utc ? `since ${fmtTime(u.status_since_utc)}` : "";
  d.textContent = `${name(u)}: ${st.label} ${since}. Making ${fmtMW(u.now_mw)} of ${fmtMW(u.ref_mw)} flat out.`;
}

// ---------------------------------------------------------------- chart

function series(): { xs: number[]; out: (number | null)[]; full: (number | null)[]; monthly: boolean } {
  if (range === "week" || !monthly) {
    const us = pickUnits(latest.units as Unit[]);
    const times: string[] = latest.times;
    return {
      xs: times.map(toSec),
      out: times.map((_, i) => (us.every((u) => u.output[i] == null) ? null : sum(us.map((u) => u.output[i])))),
      full: times.map((_, i) => sum(us.map((u) => (u.output[i] == null ? null : u.ref_mw)))),
      monthly: false,
    };
  }
  const months: string[] = monthly.months;
  const us = pickUnits(monthly.units as MUnit[]);
  const out: (number | null)[] = [], full: (number | null)[] = [];
  months.forEach((_, i) => {
    let mwh = 0, ref = 0, hrs = 0;
    for (const u of us) {
      if (!u.hours[i]) continue;
      mwh += u.output_mwh[i] ?? 0;
      ref += u.ref_mw[i];
      hrs = Math.max(hrs, u.hours[i]);
    }
    out.push(hrs ? mwh / hrs : null);     // average MW over the month
    full.push(hrs ? ref : null);
  });
  return { xs: months.map((m) => Date.UTC(+m.slice(0, 4), +m.slice(5) - 1, 15) / 1000), out, full, monthly: true };
}

function renderChart() {
  chart?.destroy();
  const d = series();
  const w = Math.max(280, $("chart").clientWidth);
  const small = w < 520;
  const axisCol = css("--neutral"), grid = css("--line"), text = css("--text");
  const accent = css("--accent"), gold = css("--main");
  const fmtX = d.monthly
    ? (t: number) => new Date(t * 1000).toLocaleString("en-CA", { timeZone: "UTC", year: "numeric" })
    : (t: number) => fmtDay(t * 1000);
  const base = { stroke: axisCol, grid: { stroke: grid, width: 1 }, ticks: { show: false }, font: "11px Space Mono" };
  chart = new uPlot({
    width: w, height: small ? 240 : 320,
    legend: { show: false },
    cursor: { points: { size: 7 }, drag: { x: false, y: false } },
    scales: { x: { time: true }, y: { range: (_u, _lo, hi) => [0, Math.ceil((hi * 1.08) / 1000) * 1000] } },
    axes: [
      { ...base, space: small ? 60 : 80, incrs: d.monthly ? [86400 * 365] : [86400], values: (_u, ts) => ts.map(fmtX) },
      { ...base, size: small ? 48 : 60, values: (_u, vs) => vs.map((v) => (v >= 1000 ? `${v / 1000}k` : `${v}`)) },
    ],
    series: [
      {},
      { label: "Power made", stroke: accent, width: 2, fill: gold + "66" },
      { label: "Flat out", stroke: text, width: 1.5, dash: [6, 5] },
    ],
    hooks: {
      setCursor: [(u) => {
        const i = u.cursor.idx;
        const cap = document.querySelector(".chart-card .legend") as HTMLElement;
        if (i == null || d.out[i] == null) { cap.dataset.read = ""; showReadout(null); return; }
        const when = d.monthly
          ? new Date(d.xs[i] * 1000).toLocaleString("en-CA", { timeZone: "UTC", month: "long", year: "numeric" }) + " (average)"
          : fmtTime(d.xs[i] * 1000);
        showReadout(`${when}: ${fmtMW(d.out[i])} made, ${fmtMW(d.full[i])} flat out`);
      }],
    },
  }, [d.xs, d.out, d.full] as uPlot.AlignedData, $("chart"));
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
  r.textContent = text ?? "Hover or tap the chart to read a value.";
}

let t = 0;
addEventListener("resize", () => { clearTimeout(t); t = window.setTimeout(() => latest && renderChart(), 200); });
addEventListener("themechange", () => latest && renderChart());

load().then(() => showReadout(null));
