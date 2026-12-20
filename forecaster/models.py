"""Champion / challenger models.

- "regression": ridge linear regression on physics-shaped inputs only. Basically a
  weighted sum you can write on one line. Reliable backup.
- "lightgbm": gradient boosted trees. Basically hundreds of small if-then rules,
  each one fixing the mistakes of the ones before it.

Both are trained on the same first ~2.5 years and scored on the same last 6 months.
The one with the lower test MAE is shown on the site. Models are saved as readable
JSON / text, never as pickle files.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone

import numpy as np
import pandas as pd

from . import config, features

MODEL_NAMES = ("regression", "lightgbm")


# ---------------------------------------------------------------- regression

class Ridge:
    """Ridge regression written out by hand (about 10 lines) so it saves as plain JSON."""

    def __init__(self, cols, alpha=1.0):
        self.cols, self.alpha = list(cols), alpha

    def fit(self, X: pd.DataFrame, y: np.ndarray):
        A = X[self.cols].to_numpy(float)
        self.mean = np.nanmean(A, axis=0)
        self.std = np.nanstd(A, axis=0) + 1e-9
        Z = np.nan_to_num((A - self.mean) / self.std)
        self.intercept = float(np.mean(y))
        n = Z.shape[1]
        self.coef = np.linalg.solve(Z.T @ Z + self.alpha * len(y) * 1e-3 * np.eye(n),
                                    Z.T @ (y - self.intercept))
        return self

    def predict(self, X: pd.DataFrame) -> np.ndarray:
        Z = np.nan_to_num((X[self.cols].to_numpy(float) - self.mean) / self.std)
        return Z @ self.coef + self.intercept

    def to_json(self) -> dict:
        return {"type": "ridge", "alpha": self.alpha, "cols": self.cols,
                "mean": self.mean.tolist(), "std": self.std.tolist(),
                "coef": self.coef.tolist(), "intercept": self.intercept}

    @classmethod
    def from_json(cls, d):
        m = cls(d["cols"], d["alpha"])
        m.mean, m.std = np.array(d["mean"]), np.array(d["std"])
        m.coef, m.intercept = np.array(d["coef"]), d["intercept"]
        return m


# ---------------------------------------------------------------- lightgbm

LGB_PARAMS = dict(objective="regression", learning_rate=0.03, num_leaves=31,
                  min_data_in_leaf=40, feature_fraction=0.8, bagging_fraction=0.8,
                  bagging_freq=1, lambda_l2=1.0, verbose=-1, seed=42, num_threads=2)


def fit_lgbm(X: pd.DataFrame, y: np.ndarray):
    import lightgbm as lgb
    # Hold out the last 10% of the training data to decide when to stop adding trees.
    n = len(X)
    cut = int(n * 0.9)
    dtr = lgb.Dataset(X.iloc[:cut], y[:cut])
    dva = lgb.Dataset(X.iloc[cut:], y[cut:], reference=dtr)
    m = lgb.train(LGB_PARAMS, dtr, num_boost_round=3000, valid_sets=[dva],
                  callbacks=[lgb.early_stopping(100, verbose=False)])
    best = m.best_iteration or 3000
    # Refit on all training data with the chosen number of trees.
    return lgb.train(LGB_PARAMS, lgb.Dataset(X, y), num_boost_round=best)


# ---------------------------------------------------------------- shared

def clean_target(kind: str, X: pd.DataFrame, y: pd.Series):
    ok = y.notna() & X.notna().mean(axis=1).gt(0.8)
    if ok.sum() < 1000:
        raise RuntimeError(f"{kind}: only {int(ok.sum())} usable hours; check weather inputs")
    if kind == "solar":
        ok &= ~pd.Series(features.is_night(X), index=X.index)   # learn daytime only
    return X[ok], y[ok]


def finish(kind: str, X: pd.DataFrame, pred: np.ndarray) -> np.ndarray:
    pred = np.clip(pred, 0, 1)
    if kind == "solar":
        pred = np.where(features.is_night(X), 0.0, pred)
    return pred


def fit_both(kind: str, X: pd.DataFrame, y: pd.Series, lgb_cols: list[str] | None = None) -> dict:
    Xc, yc = clean_target(kind, X, y)
    lgb_X = Xc[lgb_cols] if lgb_cols else Xc
    return {
        "regression": Ridge([c for c in features.LINEAR[kind](Xc) if c in Xc]).fit(Xc, yc.to_numpy()),
        "lightgbm": fit_lgbm(lgb_X, yc.to_numpy()),
    }


def predict(kind: str, model, X: pd.DataFrame) -> np.ndarray:
    cols = model.feature_name() if hasattr(model, "feature_name") else None
    return finish(kind, X, model.predict(X[cols] if cols else X))


def gain_shares(booster) -> dict[str, float]:
    imp = booster.feature_importance("gain")
    tot = float(sum(imp)) or 1.0
    return {n: float(v) / tot for n, v in zip(booster.feature_name(), imp)}


def save(kind: str, models: dict, report: dict):
    config.MODELS.mkdir(parents=True, exist_ok=True)
    (config.MODELS / f"{kind}_regression.json").write_text(
        json.dumps(models["regression"].to_json(), indent=1))
    models["lightgbm"].save_model(str(config.MODELS / f"{kind}_lightgbm.txt"))
    imp = models["lightgbm"].feature_importance("gain")
    names = models["lightgbm"].feature_name()
    top = sorted(zip(names, imp), key=lambda t: -t[1])[:15]
    tot = float(sum(imp)) or 1.0
    report["top_inputs_lightgbm"] = [{"input": n, "share": round(float(v) / tot, 4)} for n, v in top]
    report["saved_utc"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
    (config.MODELS / f"{kind}_report.json").write_text(json.dumps(report, indent=1))


def load(kind: str) -> tuple[dict, dict] | None:
    import lightgbm as lgb
    rj = config.MODELS / f"{kind}_regression.json"
    lt = config.MODELS / f"{kind}_lightgbm.txt"
    rp = config.MODELS / f"{kind}_report.json"
    if not (rj.exists() and lt.exists() and rp.exists()):
        return None
    models = {"regression": Ridge.from_json(json.loads(rj.read_text())),
              "lightgbm": lgb.Booster(model_file=str(lt))}
    return models, json.loads(rp.read_text())
