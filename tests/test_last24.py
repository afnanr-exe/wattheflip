"""The 24 hour score that picks the Call it drawing. Run: python -m pytest tests/test_last24.py"""
import pandas as pd

from forecaster import run_daily as rd

T0 = pd.Timestamp("2026-12-01T11:00Z")


def _rec(start, ours, late=False):
    times = [rd._ts(start + pd.Timedelta(hours=h)) for h in range(1, 49)]
    kind = {"times": times, "shown_model": "m", "cf": {"m": [ours] * 48}}
    return {"issued_utc": rd._ts(start), "late": late, "wind": kind, "solar": kind}


def _setup(monkeypatch, ours, hours):
    idx = pd.date_range(T0, periods=hours + 1, freq="h")
    act = pd.DataFrame({f"{k}_{c}": v for k in rd.KINDS for c, v in (("cf", 0.5), ("cap", 100.0))}, index=idx)
    # The IESO is always 10 points off.
    ieso = {d: {k: {t: 60.0 for t in r["wind"]["times"]} for k in rd.KINDS} for d, r in ours.items()}
    monkeypatch.setattr(rd, "load_archive", lambda who: ours if who == "ours" else ieso)
    return rd.last24(act)


def test_newest_on_time_forecast_wins(monkeypatch):
    day = pd.Timedelta(days=1)
    r = _setup(monkeypatch, {"a": _rec(T0, 0.9), "b": _rec(T0 + day, 0.55)}, 48)
    assert (r["ours"], r["ieso"], r["leader"]) == (5.0, 10.0, "ours")
    assert r["start_utc"] == rd._ts(T0 + day) and r["end_utc"] == rd._ts(T0 + 2 * day)


def test_late_forecast_never_counts(monkeypatch):
    day = pd.Timedelta(days=1)
    r = _setup(monkeypatch, {"a": _rec(T0, 0.9), "b": _rec(T0 + day, 0.5, late=True)}, 60)
    assert r["leader"] == "ieso" and r["end_utc"] == rd._ts(T0 + 2 * day)   # stops where the on-time one ends


def test_too_few_hours(monkeypatch):
    assert _setup(monkeypatch, {"a": _rec(T0, 0.5)}, 20) is None
