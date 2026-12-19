import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";

const TZ = "America/Toronto";
const ORDER = ["Bruce", "Darlington", "Pickering"];
const C: Record<string, string> = {
  Bruce: "#e3b23c", Darlington: "#8db4d9", Pickering: "#8e9a7e", Fleet: "#ede6d6",
  grid: "#3a2c2e", axis: "#a89f91",
};
const STATUS: Record<string, { label: string; color: string }> = {
  online: { label: "Online", color: "#6a9f58" },
  reduced: { label: "Reduced", color: "#d9622b" },
  offline: { label: "Offline (inferred)", color: "#a89f91" },
  no_data: { label: "No data this hour", color: "#a89f91" },
};

type Unit = {
  id: string; station: string; unit: number | null; ref_mw: number;
  ref_basis: string; pris_name: string | null; ieso_max_capability_mw: number; ieso_above_rating: boolean;
  status: string; status_since_utc: string | null; status_whole_window: boolean;
  now_mw: number | null; now_cap_mw: number | null;
  output: (number | null)[]; capability: (number | null)[];
};
type MUnit = {
  id: string; station: string; unit: number | null; ref_mw: number[];
  output_mwh: (number | null)[]; capability_mwh: (number | null)[]; hours: number[];
};

let latest: any = null;
let monthly: any = null;
let pick = "All";
let charts: uPlot[] = [];

const $ = (id: string) => document.getElementById(id)!;
const el = (tag: string, text?: string, cls?: string) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const fmtTime = (t: number | string) =>
  new Date(t).toLocaleString("en-CA", {
    timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
const fmtMW = (v: number | null | undefined) => (v == null ? "n/a" : `${Math.round(v).toLocaleString("en-CA")} MW`);
const pct = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "n/a" : `${(v * 100).toFixed(1)}%`);
const toSec = (s: string) => Date.parse(s) / 1000;
const sum = (a: (number | null)[]) => a.reduce<number>((s, v) => s + (v ?? 0), 0);
const unitName = (u: { station: string; unit: number | null; id: string }) =>
  u.unit == null ? u.id : `${u.station} ${u.unit}`;
const byStation = <T extends { station: string; unit: number | null }>(us: T[]) => {
  const names = [...ORDER, ...[...new Set(us.map((u) => u.station))].filter((s) => !ORDER.includes(s))];
  return names
    .map((s) => [s, us.filter((u) => u.station === s).sort((a, b) => (a.unit ?? 0) - (b.unit ?? 0))] as const)
    .filter(([, list]) => list.length);
};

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
    $("stamp").textContent = "No tracker data published yet. Check back in an hour.";
    return;
  }
  $("stamp").replaceChildren(
    el("span", `Latest hour in the data: ended ${fmtTime(latest.last_hour_end_utc)}`), el("br"),
    el("span", `Page data refreshed: ${fmtTime(latest.generated_utc)}`), el("br"),
    el("span", "Source: IESO public reports. Times in Toronto local time."), el("br"),
    el("span", latest.units.some((u: Unit) => u.ref_basis === "official_carried")
      ? `* Official ratings: IAEA PRIS, newest published year (2025) reused for ${new Date(latest.last_hour_end_utc).getUTCFullYear()}. Checked ${latest.ratings_source.retrieved}.`
      : `Official ratings: IAEA PRIS. Checked ${latest.ratings_source.retrieved}.`),
  );
  const tabs = $("pick");
  ["All", ...byStation(latest.units).map(([s]) => s)].forEach((s) => {
    const b = el("button", s === "All" ? "All stations" : s, "btn") as HTMLButtonElement;
    b.setAttribute("aria-pressed", String(s === pick));
    b.addEventListener("click", () => {
      pick = s;
      tabs.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      renderCharts();
    });
    tabs.append(b);
  });
  renderFleet();
  renderStations();
  renderCharts();
}

// ---------------------------------------------------------------- now

function card(label: string, big: string, sub: string, color?: string) {
  const c = el("div", undefined, "card");
  const b = el("div", big, "big");
  if (color) b.style.color = color;
  c.append(el("div", label, "label"), b, el("div", sub, "sub"));
  return c;
}

function weekFactors(us: Unit[]) {
  let out = 0, cap = 0, ref = 0;
  for (const u of us) {
    u.output.forEach((o, i) => {
      if (o == null) return;
      out += o; cap += u.capability[i] ?? 0; ref += u.ref_mw;
    });
  }
  return { cf: ref ? out / ref : NaN, avail: ref ? cap / ref : NaN };
}

