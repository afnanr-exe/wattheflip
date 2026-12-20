"""Settings for the forecaster. Everything a reader needs to check is here."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "forecaster"            # small files the website reads (committed)
ARCHIVE = DATA / "archive"                     # daily forecast snapshots (ours + IESO)
MODELS = DATA / "models"                       # model files as readable JSON / text (no pickles)
CACHE = ROOT / ".cache" / "forecaster"         # big raw downloads (NOT committed)

IESO = "https://reports-public.ieso.ca/public"

# IESO reports use hour ending 1..24 in Eastern Standard Time all year (no daylight saving).
# Checked 2026-12-19 with real data: the solar output centre is about hour ending 12.8
# in both June and December 2025. With daylight saving it would shift a full hour in June.
IESO_UTC_OFFSET_HOURS = -5

# Training window (bible section 5): about 3 years, last 6 months held out as the test.
HISTORY_DAYS = 3 * 365
TEST_DAYS = 182

HORIZON_HOURS = 48

# Weather points. These are APPROXIMATE centres of Ontario regions with grid-connected
# wind or solar farms, rounded to 0.1 degree. They are not exact farm sites. The model
# learns how much each point matters, so small position errors cost little accuracy.
WIND_POINTS = {
    "bruce":        (44.1, -81.6),   # Ripley, Underwood, Armow area
    "huron":        (43.6, -81.6),   # Goshen, Zurich, K2 area
    "lambton":      (43.1, -81.8),   # Jericho, Cedar Point, Bornish, Adelaide area
    "chatham_kent": (42.4, -82.2),   # North Kent, Comber, Erieau, Port Alma area
    "essex":        (42.2, -82.7),   # Belle River, Gosfield area
    "norfolk":      (42.8, -80.3),   # Port Burwell, Summerhaven, Grand (Haldimand) area
    "niagara":      (43.0, -79.7),   # West Lincoln, Niagara Region Wind area
    "dufferin":     (44.1, -80.3),   # Amaranth, Grand Valley area
    "kingston":     (44.1, -76.5),   # Wolfe Island, Amherst Island area
    "east":         (45.1, -75.1),   # Crysler and eastern Ontario area
    "northeast":    (45.9, -81.2),   # Henvey Inlet, Manitoulin area
    "sault":        (46.7, -84.4),   # Prince, Goulais, Bow Lake area
}
SOLAR_POINTS = {
    "haldimand": (42.9, -79.9),      # Grand, Nanticoke area
    "kingston":  (44.3, -76.8),      # Kingston, Stone Mills area
    "windsor":   (42.3, -82.9),      # Windsor area
    "grey":      (44.1, -80.6),      # Southgate area
}

# Open-Meteo. Free for non-commercial use, under 10,000 calls a day. Credit: CC BY 4.0.
# We pin one weather model so training data and live data come from the same source.
WEATHER_MODEL = "gem_seamless"       # Environment and Climate Change Canada GEM models
# GEM gives wind at 10, 40, 80 and 120 m (no 100 m level). It has no snow depth, and
# past "snowfall" requests hang on Open-Meteo for recent months (checked 2026-12-20),
# so snow is left out for now.
WIND_VARS = ["wind_speed_80m", "wind_speed_120m", "wind_direction_120m",
             "wind_speed_10m", "wind_gusts_10m", "temperature_2m"]
# Extra wind inputs, saved separately so the older cache stays valid.
# Pressure + temperature give air density (denser cold air = more power at the same speed).
# Humidity + temperature flag icing weather (ice on blades cuts output in Ontario winters).
# Tested Dec 2026 on the 6 month backtest: miss 3.04% -> 3.03% (under 1% better), so they
# are OFF to keep the model lean. Put the two names back to turn them on.
WIND_EXTRA: list[str] = []   # ["surface_pressure", "relative_humidity_2m"]
# For the fair wind test only the hub-height speeds use older weather runs (they drive
# about 90% of the error; the full set would take hours to download).
WIND_PREV_VARS = ["wind_speed_80m", "wind_speed_120m"]
SOLAR_VARS = ["shortwave_radiation", "direct_radiation", "diffuse_radiation",
              "cloud_cover", "temperature_2m"]

# Generic onshore wind turbine shape, in m/s, used only to make a "physics-shaped" feature.
# Basically: no power below cut-in, rising like speed cubed, flat at rated, zero above cut-out.
CUT_IN, RATED, CUT_OUT = 3.0, 12.0, 25.0

# The daily run is issued at this hour (EST). 06:00 EST = 11:00 UTC.
ISSUE_HOUR_EST = 6

# Retrain rule (bible): retrain only if the rolling 14-day error is worse than the backtest.
ROLLING_DAYS = 14
RETRAIN_MARGIN = 1.10    # 10% worse than backtest MAE triggers a retrain
