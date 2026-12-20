"""Turn weather into model inputs ("features").

Kept small and physical on purpose, so each input can be explained in one line."""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import config

# Rough centre of Ontario's grid-connected solar, used only for the sun's position.
SUN_LAT, SUN_LON = 43.5, -80.0


def power_curve(ws, cut_in=config.CUT_IN, rated=config.RATED, cut_out=config.CUT_OUT) -> np.ndarray:
    """Turbine shape scaled 0..1. Basically: 0 below cut-in, grows with the cube of
    speed up to rated, flat at 1, then 0 above cut-out (turbines stop in storms).
    cut_in and rated are FITTED from real Ontario data in train.py (not guessed)."""
    ws = np.asarray(ws, dtype=float)
    frac = (ws ** 3 - cut_in ** 3) / (rated ** 3 - cut_in ** 3)
    out = np.clip(frac, 0, 1)
    out = np.where(ws < cut_in, 0.0, out)
    out = np.where(ws >= cut_out, 0.0, out)
    return np.where(np.isnan(ws), np.nan, out)


def sun_elevation(times: pd.DatetimeIndex, lat=SUN_LAT, lon=SUN_LON) -> np.ndarray:
    """Sun height above the horizon in degrees at the MIDDLE of each hour ending at `times`.
    NOAA's simple formula, good to about 1 degree, which is plenty here."""
    t = times - pd.Timedelta(minutes=30)
    doy = t.dayofyear.values
    hr = t.hour.values + t.minute.values / 60
    g = 2 * np.pi / 365 * (doy - 1 + (hr - 12) / 24)
    decl = (0.006918 - 0.399912 * np.cos(g) + 0.070257 * np.sin(g) - 0.006758 * np.cos(2 * g)
            + 0.000907 * np.sin(2 * g) - 0.002697 * np.cos(3 * g) + 0.00148 * np.sin(3 * g))
    eqt = 229.18 * (0.000075 + 0.001868 * np.cos(g) - 0.032077 * np.sin(g)
                    - 0.014615 * np.cos(2 * g) - 0.040849 * np.sin(2 * g))
    tst = hr * 60 + eqt + 4 * lon            # true solar time, minutes (UTC input)
    ha = np.radians(tst / 4 - 180)
    la = np.radians(lat)
    cosz = np.sin(la) * np.sin(decl) + np.cos(la) * np.cos(decl) * np.cos(ha)
    return np.degrees(np.arcsin(np.clip(cosz, -1, 1)))


def _time_cols(idx: pd.DatetimeIndex) -> pd.DataFrame:
    est = idx + pd.Timedelta(hours=config.IESO_UTC_OFFSET_HOURS)
    h = est.hour.values
    d = est.dayofyear.values
    return pd.DataFrame({
        "hour_sin": np.sin(2 * np.pi * h / 24), "hour_cos": np.cos(2 * np.pi * h / 24),
        "doy_sin": np.sin(2 * np.pi * d / 365.25), "doy_cos": np.cos(2 * np.pi * d / 365.25),
    }, index=idx)


def hub_speed(w: pd.DataFrame, p: str) -> pd.Series:
    """Turbine hubs in Ontario sit roughly 80 to 120 m up. Estimate 100 m speed from
    the 80 m and 120 m values with the usual power-law wind profile."""
    w80, w120 = w[f"{p}__wind_speed_80m"], w[f"{p}__wind_speed_120m"]
    alpha = np.log(w120.clip(lower=0.1) / w80.clip(lower=0.1)) / np.log(120 / 80)
    return w80 * (100 / 80) ** alpha.clip(-0.5, 1.0)


