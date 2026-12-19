"""Error measures. All errors are in % of available capacity, so wind and solar
and different years can be compared fairly."""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import config


def mae(e) -> float:
    e = np.asarray(e, float)
    e = e[~np.isnan(e)]
    return float(np.mean(np.abs(e)) * 100) if len(e) else float("nan")


def rmse(e) -> float:
    e = np.asarray(e, float)
    e = e[~np.isnan(e)]
    return float(np.sqrt(np.mean(e ** 2)) * 100) if len(e) else float("nan")


def skill(model_mae: float, base_mae: float) -> float:
    """Skill score vs a baseline. 0 = no better, 1 = perfect, below 0 = worse."""
    if not base_mae or np.isnan(base_mae):
        return float("nan")
    return 1 - model_mae / base_mae


def issue_time(day) -> pd.Timestamp:
    """06:00 EST on a given date, in UTC."""
    off = pd.Timedelta(hours=config.ISSUE_HOUR_EST - config.IESO_UTC_OFFSET_HOURS)
    return pd.Timestamp(str(day)[:10], tz="UTC") + off


def issue_times(days) -> pd.DatetimeIndex:
    return pd.DatetimeIndex([issue_time(d) for d in days])


def persistence(actual: pd.Series, issue: pd.Timestamp, target: pd.Timestamp) -> float:
    """'Same hour yesterday': the most recent value at the same clock hour that is
    already known when the forecast is made."""
    for back in (24, 48, 72):
        t = target - pd.Timedelta(hours=back)
        if t <= issue:
            return actual.get(t, np.nan)
    return np.nan


def by_lead(actual: pd.Series, issues: pd.DatetimeIndex, preds: dict[str, pd.Series]) -> list[dict]:
    """Error for each forecast hour 1..48, for every named prediction plus the baseline.
    `preds[name]` is indexed by (issue, target) MultiIndex or by target only."""
    rows = []
    for k in range(1, config.HORIZON_HOURS + 1):
        targets = issues + pd.Timedelta(hours=k)
        y = actual.reindex(targets).to_numpy()
        row = {"lead": k}
        base = np.array([persistence(actual, i, t) for i, t in zip(issues, targets)])
        cols = {"persistence": base}
        for name, p in preds.items():
            if isinstance(p.index, pd.MultiIndex):
                v = p.reindex(list(zip(issues, targets))).to_numpy()
            else:
                v = p.reindex(targets).to_numpy()
            cols[name] = v
        # Only score hours where every forecast and the actual exist (fair comparison).
        ok = ~np.isnan(y)
        for v in cols.values():
            ok &= ~np.isnan(v)
        row["n"] = int(ok.sum())
        for name, v in cols.items():
            row[f"{name}_mae"] = round(mae(v[ok] - y[ok]), 3)
            row[f"{name}_rmse"] = round(rmse(v[ok] - y[ok]), 3)
        rows.append(row)
    return rows


def summary(rows: list[dict], names: list[str]) -> dict:
    """Average the per-lead table into one number per forecast (weighted by n)."""
    out = {}
    n = np.array([r["n"] for r in rows], float)
    if n.sum() == 0:
        return out
    for name in names + ["persistence"]:
        m = np.array([r.get(f"{name}_mae", np.nan) for r in rows], float)
        s = np.array([r.get(f"{name}_rmse", np.nan) for r in rows], float)
        ok = ~np.isnan(m) & (n > 0)
        if not ok.any():
            continue
        out[name] = {
            "mae": round(float(np.average(m[ok], weights=n[ok])), 3),
            "rmse": round(float(np.sqrt(np.average(s[ok] ** 2, weights=n[ok]))), 3),
        }
    if "persistence" in out:
        for name in names:
            if name in out:
                out[name]["skill_vs_persistence"] = round(
                    skill(out[name]["mae"], out["persistence"]["mae"]), 3)
    return out
