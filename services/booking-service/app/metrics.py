"""Prometheus metrics, bounded cardinality enforcement, financial SLIs, and Exemplars."""
import time
from typing import Callable

from fastapi import FastAPI, Request, Response
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Gauge, Histogram, REGISTRY, generate_latest
from prometheus_client.openmetrics.exposition import (
    CONTENT_TYPE_LATEST as OPENMETRICS_CONTENT_TYPE,
    generate_latest as generate_openmetrics_latest,
)

from . import db
from .telemetry import corridor_meta, current_trace_id

SERVICE_NAME = "booking-service"
PROHIBITED_LABELS = frozenset({
    "bookingid", "booking_id", "seat_no", "seatno",
    "customeremail", "customer_email", "idem_key", "idempotency_key", "trace_id",
})
LATENCY_BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 8.0, 10.0)


def _assert_bounded_labels(labelnames: tuple[str, ...]) -> tuple[str, ...]:
    bad = [lbl for lbl in labelnames if lbl.lower() in PROHIBITED_LABELS]
    if bad:
        raise ValueError(f"Prohibited high-cardinality Prometheus label(s): {bad}")
    return labelnames


HTTP_REQUESTS_TOTAL = Counter(
    "http_requests_total",
    "Total HTTP requests processed",
    _assert_bounded_labels(("service", "method", "route", "status_code", "status_class")),
)
HTTP_ERRORS_TOTAL = Counter(
    "http_errors_total",
    "Total HTTP 4xx/5xx error responses",
    _assert_bounded_labels(("service", "method", "route", "status_code", "error_code")),
)
HTTP_REQUEST_DURATION_SECONDS = Histogram(
    "http_request_duration_seconds",
    "HTTP request latency in seconds",
    _assert_bounded_labels(("service", "method", "route", "status_class")),
    buckets=LATENCY_BUCKETS,
)
SERVICE_UP = Gauge(
    "service_up",
    "Service availability status (1=UP, 0=DOWN)",
    _assert_bounded_labels(("service",)),
)
SERVICE_UP.labels(service=SERVICE_NAME).set(1)

# Business & Financial SLIs
BOOKINGS_CREATED_TOTAL = Counter(
    "bookings_created_total",
    "Total booking creation attempts by corridor and outcome",
    _assert_bounded_labels(("corridor", "outcome")),
)
BOOKINGS_STATE_TRANSITIONS_TOTAL = Counter(
    "bookings_state_transitions_total",
    "Total booking state transitions",
    _assert_bounded_labels(("corridor", "status")),
)
BOOKING_STATE_CURRENT = Gauge(
    "booking_state_current",
    "Current count of bookings by corridor and status from booking_db",
    _assert_bounded_labels(("corridor", "status")),
)
BOOKING_INR_REVENUE_TOTAL = Gauge(
    "booking_inr_revenue_total",
    "Current confirmed booking revenue in INR by corridor",
    _assert_bounded_labels(("corridor",)),
)
BOOKING_INR_AT_RISK = Gauge(
    "booking_inr_at_risk",
    "Current INR at risk by corridor and risk type",
    _assert_bounded_labels(("corridor", "risk_type")),
)
BOOKING_CONFIRMED_REVENUE_INR_TOTAL = Counter(
    "booking_confirmed_revenue_inr_total",
    "Cumulative confirmed booking revenue in INR (excluding idempotent replays)",
    _assert_bounded_labels(("corridor",)),
)
BOOKING_IDEMPOTENT_REPLAYS_TOTAL = Counter(
    "booking_idempotent_replays_total",
    "Total idempotent payment replays served without re-charging",
    _assert_bounded_labels(("corridor", "outcome")),
)
BOOKING_CONFLICTS_TOTAL = Counter(
    "booking_conflicts_total",
    "Total 409/422 booking conflicts and validation collisions",
    _assert_bounded_labels(("corridor", "status_code", "error_code")),
)
BOOKING_VALIDATION_FAILURES_TOTAL = Counter(
    "booking_validation_failures_total",
    "Total 400/422 validation failures in booking-service",
    _assert_bounded_labels(("error_code",)),
)
BOOKING_REFUND_REQUIRED_TOTAL = Counter(
    "booking_refund_required_total",
    "Total REFUND_REQUIRED paid-without-ticket limbo incidents",
    _assert_bounded_labels(("corridor", "error_code")),
)
BOOKING_REFUND_REQUIRED_INR_TOTAL = Counter(
    "booking_refund_required_inr_total",
    "Cumulative INR placed into REFUND_REQUIRED limbo",
    _assert_bounded_labels(("corridor",)),
)
BOOKING_REFUND_REQUIRED_CURRENT = Gauge(
    "booking_refund_required_current",
    "Current count of unrecovered REFUND_REQUIRED transactions by corridor",
    _assert_bounded_labels(("corridor",)),
)


