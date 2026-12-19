"""Check tracker/ratings.py against the source pages, and list any newly published years.

    python -m tracker.check_ratings

Run once a year (PRIS adds a year at a time). Prints mismatches; changes nothing.
"""
import html
import re

import requests

from .ratings import RATINGS, WNA_URL


def page_years(name: str) -> tuple[dict[int, int], str | None]:
    r = requests.get(WNA_URL.format(name=name), timeout=60,
                     headers={"User-Agent": "wattheflip-tracker (educational, non-commercial)"})
    r.raise_for_status()
    t = html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", r.text)))
    net = re.search(r"Capacity Net (\d+) MWe", t)
    t = t[t.find("Reference Unit Power (MWe)"):]
    return {int(y): int(v) for y, v in re.findall(r"\b(20[12]\d) (\d{3}) ", t)}, net and net.group(1)


def main() -> None:
    problems = 0
    for gen, (name, years) in RATINGS.items():
        src, net = page_years(name)
        diffs = {y: (v, src.get(y)) for y, v in years.items() if src.get(y) != v}
        new = {y: v for y, v in src.items() if y > max(years)}
        status = "OK" if not diffs else f"MISMATCH (ours, source): {diffs}"
        print(f"{gen:15} {name:13} net {net} MWe  {status}  {'NEW YEARS: ' + str(new) if new else ''}")
        problems += bool(diffs) + bool(new)
    print("all match" if not problems else f"{problems} unit(s) need attention")


if __name__ == "__main__":
    main()
