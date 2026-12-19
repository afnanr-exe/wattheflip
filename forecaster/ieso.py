"""Read IESO public reports.

Sources (all public, https://reports-public.ieso.ca/public/):
- GenOutputCapabilityMonth: hourly output and available capacity per grid-connected
  generator, one CSV per month, back to 2019. Our "actual" values come from here.
- GenOutputCapability: the same for one day (XML). Used for the most recent days.
- VGForecastSummary: IESO's own wind and solar forecast, updated about every hour,
  covering the rest of today plus 2 days. IESO keeps only about 30 days public,
  so we save one version per day in data/forecaster/archive/ieso/.
"""
from __future__ import annotations

import csv
import io
import json
import re
import time
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta, timezone

import pandas as pd
import requests

from . import config

EST = timezone(timedelta(hours=config.IESO_UTC_OFFSET_HOURS))
UA = {"User-Agent": "wattheflip-forecaster (educational, non-commercial)"}


def _get(url: str, retries: int = 8) -> requests.Response:
    """Download with retries. Slow or flaky connections often get cut off halfway
    ("connection reset"), so wait a bit longer each time and try again."""
    for i in range(retries):
        try:
            r = requests.get(url, headers=UA, timeout=(20, 180))
            if r.status_code == 404:
                return r
            r.raise_for_status()
            return r
        except requests.RequestException as e:
            if i == retries - 1:
                raise
            wait = min(5 * (i + 1), 30)
            print(f"IESO download cut off ({e.__class__.__name__}), retry {i + 1} in {wait}s: {url.rsplit('/', 1)[-1]}")
            time.sleep(wait)
    raise RuntimeError("unreachable")


def he_to_utc(day: date, hour_ending: int) -> pd.Timestamp:
    """IESO hour ending h on day d (EST) -> the END of that hour, in UTC."""
    t = datetime(day.year, day.month, day.day, tzinfo=EST) + timedelta(hours=hour_ending)
    return pd.Timestamp(t).tz_convert("UTC")


# ---------------------------------------------------------------- actuals (month CSV)

def _parse_month_csv(text: str) -> pd.DataFrame:
    """Sum wind and solar output and available capacity across Ontario, per hour."""
    sums: dict[tuple[str, int], dict[str, float]] = {}
    for row in csv.reader(io.StringIO(text)):
        if len(row) < 28 or row[2] not in ("WIND", "SOLAR"):
            continue
        fuel = row[2].lower()
        meas = row[3]
        if meas == "Output":
            key = f"{fuel}_mw"
        elif meas == "Available Capacity":
            key = f"{fuel}_cap"
        else:
            continue
        for h in range(24):
            v = row[4 + h].strip()
            if v == "":
                continue
            d = sums.setdefault((row[0], h + 1), {})
            d[key] = d.get(key, 0.0) + float(v)
    return _sums_to_frame(sums)


def _sums_to_frame(sums) -> pd.DataFrame:
    rows = []
    for (day, he), d in sums.items():
        rows.append({"time": he_to_utc(date.fromisoformat(day), he), **d})
    df = pd.DataFrame(rows)
    if df.empty:
        return df
    return df.sort_values("time").set_index("time")


def _dedupe_capacity_rows(text: str) -> str:
    """The month CSV sometimes repeats the same 'Available Capacity' / 'Forecast' line.
    Drop exact duplicate lines so capacity is not counted twice."""
    seen, out = set(), []
    for line in text.splitlines():
        if line in seen and (",Available Capacity," in line or ",Forecast," in line):
            continue
        seen.add(line)
        out.append(line)
    return "\n".join(out)


def month_actuals(year: int, month: int, refresh: bool = False) -> pd.DataFrame:
    config.CACHE.mkdir(parents=True, exist_ok=True)
    name = f"PUB_GenOutputCapabilityMonth_{year}{month:02d}.csv"
    path = config.CACHE / name
    today = date.today()
    recent = (year, month) >= ((today - timedelta(days=40)).year, (today - timedelta(days=40)).month)
    if refresh or recent or not path.exists():
        r = _get(f"{config.IESO}/GenOutputCapabilityMonth/{name}")
        if r.status_code == 404:
            return pd.DataFrame()
        tmp = path.with_suffix(".part")          # only keep complete files
        tmp.write_text(r.text)
        tmp.replace(path)
        print(f"IESO {name} saved")
    return _parse_month_csv(_dedupe_capacity_rows(path.read_text()))


IMO = {"n": "http://www.theIMO.com/schema"}


def day_actuals(day: date) -> pd.DataFrame:
    """Same totals from the daily report. IESO updates it about every hour, so this
    gives near-live actuals for today and yesterday (only hours that have happened)."""
    r = _get(f"{config.IESO}/GenOutputCapability/PUB_GenOutputCapability_{day:%Y%m%d}.xml")
    if r.status_code == 404:
        return pd.DataFrame()
    root = ET.fromstring(r.content)
    sums: dict[tuple[str, int], dict[str, float]] = {}
    for g in root.iterfind(".//n:Generator", IMO):
        fuel = (g.findtext("n:FuelType", namespaces=IMO) or "").lower()
        if fuel not in ("wind", "solar"):
            continue
        out = {int(e.findtext("n:Hour", namespaces=IMO)): e.findtext("n:EnergyMW", namespaces=IMO)
               for e in g.iterfind("n:Outputs/n:Output", IMO)}
        cap = {int(e.findtext("n:Hour", namespaces=IMO)): e.findtext("n:EnergyMW", namespaces=IMO)
               for e in g.iterfind("n:Capacities/n:AvailCapacity", IMO)}
        for he, v in out.items():
            if v is None or v == "":
                continue
            d = sums.setdefault((day.isoformat(), he), {})
            d[f"{fuel}_mw"] = d.get(f"{fuel}_mw", 0.0) + float(v)
            if cap.get(he) not in (None, ""):
                d[f"{fuel}_cap"] = d.get(f"{fuel}_cap", 0.0) + float(cap[he])
    return _sums_to_frame(sums)