def _trace_exemplar() -> dict[str, str] | None:
    tid = current_trace_id()
    return {"trace_id": tid} if tid else None


def route_template(request: Request) -> str:
    route = request.scope.get("route")
    if route is not None and hasattr(route, "path"):
        return str(route.path)
    return "unmatched"


def refresh_db_gauges() -> None:
    try:
        snap = db.get_financial_and_state_snapshot()
    except Exception:
        return

    all_corridors = ("western", "central", "harbour")
    all_statuses = ("HELD", "CONFIRMED", "CANCELLED", "EXPIRED")
    counts: dict[tuple[str, str], int] = {(c, s): 0 for c in all_corridors for s in all_statuses}
    confirmed_inr: dict[str, float] = {c: 0.0 for c in all_corridors}
    held_inr: dict[str, float] = {c: 0.0 for c in all_corridors}
    in_flight_inr: dict[str, float] = {c: 0.0 for c in all_corridors}
    refund_inr: dict[str, float] = {c: 0.0 for c in all_corridors}
    refund_cnt: dict[str, int] = {c: 0 for c in all_corridors}

    for eid, status, cnt, amt in snap["states"]:
        c = corridor_meta(eid)[0]
        counts[(c, status)] = counts.get((c, status), 0) + cnt
        if status == "CONFIRMED":
            confirmed_inr[c] = confirmed_inr.get(c, 0.0) + amt
        elif status == "HELD":
            held_inr[c] = held_inr.get(c, 0.0) + amt

    for eid, _cnt, amt in snap["in_flight"]:
        c = corridor_meta(eid)[0]
        in_flight_inr[c] = in_flight_inr.get(c, 0.0) + amt

    for eid, rstatus, cnt, amt in snap["risks"]:
        c = corridor_meta(eid)[0]
        if rstatus == "REFUND_REQUIRED":
            refund_inr[c] = refund_inr.get(c, 0.0) + amt
            refund_cnt[c] = refund_cnt.get(c, 0) + cnt

    for (c, s), cnt in counts.items():
        BOOKING_STATE_CURRENT.labels(corridor=c, status=s).set(cnt)
    for c in all_corridors:
        BOOKING_INR_REVENUE_TOTAL.labels(corridor=c).set(round(confirmed_inr.get(c, 0.0), 2))
        BOOKING_INR_AT_RISK.labels(corridor=c, risk_type="refund_required").set(round(refund_inr.get(c, 0.0), 2))
        BOOKING_INR_AT_RISK.labels(corridor=c, risk_type="payment_in_flight").set(round(in_flight_inr.get(c, 0.0), 2))
        BOOKING_INR_AT_RISK.labels(corridor=c, risk_type="held_pending").set(round(held_inr.get(c, 0.0), 2))
        BOOKING_REFUND_REQUIRED_CURRENT.labels(corridor=c).set(refund_cnt.get(c, 0))


def setup_metrics(app: FastAPI, *, refresh_fn: Callable[[], None] | None = refresh_db_gauges) -> None:
    if getattr(app, "_prometheus_metrics_installed", False):
        return
    app._prometheus_metrics_installed = True  # type: ignore[attr-defined]

    @app.middleware("http")
    async def prometheus_http_middleware(request: Request, call_next):
        if request.url.path == "/metrics":
            return await call_next(request)
        start = time.perf_counter()
        status_code = 500
        try:
            response = await call_next(request)
            status_code = response.status_code
            return response
        finally:
            elapsed = time.perf_counter() - start
            route = route_template(request)
            status_class = f"{status_code // 100}xx"
            exemplar = _trace_exemplar()
            HTTP_REQUESTS_TOTAL.labels(
                service=SERVICE_NAME,
                method=request.method,
                route=route,
                status_code=str(status_code),
                status_class=status_class,
            ).inc()
            HTTP_REQUEST_DURATION_SECONDS.labels(
                service=SERVICE_NAME,
                method=request.method,
                route=route,
                status_class=status_class,
            ).observe(elapsed, exemplar=exemplar)
            if status_code >= 400:
                HTTP_ERRORS_TOTAL.labels(
                    service=SERVICE_NAME,
                    method=request.method,
                    route=route,
                    status_code=str(status_code),
                    error_code=getattr(request.state, "error_code", f"HTTP_{status_code}"),
                ).inc(exemplar=exemplar)

    @app.get("/metrics", include_in_schema=False)
    def metrics_endpoint(request: Request):
        if refresh_fn is not None:
            refresh_fn()
        accept = request.headers.get("accept", "")
        if "application/openmetrics-text" in accept:
            return Response(
                content=generate_openmetrics_latest(REGISTRY),
                media_type=OPENMETRICS_CONTENT_TYPE,
            )
        return Response(content=generate_latest(REGISTRY), media_type=CONTENT_TYPE_LATEST)
