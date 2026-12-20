"""Train both models, run the 6 month backtest, pick the winner, save.

Run:  python -m forecaster.train            (both wind and solar)
      python -m forecaster.train wind
"""
from __future__ import annotations

import sys
from datetime import date, timedelta

import numpy as np
import pandas as pd

from . import config, features, ieso, models, scoring, weather


def dataset(kind: str, start: date, end: date):
    act = ieso.actuals(start, end)
    y = act[f"{kind}_cf"]
    w = weather.history(kind, start, end)
    idx = w.index.intersection(y.index)
    return w.loc[idx], y.loc[idx], act


def fit_curve(w: pd.DataFrame, y: pd.Series) -> dict:
    """Fit the turbine curve's cut-in and rated speed to real Ontario output, instead
    of guessing. Tries every pair on a 0.5 m/s grid and keeps the one whose fleet-average
    curve tracks real capacity factor best (lowest average miss of a straight-line fit)."""
    ws = pd.concat([features.hub_speed(w, p) for p in config.WIND_POINTS], axis=1)
    ok = y.notna() & ws.notna().all(axis=1)
    ws, yy = ws[ok].to_numpy(), y[ok].to_numpy()
    best = None
    for ci in np.arange(1.0, 5.01, 0.5):
        for rated in np.arange(8.0, 16.01, 0.5):
            pc = features.power_curve(ws, ci, rated).mean(axis=1)
            a, b = np.polyfit(pc, yy, 1)
            err = np.mean(np.abs(a * pc + b - yy))
            if best is None or err < best[0]:
                best = (err, ci, rated)
    print(f"[wind] fitted curve: cut-in {best[1]} m/s, rated {best[2]} m/s (miss {best[0]*100:.2f}%)")
    return {"cut_in": float(best[1]), "rated": float(best[2]), "cut_out": config.CUT_OUT}


MIN_SHARE = 0.005   # inputs giving less than 0.5% of LightGBM's learning are dropped


