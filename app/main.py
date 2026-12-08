"""Orrery: heliocentric planet positions from the JPL DE421 ephemeris (via Skyfield)."""
import math
import warnings
from datetime import date, datetime, timezone

from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.responses import HTMLResponse
from skyfield.api import Loader
from skyfield_data import get_skyfield_data_path

warnings.filterwarnings("ignore", category=RuntimeWarning, module="skyfield_data")

_load = Loader(get_skyfield_data_path(), expire=False)
_eph = _load("de421.bsp")
_ts = _load.timescale(builtin=True)

PLANETS = {
    "mercury": "mercury",
    "venus": "venus",
    "earth": "earth",
    "mars": "mars barycenter",
    "jupiter": "jupiter barycenter",
    "saturn": "saturn barycenter",
    "uranus": "uranus barycenter",
    "neptune": "neptune barycenter",
}
COLOURS = {
    "mercury": "#9e9e9e", "venus": "#e0c068", "earth": "#3b7dd8", "mars": "#c1440e",
    "jupiter": "#d8a066", "saturn": "#e3c77a", "uranus": "#7fd1d8", "neptune": "#4064d8",
}
# DE421 covers 1899-07-29 to 2053-10-09
MIN_DATE, MAX_DATE = date(1900, 1, 1), date(2053, 1, 1)

app = FastAPI(title="Orrery", version="0.1.0")


@app.middleware("http")
async def security_headers(request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "geolocation=(), camera=(), microphone=()"
    response.headers["Cache-Control"] = "no-store"
    return response


def _parse(d: str | None) -> date:
    if d is None:
        return datetime.now(timezone.utc).date()
    try:
        parsed = date.fromisoformat(d)
    except ValueError:
        raise HTTPException(status_code=422, detail="date must be YYYY-MM-DD")
    if not MIN_DATE <= parsed <= MAX_DATE:
        raise HTTPException(status_code=422, detail=f"date must be between {MIN_DATE} and {MAX_DATE}")
    return parsed


def positions(d: date) -> dict[str, dict[str, float]]:
    """Heliocentric ecliptic-plane (x, y) in AU, plus longitude in degrees."""
    t = _ts.utc(d.year, d.month, d.day)
    sun = _eph["sun"]
    out = {}
    for name, key in PLANETS.items():
        x, y, z = (_eph[key] - sun).at(t).ecliptic_xyz().au
        out[name] = {
            "x_au": round(float(x), 6),
            "y_au": round(float(y), 6),
            "distance_au": round(math.sqrt(x * x + y * y + z * z), 6),
            "longitude_deg": round(math.degrees(math.atan2(y, x)) % 360, 3),
        }
    return out


INDEX = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Orrery</title></head>
<body style="background:#0b0d17;color:#ccd;font-family:sans-serif">
<h1>Orrery</h1><p><img src="/orrery.svg" alt="Planet positions today" width="600" height="600"></p>
<ul><li><a href="/positions" style="color:#9bf">/positions</a> (JSON, optional ?date=YYYY-MM-DD)</li>
<li><a href="/orrery.svg" style="color:#9bf">/orrery.svg</a></li><li><a href="/health" style="color:#9bf">/health</a></li></ul>
</body></html>"""


@app.get("/", response_class=HTMLResponse)
def index():
    return INDEX


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/positions")
def get_positions(date: str | None = Query(default=None, description="YYYY-MM-DD")):
    d = _parse(date)
    return {"date": d.isoformat(), "frame": "heliocentric ecliptic", "planets": positions(d)}


@app.get("/orrery.svg")
def orrery_svg(date: str | None = Query(default=None, description="YYYY-MM-DD")):
    d = _parse(date)
    pos = positions(d)
    size, centre = 600, 300
    # Compress distances (sqrt) so inner and outer planets both fit
    scale = lambda r: 270 * math.sqrt(r / 31.0)  # noqa: E731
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
