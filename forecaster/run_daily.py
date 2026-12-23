"""The daily job. Run:  python -m forecaster.run_daily

1. Save IESO's own forecasts (they vanish after about 30 days).
2. Load models (train them first if missing, or if the retrain rule says so).
3. Make our 48 hour forecast from today's 06:00 EST issue time.
4. Score past forecasts against what really happened.
5. Write small JSON files the website reads.
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd

from . import config, features, ieso, models, scoring, train, weather

KINDS = ("wind", "solar")


def _ts(t: pd.Timestamp) -> str:
    return t.strftime("%Y-%m-%dT%H:%MZ")


def _now_est():
    return datetime.now(ieso.EST)


def forecast(kind: str, fitted: dict, report: dict, issue: pd.Timestamp) -> dict:
    w = weather.live(kind)
    X = features.BUILD[kind](w, report.get("power_curve"))
    targets = pd.date_range(issue + pd.Timedelta(hours=1), periods=config.HORIZON_HOURS, freq="h")
    X = X.reindex(targets)
    if X.isna().mean().mean() > 0.2:
        raise RuntimeError(f"{kind}: weather forecast is missing too many hours")
    cap = report["capacity_mw_latest"]
    out = {}
    for name, m in fitted.items():
        try:
            out[name] = models.predict(kind, m, X.ffill().bfill())
        except Exception as e:                       # fall back to the regression
            print(f"[{kind}] {name} failed: {e}")
    shown = report["winner"] if report["winner"] in out else "regression"
    return {
        "kind": kind, "shown_model": shown, "capacity_mw": cap,
        "times": [_ts(t) for t in targets],
        "cf": {n: [round(float(v), 4) for v in p] for n, p in out.items()},
    }


def archive_ours(day: str, issue: pd.Timestamp, fcs: dict):
    p = config.ARCHIVE / "ours" / f"{day}.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    # A forecast made more than 2 hours after its issue time has seen newer weather,
    # so it would not be a fair match. It is shown, but marked late and never scored.
    now = pd.Timestamp.now(tz="UTC")
    late = now > issue + pd.Timedelta(hours=2)
    # made_utc = when the model really ran (issued_utc is the planned 06:00 EST start).
    p.write_text(json.dumps({"issued_utc": _ts(issue), "made_utc": _ts(now.floor("min")), "late": bool(late), **fcs},
                            separators=(",", ":")))


def load_archive(sub: str) -> dict[str, dict]:
    d = config.ARCHIVE / sub
    return {p.stem: json.loads(p.read_text()) for p in sorted(d.glob("*.json"))} if d.exists() else {}


def _pairs(kind: str, day: str, rec: dict, ieso_rec: dict, cap: pd.Series):
    """Our shown forecast and IESO's, as capacity factor, for one issued day."""
    r = rec[kind]
    ts = pd.to_datetime(r["times"], utc=True)
    ours = pd.Series(r["cf"][r["shown_model"]], index=ts, dtype=float)
    per_model = {n: pd.Series(v, index=ts, dtype=float) for n, v in r["cf"].items()}
    ie = ieso_rec.get(kind, {})
    c = cap.reindex(ts).ffill().bfill()
    theirs = pd.Series([ie.get(_ts(t)) for t in ts], index=ts, dtype=float) / c
    return ours, theirs, per_model


def matches(act: pd.DataFrame) -> list[dict]:
    """One 'match' per issued day: our forecast vs IESO's, scored on the hours that
    have happened so far. This is the live score the poll uses."""
    ours_all, ieso_all = load_archive("ours"), load_archive("ieso")
    out = []
    for day, rec in ours_all.items():
        if rec.get("late"):
            continue
        m = {"day": day, "issued_utc": rec["issued_utc"]}
        for kind in KINDS:
            if kind not in rec:
                continue
            y = act[f"{kind}_cf"]
            ours, theirs, _ = _pairs(kind, day, rec, ieso_all.get(day, {}), act[f"{kind}_cap"])
            yy = y.reindex(ours.index)
            ok = yy.notna() & ours.notna() & theirs.notna()
            m[kind] = {
                "hours_scored": int(ok.sum()), "hours_total": len(ours),
                "ours_mae": round(scoring.mae((ours - yy)[ok]), 3) if ok.any() else None,
                "ieso_mae": round(scoring.mae((theirs - yy)[ok]), 3) if ok.any() else None,
            }
        if all(m.get(k, {}).get("ours_mae") is not None for k in KINDS):
            o = np.mean([m[k]["ours_mae"] for k in KINDS])
            i = np.mean([m[k]["ieso_mae"] for k in KINDS])
            m["leader"] = "ours" if o < i else "ieso" if i < o else "tie"
        m["done"] = all(m.get(k, {}).get("hours_scored", 0) == m.get(k, {}).get("hours_total", -1)
                        for k in KINDS)
        out.append(m)
    return out


