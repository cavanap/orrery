# orrery

A small FastAPI service that shows heliocentric planet positions from the JPL DE421 ephemeris
(via [Skyfield](https://rhodesmill.org/skyfield/)). It exists to generate realistic build, test and
security evidence in [Kosli](https://www.kosli.com/).

| Endpoint | What it returns |
|---|---|
| `/` | HTML page with today's orrery |
| `/positions?date=YYYY-MM-DD` | JSON positions (AU, ecliptic longitude) |
| `/orrery.svg?date=YYYY-MM-DD` | SVG plot |
| `/health` | `{"status": "ok"}` |

## Pipeline (.github/workflows/ci.yml)

Each push to `main` begins a Kosli trail (flow `orrery-ci`, trail = commit SHA) and attests:

| Attestation | Tool | Fails compliance when |
|---|---|---|
| `orrery.unit-tests` | pytest (JUnit) | any test fails |
| `sast` | Bandit | medium+ severity finding |
| `sca` | pip-audit | any known vulnerable dependency |
| `orrery` (artifact) | docker buildx to GHCR | n/a (image digest = fingerprint) |
| `sbom` | Syft (CycloneDX) | n/a |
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

## Verify a signed image

```
cosign verify ghcr.io/cavanap/orrery@sha256:<digest> \
  --certificate-identity https://github.com/cavanap/orrery/.github/workflows/ci.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```
