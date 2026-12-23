"""Read nuclear rows from IESO's Generator Output and Capability reports.

Sources (public, https://reports-public.ieso.ca/public/):
- GenOutputCapability: one XML per day, refreshed about every hour. Per generator,
  per hour ending (1-24, Eastern Standard Time all year): Output (MW) and
  available capacity (AvailCapacity, MW).
- GenOutputCapabilityMonth: one CSV per month back to May 2019. The same numbers.
  For nuclear units the capacity row is called "Capability".

Checked with real files on 2026-12-19:
- Output and capability are hourly MW, so one hour of output equals that many MWh.
- When a unit is shut down, IESO reports BOTH output and capability as 0.
  So output / capability alone hides outages (it stays near 100%).
"""
from __future__ import annotations

import csv
import io
import re
import time
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import requests

IESO = "https://reports-public.ieso.ca/public"
EST = timezone(timedelta(hours=-5))
UA = {"User-Agent": "wattheflip-tracker (educational, non-commercial)"}
IMO = {"n": "http://www.theIMO.com/schema"}
FIRST_MONTH = (2019, 5)   # oldest month file IESO keeps public (checked 2026-12-19)

ALL = "__ALL__"   # pseudo-generator: total output of every grid-connected generator, all fuels
FUEL = "__FUEL__" # pseudo-generators: total output per fuel, e.g. "__FUEL__HYDRO"

STATIONS = {"BRUCE": "Bruce", "DARLINGTON": "Darlington", "PICKERING": "Pickering"}


def unit_info(gen: str) -> tuple[str, int | None]:
    """'BRUCEA-G4' -> ('Bruce', 4). Unknown names keep their IESO name as the station."""
    m = re.match(r"([A-Z]+?)(?:A|B)?-G(\d+)$", gen)
    if m and m.group(1) in STATIONS:
        return STATIONS[m.group(1)], int(m.group(2))
    return gen.title(), None


def get(url: str, retries: int = 10) -> requests.Response:
    """Download one file. On bad days IESO's server drops about half of all requests
    (seen 2026-12-23), so keep trying, with waits of 3, 6, 12, then 20 seconds."""
    for i in range(retries):
        try:
            r = requests.get(url, headers=UA, timeout=60)
            if r.status_code == 404:
                return r
            r.raise_for_status()
            return r
        except requests.RequestException as e:
            if i == retries - 1:
                raise
            wait = min(20, 2 ** i * 3)
            print(f"IESO download failed ({type(e).__name__}), retry {i + 1} in {wait}s: {url.rsplit('/', 1)[-1]}")
            time.sleep(wait)
    raise RuntimeError("unreachable")


def he_to_utc(day: date, he: int) -> datetime:
    """Hour ending `he` on `day` (EST) -> the END of that hour, in UTC."""
    t = datetime(day.year, day.month, day.day, tzinfo=EST) + timedelta(hours=he)
    return t.astimezone(timezone.utc)


# Hourly series: {generator: {utc_end_time: (output_mw, capability_mw)}}
Series = dict[str, dict[datetime, tuple[float | None, float | None]]]


def parse_day_xml(content: bytes) -> tuple[Series, str | None]:
    root = ET.fromstring(content)
    day = date.fromisoformat(root.findtext(".//n:Date", namespaces=IMO))
    created = root.findtext(".//n:CreatedAt", namespaces=IMO)
    out: Series = {}
    allsum: dict[int, float] = {}
    fuels: dict[str, dict[int, float]] = {}
    for g in root.iterfind(".//n:Generator", IMO):
        fuel = (g.findtext("n:FuelType", namespaces=IMO) or "").upper()
        for e in g.iterfind("n:Outputs/n:Output", IMO):
            v = e.findtext("n:EnergyMW", namespaces=IMO)
            if v not in (None, ""):
                he = int(e.findtext("n:Hour", namespaces=IMO))
                allsum[he] = allsum.get(he, 0.0) + float(v)
                by = fuels.setdefault(fuel, {})
                by[he] = by.get(he, 0.0) + float(v)
        if fuel != "NUCLEAR":
            continue
        name = g.findtext("n:GeneratorName", namespaces=IMO)

        def hours(path: str) -> dict[int, float]:
            res = {}
            for e in g.iterfind(path, IMO):
                v = e.findtext("n:EnergyMW", namespaces=IMO)
                if v not in (None, ""):
                    res[int(e.findtext("n:Hour", namespaces=IMO))] = float(v)
            return res

        o = hours("n:Outputs/n:Output")
        c = hours("n:Capacities/n:AvailCapacity")
        s = out.setdefault(name, {})
        for he in sorted(set(o) | set(c)):
            s[he_to_utc(day, he)] = (o.get(he), c.get(he))
    out[ALL] = {he_to_utc(day, he): (v, None) for he, v in allsum.items()}
    for f, by in fuels.items():
        out[FUEL + f] = {he_to_utc(day, he): (v, None) for he, v in by.items()}
    return out, created


def day_series(day: date) -> tuple[Series, str | None]:
    r = get(f"{IESO}/GenOutputCapability/PUB_GenOutputCapability_{day:%Y%m%d}.xml")
    if r.status_code == 404:
        return {}, None
    return parse_day_xml(r.content)


def parse_month_csv(text: str) -> Series:
    out: Series = {}
    seen = set()
    allsum: dict[datetime, float] = {}
    fuels: dict[str, dict[datetime, float]] = {}
    for row in csv.reader(io.StringIO(text)):
        if len(row) < 28 or row[3] not in ("Output", "Capability", "Available Capacity"):
            continue
        key = (row[0], row[1], row[3])
        if key in seen:          # IESO sometimes repeats a line; count it once
            continue
        seen.add(key)
        if row[3] == "Output":
            d0 = date.fromisoformat(row[0])
            by = fuels.setdefault(row[2].strip().upper(), {})
            for h in range(24):
                v = row[4 + h].strip()
                if v != "":
                    t = he_to_utc(d0, h + 1)
                    allsum[t] = allsum.get(t, 0.0) + float(v)
                    by[t] = by.get(t, 0.0) + float(v)
        if row[2] != "NUCLEAR":
            continue
        if row[3] not in ("Output", "Capability"):
            continue
        idx = 0 if row[3] == "Output" else 1
        d = date.fromisoformat(row[0])
        s = out.setdefault(row[1], {})
        for h in range(24):
            v = row[4 + h].strip()
            if v == "":
                continue
            t = he_to_utc(d, h + 1)
            pair = list(s.get(t, (None, None)))
            pair[idx] = float(v)
            s[t] = (pair[0], pair[1])
    out[ALL] = {t: (v, None) for t, v in allsum.items()}
    for f, by in fuels.items():
        out[FUEL + f] = {t: (v, None) for t, v in by.items()}
    return out


def month_series(year: int, month: int, cache: Path, refresh: bool = False) -> Series:
    """One month of hourly nuclear data. Months that ended over 40 days ago are
    cached on disk and not downloaded again (IESO may still revise recent months)."""
    cache.mkdir(parents=True, exist_ok=True)
    name = f"PUB_GenOutputCapabilityMonth_{year}{month:02d}.csv"
    path = cache / name
    edge = date.today() - timedelta(days=40)
    recent = (year, month) >= (edge.year, edge.month)
    if refresh or recent or not path.exists():
        r = get(f"{IESO}/GenOutputCapabilityMonth/{name}")
        if r.status_code == 404:
            return {}
        path.write_text(r.text)
    return parse_month_csv(path.read_text())