def wind(w: pd.DataFrame, curve: dict | None = None) -> pd.DataFrame:
    curve = curve or {}
    f = {}
    pcs = []
    for p in config.WIND_POINTS:
        ws = hub_speed(w, p)
        pc = power_curve(ws, **curve)
        pcs.append(pc)
        f[f"{p}_pc"] = pc
        f[f"{p}_ws100"] = ws
        f[f"{p}_gust10"] = w[f"{p}__wind_gusts_10m"]
        # wind speed ratio 100 m / 10 m: basically how "stable" the air is (bigger at night)
        f[f"{p}_shear"] = ws / w[f"{p}__wind_speed_10m"].clip(lower=0.5)
        rad = np.radians(w[f"{p}__wind_direction_120m"])
        f[f"{p}_dir_sin"] = np.sin(rad)
        f[f"{p}_dir_cos"] = np.cos(rad)
    f["mean_pc"] = np.nanmean(np.vstack(pcs), axis=0)
    temps = w[[f"{p}__temperature_2m" for p in config.WIND_POINTS]]
    f["mean_temp"] = temps.mean(axis=1)
    if f"{next(iter(config.WIND_POINTS))}__surface_pressure" in w:
        pres = w[[f"{p}__surface_pressure" for p in config.WIND_POINTS]].to_numpy()
        rh = w[[f"{p}__relative_humidity_2m" for p in config.WIND_POINTS]].to_numpy()
        t = temps.to_numpy()
        # Air density from the ideal gas law, relative to the 1.225 kg/m3 standard.
        # Power at a given speed scales with density, so mean_pc_rho = curve x density.
        rho = pres * 100 / (287.05 * (t + 273.15)) / 1.225
        f["density"] = np.nanmean(rho, axis=1)
        f["mean_pc_rho"] = np.nanmean(np.vstack(pcs).T * rho, axis=1)
        # Icing weather: near or below freezing and close to saturated air.
        # Share of the 12 wind regions where that is true right now.
        f["icing_share"] = np.nanmean(((t > -10) & (t < 1) & (rh > 92)).astype(float), axis=1)
    X = pd.DataFrame(f, index=w.index)
    return _drop_empty(X.join(_time_cols(w.index)))


def _drop_empty(X: pd.DataFrame) -> pd.DataFrame:
    """Leave out any input the weather service did not send at all."""
    empty = [c for c in X.columns if X[c].isna().all()]
    if empty:
        print("dropping empty inputs:", empty)
    return X.drop(columns=empty)


# Columns the simple regression is allowed to use (it gets the physics-shaped ones only).
def wind_linear_cols(X: pd.DataFrame) -> list[str]:
    extra = [c for c in ("mean_pc_rho", "icing_share") if c in X.columns]
    return [c for c in X.columns if c.endswith("_pc")] + ["mean_pc", "mean_temp"] + extra


def solar(w: pd.DataFrame, curve: dict | None = None) -> pd.DataFrame:
    f = {}
    elev = sun_elevation(w.index)
    f["sun_elev"] = elev
    f["sun_up"] = np.sin(np.radians(np.clip(elev, 0, 90)))
    for p in config.SOLAR_POINTS:
        f[f"{p}_ghi"] = w[f"{p}__shortwave_radiation"] / 1000
        f[f"{p}_dir"] = w[f"{p}__direct_radiation"] / 1000
        f[f"{p}_dif"] = w[f"{p}__diffuse_radiation"] / 1000
        f[f"{p}_cloud"] = w[f"{p}__cloud_cover"] / 100
        f[f"{p}_temp"] = w[f"{p}__temperature_2m"]
    f["mean_ghi"] = np.mean([f[f"{p}_ghi"] for p in config.SOLAR_POINTS], axis=0)
    X = pd.DataFrame(f, index=w.index)
    return _drop_empty(X.join(_time_cols(w.index)))


def solar_linear_cols(X: pd.DataFrame) -> list[str]:
    return ([c for c in X.columns if c.endswith(("_ghi", "_dir"))]
            + ["sun_up"])


def is_night(X: pd.DataFrame) -> np.ndarray:
    """Solar is forced to zero when the sun is more than 1 degree below the horizon."""
    return X["sun_elev"].values < -1.0


BUILD = {"wind": wind, "solar": solar}
LINEAR = {"wind": wind_linear_cols, "solar": solar_linear_cols}