def last24(act: pd.DataFrame) -> dict | None:
    """Ours vs IESO over the newest 24 hours that can be scored fairly. Each hour uses the
    newest on-time forecast that covers it (late ones saw newer weather, so they never count).
    Normally that is the last 24 hours; if recent forecasts were late, it is an older window,
    so the start and end times are saved for the page to show."""
    ours_all, ieso_all = load_archive("ours"), load_archive("ieso")
    err: dict = {}
    for day, rec in sorted(ours_all.items(), key=lambda x: x[1]["issued_utc"]):
        if rec.get("late") or any(k not in rec for k in KINDS):
            continue
        cols = {}
        for kind in KINDS:
            ours, theirs, _ = _pairs(kind, day, rec, ieso_all.get(day, {}), act[f"{kind}_cap"])
            y = act[f"{kind}_cf"].reindex(ours.index)
            cols[f"{kind}_ours"], cols[f"{kind}_ieso"] = ours - y, theirs - y
        for t, row in pd.DataFrame(cols).dropna().iterrows():
            err[t] = row
    if len(err) < 24:
        return None
    e = pd.DataFrame(err).T.sort_index().iloc[-24:]
    out = {"start_utc": _ts(e.index[0] - pd.Timedelta(hours=1)), "end_utc": _ts(e.index[-1])}
    for who in ("ours", "ieso"):
        out[who] = round(float(np.mean([scoring.mae(e[f"{k}_{who}"]) for k in KINDS])), 3)
    out["leader"] = "ours" if out["ours"] < out["ieso"] else "ieso" if out["ieso"] < out["ours"] else "tie"
    return out


def scoreboard(act: pd.DataFrame) -> dict:
    """By forecast hour 1..48: our forecasts vs IESO's vs 'same hour yesterday'.
    Only finished days (all 48 hours known) count here."""
    ours_all, ieso_all = load_archive("ours"), load_archive("ieso")
    out = {}
    for kind in KINDS:
        y = act[f"{kind}_cf"].dropna()
        series: dict[str, dict] = {}
        days = []
        for day, rec in ours_all.items():
            if kind not in rec or rec.get("late"):
                continue
            ours, theirs, per_model = _pairs(kind, day, rec, ieso_all.get(day, {}), act[f"{kind}_cap"])
            if ours.index[-1] > y.index[-1]:
                continue
            issue = pd.Timestamp(rec["issued_utc"])
            days.append(issue)
            for name, s in [("ours", ours), ("ieso", theirs), *per_model.items()]:
                for t, v in s.items():
                    if not np.isnan(v):
                        series.setdefault(name, {})[(issue, t)] = v
        res = {"days_scored": len(days), "all": {}, "last14": {}}
        if days:
            preds = {}
            for n, v in series.items():
                s = pd.Series(list(v.values()), index=pd.MultiIndex.from_tuples(list(v)), dtype=float)
                preds[n] = s
            issues = pd.DatetimeIndex(days)
            rows = scoring.by_lead(y, issues, preds)
            res["all"] = {"summary": scoring.summary(rows, list(preds)), "by_lead": rows}
            recent = issues[-config.ROLLING_DAYS:]
            rows14 = scoring.by_lead(y, recent, preds)
            res["last14"] = {"summary": scoring.summary(rows14, list(preds)), "by_lead": rows14}
        out[kind] = res
    return out


def needs_retrain(kind: str, report: dict, board: dict) -> bool:
    b = board.get(kind, {})
    if b.get("days_scored", 0) < config.ROLLING_DAYS:
        return False
    live = b["last14"]["summary"].get("ours", {}).get("mae")
    test = report["backtest"][report["winner"]]["mae"]
    return bool(live and live > test * config.RETRAIN_MARGIN)


def past_forecasts(kind: str, times, issue) -> tuple[list, list]:
    """For hours before this forecast: what earlier forecasts (ours and IESO's) said,
    using the newest one issued before each hour. Lets the chart compare all three
    lines on hours that already happened."""
    ours_all, ieso_all = load_archive("ours"), load_archive("ieso")
    o, i = {}, {}
    for day in sorted(set(ours_all) | set(ieso_all)):
        rec = ours_all.get(day)
        if rec and kind in rec and pd.Timestamp(rec["issued_utc"]) < issue:
            r = rec[kind]
            for t, v in zip(r["times"], r["cf"][r["shown_model"]]):
                o[t] = round(v * r["capacity_mw"], 1)
        ie = ieso_all.get(day, {})
        if scoring.issue_time(day) < issue:
            i.update({t: v for t, v in ie.get(kind, {}).items()})
    ts = [_ts(t) for t in times]
    return [o.get(t) for t in ts], [i.get(t) for t in ts]


