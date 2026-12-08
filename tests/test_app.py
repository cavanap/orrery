import math
from datetime import date, timedelta

from fastapi.testclient import TestClient

import numpy as np
import pytest

from app.ephemeris import PROVIDERS, best_for, jd_tt
from app.main import MAX_DATE, MIN_DATE, app

client = TestClient(app)


def test_health():
    r = client.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    names = [e["name"] for e in body["ephemerides"]]
    assert names[-2:] == ["JPL DE421", "ERFA analytical model (plan94)"]


def test_positions_known_date():
    r = client.get("/positions", params={"date": "2024-01-01"})
    assert r.status_code == 200
    planets = r.json()["planets"]
    assert set(planets) == {"mercury", "venus", "earth", "mars", "jupiter", "saturn", "uranus", "neptune"}
    # Earth is ~0.983 AU from the Sun around perihelion (early January)
    assert 0.98 < planets["earth"]["distance_au"] < 0.99
    assert 29 < planets["neptune"]["distance_au"] < 31


def test_positions_rejects_bad_date():
    assert client.get("/positions", params={"date": "not-a-date"}).status_code == 422
    assert client.get("/positions", params={"date": "0900-01-01"}).status_code == 422


def test_series_shape_and_clamping():
    r = client.get("/api/series", params={"years": 50, "step_days": 10})
    assert r.status_code == 200
    body = r.json()
    assert body["count"] > 100
    for p in body["planets"].values():
        assert len(p["x"]) == len(p["y"]) == body["count"]
    start = date.fromisoformat(body["start"])
    end = start + timedelta(days=(body["count"] - 1) * body["step_days"])
    assert MIN_DATE <= start and end <= MAX_DATE
    assert start <= date.fromisoformat(body["centre"]) <= end
    # today is an exact sample on the grid
    assert start + timedelta(days=body["centre_index"] * body["step_days"]) == date.fromisoformat(body["centre"])


def test_series_validates_params():
    assert client.get("/api/series", params={"years": 0}).status_code == 422
    assert client.get("/api/series", params={"step_days": 99}).status_code == 422


def test_earth_period_in_series():
    # Earth should return to about the same place after one year (365/5 = 73 steps)
    body = client.get("/api/series", params={"years": 2, "step_days": 5}).json()
    x, y = body["planets"]["earth"]["x"], body["planets"]["earth"]["y"]
    assert abs(x[0] - x[73]) < 0.05 and abs(y[0] - y[73]) < 0.05


def test_svg():
    r = client.get("/orrery.svg", params={"date": "2024-01-01"})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("image/svg+xml")
    assert "<svg" in r.text and "jupiter" in r.text


def test_index_and_static_assets():
    r = client.get("/")
    assert r.status_code == 200 and 'id="slider"' in r.text
    js = client.get("/static/orrery.js")
    assert js.status_code == 200 and "javascript" in js.headers["content-type"]
    assert client.get("/static/orrery.css").status_code == 200


def test_security_headers():
    csp = client.get("/").headers["Content-Security-Policy"]
    assert "script-src 'self'" in csp and "unsafe-inline" not in csp
    assert "frame-ancestors 'none'" in csp
    assert client.get("/health").headers["X-Content-Type-Options"] == "nosniff"


def test_provider_order_prefers_jpl():
    assert best_for(date(2024, 1, 1), date(2024, 1, 1)).name.startswith("JPL")
    # far outside any JPL file: only the analytical model covers it
    assert best_for(date(2500, 1, 1), date(2500, 1, 1)).short == "ERFA"


@pytest.mark.parametrize("planet,tol_deg", [
    ("mercury", 0.05), ("venus", 0.05), ("earth", 0.05), ("mars", 0.05),
    ("jupiter", 0.1), ("saturn", 0.1), ("uranus", 0.1), ("neptune", 0.1),
])
def test_analytical_fallback_agrees_with_jpl(planet, tol_deg):
    """ERFA plan94/epv00 should match JPL DE421 to well under a pixel on screen."""
    jpl = next(p for p in PROVIDERS if p.short == "DE421")
    erfa_model = next(p for p in PROVIDERS if p.short == "ERFA")
    ordinals = np.array([date(1980, 6, 1).toordinal(), date(2024, 1, 1).toordinal(), date(2050, 3, 1).toordinal()])
    jd = jd_tt(ordinals)
    jx, jy, _ = jpl.xyz(jd)[planet]
    ex, ey, _ = erfa_model.xyz(jd)[planet]
    dlon = (np.degrees(np.arctan2(ey, ex) - np.arctan2(jy, jx)) + 180) % 360 - 180
    assert np.all(np.abs(dlon) < tol_deg)
    assert np.allclose(np.hypot(ex, ey), np.hypot(jx, jy), rtol=0.005)


def test_series_beyond_de421_uses_full_range():
    """Without DE440s the slider still spans +/-50 years via the analytical model."""
    body = client.get("/api/series", params={"years": 50, "step_days": 30}).json()
    start = date.fromisoformat(body["start"])
    end = start + timedelta(days=(body["count"] - 1) * body["step_days"])
    assert (end - start).days > 99 * 365
    assert body["clamped"] is False
    assert body["ephemeris"] in {"JPL DE440s", "ERFA analytical model (plan94)"}


# ---- modelled (Keplerian) orbits ------------------------------------------------------------

from app.orbits import ellipse  # noqa: E402