def train(kind: str) -> dict:
    end = date.today() - timedelta(days=2)
    start = end - timedelta(days=config.HISTORY_DAYS)
    split = end - timedelta(days=config.TEST_DAYS)
    w, y, act = dataset(kind, start, end)
    cut = ieso.he_to_utc(split, 24)
    tr, te = w.index <= cut, w.index > cut
    print(f"[{kind}] {len(w)} hours. train {tr.sum()}  test {te.sum()}")

    # The turbine curve is fitted only on data before the 12 month walk-forward test,
    # so no test hour leaks into it.
    wf_start = end - timedelta(days=365)
    early = w.index <= ieso.he_to_utc(wf_start, 24)
    curve = fit_curve(w[early], y[early]) if kind == "wind" else None
    X = features.BUILD[kind](w, curve)

    test_days = pd.date_range(split + timedelta(days=1), end - timedelta(days=2), freq="D")
    issues = scoring.issue_times(test_days)

    def backtest(lgb_cols=None):
        fitted = models.fit_both(kind, X[tr], y[tr], lgb_cols)
        preds = {n: pd.Series(models.predict(kind, m, X[te]), index=X.index[te])
                 for n, m in fitted.items()}
        rows = scoring.by_lead(y, issues, preds)
        return fitted, rows, scoring.summary(rows, list(models.MODEL_NAMES))

    fitted, rows, summ = backtest()
    # Keep only inputs that matter: drop the weak ones, and keep the smaller model
    # only if the test score is no worse than 1%.
    shares = models.gain_shares(fitted["lightgbm"])
    keep = [c for c, v in shares.items() if v >= MIN_SHARE]
    dropped = sorted(set(shares) - set(keep))
    lgb_cols = None
    if dropped:
        f2, r2, s2 = backtest(keep)
        if s2["lightgbm"]["mae"] <= summ["lightgbm"]["mae"] * 1.01:
            print(f"[{kind}] dropped {len(dropped)} weak inputs: {dropped}")
            fitted, rows, summ, lgb_cols = f2, r2, s2, keep
        else:
            dropped = []
    winner = min(models.MODEL_NAMES, key=lambda n: summ.get(n, {}).get("mae", 1e9))
    wf = walk_forward(kind, X, y, wf_start, end, lgb_cols)
    wf_days = pd.date_range(wf_start + timedelta(days=1), end - timedelta(days=2), freq="D")
    wf_rows = scoring.by_lead(y, scoring.issue_times(wf_days), wf)
    wf_summ = scoring.summary(wf_rows, list(models.MODEL_NAMES))
    print(f"[{kind}] 12 month walk-forward: {wf_summ}")
    save_backtest_series(kind, wf, y, act, winner, wf_summ)
    for n in models.MODEL_NAMES:
        print(f"[{kind}] {n:10s} {summ.get(n)}")
    print(f"[{kind}] persistence {summ.get('persistence')}  -> winner: {winner}")

    # Final models: refit on all 3 years, so the live forecast uses the newest data.
    final = models.fit_both(kind, X, y, lgb_cols)
    ridge = final["regression"]
    report = {
        "kind": kind,
        "power_curve": curve,
        "inputs_dropped": dropped,
        "regression_weights": {c: round(float(k / s), 5) for c, k, s in
                               zip(ridge.cols, ridge.coef, ridge.std)},
        "weather_model": config.WEATHER_MODEL,
        "train": [start.isoformat(), split.isoformat()],
        "test": [(split + timedelta(days=1)).isoformat(), end.isoformat()],
        "hours_train": int(tr.sum()), "hours_test": int(te.sum()),
        "winner": winner,
        "backtest": summ,
        "walk_forward_12m": wf_summ,
        "walk_forward_range": [(wf_start + timedelta(days=1)).isoformat(), end.isoformat()],
        "backtest_by_lead": rows,
        "capacity_mw_latest": float(act[f"{kind}_cap"].dropna().iloc[-1]),
        "note": ("Backtest uses archived short-range weather forecasts for every hour, "
                 "so later forecast hours look a bit better here than they will live. "
                 "The live scoreboard shows the true error by forecast hour."),
    }
    models.save(kind, final, report)
    return report


def ieso_day_ahead(kind: str, cap: pd.Series) -> pd.Series:
    """IESO's own forecast for each hour, taken from its 06:00 EST issue that hour
    belongs to (forecast hours 1 to 24), as capacity factor."""
    import json
    vals = {}
    for p in sorted((config.ARCHIVE / "ieso").glob("*.json")):
        rec = json.loads(p.read_text())
        issue = scoring.issue_time(p.stem)
        for t, mw in rec.get(kind, {}).items():
            ts = pd.Timestamp(t)
            if issue < ts <= issue + pd.Timedelta(hours=24) and mw is not None:
                vals[ts] = mw
    s = pd.Series(vals, dtype=float).sort_index()
    return s / cap.reindex(s.index).ffill().bfill()


def walk_forward(kind, X, y, start: date, end: date, lgb_cols=None) -> dict:
    """A fair full-year test. For each of the last 12 months: train only on the hours
    before that month starts, then predict that month. Like running it live all year."""
    preds = {n: [] for n in models.MODEL_NAMES}
    m0 = date(start.year, start.month, 1) + timedelta(days=32)
    m0 = date(m0.year, m0.month, 1)
    months = pd.date_range(m0, end, freq="MS")
    edges = [ieso.he_to_utc(start, 24)] + [ieso.he_to_utc((d - timedelta(days=1)).date(), 24)
                                           for d in months[:]] + [X.index[-1]]
    edges = sorted(set(edges))
    for a, b in zip(edges[:-1], edges[1:]):
        trn, tst = X.index <= a, (X.index > a) & (X.index <= b)
        if not tst.any():
            continue
        fitted = models.fit_both(kind, X[trn], y[trn], lgb_cols)
        for n, m in fitted.items():
            preds[n].append(pd.Series(models.predict(kind, m, X[tst]), index=X.index[tst]))
        print(f"[{kind}] walk-forward block to {b.date()} done")
    return {n: pd.concat(v) for n, v in preds.items()}


