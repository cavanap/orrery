from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health():
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}


def test_positions_known_date():
    r = client.get("/positions", params={"date": "2024-01-01"})
    assert r.status_code == 200
    planets = r.json()["planets"]
    assert set(planets) == {"mercury", "venus", "earth", "mars", "jupiter", "saturn", "uranus", "neptune"}
    # Earth is ~0.983 AU from the Sun around perihelion (early January)
    assert 0.98 < planets["earth"]["distance_au"] < 0.99
    # Neptune ~29.9 AU
    assert 29 < planets["neptune"]["distance_au"] < 31


def test_positions_rejects_bad_date():
    assert client.get("/positions", params={"date": "not-a-date"}).status_code == 422
    assert client.get("/positions", params={"date": "1800-01-01"}).status_code == 422


def test_svg():
    r = client.get("/orrery.svg", params={"date": "2024-01-01"})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("image/svg+xml")
    assert "<svg" in r.text and "jupiter" in r.text


def test_security_headers():
    r = client.get("/health")
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert "frame-ancestors" in r.headers["Content-Security-Policy"]


def test_index():
    r = client.get("/")
    assert r.status_code == 200
    assert "/orrery.svg" in r.text
