"""Build the tracker's JSON files. Run every hour by GitHub Actions.

    python -m tracker.run

Writes (small files the website reads, committed to the repo):
- data/tracker/latest.json   last 7 days, hourly, per unit, plus status now
- data/tracker/monthly.json  monthly totals per unit since May 2019

Definitions (shown on the page too):
- Reference rating = the highest hourly capability IESO has reported for that unit
  in all public data since May 2019. One number per unit. It is our stand-in for
  the unit's full rating. It comes only from IESO data, not from a hand-typed table.
  Caveat: if a unit was uprated (for example after a refurbishment), months before
  the uprate look slightly lower than they really were.
- Capacity factor   = output / (reference rating x hours)
- Availability      = capability / (reference rating x hours)
- Status now (inferred from IESO numbers, never from news):
    offline  capability is 0
    reduced  capability is under 90% of the reference rating
    online   otherwise
"""
from __future__ import annotations

import argparse
import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from . import ieso_nuclear as src

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "tracker"
CACHE = ROOT / ".cache" / "tracker"
HOURLY_DAYS = 7
LIVE_DAYS = 2            # today and yesterday come from the hourly-refreshed daily XML
REDUCED_BELOW = 0.90


def merge(into: src.Series, more: src.Series) -> None:
    for gen, s in more.items():
        into.setdefault(gen, {}).update(s)


def months(start: tuple[int, int], end: tuple[int, int]):
    y, m = start
    while (y, m) <= end:
        yield y, m
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%MZ")


def r0(v):
    return None if v is None else round(v)


def build(today: date | None = None) -> tuple[dict, dict]:
    now_est = datetime.now(src.EST)
    today = today or now_est.date()

    series: src.Series = {}
    for y, m in months(src.FIRST_MONTH, (today.year, today.month)):
        merge(series, src.month_series(y, m, CACHE))
    created = None
    for k in range(LIVE_DAYS - 1, -1, -1):
        s, c = src.day_series(today - timedelta(days=k))
        merge(series, s)
        created = c or created

    gens = sorted(series, key=lambda g: (src.unit_info(g)[0], src.unit_info(g)[1] or 0, g))

    # ---------------------------------------------------------------- monthly
    month_keys: list[str] = []
    for y, m in months(src.FIRST_MONTH, (today.year, today.month)):
        month_keys.append(f"{y}-{m:02d}")
    idx = {k: i for i, k in enumerate(month_keys)}
    n = len(month_keys)
    monthly_units = []
    refs_now: dict[str, float] = {}
    for g in gens:
        out = [0.0] * n
        cap = [0.0] * n
        hrs = [0] * n
        ref = 0.0
        for t, (o, c) in series[g].items():
            # Month in IESO's own clock (EST): the hour ENDING at t started at t-1h.
            k = (t - timedelta(hours=1)).astimezone(src.EST).strftime("%Y-%m")
            i = idx.get(k)
            if i is None or o is None:
                continue
            out[i] += o
            cap[i] += c or 0.0
            hrs[i] += 1
            ref = max(ref, c or 0.0)
        refs_now[g] = ref
        station, unit = src.unit_info(g)
        monthly_units.append({
            "id": g, "station": station, "unit": unit,
            "output_mwh": [r0(v) if h else None for v, h in zip(out, hrs)],
            "capability_mwh": [r0(v) if h else None for v, h in zip(cap, hrs)],
            "hours": hrs,
            "ref_mw": r0(ref),
        })
    monthly = {
        "generated_utc": iso(datetime.now(timezone.utc)),
        "months": month_keys,
        "note": "Months use Eastern Standard Time, as IESO does. The current month is partial.",
        "units": monthly_units,
    }

    # ---------------------------------------------------------------- hourly, last 7 days
    all_times = sorted({t for g in gens for t, (o, _) in series[g].items() if o is not None})
    last = all_times[-1]
    start = last - timedelta(hours=HOURLY_DAYS * 24 - 1)
    times = [start + timedelta(hours=h) for h in range(HOURLY_DAYS * 24)]
    units = []
    for g in gens:
        s = series[g]
        o = [r0(s.get(t, (None, None))[0]) for t in times]
        c = [r0(s.get(t, (None, None))[1]) for t in times]
        if all(v is None for v in o):
            continue          # not in recent reports (for example, a retired unit)
        ref = refs_now[g]
        now_o, now_c = s.get(last, (None, None))
        if now_c is None:
            status = "no_data"
        elif now_c <= 0:
            status = "offline"
        elif ref and now_c < REDUCED_BELOW * ref:
            status = "reduced"
        else:
            status = "online"
        # How long has it been in this state (within the 7-day window)?
        since = None
        for t, cv in zip(reversed(times), reversed(c)):
            st = None if cv is None else ("offline" if cv <= 0 else
                                          "reduced" if ref and cv < REDUCED_BELOW * ref else "online")
            if st != status:
                break
            since = t - timedelta(hours=1)
        station, unit = src.unit_info(g)
        units.append({
            "id": g, "station": station, "unit": unit, "ref_mw": r0(ref),
            "status": status, "status_since_utc": iso(since) if since else None,
            "status_whole_window": since == times[0] - timedelta(hours=1),
            "now_mw": r0(now_o), "now_cap_mw": r0(now_c),
            "output": o, "capability": c,
        })
    latest = {
        "generated_utc": iso(datetime.now(timezone.utc)),
        "ieso_created_est": created,
        "last_hour_end_utc": iso(last),
        "times": [iso(t) for t in times],
        "reduced_below": REDUCED_BELOW,
        "units": units,
    }
    return latest, monthly


def main() -> None:
    argparse.ArgumentParser(description=__doc__).parse_args()
    latest, monthly = build()
    DATA.mkdir(parents=True, exist_ok=True)
    (DATA / "latest.json").write_text(json.dumps(latest, separators=(",", ":")))
    (DATA / "monthly.json").write_text(json.dumps(monthly, separators=(",", ":")))
    total = sum(u["now_mw"] or 0 for u in latest["units"])
    print(f"tracker: {len(latest['units'])} units, {total:,} MW at {latest['last_hour_end_utc']}")


if __name__ == "__main__":
    main()
