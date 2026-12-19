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
    X = features.BUILD[kind](w)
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
    p.write_text(json.dumps({"issued_utc": _ts(issue), **fcs}, separators=(",", ":")))


def load_archive(sub: str) -> dict[str, dict]:
    d = config.ARCHIVE / sub
    return {p.stem: json.loads(p.read_text()) for p in sorted(d.glob("*.json"))} if d.exists() else {}


def scoreboard(act: pd.DataFrame) -> dict:
    """Live scoreboard: our forecasts vs IESO's vs 'same hour yesterday', by forecast hour."""
    ours, theirs = load_archive("ours"), load_archive("ieso")
    out = {}
    for kind in KINDS:
        y = act[f"{kind}_cf"].dropna()
        cap = act[f"{kind}_cap"]
        series: dict[str, dict] = {"ours": {}, "ieso": {}}
        for model in models.MODEL_NAMES:
            series[model] = {}
        days = []
        for day, rec in ours.items():
            if kind not in rec:
                continue
            issue = pd.Timestamp(rec["issued_utc"])
            r = rec[kind]
            ts = pd.to_datetime(r["times"], utc=True)
            if ts[-1] > y.index[-1]:
                continue                              # not all actuals in yet
            days.append(day)
            for n, vals in r["cf"].items():
                for t, v in zip(ts, vals):
                    series.setdefault(n, {})[(issue, t)] = v
            for t, v in zip(ts, r["cf"][r["shown_model"]]):
                series["ours"][(issue, t)] = v
            ie = theirs.get(day, {}).get(kind, {})
            for t in ts:
                mw = ie.get(_ts(t))
                c = cap.get(t, np.nan)
                if mw is not None and c and not np.isnan(c):
                    series["ieso"][(issue, t)] = mw / c
        issues = scoring.issue_times(days)
        preds = {n: pd.Series(v, dtype=float) for n, v in series.items() if v}
        for n, s in preds.items():
            if len(s):
                s.index = pd.MultiIndex.from_tuples(s.index)
        res = {"days_scored": len(days), "all": {}, "last14": {}}
        if days:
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


def main(argv):
    force_train = "--train" in argv
    now = _now_est()
    day = now.date() if now.hour >= config.ISSUE_HOUR_EST else now.date() - timedelta(days=1)
    issue = scoring.issue_time(day)
    print("issue time (UTC):", issue)

    saved = ieso.archive_ieso_forecasts()
    print("IESO forecasts archived:", saved)

    first = min([pd.Timestamp(k).date() for k in load_archive("ours")] + [day - timedelta(days=60)])
    act = ieso.actuals(first - timedelta(days=3), day)
    board = scoreboard(act)

    fcs, reports = {}, {}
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
    board = scoreboard(act)        # rescore (includes nothing new today, but keeps file fresh)

    # IESO's forecast for the same 48 hours, in MW and as capacity factor
    ie = json.loads((config.ARCHIVE / "ieso" / f"{day.isoformat()}.json").read_text()) \
        if (config.ARCHIVE / "ieso" / f"{day.isoformat()}.json").exists() else {}
    recent = act.loc[issue - pd.Timedelta(hours=72):]
    latest = {
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "issued_utc": _ts(issue),
        "ieso_issued_est": ie.get("issued_est"),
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
            "ours_cf": shown,
            "challenger_cf": {n: v for n, v in f["cf"].items() if n != f["shown_model"]},
            "ieso_mw": [ie.get(kind, {}).get(t) for t in f["times"]],
            "recent_times": [_ts(t) for t in recent.index],
            "recent_mw": [None if np.isnan(v) else round(float(v), 1) for v in recent[f"{kind}_mw"]],
            "backtest": reports[kind]["backtest"],
            "trained_utc": reports[kind].get("saved_utc"),
        }
    (config.DATA / "latest.json").write_text(json.dumps(latest, separators=(",", ":")))
    (config.DATA / "scoreboard.json").write_text(json.dumps(board, separators=(",", ":")))
    print("done")


if __name__ == "__main__":
    main(sys.argv)