function renderFleet() {
  const us: Unit[] = latest.units;
  const now = sum(us.map((u) => u.now_mw));
  const online = us.filter((u) => u.status === "online" || u.status === "reduced").length;
  const ref = sum(us.map((u) => u.ref_mw));
  const w = weekFactors(us);
  $("fleet").replaceChildren(
    card("Nuclear now", fmtMW(now), `Out of ${fmtMW(ref)} if every unit ran at its official rating`, C.Bruce),
    card("Units running", `${online} of ${us.length}`, "Units with capability above 0 in the latest hour"),
    card("Capacity factor, last 7 days", pct(w.cf), "Output ÷ (official rating × hours), whole fleet"),
    card("Availability, last 7 days", pct(w.avail), "Capability ÷ (official rating × hours), whole fleet"),
  );
}

function renderStations() {
  const box = $("stations");
  box.replaceChildren();
  for (const [station, us] of byStation(latest.units as Unit[])) {
    const now = sum(us.map((u) => u.now_mw));
    const w = weekFactors(us);
    const h = el("h2", station);
    h.style.borderLeft = `6px solid ${C[station] ?? C.Fleet}`;
    h.style.paddingLeft = "0.6rem";
    const p = el("p", `${fmtMW(now)} now. Last 7 days: capacity factor ${pct(w.cf)}, availability ${pct(w.avail)}.`, "muted");
    const grid = el("div", undefined, "cards");
    for (const u of us) {
      const st = STATUS[u.status] ?? STATUS.no_data;
      const c = el("div", undefined, "card");
      c.style.borderTop = `4px solid ${st.color}`;
      const big = el("div", fmtMW(u.now_mw), "big");
      const label = el("div", st.label, "label");
      label.style.color = st.color;
      let since = "";
      if (u.status_whole_window) since = "For at least the last 7 days";
      else if (u.status_since_utc) since = `Since ${fmtTime(u.status_since_utc)}`;
      const rated = u.ref_basis === "ieso_max"
        ? `Rating ${fmtMW(u.ref_mw)} (IESO max, no official figure)`
        : `Official rating ${fmtMW(u.ref_mw)}${u.ref_basis === "official_carried" ? "*" : ""}`;
      c.append(
        el("div", unitName(u), "label"), big, label,
        el("div", `Capability ${fmtMW(u.now_cap_mw)} · ${rated}`, "sub"),
        el("div", since, "sub"),
      );
      if (u.ieso_above_rating) {
        c.append(el("div", `IESO has reported capability up to ${fmtMW(u.ieso_max_capability_mw)}, above the official rating. Capacity factor can go over 100%.`, "sub"));
      }
      c.setAttribute("aria-label", `${unitName(u)}: ${st.label}, ${fmtMW(u.now_mw)}. ${since}`);
      grid.append(c);
    }
    box.append(h, p, grid);
  }
}

// ---------------------------------------------------------------- charts

function width(id: string) {
  return Math.max(300, $(id).clientWidth);
}

function xHour(t: number) {
  const d = new Date(t * 1000);
  const hour = Number(d.toLocaleString("en-CA", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }));
  if (hour === 0) return d.toLocaleString("en-CA", { timeZone: TZ, weekday: "short", day: "numeric" });
  return d.toLocaleString("en-US", { timeZone: TZ, hour: "numeric" });
}

function axes(yLabel: string, xValues: (t: number) => string, incrs: number[]): uPlot.Axis[] {
  const base = { stroke: C.axis, grid: { stroke: C.grid, width: 1 }, ticks: { stroke: C.grid, width: 1 }, font: "12px Space Mono" };
  return [
    { ...base, space: 70, incrs, values: (_u, ts) => ts.map(xValues) },
    { ...base, label: yLabel, labelFont: "12px Space Mono", size: 70, values: (_u, vs) => vs.map((v) => v.toLocaleString("en-CA")) },
  ];
}

function renderCharts() {
  charts.forEach((c) => c.destroy());
  charts = [];
  renderWeek();
  if (monthly) renderMonthly();
}

