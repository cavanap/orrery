"""Orrery: heliocentric planet positions with an interactive +/-50 year slider.

Positions come from the most accurate ephemeris covering the requested dates (see app/ephemeris.py):
JPL DE440s when baked into the image, then JPL DE421, then the ERFA analytical model.
"""
import math
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

import numpy as np
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.ephemeris import MAX_DATE, MIN_DATE, PROVIDERS, best_for, jd_tt
from app.orbits import orbits as modelled_orbits

STATIC = Path(__file__).parent / "static"
COLOURS = {
    "mercury": "#9e9e9e", "venus": "#e0c068", "earth": "#3b7dd8", "mars": "#c1440e",
    "jupiter": "#d8a066", "saturn": "#e3c77a", "uranus": "#7fd1d8", "neptune": "#4064d8",
}


app = FastAPI(title="Orrery", version="0.5.0")
app.add_middleware(GZipMiddleware, minimum_size=1000)
app.mount("/static", StaticFiles(directory=STATIC), name="static")

CSP_APP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; "
           "frame-ancestors 'none'; form-action 'none'; base-uri 'none'")
# FastAPI's /docs page loads Swagger UI from a CDN and uses inline script
CSP_DOCS = ("default-src 'none'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
            "style-src 'self' https://cdn.jsdelivr.net; img-src 'self' data: https://fastapi.tiangolo.com; "
            "connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    docs = request.url.path in ("/docs", "/docs/oauth2-redirect")
    response.headers["Content-Security-Policy"] = CSP_DOCS if docs else CSP_APP
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "geolocation=(), camera=(), microphone=()"
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    if not request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-store"
    return response


def _today() -> date:
    return datetime.now(timezone.utc).date()


def _parse(d: str | None) -> date:
    if d is None:
        return _today()
    try:
        parsed = date.fromisoformat(d)
    except ValueError:
        raise HTTPException(status_code=422, detail="date must be YYYY-MM-DD")
    if not MIN_DATE <= parsed <= MAX_DATE:
        raise HTTPException(status_code=422, detail=f"date must be between {MIN_DATE} and {MAX_DATE}")
    return parsed


def positions(d: date) -> tuple[str, dict[str, dict[str, float]]]:
    """Heliocentric ecliptic-plane (x, y) in AU, plus distance and longitude."""
    provider = best_for(d, d)
    out = {}
    for name, (x, y, z) in provider.xyz(jd_tt(np.array([d.toordinal()]))).items():
        x, y, z = float(x[0]), float(y[0]), float(z[0])
        out[name] = {
            "x_au": round(x, 6),
            "y_au": round(y, 6),
            "distance_au": round(math.sqrt(x * x + y * y + z * z), 6),
            "longitude_deg": round(math.degrees(math.atan2(y, x)) % 360, 3),
        }
    return provider.name, out


@lru_cache(maxsize=16)
def _series(centre: date, years: int, step_days: int) -> dict:
    # Build the sample grid outwards from `centre` so that today is always an exact sample.
    span = round(years * 365.25)
    back = min(span, (centre - MIN_DATE).days) // step_days
    fwd = min(span, (MAX_DATE - centre).days) // step_days
    start = centre - timedelta(days=back * step_days)
    n = back + fwd + 1
    end = start + timedelta(days=(n - 1) * step_days)
    provider = best_for(start, end)
    ordinals = start.toordinal() + np.arange(n) * step_days
    planets = {
        name: {"x": np.round(x, 4).tolist(), "y": np.round(y, 4).tolist(), "z": np.round(z, 4).tolist()}
        for name, (x, y, z) in provider.xyz(jd_tt(ordinals)).items()
    }
    return {
        "ephemeris": provider.name,
        "ephemeris_source": provider.source,
        "coverage": {"start": MIN_DATE.isoformat(), "end": MAX_DATE.isoformat()},
        "centre": centre.isoformat(),
        "centre_index": back,
        "start": start.isoformat(),
        "step_days": step_days,
        "count": n,
        "clamped": back * step_days < span - step_days or fwd * step_days < span - step_days,
        "colours": COLOURS,
        "planets": planets,
    }


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(STATIC / "index.html", media_type="text/html")


@app.get("/health")
def health():
    return {
        "status": "ok",
        "ephemerides": [
            {"name": p.name, "start": p.start.isoformat(), "end": p.end.isoformat(), "source": p.source}
            for p in PROVIDERS
        ],
    }


@app.get("/positions")
def get_positions(date: str | None = Query(default=None, description="YYYY-MM-DD")):
    d = _parse(date)
    ephemeris, planets = positions(d)
    return {"date": d.isoformat(), "frame": "heliocentric ecliptic J2000", "ephemeris": ephemeris,
            "planets": planets}


@app.get("/api/series")
def get_series(
    years: int = Query(default=50, ge=1, le=60, description="Years either side of today"),
    step_days: int = Query(default=3, ge=1, le=30, description="Days between samples"),
):
    """Positions from `years` before today to `years` after, for the interactive slider."""
    return _series(_today(), years, step_days)


@app.get("/api/orbits")
def get_orbits(date: str | None = Query(default=None, description="YYYY-MM-DD; defaults to today")):
    """Modelled elliptical orbits (Keplerian, JPL mean elements) for the given date."""
    return modelled_orbits(_parse(date))


@app.get("/orrery.svg")
def orrery_svg(date: str | None = Query(default=None, description="YYYY-MM-DD")):
    d = _parse(date)
    _, pos = positions(d)
    size, centre = 600, 300
    scale = lambda r: 270 * math.sqrt(r / 31.0)  # noqa: E731  (sqrt keeps inner and outer planets visible)
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">',
        f'<rect width="{size}" height="{size}" fill="#0b0d17"/>',
        f'<circle cx="{centre}" cy="{centre}" r="8" fill="#ffcc33"/>',
    ]
    for name, p in pos.items():
        r = scale(p["distance_au"])
        ang = math.radians(p["longitude_deg"])
        px, py = centre + r * math.cos(ang), centre - r * math.sin(ang)
        parts.append(f'<circle cx="{centre}" cy="{centre}" r="{r:.1f}" fill="none" stroke="#2a2f45"/>')
        parts.append(f'<circle cx="{px:.1f}" cy="{py:.1f}" r="5" fill="{COLOURS[name]}"/>')
        parts.append(f'<text x="{px + 7:.1f}" y="{py - 7:.1f}" fill="#ccd" font-size="11" font-family="sans-serif">{name}</text>')
    parts.append(f'<text x="10" y="{size - 12}" fill="#889" font-size="12" font-family="sans-serif">{d.isoformat()}</text>')
    parts.append("</svg>")
    return Response("".join(parts), media_type="image/svg+xml")
