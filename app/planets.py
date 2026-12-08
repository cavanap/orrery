"""Physical rotation data for each planet.

- Rotation period (hours, sidereal; negative = retrograde) and obliquity to orbit (degrees):
  NASA NSSDCA Planetary Fact Sheet, https://nssdc.gsfc.nasa.gov/planetary/factsheet/
- North pole direction (right ascension, declination; ICRF/J2000, degrees): IAU Working Group on
  Cartographic Coordinates and Rotational Elements 2015 report (Archinal et al. 2018), J2000 values;
  slow precession terms are ignored, as they are far below what the display can show. Mars uses the
  IAU 2009 pole instead: the 2015 Mars model carries large periodic terms (over 1.5 degrees in
  declination), so its constant term alone is not the actual pole. Neptune's pole includes the IAU
  periodic term (N = 357.85 deg at J2000). A unit test checks every pole against NASA's obliquity.

The IAU "north" pole is the one on the north side of the invariable plane; spin is then prograde
(counter-clockwise seen from that pole) when the period is positive and retrograde when negative,
which is how Venus and Uranus are described.
"""
from __future__ import annotations

import math

import numpy as np

_OBLIQUITY_J2000 = math.radians(84381.406 / 3600)

SPIN = {
    #          pole RA     pole Dec    period (h)   obliquity (deg)
    "mercury": (281.0103,  61.4155,    1407.6,      0.034),
    "venus":   (272.76,    67.16,     -5832.6,    177.4),
    "earth":   (0.0,       90.0,        23.9345,    23.44),
    "mars":    (317.68143, 52.88650,    24.6229,    25.19),   # IAU 2009 (see note)
    "jupiter": (268.057,   64.495,       9.925,      3.13),
    "saturn":  (40.589,    83.537,      10.656,     26.73),
    "uranus":  (257.311,  -15.175,     -17.24,      97.77),
    "neptune": (299.334,   42.950,      16.11,      28.32),   # incl. IAU periodic term at J2000
}
SOURCE = ("Rotation periods and obliquities: NASA NSSDCA Planetary Fact Sheet; "
          "pole directions: IAU WGCCRE 2015 report (Archinal et al. 2018; Mars from the 2009 report)")


def pole_ecliptic(planet: str) -> list[float]:
    """IAU north pole as a unit vector in the J2000 ecliptic frame."""
    ra, dec = (math.radians(v) for v in SPIN[planet][:2])
    x, y, z = math.cos(dec) * math.cos(ra), math.cos(dec) * math.sin(ra), math.sin(dec)
    c, s = math.cos(_OBLIQUITY_J2000), math.sin(_OBLIQUITY_J2000)
    return [round(x, 6), round(c * y + s * z, 6), round(-s * y + c * z, 6)]


def spin(planet: str) -> dict:
    ra, dec, period_h, obliquity = SPIN[planet]
    return {
        "pole": pole_ecliptic(planet),
        "period_hours": period_h,
        "retrograde": period_h < 0,
        "obliquity_deg": obliquity,
    }


def orbit_normal(i_deg: float, node_deg: float) -> np.ndarray:
    """Unit vector perpendicular to an orbit (direction of orbital angular momentum)."""
    i, O = math.radians(i_deg), math.radians(node_deg)
    return np.array([math.sin(i) * math.sin(O), -math.sin(i) * math.cos(O), math.cos(i)])
