"""Prometheus metrics, bounded cardinality enforcement, and Exemplars for mock-gateway."""
import time
from typing import Callable

from fastapi import FastAPI, Request, Response
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Gauge, Histogram, REGISTRY, generate_latest
from prometheus_client.openmetrics.exposition import (
    CONTENT_TYPE_LATEST as OPENMETRICS_CONTENT_TYPE,
    generate_latest as generate_openmetrics_latest,
)

from .telemetry import current_trace_id

SERVICE_NAME = "mock-gateway"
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

GATEWAY_CHARGE_REQUESTS_TOTAL = Counter(
    "gateway_charge_requests_total",
    "Total gateway charge requests by mode, outcome, and error_code",
    _assert_bounded_labels(("mode", "outcome", "error_code")),
)
GATEWAY_CHARGE_DURATION_SECONDS = Histogram(
    "gateway_charge_duration_seconds",
    "Gateway /charge latency in seconds",
    _assert_bounded_labels(("mode", "outcome")),
    buckets=LATENCY_BUCKETS,
)
GATEWAY_MODE_ACTIVE = Gauge(
    "gateway_mode_active",
    "Currently active mock-gateway mode (1=active, 0=inactive)",
    _assert_bounded_labels(("mode",)),
)


def _trace_exemplar() -> dict[str, str] | None:
    tid = current_trace_id()
    return {"trace_id": tid} if tid else None


def route_template(request: Request) -> str:
    route = request.scope.get("route")
    if route is not None and hasattr(route, "path"):
        return str(route.path)
    return "unmatched"


def setup_metrics(app: FastAPI, *, refresh_fn: Callable[[], None] | None = None) -> None:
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
