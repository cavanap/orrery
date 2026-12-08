"""Modelled (Keplerian) orbits from JPL's published mean elements.

Source: JPL Solar System Dynamics, "Approximate Positions of the Planets", Table 1
(https://ssd.jpl.nasa.gov/planets/approx_pos.html): elements at J2000 and their rates per Julian
century, referenced to the J2000 ecliptic and equinox, fitted for 1800-2050. Beyond 2050 the same
linear rates are extrapolated; the elements change slowly enough that the drawn ellipses are not
visibly affected over the slider's range. The ellipses are 3D: each is tilted by its inclination
about its line of nodes. They show orbit *shape and orientation*; planet positions still come from
the JPL ephemeris (app/ephemeris.py).
"""
from __future__ import annotations

import math
from datetime import date

import numpy as np

from app.planets import SOURCE as SPIN_SOURCE
from app.planets import spin

J2000_JD = 2451545.0

# name: (a au, e, I deg, L deg, long. perihelion deg, long. node deg), then rates per century
ELEMENTS: dict[str, tuple[tuple[float, ...], tuple[float, ...]]] = {
    "mercury": ((0.38709927, 0.20563593, 7.00497902, 252.25032350, 77.45779628, 48.33076593),
                (0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081)),
    "venus":   ((0.72333566, 0.00677672, 3.39467605, 181.97909950, 131.60246718, 76.67984255),
                (0.00000390, -0.00004107, -0.00078890, 58517.81538729, 0.00268329, -0.27769418)),
    # Earth-Moon barycentre
    "earth":   ((1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0.0),
                (0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0.0)),
    "mars":    ((1.52371034, 0.09339410, 1.84969142, -4.55343205, -23.94362959, 49.55953891),
                (0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343)),
    "jupiter": ((5.20288700, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909),
                (-0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106)),
    "saturn":  ((9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448),
                (-0.00125060, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794)),
    "uranus":  ((19.18916464, 0.04725744, 0.77263783, 313.23810451, 170.95427630, 74.01692503),
                (-0.00196176, -0.00004397, -0.00242939, 428.48202785, 0.40805281, 0.04240589)),
    "neptune": ((30.06992276, 0.00859048, 1.77004347, -55.12002969, 44.96476227, 131.78422574),
                (0.00026291, 0.00005105, 0.00035372, 218.45945325, -0.32241464, -0.00508664)),
}
SOURCE = "JPL SSD Approximate Positions of the Planets, Table 1 (J2000 elements, fitted 1800-2050)"


def centuries_since_j2000(d: date) -> float:
    jd = d.toordinal() + 1721424.5
    return (jd - J2000_JD) / 36525.0


def elements_at(planet: str, d: date) -> dict[str, float]:
    base, rate = ELEMENTS[planet]
    t = centuries_since_j2000(d)
    a, e, inc, _L, peri, node = (b + r * t for b, r in zip(base, rate))
    return {"a_au": a, "e": e, "i_deg": inc, "perihelion_lon_deg": peri, "node_lon_deg": node}


def _to_ecliptic(el: dict[str, float], xp: np.ndarray, yp: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Rotate orbital-plane coordinates (x' toward perihelion) into the J2000 ecliptic frame."""
    w = math.radians(el["perihelion_lon_deg"] - el["node_lon_deg"])   # argument of perihelion
    O = math.radians(el["node_lon_deg"])
    i = math.radians(el["i_deg"])
    cw, sw, cO, sO, ci, si = math.cos(w), math.sin(w), math.cos(O), math.sin(O), math.cos(i), math.sin(i)
    x = (cw * cO - sw * sO * ci) * xp + (-sw * cO - cw * sO * ci) * yp
    y = (cw * sO + sw * cO * ci) * xp + (-sw * sO + cw * cO * ci) * yp
    z = (sw * si) * xp + (cw * si) * yp
    return x, y, z


def _point(el: dict[str, float], true_anomaly: float) -> list[float]:
    """Ecliptic position (AU) at a given true anomaly on the orbit."""
    a, e = el["a_au"], el["e"]
    r = a * (1 - e * e) / (1 + e * math.cos(true_anomaly))
    x, y, z = _to_ecliptic(el, np.array([r * math.cos(true_anomaly)]), np.array([r * math.sin(true_anomaly)]))
    return [round(float(x[0]), 5), round(float(y[0]), 5), round(float(z[0]), 5)]


def ellipse(planet: str, d: date, n: int = 360) -> dict:
    """Points around the modelled orbit (Sun at one focus) in 3D, plus apsides and nodes.

    Nodes are where the tilted orbit crosses the ecliptic plane: ascending (moving north)
    at true anomaly -w, descending at pi - w, where w is the argument of perihelion.
    """
    el = elements_at(planet, d)
    a, e = el["a_au"], el["e"]
    w = math.radians(el["perihelion_lon_deg"] - el["node_lon_deg"])
    E = np.linspace(0.0, 2 * math.pi, n + 1)           # eccentric anomaly, closed loop
    xp = a * (np.cos(E) - e)
    yp = a * math.sqrt(1 - e * e) * np.sin(E)
    x, y, z = _to_ecliptic(el, xp, yp)
    return {
        **{k: round(v, 8) for k, v in el.items()},
        "arg_perihelion_deg": round(math.degrees(w) % 360, 6),
        "perihelion_au": round(a * (1 - e), 6),
        "aphelion_au": round(a * (1 + e), 6),
        "x": np.round(x, 5).tolist(),
        "y": np.round(y, 5).tolist(),
        "z": np.round(z, 5).tolist(),
        "perihelion": _point(el, 0.0),
        "aphelion": _point(el, math.pi),
        "ascending_node": _point(el, -w),
        "descending_node": _point(el, math.pi - w),
        "spin": spin(planet),
    }


def orbits(d: date, n: int = 360) -> dict:
    return {"date": d.isoformat(), "source": SOURCE, "spin_source": SPIN_SOURCE,
            "planets": {p: ellipse(p, d, n) for p in ELEMENTS}}
