# wattheflip
## Ontario Nuclear Tracker

Hourly output and capability for every CANDU unit at Bruce, Darlington and Pickering, from IESO public reports. Page: `/tracker/`.

- `python -m tracker.run` writes `data/tracker/latest.json` (last 7 days, hourly) and `data/tracker/monthly.json` (monthly totals since May 2019, the oldest public IESO month file).
- Runs every hour in the same GitHub Actions job as the forecaster.
- Capacity factor = output ÷ (official net rating × hours). Official ratings are IAEA PRIS reference unit power per year, in `tracker/ratings.py` (sourced and dated; update once a year). The IESO maximum capability is kept as a cross-check and as a flagged fallback. We do not use output ÷ capability, because IESO reports capability as 0 when a unit is off, which hides outages.
- Unit status ("offline", "reduced") is inferred from IESO numbers only. No reasons are guessed.
