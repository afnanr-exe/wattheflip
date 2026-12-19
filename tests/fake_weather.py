"""Offline stand-in for Open-Meteo, for smoke tests only. Makes noisy weather that is
loosely tied to real IESO output so the code paths run end to end. NOT real weather."""
import numpy as np
import pandas as pd
from forecaster import config, ieso, weather

_rng = np.random.default_rng(0)


def _make(kind, idx):
    points, variables = weather._which(kind)
    act = ieso.actuals(idx[0].date(), idx[-1].date()).reindex(idx)
    cols = {}
    for p in points:
        if kind == "wind":
            base = (act["wind_cf"].fillna(0.3).to_numpy() ** (1 / 3)) * 12
            ws = np.clip(base + _rng.normal(0, 1.5, len(idx)), 0, None)
            cols[f"{p}__wind_speed_80m"] = ws * 0.95
            cols[f"{p}__wind_speed_120m"] = ws * 1.04
            cols[f"{p}__wind_speed_10m"] = ws * 0.6
            cols[f"{p}__wind_gusts_10m"] = ws * 0.9
            cols[f"{p}__wind_direction_120m"] = _rng.uniform(0, 360, len(idx))
            cols[f"{p}__temperature_2m"] = _rng.normal(8, 10, len(idx))
        else:
            ghi = np.clip(act["solar_cf"].fillna(0).to_numpy() * 900 + _rng.normal(0, 60, len(idx)), 0, None)
            cols[f"{p}__shortwave_radiation"] = ghi
            cols[f"{p}__direct_radiation"] = ghi * 0.6
            cols[f"{p}__diffuse_radiation"] = ghi * 0.4
            cols[f"{p}__cloud_cover"] = _rng.uniform(0, 100, len(idx))
            cols[f"{p}__temperature_2m"] = _rng.normal(8, 10, len(idx))
            cols[f"{p}__snowfall"] = np.zeros(len(idx))
    return pd.DataFrame(cols, index=idx)


def history(kind, start, end):
    idx = pd.date_range(pd.Timestamp(start, tz="UTC"), pd.Timestamp(end, tz="UTC") + pd.Timedelta(hours=23), freq="h")
    return _make(kind, idx)


def live(kind):
    now = pd.Timestamp.now(tz="UTC").floor("h")
    idx = pd.date_range(now - pd.Timedelta(days=1), now + pd.Timedelta(days=3), freq="h")
    df = _make(kind, idx)
    return df.ffill().fillna(5.0)


def install():
    weather.history = history
    weather.live = live
