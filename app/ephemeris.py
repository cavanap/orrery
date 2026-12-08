"""Ephemeris providers, best first.

1. JPL DE440s (1849-2150): baked into the container image, SHA-256 verified at build time.
2. JPL DE421 (1900-2053): bundled in the skyfield-data package, so it works with no download.
3. ERFA plan94/epv00 analytical model (1000-3000): no data file at all. Published maximum
   errors over 1800-2050 are under 90 arcsec of longitude (Saturn worst), invisible at screen scale,
   and no worse than 1.5x that over 1000-3000. Earth is approximated by the Earth-Moon barycentre.
   Not IAU-endorsed; used only when neither JPL file covers the requested dates.

Every provider returns heliocentric positions in the J2000 ecliptic frame, in AU.
"""
from __future__ import annotations

import json
import math
import os
import warnings
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Callable

import erfa
import numpy as np
from skyfield.api import Loader
from skyfield_data import get_skyfield_data_path

warnings.filterwarnings("ignore", category=RuntimeWarning, module="skyfield_data")
warnings.filterwarnings("ignore", category=erfa.ErfaWarning)

PLANETS = ["mercury", "venus", "earth", "mars", "jupiter", "saturn", "uranus", "neptune"]
_SKYFIELD_KEYS = {
    "mercury": "mercury barycenter", "venus": "venus barycenter", "earth": "earth",
    "mars": "mars barycenter", "jupiter": "jupiter barycenter", "saturn": "saturn barycenter",
    "uranus": "uranus barycenter", "neptune": "neptune barycenter",
}
_ERFA_NP = {"mercury": 1, "venus": 2, "earth": 3, "mars": 4, "jupiter": 5, "saturn": 6, "uranus": 7, "neptune": 8}
_JD_ORDINAL_OFFSET = 1721424.5          # date.toordinal() + this = Julian Date at 00:00
_TT_MINUS_UTC_DAYS = 69.184 / 86400     # close enough for display purposes
_OBLIQUITY_J2000 = math.radians(84381.406 / 3600)  # IAU 2006 mean obliquity at J2000

Positions = dict[str, tuple[np.ndarray, np.ndarray, np.ndarray]]


def jd_tt(dates_ordinal: np.ndarray) -> np.ndarray:
    return dates_ordinal + _JD_ORDINAL_OFFSET + _TT_MINUS_UTC_DAYS


@dataclass(frozen=True)
class Provider:
    name: str           # e.g. "JPL DE440s"
    short: str          # e.g. "DE440S"
    start: date
    end: date
    source: str         # where the data came from
    _fn: Callable[[np.ndarray], Positions]

    def covers(self, a: date, b: date) -> bool:
        return self.start <= a and b <= self.end

    def xyz(self, jd: np.ndarray) -> Positions:
        return self._fn(np.atleast_1d(np.asarray(jd, dtype=float)))


_timescale = Loader(get_skyfield_data_path(), expire=False).timescale(builtin=True)


def _skyfield_provider(path: Path, name: str, short: str, source: str) -> Provider:
    eph = Loader(str(path.parent), expire=False)(path.name)
    starts = [seg.start_jd for seg in eph.spk.segments]
    ends = [seg.end_jd for seg in eph.spk.segments]
    start = _timescale.tt_jd(max(starts) + 1).utc_datetime().date()
    end = _timescale.tt_jd(min(ends) - 1).utc_datetime().date()
    sun = eph["sun"]

    def fn(jd: np.ndarray) -> Positions:
        t = _timescale.tt_jd(jd)
        return {p: tuple((eph[_SKYFIELD_KEYS[p]] - sun).at(t).ecliptic_xyz().au) for p in PLANETS}

    return Provider(name, short, start, end, source, fn)


def _erfa_fn(jd: np.ndarray) -> Positions:
    c, s = math.cos(_OBLIQUITY_J2000), math.sin(_OBLIQUITY_J2000)
    out = {}
    for p in PLANETS:
        # np=3 is the Earth-Moon barycentre: within ~4,700 km (0.00003 AU) of Earth itself.
        # (erfa.epv00 gives Earth exactly but is only valid 1900-2100.)
        pos = erfa.plan94(jd, 0.0, _ERFA_NP[p])["p"]
        x, y, z = pos[..., 0], pos[..., 1], pos[..., 2]
        # rotate equatorial J2000 -> ecliptic J2000
        out[p] = (x, c * y + s * z, -s * y + c * z)
    return out


def _load_source_record(path: Path) -> str:
    record = path.with_name("ephemeris-source.json")
    try:
        return json.loads(record.read_text())["source_url"]
    except (OSError, ValueError, KeyError):
        return str(path)


def load_providers() -> list[Provider]:
    providers = []
    de440s = Path(os.environ.get("ORRERY_EPHEMERIS", "/srv/data/de440s.bsp"))
    if de440s.is_file():
        providers.append(_skyfield_provider(de440s, "JPL DE440s", "DE440S", _load_source_record(de440s)))
    providers.append(_skyfield_provider(Path(get_skyfield_data_path()) / "de421.bsp",
                                        "JPL DE421", "DE421", "skyfield-data package"))
    providers.append(Provider("ERFA analytical model (plan94)", "ERFA", date(1000, 1, 1), date(3000, 12, 31),
                              "pyerfa package (no data file)", _erfa_fn))
    return providers


PROVIDERS = load_providers()
MIN_DATE = min(p.start for p in PROVIDERS)
MAX_DATE = max(p.end for p in PROVIDERS)


def best_for(a: date, b: date) -> Provider:
    """First (most accurate) provider covering the whole range a..b."""
    for p in PROVIDERS:
        if p.covers(a, b):
            return p
    raise ValueError(f"no ephemeris covers {a} to {b}")
