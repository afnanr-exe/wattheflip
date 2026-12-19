"""Train both models, run the 6 month backtest, pick the winner, save.

Run:  python -m forecaster.train            (both wind and solar)
      python -m forecaster.train wind
"""
from __future__ import annotations

import sys
from datetime import date, timedelta

import pandas as pd

from . import config, features, ieso, models, scoring, weather


def dataset(kind: str, start: date, end: date):
    act = ieso.actuals(start, end)
    y = act[f"{kind}_cf"]
    w = weather.history(kind, start, end)
    X = features.BUILD[kind](w)
    idx = X.index.intersection(y.index)
    return X.loc[idx], y.loc[idx], act


def train(kind: str) -> dict:
    end = date.today() - timedelta(days=2)
    start = end - timedelta(days=config.HISTORY_DAYS)
    split = end - timedelta(days=config.TEST_DAYS)
    X, y, act = dataset(kind, start, end)
    cut = ieso.he_to_utc(split, 24)
    tr, te = X.index <= cut, X.index > cut
    print(f"[{kind}] {len(X)} hours. train {tr.sum()}  test {te.sum()}")

    fitted = models.fit_both(kind, X[tr], y[tr])
    preds = {n: pd.Series(models.predict(kind, m, X[te]), index=X.index[te])
             for n, m in fitted.items()}

    test_days = pd.date_range(split + timedelta(days=1), end - timedelta(days=2), freq="D")
    issues = scoring.issue_times(test_days)
    rows = scoring.by_lead(y, issues, preds)
    summ = scoring.summary(rows, list(models.MODEL_NAMES))
    winner = min(models.MODEL_NAMES, key=lambda n: summ.get(n, {}).get("mae", 1e9))
    for n in models.MODEL_NAMES:
        print(f"[{kind}] {n:10s} {summ.get(n)}")
    print(f"[{kind}] persistence {summ.get('persistence')}  -> winner: {winner}")

    # Final models: refit on all 3 years, so the live forecast uses the newest data.
    final = models.fit_both(kind, X, y)
    report = {
        "kind": kind,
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
