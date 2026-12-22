"""Build the tracker's JSON files. Run every hour by GitHub Actions.

    python -m tracker.run

Writes (small files the website reads, committed to the repo):
- data/tracker/latest.json   last 7 days, hourly, per unit, plus status now
- data/tracker/monthly.json  monthly totals per unit since May 2019
- data/tracker/mix.json      all fuels: last 7 days, hourly, plus each fuel's share of the
                             last 12 full months (grid-connected generators only)

Definitions (shown on the page too):
- Reference rating = the unit's official net rating for that year: IAEA PRIS
  "reference unit power" (see tracker/ratings.py, sourced and dated). For years PRIS
  has not published yet, the newest published value is reused (flagged).
  Fallback, only for a unit not in that table: the highest hourly capability IESO
  has reported for it since May 2019 (flagged).
  We also keep that IESO maximum as a cross-check and flag units whose IESO
  capability is more than 2% above the official rating (for example after an uprate).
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
from . import ratings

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


# Fuels shown on the site. Everything else IESO lists (BIOFUEL, OTHER) is added into "other".
MIX = {"NUCLEAR": "nuclear", "HYDRO": "hydro", "GAS": "gas", "WIND": "wind", "SOLAR": "solar"}


def build_mix(fuels: src.Series, times: list[datetime], last: datetime) -> dict:
    """Output by fuel: hourly for `times`, and shares of the 12 full months before `last`'s month."""
    keys = [*MIX.values(), "other"]
    group: dict[str, dict[datetime, float]] = {k: {} for k in keys}
    for f, s in fuels.items():
        by = group[MIX.get(f, "other")]
        for t, (o, _) in s.items():
            if o is not None:
                by[t] = by.get(t, 0.0) + o

    e = last.astimezone(src.EST)
    end = datetime(e.year, e.month, 1, tzinfo=src.EST)
    begin = end.replace(year=end.year - 1)
    # `t` is the END of an hour, so the first hour of a month ends just after midnight.
    mwh = {k: sum(v for t, v in by.items() if begin < t <= end) for k, by in group.items()}
    total = sum(mwh.values())
    return {
        "generated_utc": iso(datetime.now(timezone.utc)),
        "last_hour_end_utc": iso(last),
        "note": "IESO grid-connected generators only: no rooftop solar, no imports. Hourly MW. Hours are Eastern Standard Time, stored as UTC.",
        "year": {"from": begin.strftime("%Y-%m"), "to": (end - timedelta(days=1)).strftime("%Y-%m"),
                 "share": {k: round(v / total, 4) if total else None for k, v in mwh.items()}},
        "times": [iso(t) for t in times],
        "mw": {k: [r0(by.get(t)) for t in times] for k, by in group.items()},
    }


def build(today: date | None = None) -> tuple[dict, dict, dict]:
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

    grid = series.pop(src.ALL, {})
    fuels = {g[len(src.FUEL):]: series.pop(g) for g in list(series) if g.startswith(src.FUEL)}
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
        ieso_max = 0.0
        for t, (o, c) in series[g].items():
            # Month in IESO's own clock (EST): the hour ENDING at t started at t-1h.
            k = (t - timedelta(hours=1)).astimezone(src.EST).strftime("%Y-%m")
            i = idx.get(k)
            if i is None or o is None:
                continue
            out[i] += o
            cap[i] += c or 0.0
            hrs[i] += 1
            ieso_max = max(ieso_max, c or 0.0)
        refs_now[g] = ieso_max
        ref_list, basis_list = [], []
        for k in month_keys:
            mw, basis = ratings.rating(g, int(k[:4]))
            if mw is None:
                mw, basis = ieso_max, "ieso_max"
            ref_list.append(r0(mw))
            basis_list.append(basis)
        station, unit = src.unit_info(g)
        monthly_units.append({
            "id": g, "station": station, "unit": unit,
            "output_mwh": [r0(v) if h else None for v, h in zip(out, hrs)],
            "capability_mwh": [r0(v) if h else None for v, h in zip(cap, hrs)],
            "hours": hrs,
            "ref_mw": ref_list,
            "ref_basis": basis_list,
            "ieso_max_capability_mw": r0(ieso_max),
        })
    monthly = {
        "generated_utc": iso(datetime.now(timezone.utc)),
        "months": month_keys,
        "note": "Months use Eastern Standard Time, as IESO does. The current month is partial.",
        "units": monthly_units,
        "ratings_source": {"name": ratings.SOURCE, "url": ratings.SOURCE_URL, "retrieved": ratings.RETRIEVED},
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
        ieso_max = refs_now[g]
        ref, basis = ratings.rating(g, last.astimezone(src.EST).year)
        if ref is None:
            ref, basis = ieso_max, "ieso_max"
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
            "id": g, "station": station, "unit": unit, "ref_mw": r0(ref), "ref_basis": basis,
            "pris_name": ratings.RATINGS.get(g, (None,))[0],
            "ieso_max_capability_mw": r0(ieso_max),
            "ieso_above_rating": bool(basis != "ieso_max" and ieso_max > 1.02 * ref),
            "status": status, "status_since_utc": iso(since) if since else None,
            "status_whole_window": since == times[0] - timedelta(hours=1),
            "now_mw": r0(now_o), "now_cap_mw": r0(now_c),
            "output": o, "capability": c,
        })
    nuc = [sum(series[g].get(t, (None, None))[0] or 0 for g in gens) for t in times]
    tot = [grid.get(t, (None, None))[0] for t in times]
    latest_share = {
        # Nuclear share of output from all grid-connected generators (IESO-controlled grid).
        # Does not include rooftop solar and other "embedded" generation on local wires.
        "grid_total_mw": [r0(v) for v in tot],
        "nuclear_share": [None if not v else round(n / v, 4) for n, v in zip(nuc, tot)],
    }
    latest = {
        **latest_share,
        "generated_utc": iso(datetime.now(timezone.utc)),
        "ieso_created_est": created,
        "last_hour_end_utc": iso(last),
        "times": [iso(t) for t in times],
        "reduced_below": REDUCED_BELOW,
        "units": units,
        "ratings_source": {"name": ratings.SOURCE, "url": ratings.SOURCE_URL, "retrieved": ratings.RETRIEVED},
    }
    return latest, monthly, build_mix(fuels, times, last)


def main() -> None:
    argparse.ArgumentParser(description=__doc__).parse_args()
    latest, monthly, mix = build()
    DATA.mkdir(parents=True, exist_ok=True)
    (DATA / "latest.json").write_text(json.dumps(latest, separators=(",", ":")))
    (DATA / "monthly.json").write_text(json.dumps(monthly, separators=(",", ":")))
    (DATA / "mix.json").write_text(json.dumps(mix, separators=(",", ":")))
    total = sum(u["now_mw"] or 0 for u in latest["units"])
    print(f"tracker: {len(latest['units'])} units, {total:,} MW at {latest['last_hour_end_utc']}")


if __name__ == "__main__":
    main()
