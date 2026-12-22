"""Draws the dark-mode stars for the home page photo from a real star catalogue.

Usage: python tools/stars/make_stars.py stars.8.json public/photos/clouds-4000.webp src/data/stars.svg
stars.8.json comes from the npm package d3-celestial (BSD-3), built from the Hipparcos catalogue (XHIP).

Scene: the sky over Toronto on the night after the photo was taken (June 27, 2026).
The lens angle is the photo's real one (69 mm equivalent). The photo does not record which way
the camera faced or how it was tilted, so AZIMUTH and HORIZON_ROW are choices, not facts.
Stars only: no Moon or planets. Precession since 2000 (about 0.4 degrees) is ignored.
"""
import json, math, sys
from datetime import datetime, timedelta, timezone

import numpy as np
from PIL import Image, ImageFilter

LAT, LON = 43.7, -79.4                       # Toronto
W, H = 4000, 1880                            # the cropped photo
F = W / 2 / (18 / 69)                        # focal length in pixels
FAINTEST = 7.3                               # magnitude: a camera would catch these, eyes stop near 6
CENTRE_ROW = 1126                            # the full photo's centre, in crop rows
HORIZON_ROW = 2130                           # just under the treetops
NIGHTFALL = datetime(2026, 6, 28, 3, 0, tzinfo=timezone.utc)  # 11 PM June 27 in Toronto
WHEN = NIGHTFALL + timedelta(hours=2)      # 1 AM June 28
AZIMUTH = 186.0                               # degrees from north; see best_view()


def load(path):
    fs = json.load(open(path))["features"]
    ra, dec = np.radians([f["geometry"]["coordinates"] for f in fs]).T
    mag = np.array([f["properties"]["mag"] for f in fs], float)
    bv = np.array([float(f["properties"]["bv"] or 0.6) for f in fs])
    ids = np.array([f["id"] for f in fs])
    return ra, dec, mag, bv, ids


def project(ra, dec, when, azimuth):
    """Sky position -> photo pixel, as a camera pointed at `azimuth` would see it."""
    days = (when - datetime(2000, 1, 1, 12, tzinfo=timezone.utc)).total_seconds() / 86400
    lst = math.radians((280.46062 + 360.98564737 * days + LON) % 360)
    ha, lat = lst - ra, math.radians(LAT)
    up = np.sin(lat) * np.sin(dec) + np.cos(lat) * np.cos(dec) * np.cos(ha)
    north = np.cos(lat) * np.sin(dec) - np.sin(lat) * np.cos(dec) * np.cos(ha)
    east = -np.cos(dec) * np.sin(ha)
    a, tilt = math.radians(azimuth), math.atan((HORIZON_ROW - CENTRE_ROW) / F)
    ahead = north * math.cos(a) + east * math.sin(a)
    right = east * math.cos(a) - north * math.sin(a)
    depth = ahead * math.cos(tilt) + up * math.sin(tilt)
    height = up * math.cos(tilt) - ahead * math.sin(tilt)
    ok = (depth > 0.5) & (up > 0)
    depth = np.where(ok, depth, 1)
    x, y = W / 2 + F * right / depth, CENTRE_ROW - F * height / depth
    return x, y, ok & (x > 6) & (x < W - 6) & (y > 6) & (y < H - 6)


def clear_sky(photo):
    """0 = tree or thick cloud, 1 = open blue sky. Thin cloud lets some light through."""
    s = np.asarray(Image.open(photo).convert("RGB").filter(ImageFilter.GaussianBlur(8))).astype(float)
    clear = np.clip((s[..., 2] - s[..., 0] - 35) / 45, 0, 1)
    clear[s[..., 2] < 165] = 0
    return clear


def best_view(cat, clear):
    """Which way to face, and when that night, to put the brightest stars in the open sky."""
    ra, dec, mag, _, _ = cat
    b = mag < 4.5
    out = []
    for step in range(0, 11):
        when = NIGHTFALL + timedelta(minutes=30 * step)
        for az in range(0, 360, 3):
            x, y, ok = project(ra[b], dec[b], when, az)
            c = clear[y[ok].astype(int), x[ok].astype(int)]
            out.append((float((c * (4.7 - mag[b][ok])).sum()), when.isoformat(), az, int((c > .5).sum())))
    return sorted(out, reverse=True)[:8]


def main(catalogue, photo, out):
    cat, clear = load(catalogue), clear_sky(photo)
    if out == "search":
        print(*best_view(cat, clear), sep="\n")
        return
    ra, dec, mag, bv, ids = cat
    x, y, ok = project(ra, dec, WHEN, AZIMUTH)
    layers = ["", "", ""]                    # bright stars come out first, faint ones last
    n = 0
    for i in np.flatnonzero(ok):
        c = clear[int(y[i]), int(x[i])]
        if c < 0.15 or mag[i] > FAINTEST:
            continue
        m = mag[i]
        r = max(1.7, 9.5 - 1.55 * m) if m < 5 else 1.7
        alpha = min(1, 1.15 - 0.1 * m) * c
        colour = "#cfdcff" if bv[i] < 0.15 else "#f6f5ff" if bv[i] < 0.75 else "#ffeccf" if bv[i] < 1.3 else "#ffd9ae"
        # Naked-eye stars twinkle. Pace and start come from the catalogue number, so reruns match.
        tw = f' class="tw" style="--t:{2.4 + ids[i] % 37 / 10:.1f}s;--d:-{ids[i] % 53 / 10:.1f}s"' if m < 6.5 else ""
        layers[0 if m < 4 else 1 if m < 6.5 else 2] += f'<circle cx="{x[i]:.0f}" cy="{y[i]:.0f}" r="{r:.1f}" fill="{colour}" opacity="{alpha:.2f}"{tw}/>'
        n += 1
        if m < 4.2:
            print("HIP", ids[i], "mag", m, round(x[i]), round(y[i]))
    groups = "".join(f'<g class="l{k}">{body}</g>' for k, body in enumerate(layers, 1))
    with open(out, "w") as f:   # same crop as the photo: centred, bottom edge kept
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" preserveAspectRatio="xMidYMax slice">{groups}</svg>\n')
    print(n, "stars")


main(*sys.argv[1:])
