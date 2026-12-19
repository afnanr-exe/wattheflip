"""Official net ratings per unit: IAEA PRIS "Reference Unit Power" (net MWe), by year.

Why: capacity factor is normally output / (net rating x hours). The IAEA uses this
reference unit power for its own load factor numbers, so it is the standard choice.

Source: IAEA Power Reactor Information System (PRIS), https://pris.iaea.org/PRIS/home.aspx
Read on 2026-12-19 through the World Nuclear Association reactor database, which
republishes PRIS operating details, e.g.
https://world-nuclear.org/nuclear-reactor-database/details/DARLINGTON-1
(pris.iaea.org redirected to a new site that we could not read directly.)
Verified 2026-12-19 against the raw pages with `python -m tracker.check_ratings`: all match.

PRIS publishes one value per year. The newest year published is 2025.
For later years we use the newest published value and flag it on the page.
If a generator is not in this table, the tracker falls back to the highest hourly
capability IESO has reported for it, and flags that too.

Update this table once a year when PRIS adds the new year. Never type in a number
that you did not read from the source.
"""
RETRIEVED = "2026-12-19"
SOURCE = "IAEA PRIS reference unit power (net), via the World Nuclear Association reactor database"
SOURCE_URL = "https://pris.iaea.org/PRIS/home.aspx"
WNA_URL = "https://world-nuclear.org/nuclear-reactor-database/details/{name}"


def _flat(v: int, first: int = 2018, last: int = 2025) -> dict[int, int]:
    return {y: v for y in range(first, last + 1)}


# IESO generator name -> (PRIS reactor name, {year: net MWe})
RATINGS: dict[str, tuple[str, dict[int, int]]] = {
    "BRUCEA-G1": ("BRUCE-1", {2018: 760, 2019: 760, 2020: 774, 2021: 774, 2022: 774,
                              2023: 811, 2024: 816, 2025: 816}),
    "BRUCEA-G2": ("BRUCE-2", {2018: 760, 2019: 760, 2020: 777, 2021: 777, 2022: 777,
                              2023: 777, 2024: 817, 2025: 817}),
    "BRUCEA-G3": ("BRUCE-3", {2018: 750, 2019: 750, **_flat(770, 2020)}),
    "BRUCEA-G4": ("BRUCE-4", {2018: 750, 2019: 750, 2020: 769, 2021: 769, 2022: 769,
                              2023: 807, 2024: 807, 2025: 807}),
    "BRUCEB-G5": ("BRUCE-5", _flat(817)),
    "BRUCEB-G6": ("BRUCE-6", _flat(817)),
    "BRUCEB-G7": ("BRUCE-7", _flat(817)),
    "BRUCEB-G8": ("BRUCE-8", _flat(817)),
    "DARLINGTON-G1": ("DARLINGTON-1", _flat(878)),
    "DARLINGTON-G2": ("DARLINGTON-2", _flat(878)),
    "DARLINGTON-G3": ("DARLINGTON-3", _flat(878)),
    "DARLINGTON-G4": ("DARLINGTON-4", _flat(878)),
    # Pickering 1 and 4: permanent shutdown in PRIS (1 Oct 2024 and 31 Dec 2024).
    "PICKERINGA-G1": ("PICKERING-1", _flat(515, 2018, 2024)),
    "PICKERINGA-G4": ("PICKERING-4", _flat(515, 2018, 2024)),
    "PICKERINGB-G5": ("PICKERING-5", _flat(516)),
    "PICKERINGB-G6": ("PICKERING-6", _flat(516)),
    "PICKERINGB-G7": ("PICKERING-7", _flat(516)),
    "PICKERINGB-G8": ("PICKERING-8", _flat(516)),
}


def rating(gen: str, year: int) -> tuple[float | None, str]:
    """Return (net MW, basis). basis is 'official', 'official_carried' (newest
    published year reused) or 'none' (not in the table)."""
    if gen not in RATINGS:
        return None, "none"
    years = RATINGS[gen][1]
    if year in years:
        return float(years[year]), "official"
    newest = max(years)
    if year > newest:
        return float(years[newest]), "official_carried"
    return float(years[min(years)]), "official_carried"