def actuals(start: date, end: date, live_days: int = 2) -> pd.DataFrame:
    """Hourly Ontario wind and solar: output MW, available capacity MW, capacity factor.
    Month files for history, plus the hourly-updated daily files for the last `live_days`."""
    frames = []
    y, m = start.year, start.month
    while (y, m) <= (end.year, end.month):
        frames.append(month_actuals(y, m))
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    today = datetime.now(EST).date()
    if end >= today - timedelta(days=live_days):
        for k in range(live_days, -1, -1):
            frames.append(day_actuals(today - timedelta(days=k)))
    df = pd.concat([f for f in frames if not f.empty]).sort_index()
    df = df[~df.index.duplicated(keep="last")]
    lo = he_to_utc(start, 1)
    hi = he_to_utc(max(end, today), 24)
    df = df.loc[lo:hi].copy()
    for fuel in ("wind", "solar"):
        cap = df[f"{fuel}_cap"].where(df[f"{fuel}_cap"] > 0)
        df[f"{fuel}_cf"] = (df[f"{fuel}_mw"] / cap).clip(0, 1.05)
    return df


# ---------------------------------------------------------------- IESO forecast

NS = {"n": "http://www.ieso.ca/schema"}


def parse_vg_forecast(xml_text: str) -> dict:
    """Return the grid-connected (MARKET PARTICIPANT) Ontario total forecast for wind and solar.

    Embedded (distribution-connected) generators are forecast separately by IESO and
    are NOT in our actuals, so we leave them out for a like-for-like comparison."""
    root = ET.fromstring(xml_text.encode())
    stamp = root.findtext(".//n:ForecastTimeStamp", namespaces=NS)
    out = {"issued_est": stamp, "wind": {}, "solar": {}}
    for org in root.iterfind(".//n:OrganizationData", NS):
        if org.findtext("n:OrganizationType", namespaces=NS) != "MARKET PARTICIPANT":
            continue
        for fuel in org.iterfind("n:FuelData", NS):
            ft = fuel.findtext("n:FuelType", namespaces=NS).lower()
            for rd in fuel.iterfind("n:ResourceData", NS):
                if rd.findtext("n:ZoneName", namespaces=NS) != "OntarioTotal":
                    continue
                for ef in rd.iterfind("n:EnergyForecast", NS):
                    d = date.fromisoformat(ef.findtext("n:ForecastDate", namespaces=NS))
                    for iv in ef.iterfind("n:ForecastInterval", NS):
                        he = int(iv.findtext("n:ForecastHour", namespaces=NS))
                        mw = float(iv.findtext("n:MWOutput", namespaces=NS))
                        out[ft][he_to_utc(d, he).strftime("%Y-%m-%dT%H:%MZ")] = mw
    return out


def list_vg_files() -> list[str]:
    html = _get(f"{config.IESO}/VGForecastSummary/").text
    return sorted(set(re.findall(r"PUB_VGForecastSummary_\d{8}(?:_v\d+)?\.xml", html)))


def vg_forecast_at(day: date, issue_hour_est: int, files: list[str] | None = None) -> dict | None:
    """Find the last IESO forecast issued on `day` at or before `issue_hour_est` (EST)."""
    files = files if files is not None else list_vg_files()
    tag = day.strftime("%Y%m%d")
    versions = sorted(
        int(m.group(1)) for f in files
        if (m := re.match(rf"PUB_VGForecastSummary_{tag}_v(\d+)\.xml", f))
    )
    cutoff = datetime(day.year, day.month, day.day, issue_hour_est)
    best = None
    for v in versions:
        r = _get(f"{config.IESO}/VGForecastSummary/PUB_VGForecastSummary_{tag}_v{v}.xml")
        if r.status_code == 404:
            continue
        fc = parse_vg_forecast(r.text)
        if datetime.fromisoformat(fc["issued_est"]) <= cutoff:
            best = fc
        else:
            break
    return best


def archive_ieso_forecasts(days_back: int = 35) -> list[str]:
    """Save one IESO forecast per day (the one issued just before our issue time).
    Skips days already saved. Returns the days written."""
    outdir = config.ARCHIVE / "ieso"
    outdir.mkdir(parents=True, exist_ok=True)
    files = list_vg_files()
    written = []
    today = datetime.now(EST).date()
    for k in range(days_back, -1, -1):
        d = today - timedelta(days=k)
        p = outdir / f"{d.isoformat()}.json"
        if p.exists():
            continue
        if d == today and datetime.now(EST).hour < config.ISSUE_HOUR_EST:
            continue
        fc = vg_forecast_at(d, config.ISSUE_HOUR_EST, files)
        if fc is None:
            continue
        p.write_text(json.dumps(fc, separators=(",", ":")))
        written.append(d.isoformat())
    return written
