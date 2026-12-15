from fastapi.testclient import TestClient
from app.main import app, state

client = TestClient(app)


def test_charge_approved():
    state["mode"] = "ok"
    r = client.post("/charge", json={"bookingId": "b1", "amount": 100})
    assert r.status_code == 200 and r.json()["status"] == "APPROVED"


def test_charge_when_down_returns_503():
    client.post("/admin/mode", json={"mode": "down"})
    r = client.post("/charge", json={"bookingId": "b1", "amount": 100})
    assert r.status_code == 503
    client.post("/admin/mode", json={"mode": "ok"})


def test_flaky_mode_returns_503_sometimes(monkeypatch):
    import app.main as m
    monkeypatch.setattr(m, "FLAKY_FAILURE_RATE", 1.0)
    assert client.post("/admin/mode", json={"mode": "flaky"}).status_code == 200
    r = client.post("/charge", json={"bookingId": "b1", "amount": 35})
    assert r.status_code == 503
    client.post("/admin/mode", json={"mode": "ok"})


def test_limbo_mode_still_approves(monkeypatch):
    import app.main as m
    monkeypatch.setattr(m, "LIMBO_DELAY_SECONDS", 0)
    client.post("/admin/mode", json={"mode": "limbo"})
    r = client.post("/charge", json={"bookingId": "b1", "amount": 35})
    assert r.status_code == 200 and r.json()["status"] == "APPROVED"
    client.post("/admin/mode", json={"mode": "ok"})


def test_mystery_mode_is_accepted_and_bad_mode_rejected():
    assert client.post("/admin/mode", json={"mode": "mystery"}).status_code == 200
    assert client.post("/admin/mode", json={"mode": "nope"}).status_code == 400
    client.post("/admin/mode", json={"mode": "ok"})