def write_latest(day, issue, act, fcs, reports, late=False):
    ie_path = config.ARCHIVE / "ieso" / f"{day.isoformat()}.json"
    ie = json.loads(ie_path.read_text()) if ie_path.exists() else {}
    recent = act.loc[issue - pd.Timedelta(hours=48):]
    ours_path = config.ARCHIVE / "ours" / f"{day.isoformat()}.json"
    made = json.loads(ours_path.read_text()).get("made_utc") if ours_path.exists() else None
    latest = {
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "issued_utc": _ts(issue),
        "made_utc": made,
        "ieso_issued_est": ie.get("issued_est"),
        "late": bool(late),
        "kinds": {},
    }
    for kind in KINDS:
        f = fcs[kind]
        cap = f["capacity_mw"]
        shown = f["cf"][f["shown_model"]]
        latest["kinds"][kind] = {
            "capacity_mw": cap,
            "shown_model": f["shown_model"],
            "times": f["times"],
            "ours_mw": [round(v * cap, 1) for v in shown],
            "challenger_mw": {n: [round(x * cap, 1) for x in v]
                              for n, v in f["cf"].items() if n != f["shown_model"]},
            "ieso_mw": [ie.get(kind, {}).get(t) for t in f["times"]],
            "actual_times": [_ts(t) for t in recent.index],
            "actual_mw": [None if np.isnan(v) else round(float(v), 1) for v in recent[f"{kind}_mw"]],
            "past_ours_mw": past_forecasts(kind, recent.index, issue)[0],
            "past_ieso_mw": past_forecasts(kind, recent.index, issue)[1],
            "backtest": reports[kind]["backtest"],
            "backtest_test": reports[kind]["test"],
            "top_inputs": reports[kind].get("top_inputs_lightgbm", [])[:8],
            "trained_utc": reports[kind].get("saved_utc"),
            "weather_model": reports[kind].get("weather_model"),
        }
    (config.DATA / "latest.json").write_text(json.dumps(latest, separators=(",", ":")))


def main(argv):
    """Hourly: refresh actuals and scores. Once a day (first run after 06:00 EST, or
    with --forecast): also make the new 48 h forecast. --train forces retraining.
    --now: replace today's forecast with one issued at the current hour, matched
    against the IESO forecast issued at or before the same hour (a fair, scored match)."""
    force_train = "--train" in argv
    now = _now_est()
    day = now.date() if now.hour >= config.ISSUE_HOUR_EST else now.date() - timedelta(days=1)
    issue = scoring.issue_time(day)
    ours_path = config.ARCHIVE / "ours" / f"{day.isoformat()}.json"
    make_forecast = force_train or "--forecast" in argv or "--now" in argv or not ours_path.exists()

    print("IESO forecasts archived:", ieso.archive_ieso_forecasts())
    if "--now" in argv:
        issue = pd.Timestamp.now(tz="UTC").floor("h")
        fc = ieso.vg_forecast_at(day, now.hour)
        if fc is None:
            raise SystemExit("no IESO forecast issued yet for this hour")
        (config.ARCHIVE / "ieso" / f"{day.isoformat()}.json").write_text(
            json.dumps(fc, separators=(",", ":")))
        print("IESO forecast matched:", fc["issued_est"])
    elif ours_path.exists() and not make_forecast:
        issue = pd.Timestamp(json.loads(ours_path.read_text())["issued_utc"])
    print("issue time (UTC):", issue, "| new forecast:", make_forecast)

    first = min([pd.Timestamp(k).date() for k in load_archive("ours")] + [day - timedelta(days=30)])
    act = ieso.actuals(first - timedelta(days=3), day)
    board = scoreboard(act)

    reports = {}
    if make_forecast:
        fcs = {}
        for kind in KINDS:
            loaded = None if force_train else models.load(kind)
            if loaded is None or needs_retrain(kind, loaded[1], board):
                print(f"[{kind}] training")
                train.train(kind)
                loaded = models.load(kind)
            fitted, report = loaded
            reports[kind] = report
            fcs[kind] = forecast(kind, fitted, report, issue)
        archive_ours(day.isoformat(), issue, fcs)
    else:
        rec = json.loads(ours_path.read_text())
        fcs = {k: rec[k] for k in KINDS}
        for kind in KINDS:
            reports[kind] = json.loads((config.MODELS / f"{kind}_report.json").read_text())

    late = json.loads(ours_path.read_text()).get("late", False)
    write_latest(day, issue, act, fcs, reports, late)
    (config.DATA / "scoreboard.json").write_text(json.dumps(
        {"generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
         "by_lead": scoreboard(act), "matches": matches(act)[-60:], "last24": last24(act)},
        separators=(",", ":")))
    print("done")


if __name__ == "__main__":
    main(sys.argv)
