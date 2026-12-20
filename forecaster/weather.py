"""Weather from Open-Meteo (https://open-meteo.com), CC BY 4.0.

- Live: the Forecast API, next 3 days.
- Training: the Historical Forecast API, which stores past forecasts from the same
  weather model. Training on past forecasts (not on measured weather) means the
  model learns the forecast's typical errors too, so it behaves the same way live.
Both use one pinned model (config.WEATHER_MODEL) so the inputs match.
"""
from __future__ import annotations

import hashlib
import time
from datetime import date, timedelta

import pandas as pd
import requests

from . import config

LIVE = "https://api.open-meteo.com/v1/forecast"
HIST = "https://historical-forecast-api.open-meteo.com/v1/forecast"
PREV = "https://previous-runs-api.open-meteo.com/v1/forecast"
UA = {"User-Agent": "wattheflip-forecaster (educational, non-commercial)"}


def _call(url: str, params: dict) -> list[dict]:
    for i in range(6):
        try:
            r = requests.get(url, params=params, headers=UA, timeout=150)
        except requests.RequestException as e:
            print(f"Open-Meteo network error ({e.__class__.__name__}), retry {i + 1}")
            time.sleep(15 * (i + 1))
            continue
        if r.status_code == 200:
            js = r.json()
            return js if isinstance(js, list) else [js]
        if r.status_code in (429, 500, 502, 503, 504):
            print(f"Open-Meteo {r.status_code}: {r.text[:120]}, retry {i + 1}")
            if "Daily" in r.text:
                raise RuntimeError("Open-Meteo daily limit reached; the next run will resume")
            time.sleep(30 * (i + 1))
            continue
        raise RuntimeError(f"Open-Meteo {r.status_code}: {r.text[:300]}")
    raise RuntimeError("Open-Meteo kept failing; try again later")


def _frame(results: list[dict], names: list[str], variables: list[str]) -> pd.DataFrame:
    cols = {}
    idx = None
    for name, res in zip(names, results):
        h = res["hourly"]
        t = pd.to_datetime(h["time"], utc=True)
        idx = t if idx is None else idx
        for v in variables:
            cols[f"{name}__{v}"] = pd.Series(h.get(v), index=t, dtype="float64")
    return pd.DataFrame(cols, index=idx)


def _params(points: dict, variables: list[str]) -> dict:
    return {
        "latitude": ",".join(str(p[0]) for p in points.values()),
        "longitude": ",".join(str(p[1]) for p in points.values()),
        "hourly": ",".join(variables),
        "models": config.WEATHER_MODEL,
        "timezone": "GMT",
        "wind_speed_unit": "ms",
    }


def live(kind: str) -> pd.DataFrame:
    points, variables = _which(kind)
    variables = variables + _extra(kind)
    p = _params(points, variables) | {"forecast_days": 4, "past_days": 1}
    return _frame(_call(LIVE, p), list(points), variables)


def history(kind: str, start: date, end: date) -> pd.DataFrame:
    """Base inputs plus any extra inputs (downloaded and cached separately)."""
    w = _history(kind, start, end, _which(kind)[1])
    if _extra(kind):
        w = w.join(_history(kind, start, end, _extra(kind)), how="left")
    return w


def _extra(kind: str) -> list[str]:
    import os
    if os.environ.get("FORECASTER_EXTRA", "1") == "0":    # train without the extra inputs
        return []
    return list(config.WIND_EXTRA) if kind == "wind" else []


