# orrery

A small FastAPI service that shows heliocentric planet positions from the JPL DE440s ephemeris
(via [Skyfield](https://rhodesmill.org/skyfield/)), with an interactive slider covering 50 years
either side of today. It exists to generate realistic build, test and
security evidence in [Kosli](https://www.kosli.com/).

| Endpoint | What it returns |
|---|---|
| `/` | Interactive orrery: slider, play/pause, modelled elliptical orbits or traced paths, jump to today, all / inner / outer views |
| `/api/series?years=50&step_days=3` | Positions over time, used by the slider |
| `/api/orbits?date=YYYY-MM-DD` | Modelled Keplerian ellipses, perihelion and aphelion for each planet |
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
