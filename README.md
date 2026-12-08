# orrery

A small FastAPI service that shows heliocentric planet positions from the JPL DE440s ephemeris
(via [Skyfield](https://rhodesmill.org/skyfield/)), with an interactive slider covering 50 years
either side of today. It exists to generate realistic build, test and
security evidence in [Kosli](https://www.kosli.com/).

| Endpoint | What it returns |
|---|---|
| `/` | Interactive 3D orrery: slider, play/pause, tiltable camera, zoom and follow-a-planet, modelled (tilted) elliptical orbits or traced paths, nodes, drop-lines, direction-of-travel arrows, spin axes, all / inner / outer views |
| `/api/series?years=50&step_days=3` | Positions over time, used by the slider |
| `/api/orbits?date=YYYY-MM-DD` | Modelled Keplerian ellipses in 3D, with perihelion, aphelion and ascending/descending nodes |
| `/positions?date=YYYY-MM-DD` | JSON positions (AU, ecliptic longitude) |
| `/orrery.svg?date=YYYY-MM-DD` | SVG plot |
| `/health` | `{"status": "ok"}` |

## Ephemeris (data source) and fallbacks

**Build time.** The image includes JPL **DE440s** (1849 to 2150). `scripts/fetch_ephemeris.py` tries
each source in order and accepts the first whose bytes match the SHA-256 pinned in `ephemeris.sha256`;
if none matches, the build fails:

1. Our own mirror: the `ephemeris-de440s` GitHub release asset on this repo
2. JPL SSD: `ssd.jpl.nasa.gov`
3. JPL NAIF: `naif.jpl.nasa.gov`

The source actually used is written to `/srv/data/ephemeris-source.json` in the image and attested
to Kosli as `ephemeris-provenance`.

**Run time.** For each request the app uses the most accurate ephemeris covering the dates asked for:

| Order | Ephemeris | Coverage | Where it comes from |
|---|---|---|---|
| 1 | JPL DE440s | 1849 to 2150 | Baked into the image (verified at build) |
| 2 | JPL DE421 | 1900 to 2053 | `skyfield-data` package |
| 3 | ERFA `plan94` analytical model | 1000 to 3000 | `pyerfa` package, no data file |

The ERFA model is not IAU-endorsed; its published maximum error over 1800 to 2050 is under 90 arcsec
of longitude (invisible at screen scale), and a unit test checks it against JPL. The page footer and
`/health` show which ephemeris is in use.

## Modelled orbits

The orbit ellipses are drawn from JPL's Keplerian mean elements and their rates per century
([Approximate Positions of the Planets](https://ssd.jpl.nasa.gov/planets/approx_pos.html), Table 1,
fitted for 1800 to 2050 and extrapolated linearly beyond). The Sun sits at one focus; filled and
hollow markers show perihelion and aphelion. Planet *positions* still come from the ephemeris, and a
unit test checks that they lie on the modelled ellipses (largest gap: 0.14% of the orbit's size).
The Inner and Outer views are true scale; the All planets view compresses distance with a square
root so everything fits, which distorts the orbit shapes.

**Inclination.** Each ellipse is tilted out of the ecliptic (the plane of Earth's orbit) by its
inclination, about its line of nodes. Drag the view (or use the Tilt slider) to go from top-down to
edge-on. Filled and hollow triangles mark the ascending and descending nodes, where an orbit crosses
the ecliptic; dashed drop-lines show each planet's height above or below it; hovering a planet shows
its ecliptic latitude from the ephemeris. Real inclinations are small (Mercury 7 degrees, the others
under 3.5), so heights can be exaggerated x2 to x5, which the page labels as not to scale. Tests check
that each modelled orbit's greatest latitude equals its inclination, that the nodes lie on both the
orbit and the ecliptic, and that Mercury's ephemeris latitude peaks at about 7 degrees.

## Motion, spin and following a planet

- **Direction of travel:** an arrow beside each planet points along its path (all planets orbit
  counter-clockwise seen from above the ecliptic).
- **Spin and axis:** each planet shows its rotation axis (north pole dotted) and a ring around its
  equator with a marker turning in the direction it spins; Venus and Uranus turn backwards
  (retrograde). Axis directions use the IAU pole positions and a unit test checks every one against
  NASA's axial tilt (all agree to within 0.1 degree). On-screen spin speed is illustrative: real
  rates range from Jupiter's 10 hours to Venus's 243 days. Hover a planet for its real period and tilt.
- **Zoom and follow:** scroll or use the minus/plus buttons (x0.5 to x200); choose a body under
  *Follow* to keep it at the centre while everything else moves around it. Double-click resets the
  camera.

## Pipeline (.github/workflows/ci.yml)

Each push to `main` begins a Kosli trail (flow `orrery-ci`, trail = commit SHA) and attests:

| Attestation | Tool | Fails compliance when |
|---|---|---|
| `orrery.unit-tests` | pytest (JUnit) | any test fails |
| `sast` | Bandit | medium+ severity finding |
| `sca` | pip-audit | any known vulnerable dependency |
| `orrery` (artifact) | docker buildx to GHCR | n/a (image digest = fingerprint) |
| `sbom` | Syft (CycloneDX) | n/a |
| `ephemeris-provenance` | fetch_ephemeris.py record | baked file hash differs from `ephemeris.sha256` |
| `container-scan` | Grype | fixable High/Critical CVE |
| `image-signature` | cosign keyless (GitHub OIDC) | signature does not verify |
| `dast` | OWASP ZAP baseline | FAIL-level alert |

Requires repo secret `KOSLI_API_TOKEN` and repo variable `KOSLI_ORG`.

## Run locally

```
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt && pytest
docker build -t orrery . && docker run -p 8000:8000 orrery
```

## Run it in the background (always on)

```
docker compose up -d --build
```

The app starts immediately at http://localhost:8000 and, because of `restart: unless-stopped`,
starts again automatically whenever Docker Desktop starts, until you run `docker compose down`.
The container runs read-only, with all Linux capabilities dropped and no privilege escalation.

## Verify a signed image

```
cosign verify ghcr.io/cavanap/orrery@sha256:<digest> \
  --certificate-identity https://github.com/cavanap/orrery/.github/workflows/ci.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```
