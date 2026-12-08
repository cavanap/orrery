# --- Stage 1: fetch the JPL DE440s ephemeris (1849-2150).
# Sources are tried in order: our own mirror (GitHub release asset), then JPL, then JPL NAIF.
# Whichever source is used, the bytes must match the SHA-256 pinned in ephemeris.sha256,
# otherwise the build fails. The chosen source is recorded in ephemeris-source.json.
FROM python:3.12-slim-trixie AS ephemeris
ARG EPHEMERIS_SOURCES="https://github.com/cavanap/orrery/releases/download/ephemeris-de440s/de440s.bsp \
https://ssd.jpl.nasa.gov/ftp/eph/planets/bsp/de440s.bsp \
https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/de440s.bsp"
WORKDIR /data
COPY ephemeris.sha256 scripts/fetch_ephemeris.py ./
RUN python fetch_ephemeris.py ephemeris.sha256 /data/de440s.bsp $EPHEMERIS_SOURCES

# --- Stage 2: install Python dependencies into a virtualenv.
FROM python:3.12-slim-trixie AS build
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /build
COPY requirements.txt .
# Install the app's dependencies, then remove pip itself from the virtualenv: it is not needed
# at runtime and is a frequent source of scanner findings.
RUN python -m venv /venv \
 && /venv/bin/pip install -r requirements.txt \
 && /venv/bin/pip uninstall -y pip

# --- Stage 3: runtime image (non-root, patched, no package managers for Python).
# Debian 13 "trixie" base; Dependabot proposes base-image updates (and digest pins) weekly.
FROM python:3.12-slim-trixie
LABEL org.opencontainers.image.source="https://github.com/cavanap/orrery" \
      org.opencontainers.image.description="Orrery demo app for Kosli evidence store" \
      org.opencontainers.image.licenses="MIT"
# Apply all available Debian security fixes, remove the base image's bundled pip (the app never
# installs anything at runtime), and add an unprivileged user.
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get clean && rm -rf /var/lib/apt/lists/* \
 && python -m pip uninstall -y pip \
 && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin app
COPY --from=build /venv /venv
COPY --from=ephemeris /data/de440s.bsp /data/ephemeris-source.json /srv/data/
WORKDIR /srv
COPY app ./app
# Make the code readable by the non-root runtime user whatever the host file permissions were.
RUN chmod -R a+rX,go-w /srv/app
ENV PATH="/venv/bin:$PATH" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    ORRERY_EPHEMERIS=/srv/data/de440s.bsp
USER 10001
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8000/health')" || exit 1
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
