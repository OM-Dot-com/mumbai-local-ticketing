"""Tests for Prometheus metric cardinality, OpenMetrics exemplars, and financial integrity."""
import pytest
from prometheus_client import REGISTRY

from app import metrics
from app.booking_flow import _view
from app.errors import AppError
from .test_booking_api import pay


def test_prohibited_labels_are_rejected():
    for bad_label in ("bookingId", "booking_id", "seat_no", "customerEmail", "idem_key", "trace_id"):
        with pytest.raises(ValueError, match="Prohibited"):
            metrics._assert_bounded_labels(("corridor", bad_label))


def test_all_registered_metrics_have_bounded_labels_and_no_pii():
    prohibited = metrics.PROHIBITED_LABELS
    for collector in list(REGISTRY._collector_to_names.keys()):
        for metric_family in collector.collect():
            for sample in metric_family.samples:
                for label_key in sample.labels.keys():
                    assert label_key.lower() not in prohibited, (
                        f"Metric {metric_family.name} has prohibited label {label_key}"
                    )


def test_openmetrics_output_contains_exemplars_for_traced_requests(client, fake):
    r = client.post(
        "/api/v1/bookings",
        json={"eventId": 1, "seats": ["A1"], "customerEmail": "metrics@example.com"},
    )
    assert r.status_code == 201

    om = client.get("/metrics", headers={"Accept": "application/openmetrics-text; version=1.0.0"})
    assert om.status_code == 200
    body = om.text
    assert "http_request_duration_seconds_bucket" in body
    assert '# {trace_id="' in body
    assert 'booking_state_current{corridor="western",status="HELD"}' in body
    assert "metrics@example.com" not in body


def test_financial_metrics_do_not_double_count_on_idempotent_replay(client, fake, new_booking):
    b = new_booking(seats=["A1", "A2"])  # 2 * 35 = 70 INR
    before = metrics.BOOKING_CONFIRMED_REVENUE_INR_TOTAL.labels(corridor="western")._value.get()

    r1 = pay(client, b["bookingId"], "fin-replay-1")
    r2 = pay(client, b["bookingId"], "fin-replay-1")
    assert r1.status_code == 200 and r2.status_code == 200
    assert r2.headers["Idempotent-Replayed"] == "true"

    after = metrics.BOOKING_CONFIRMED_REVENUE_INR_TOTAL.labels(corridor="western")._value.get()
    assert after - before == pytest.approx(70.0)


def test_refund_required_tracks_inr_at_risk_once_per_booking(client, fake, clock_, new_booking):
    b = new_booking(seats=["A3"])  # 35 INR
    before_inr = metrics.BOOKING_REFUND_REQUIRED_INR_TOTAL.labels(corridor="western")._value.get()
    fake.seat_confirm_reject = True

    r1 = pay(client, b["bookingId"], "fin-limbo-1")
    r2 = pay(client, b["bookingId"], "fin-limbo-1")  # replayed 409
    assert r1.status_code == 409 and r2.status_code == 409

    after_inr = metrics.BOOKING_REFUND_REQUIRED_INR_TOTAL.labels(corridor="western")._value.get()
    assert after_inr - before_inr == pytest.approx(35.0)

    m = client.get("/metrics").text
    assert 'booking_inr_at_risk{corridor="western",risk_type="refund_required"}' in m