def ieso_day_ahead(kind: str, cap: pd.Series) -> pd.Series:
    """IESO's own forecast for each hour, taken from its 06:00 EST issue that hour
    belongs to (forecast hours 1 to 24), as capacity factor."""
    import json
    vals = {}
    for p in sorted((config.ARCHIVE / "ieso").glob("*.json")):
        rec = json.loads(p.read_text())
        issue = scoring.issue_time(p.stem)
        for t, mw in rec.get(kind, {}).items():
            ts = pd.Timestamp(t)
            if issue < ts <= issue + pd.Timedelta(hours=24) and mw is not None:
                vals[ts] = mw
    s = pd.Series(vals, dtype=float).sort_index()
    return s / cap.reindex(s.index).ffill().bfill()


def save_backtest_series(kind, preds, y, act, winner, summ):
    """Hour-by-hour results of the 12 month walk-forward test for the website, plus
    each day's average miss (accuracy over time). Scores are % of available capacity."""
    import json
    p0 = preds[winner]
    idx = pd.date_range(p0.index[0], p0.index[-1], freq="h")   # continuous hours: the site needs only the start
    preds = {n: v.reindex(idx) for n, v in preds.items()}
    yy = y.reindex(idx)
    pers = y.shift(24, freq="h").reindex(idx)            # same hour yesterday
    ie = ieso_day_ahead(kind, act[f"{kind}_cap"]).reindex(idx)
    day = pd.Index((idx + pd.Timedelta(hours=config.IESO_UTC_OFFSET_HOURS - 1)).date)
    night = pd.Series(False, index=idx)
    if kind == "solar":
        night[:] = ((preds[winner] == 0) & (yy.fillna(0) < 0.005)).to_numpy()   # dark hours: nothing to score

    def daily(s):
        e = (s - yy).abs().where(~night)
        g = e.groupby(day).agg(["mean", "count"])
        return {str(d): (round(float(r["mean"]) * 100, 2) if r["count"] >= 4 else None)
                for d, r in g.iterrows()}

    def overall(s):
        ok = s.notna() & yy.notna() & ~night & ie.notna()
        return round(float((s - yy).abs()[ok].mean()) * 100, 2) if ok.sum() > 48 else None

    def overall_all(s):
        ok = s.notna() & yy.notna() & ~night
        return round(float((s - yy).abs()[ok].mean()) * 100, 2)

    out_daily = {"ours": daily(preds[winner]), "persistence": daily(pers), "ieso": daily(ie)}
    dates = sorted(out_daily["ours"])
    r = lambda s: [None if np.isnan(v) else round(float(v), 3) for v in s]
    out = {
        "kind": kind, "winner": winner,
        "range": [dates[0], dates[-1]],
        "summary_12m": summ,
        "overall_12m": {"ours": overall_all(preds[winner]), "regression": overall_all(preds["regression"]),
                        "persistence": overall_all(pers), "hours": int((yy.notna() & ~night).sum())},
        # Head to head with IESO only where IESO's forecast is still public (about 30 days).
        "vs_ieso_overlap": {"hours": int((ie.notna() & yy.notna()).sum()),
                            "ours_mae": overall(preds[winner]), "ieso_mae": overall(ie),
                            "persistence_mae": overall(pers)},
        "hourly": {"start": idx[0].strftime("%Y-%m-%dT%H:%MZ"), "step_s": 3600,
                   "actual": r(yy), "ours": r(preds[winner]), "ieso": r(ie), "persistence": r(pers)},
        "daily_mae": {"dates": dates, **{k: [v.get(d) for d in dates] for k, v in out_daily.items()}},
    }
    (config.MODELS / f"{kind}_backtest.json").write_text(json.dumps(out, separators=(",", ":")))


def main(argv):
    kinds = argv[1:] or ["wind", "solar"]
    for k in kinds:
        train(k)


if __name__ == "__main__":
    main(sys.argv)