function renderWeek() {
  const all: Unit[] = latest.units;
  const groups = pick === "All"
    ? byStation(all).map(([s, us]) => ({ name: s, us }))
    : byStation(all).filter(([s]) => s === pick).flatMap(([, us]) => us.map((u) => ({ name: unitName(u), us: [u] })));
  const times: string[] = latest.times;
  const xs = times.map(toSec);
  const total = (us: Unit[], key: "output" | "capability") =>
    times.map((_, i) => (us.every((u) => u[key][i] == null) ? null : sum(us.map((u) => u[key][i]))));
  const palette = ["#e3b23c", "#8db4d9", "#8e9a7e", "#d9622b", "#ede6d6", "#6a9f58", "#a89f91", "#c79ad6"];
  const data: (number | null)[][] = [];
  const series: uPlot.Series[] = [{ value: (_u, v) => (v == null ? "" : fmtTime(v * 1000)) }];
  groups.forEach((g, i) => {
    const color = pick === "All" ? C[g.name] ?? palette[i % palette.length] : palette[i % palette.length];
    data.push(total(g.us, "output"), total(g.us, "capability"));
    series.push(
      { label: `${g.name} output`, stroke: color, width: 2, value: (_u, v) => fmtMW(v) },
      { label: `${g.name} capability`, stroke: color, width: 1, dash: [5, 4], value: (_u, v) => fmtMW(v) },
    );
  });
  const opts: uPlot.Options = {
    width: width("week-chart"), height: 340,
    cursor: { points: { size: 7 } },
    scales: { x: { time: true }, y: { range: (_u, _lo, hi) => [0, Math.max(hi * 1.1, 100)] } },
    axes: axes("MW", xHour, [3600 * 6, 3600 * 12, 86400]),
    series,
  };
  charts.push(new uPlot(opts, [xs, ...data] as uPlot.AlignedData, $("week-chart")));

  const t = $("week-table");
  t.replaceChildren();
  const head = el("tr");
  head.append(el("th", "Hour ending (Toronto)"));
  groups.forEach((g) => head.append(el("th", `${g.name} output`), el("th", `${g.name} capability`)));
  t.append(head);
  for (let i = times.length - 1; i >= 0; i--) {
    const r = el("tr");
    r.append(el("td", fmtTime(times[i])));
    data.forEach((col) => r.append(el("td", fmtMW(col[i]))));
    t.append(r);
  }
}

function renderMonthly() {
  const months: string[] = monthly.months;
  const us: MUnit[] = monthly.units;
  const groups = [...byStation(us).map(([s, list]) => ({ name: s, us: list })), { name: "Fleet", us }];
  const cf = (list: MUnit[]) => months.map((_, i) => {
    let out = 0, ref = 0;
    for (const u of list) {
      if (!u.hours[i] || !u.ref_mw[i]) continue;
      out += u.output_mwh[i] ?? 0;
      ref += u.ref_mw[i] * u.hours[i];
    }
    return ref ? (out / ref) * 100 : null;
  });
  const cols = groups.map((g) => cf(g.us));
  // middle of each month, so points sit inside their month
  const xs = months.map((m) => Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 1, 15) / 1000);
  const fmtMonth = (t: number) => new Date(t * 1000).toLocaleString("en-CA", { timeZone: "UTC", month: "short", year: "numeric" });
  const opts: uPlot.Options = {
    width: width("month-chart"), height: 320,
    cursor: { points: { size: 7 } },
    scales: { x: { time: true }, y: { range: [0, 110] } },
    axes: axes("Capacity factor %", (t) => new Date(t * 1000).toLocaleString("en-CA", { timeZone: "UTC", year: "numeric" }), [86400 * 365]),
    series: [
      { value: (_u, v) => (v == null ? "" : fmtMonth(v)) },
      ...groups.map((g) => ({
        label: g.name, stroke: C[g.name] ?? C.Fleet, width: g.name === "Fleet" ? 3 : 2,
        value: (_u: uPlot, v: number | null) => (v == null ? "n/a" : `${v.toFixed(1)}%`),
      })),
    ],
  };
  charts.push(new uPlot(opts, [xs, ...cols] as uPlot.AlignedData, $("month-chart")));

  const t = $("month-table");
  t.replaceChildren();
  const head = el("tr");
  head.append(el("th", "Month"));
  groups.forEach((g) => head.append(el("th", `${g.name} capacity factor`)));
  t.append(head);
  for (let i = months.length - 1; i >= 0; i--) {
    const r = el("tr");
    r.append(el("td", months[i] + (i === months.length - 1 ? " (partial)" : "")));
    cols.forEach((c) => r.append(el("td", c[i] == null ? "n/a" : `${c[i]!.toFixed(1)}%`)));
    t.append(r);
  }
}

let resizeTimer = 0;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => latest && renderCharts(), 200);
});

load();