def test_orbits_endpoint():
    r = client.get("/api/orbits", params={"date": "2024-01-01"})
    assert r.status_code == 200
    body = r.json()
    assert "JPL" in body["source"]
    mercury = body["planets"]["mercury"]
    assert len(mercury["x"]) == len(mercury["y"]) == 361
    assert abs(mercury["e"] - 0.2056) < 0.001
    assert abs(mercury["perihelion_au"] - 0.3075) < 0.001
    assert abs(mercury["aphelion_au"] - 0.4667) < 0.001


def test_sun_is_at_a_focus_not_the_centre():
    el = ellipse("mars", date(2024, 1, 1))
    cx, cy = np.mean(el["x"][:-1]), np.mean(el["y"][:-1])     # ellipse centre
    offset = np.hypot(cx, cy)
    assert abs(offset - el["a_au"] * el["e"]) < 0.002          # centre is a*e from the Sun


@pytest.mark.parametrize("planet,tol", [
    ("mercury", 0.002), ("venus", 0.002), ("earth", 0.002), ("mars", 0.005),
    ("jupiter", 0.03), ("saturn", 0.08), ("uranus", 0.1), ("neptune", 0.1),
])
def test_ephemeris_positions_lie_on_modelled_orbits(planet, tol):
    """JPL ephemeris positions should sit on the Keplerian ellipse to within a small distance (AU)."""
    jpl = next(p for p in PROVIDERS if p.short == "DE421")
    for d in (date(1980, 6, 1), date(2000, 1, 1), date(2024, 1, 1), date(2045, 9, 1)):
        el = ellipse(planet, d, n=4000)
        ex, ey = np.array(el["x"]), np.array(el["y"])
        x, y, _ = jpl.xyz(jd_tt(np.array([d.toordinal()])))[planet]
        gap = np.min(np.hypot(ex - x[0], ey - y[0]))
        assert gap < tol, f"{planet} {d}: {gap:.4f} AU off the modelled orbit"


# ---- inclination (3D) -------------------------------------------------------------------------

def test_series_includes_heights():
    body = client.get("/api/series", params={"years": 2, "step_days": 10}).json()
    for p in body["planets"].values():
        assert len(p["z"]) == body["count"]
    # Mercury (7 deg inclination) goes well above and below the ecliptic; Earth stays on it
    assert max(map(abs, body["planets"]["mercury"]["z"])) > 0.03
    assert max(map(abs, body["planets"]["earth"]["z"])) < 0.001


@pytest.mark.parametrize("planet", ["mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune"])
def test_modelled_tilt_matches_inclination(planet):
    el = ellipse(planet, date(2024, 1, 1), n=3600)
    x, y, z = map(np.array, (el["x"], el["y"], el["z"]))
    max_lat = np.degrees(np.max(np.abs(np.arctan2(z, np.hypot(x, y)))))
    assert abs(max_lat - el["i_deg"]) < 0.02          # greatest ecliptic latitude equals inclination


@pytest.mark.parametrize("planet", ["mercury", "mars", "jupiter", "neptune"])
def test_nodes_are_on_orbit_and_in_ecliptic(planet):
    el = ellipse(planet, date(2024, 1, 1), n=4000)
    pts = np.array([el["x"], el["y"], el["z"]]).T
    for key in ("ascending_node", "descending_node"):
        node = np.array(el[key])
        assert abs(node[2]) < 1e-4                    # lies in the ecliptic plane
        assert np.min(np.linalg.norm(pts - node, axis=1)) < 0.002 * el["a_au"]   # lies on the orbit
    # nodes point along the longitude of the ascending node
    an = el["ascending_node"]
    assert abs((np.degrees(np.arctan2(an[1], an[0])) - el["node_lon_deg"] + 180) % 360 - 180) < 0.01


def test_ephemeris_latitude_matches_orbit_tilt():
    """Mercury's real ecliptic latitude from JPL never exceeds its modelled inclination."""
    body = client.get("/api/series", params={"years": 10, "step_days": 2}).json()
    m = body["planets"]["mercury"]
    lat = np.degrees(np.arctan2(np.array(m["z"]), np.hypot(m["x"], m["y"])))
    assert 6.9 < np.max(np.abs(lat)) < 7.05


# ---- rotation (spin) ------------------------------------------------------------------------

from app.planets import SPIN, orbit_normal, pole_ecliptic  # noqa: E402


@pytest.mark.parametrize("planet", list(SPIN))
def test_pole_direction_matches_obliquity(planet):
    """Two independent sources must agree: the IAU pole direction, measured against the JPL orbit
    normal, must reproduce NASA's obliquity (spin axis flipped for retrograde rotators)."""
    el = ellipse(planet, date(2000, 1, 1))
    pole = np.array(pole_ecliptic(planet))
    spin_axis = -pole if SPIN[planet][2] < 0 else pole     # angular-momentum direction of the spin
    angle = math.degrees(math.acos(np.clip(spin_axis @ orbit_normal(el["i_deg"], el["node_lon_deg"]), -1, 1)))
    assert abs(angle - SPIN[planet][3]) < 0.1, f"{planet}: {angle:.2f} vs NASA {SPIN[planet][3]}"


def test_orbits_include_spin():
    body = client.get("/api/orbits", params={"date": "2024-01-01"}).json()
    assert body["planets"]["venus"]["spin"]["retrograde"] is True
    assert body["planets"]["uranus"]["spin"]["retrograde"] is True
    assert body["planets"]["earth"]["spin"]["retrograde"] is False
    assert abs(np.linalg.norm(body["planets"]["mars"]["spin"]["pole"]) - 1) < 1e-5