def _history(kind: str, start: date, end: date, variables: list[str]) -> pd.DataFrame:
    """Past forecasts. Saved per point and per quarter, so a run that stops halfway
    picks up where it left off, and reruns cost no API calls. 4 downloads at a time."""
    from concurrent.futures import ThreadPoolExecutor

    points = _which(kind)[0]
    config.CACHE.mkdir(parents=True, exist_ok=True)
    tag = hashlib.sha1(",".join(variables).encode()).hexdigest()[:6]
    # One month per request: big requests time out on Open-Meteo's archive server.
    quarters = []
    s = date(start.year, start.month, 1)
    while s <= end:
        e = (pd.Timestamp(s) + pd.offsets.MonthEnd(0)).date()
        quarters.append((s, e))
        s = e + timedelta(days=1)

    def cache_path(s, name):
        return config.CACHE / f"wx_{config.WEATHER_MODEL}_{tag}_{kind}_{name}_{s.isoformat()}.csv.gz"

    # Small variable sets: fetch all points of a month in ONE request (far fewer calls).
    if len(variables) <= 2:
        for s, e in quarters:
            if e >= date.today() - timedelta(days=3):
                continue
            todo = {n: pt for n, pt in points.items() if not cache_path(s, n).exists()}
            if not todo:
                continue
            p = _params(todo, variables) | {"start_date": s.isoformat(), "end_date": e.isoformat()}
            df = _frame(_call(HIST, p), list(todo), variables)
            for n in todo:
                df[[c for c in df.columns if c.startswith(f"{n}__")]].to_csv(cache_path(s, n), compression="gzip")
            print(f"weather {kind} extra {s:%Y-%m}: {len(todo)} points in one request")
            time.sleep(2.0)

    def one(job):
        (s, e), (name, pt) = job
        complete = e < date.today() - timedelta(days=3)
        path = config.CACHE / f"wx_{config.WEATHER_MODEL}_{tag}_{kind}_{name}_{s.isoformat()}.csv.gz"
        if path.exists() and complete:
            return s, name, pd.read_csv(path, index_col=0, parse_dates=True), 0
        p = _params({name: pt}, variables) | {"start_date": s.isoformat(),
                                              "end_date": min(e, date.today()).isoformat()}
        df = _frame(_call(HIST, p), [name], variables)
        if complete:
            df.to_csv(path, compression="gzip")
        time.sleep(1.0)       # stay well under Open-Meteo's per-minute limit
        return s, name, df, 1

    jobs = [(q, pt) for q in quarters for pt in points.items()]
    with ThreadPoolExecutor(max_workers=2) as ex:
        results = list(ex.map(one, jobs))
    calls = sum(r[3] for r in results)
    print(f"weather history {kind}: {calls} new requests, {len(jobs) - calls} from cache")
    frames = []
    for s, _ in quarters:
        frames.append(pd.concat([r[2] for r in results if r[0] == s], axis=1))
    df = pd.concat(frames).sort_index()
    df.index = pd.to_datetime(df.index, utc=True)
    return df[~df.index.duplicated(keep="last")]


def previous(kind: str, start: date, end: date, day: int, variables: list[str] | None = None) -> pd.DataFrame:
    """Weather as it was forecast `day` days EARLIER (Open-Meteo Previous Runs API).
    Used only for the honest test: day 1 = from a model run about 24 h older,
    day 2 = about 48 h older. Same column names as history(), so the same features work.
    One request per month with all points; cached."""
    points, base = _which(kind)
    variables = variables or (base + _extra(kind))
    names = [f"{v}_previous_day{day}" for v in variables]
    config.CACHE.mkdir(parents=True, exist_ok=True)
    frames = []
    s = date(start.year, start.month, 1)
    while s <= end:
        e = min((pd.Timestamp(s) + pd.offsets.MonthEnd(0)).date(), end)
        if kind == "wind":       # 12 points: smaller pieces, or the server times out
            e = min(e, s + timedelta(days=9))
        tag = hashlib.sha1(",".join(names).encode()).hexdigest()[:6]
        path = config.CACHE / f"prev_{config.WEATHER_MODEL}_{tag}_{kind}_{s.isoformat()}_{e.isoformat()}.csv.gz"
        if path.exists():
            df = pd.read_csv(path, index_col=0, parse_dates=True)
        else:
            p = _params(points, names) | {"start_date": s.isoformat(), "end_date": e.isoformat()}
            df = _frame(_call(PREV, p), list(points), names)
            df.to_csv(path, compression="gzip")
            print(f"weather previous day{day} {kind} {s:%Y-%m}: one request")
            time.sleep(2.0)
        frames.append(df)
        s = e + timedelta(days=1)
    df = pd.concat(frames).sort_index()
    df.index = pd.to_datetime(df.index, utc=True)
    df.columns = [c.replace(f"_previous_day{day}", "") for c in df.columns]
    return df[~df.index.duplicated(keep="last")]


def _which(kind: str):
    if kind == "wind":
        return config.WIND_POINTS, config.WIND_VARS
    if kind == "solar":
        return config.SOLAR_POINTS, config.SOLAR_VARS
    raise ValueError(kind)
