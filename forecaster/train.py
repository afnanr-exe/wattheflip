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

    curve = fit_curve(w[tr], y[tr]) if kind == "wind" else None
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
        "backtest_by_lead": rows,
        "capacity_mw_latest": float(act[f"{kind}_cap"].dropna().iloc[-1]),
        "note": ("Backtest uses archived short-range weather forecasts for every hour, "
                 "so later forecast hours look a bit better here than they will live. "
                 "The live scoreboard shows the true error by forecast hour."),
    }
    models.save(kind, final, report)
    return report


def main(argv):
    kinds = argv[1:] or ["wind", "solar"]
    for k in kinds:
        train(k)


if __name__ == "__main__":
    main(sys.argv)
