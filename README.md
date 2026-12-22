# wattheflip
## Ontario Nuclear Tracker

Hourly output and capability for every CANDU unit at Bruce, Darlington and Pickering, from IESO public reports. Page: `/tracker/`.

- `python -m tracker.run` writes `data/tracker/latest.json` (last 7 days, hourly) and `data/tracker/monthly.json` (monthly totals since May 2019, the oldest public IESO month file).
- Runs every hour in the same GitHub Actions job as the forecaster.
- Capacity factor = output ÷ (official net rating × hours). Official ratings are IAEA PRIS reference unit power per year, in `tracker/ratings.py` (sourced and dated; update once a year). The IESO maximum capability is kept as a cross-check and as a flagged fallback. We do not use output ÷ capability, because IESO reports capability as 0 when a unit is off, which hides outages.
- Unit status ("offline", "reduced") is inferred from IESO numbers only. No reasons are guessed.

## Best hour to use power

The 3 hours in a row with the lowest planned share of gas, and the cheapest 3 hours on each Ontario Energy Board price plan, for today and tomorrow. Page: `/best-hour/`.

- `python -m besthour.run` writes `data/besthour/latest.json` and `data/besthour/picks.json` (each day's pick and how it did). Runs in the same hourly job.
- Picks come from the first IESO Adequacy schedule published the day before, so they are never made with hindsight. Picks from before launch are replays and are marked `"ahead": false`.
- Prices and holidays are in `src/data/prices.json`. They expire on the `to` date and the page then hides prices, so update them for each OEB change. Summer Time-of-Use hours are not in yet.
- Tests: `node --test tests/besthour.test.ts`

## Hourly timer

`tools/hourly-timer/` is a small Cloudflare Worker that starts the hourly job on time, because GitHub's own schedule often runs hours late. Setup steps are in its README.
