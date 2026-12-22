"""Best hour to use power. Run every hour by GitHub Actions.

    python -m besthour.run

Source: IESO Adequacy report (Adequacy3), which lists how much of each fuel is scheduled for
every hour of today, and, from about 14:00 EST, of tomorrow. Checked against IESO's
GenOutputbyFuelHourly report (what really ran).

Writes data/besthour/:
- latest.json  gas share of scheduled generation, per hour, for today and tomorrow
- picks.json   one pick per day, and how it did

Definitions (shown on the page too):
- Gas share = scheduled gas MW / scheduled MW from all fuels on the IESO grid.
- Pick      = the 3 hours in a row with the lowest average gas share. Always made from the FIRST
              schedule IESO published the day before, so a late run can't sneak in newer data.
              `ahead` says whether we also saved it before that day began (false = replayed).
- Days are IESO days: midnight to midnight Eastern Standard Time, all year.
"""
from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from tracker.ieso_nuclear import EST, IESO, get

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "besthour"
WINDOW = 3
FIRST_DAY = date(2026, 11, 8)      # first day of the replayed test
MAX_NEW_DAYS = 60


def strip_ns(content: bytes) -> ET.Element:
    root = ET.fromstring(content)
    for e in root.iter():
        e.tag = e.tag.split("}")[-1]
    return root


def parse_schedule(content: bytes) -> dict | None:
    """Scheduled MW by fuel for 24 hours, or None if IESO has not scheduled that day yet."""
    root = strip_ns(content)
    fuels: dict[str, list[float]] = {}
    for res in root.iter("InternalResource"):
        hours = {int(s.findtext("DeliveryHour")): float(s.findtext("EnergyMW") or 0) for s in res.iter("Schedule")}
        if len(hours) == 24:
            fuels[res.findtext("FuelType").lower()] = [hours[h] for h in range(1, 25)]
    # Without these the share would be wrong, so treat the schedule as missing.
    if not {"nuclear", "gas", "hydro", "wind"} <= fuels.keys():
        return None
    total = [sum(v[h] for v in fuels.values()) for h in range(24)]
    if min(total) <= 0:
        return None
    return {
        "day": root.findtext(".//DeliveryDate"),
        "created_est": root.findtext(".//CreatedAt"),
        "gas_share": [round(fuels["gas"][h] / total[h], 4) for h in range(24)],
    }


def schedule(name: str) -> dict | None:
    r = get(f"{IESO}/Adequacy3/{name}")
    return None if r.status_code == 404 else parse_schedule(r.content)


def mean(vals: list[float], start: int) -> float:
    return sum(vals[start:start + WINDOW]) / WINDOW


def best_start(vals: list[float]) -> int:
    """First hour (0-23) of the lowest WINDOW hours in a row. Ties go to the earlier one."""
    return min(range(len(vals) - WINDOW + 1), key=lambda h: (round(mean(vals, h), 6), h))


def day_before_files(index: str, day: date) -> list[str]:
    """Adequacy files for `day` published from noon EST the day before, oldest first."""
    prev = (day - timedelta(days=1)).strftime("%d-%b-%Y")
    text = re.sub(r"<[^>]*>", " ", index)
    rows = re.findall(rf"(PUB_Adequacy3_{day:%Y%m%d}_v(\d+)\.xml)\s+{prev} (\d\d):\d\d", text)
    return [n for n, v, h in sorted(rows, key=lambda x: int(x[1])) if int(h) >= 12]


def make_pick(index: str, day: date, now: datetime) -> dict | None:
    for name in day_before_files(index, day):
        s = schedule(name)
        if s:
            b = best_start(s["gas_share"])
            midnight = datetime(day.year, day.month, day.day, tzinfo=EST)
            return {"day": day.isoformat(), "start": b, "planned": round(mean(s["gas_share"], b), 4),
                    "schedule_est": s["created_est"], "ahead": now < midnight}
    return None


def actual_shares() -> dict[str, list[float]]:
    """Real gas share per hour, for each finished day this year (plus last year in January)."""
    today = datetime.now(EST).date()
    years = {today.year, (today - timedelta(days=31)).year}
    out: dict[str, list[float]] = {}
    for y in sorted(years):
        r = get(f"{IESO}/GenOutputbyFuelHourly/PUB_GenOutputbyFuelHourly_{y}.xml")
        if r.status_code == 404:
            continue
        for d in strip_ns(r.content).iter("DailyData"):
            hours = {}
            for h in d.iter("HourlyData"):
                mw = {f.findtext("Fuel"): float(f.findtext(".//Output") or 0) for f in h.iter("FuelTotal")}
                if sum(mw.values()) > 0 and "GAS" in mw:
                    hours[int(h.findtext("Hour"))] = mw["GAS"] / sum(mw.values())
            if len(hours) == 24:
                out[d.findtext("Day")] = [hours[h] for h in range(1, 25)]
    return out


def score(pick: dict, real: list[float]) -> None:
    pick["real"] = round(mean(real, pick["start"]), 4)
    pick["day_avg"] = round(sum(real) / 24, 4)
    pick["best"] = round(mean(real, best_start(real)), 4)


def main() -> None:
    now = datetime.now(EST)
    today = now.date()
    DATA.mkdir(parents=True, exist_ok=True)

    days = [s for k in (0, 1) if (s := schedule(f"PUB_Adequacy3_{today + timedelta(days=k):%Y%m%d}.xml"))]
    path = DATA / "picks.json"
    picks = {p["day"]: p for p in json.loads(path.read_text())["picks"]} if path.exists() else {}

    last = today + timedelta(days=1 if len(days) and days[-1]["day"] > today.isoformat() else 0)
    want = [FIRST_DAY + timedelta(days=i) for i in range((last - FIRST_DAY).days + 1)]
    missing = [d for d in want if d.isoformat() not in picks][-MAX_NEW_DAYS:]
    if missing:
        index = get(f"{IESO}/Adequacy3/").text
        for d in missing:
            p = make_pick(index, d, now)
            if p:
                picks[p["day"]] = p
    if any("real" not in p and p["day"] < today.isoformat() for p in picks.values()):
        real = actual_shares()
        for p in picks.values():
            if "real" not in p and p["day"] in real:
                score(p, real[p["day"]])

    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
    ordered = [picks[k] for k in sorted(picks)]
    path.write_text(json.dumps({"window_hours": WINDOW, "picks": ordered}, indent=0))
    for s in days:
        s["pick_start"] = picks.get(s["day"], {}).get("start")
    (DATA / "latest.json").write_text(json.dumps(
        {"generated_utc": stamp, "window_hours": WINDOW, "days": days}, separators=(",", ":")))
    done = [p for p in ordered if "real" in p]
    print(f"best hour: {len(days)} day(s) of schedule, {len(ordered)} picks, "
          f"{sum(p['real'] < p['day_avg'] for p in done)} of {len(done)} beat the day's average")


if __name__ == "__main__":
    main()
