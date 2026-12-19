# wattheflip
## Ontario Nuclear Tracker

Hourly output and capability for every CANDU unit at Bruce, Darlington and Pickering, from IESO public reports. Page: `/tracker/`.

- `python -m tracker.run` writes `data/tracker/latest.json` (last 7 days, hourly) and `data/tracker/monthly.json` (monthly totals since May 2019, the oldest public IESO month file).
- Runs every hour in the same GitHub Actions job as the forecaster.
- Capacity factor = output ÷ (reference rating × hours). The reference rating is the highest hourly capability IESO has reported for that unit since May 2019. We do not use output ÷ capability, because IESO reports capability as 0 when a unit is off, which hides outages.
- Unit status ("offline", "reduced") is inferred from IESO numbers only. No reasons are guessed.
