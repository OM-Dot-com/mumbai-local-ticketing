"""Fake payment gateway for the Mumbai Local Observability Hackathon."""

import asyncio
import os
import random
import time
import uuid

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from opentelemetry import trace
from opentelemetry.trace import Status, StatusCode
from pydantic import BaseModel

from . import metrics
from .logging_setup import correlation_id_var, setup_logging
from .telemetry import get_tracer, setup_telemetry

SERVICE_NAME = "mock-gateway"
log = setup_logging(SERVICE_NAME)
tracer = get_tracer(SERVICE_NAME)

app = FastAPI(title="Mock Payment Gateway", version="1.1.0")

state = {"mode": "ok"}

# Configurable fault-injection settings
FLAKY_FAILURE_RATE = float(os.getenv("FLAKY_FAILURE_RATE", "0.27"))
FLAKY_SPIKE_MIN = float(os.getenv("FLAKY_SPIKE_MIN", "2"))
FLAKY_SPIKE_MAX = float(os.getenv("FLAKY_SPIKE_MAX", "6"))

LIMBO_DELAY_SECONDS = float(os.getenv("LIMBO_DELAY_SECONDS", "3.5"))

MYSTERY_FAILURE_RATE = float(os.getenv("MYSTERY_FAILURE_RATE", "0.15"))
MYSTERY_DELAY_MIN = float(os.getenv("MYSTERY_DELAY_MIN", "1.5"))
MYSTERY_DELAY_MAX = float(os.getenv("MYSTERY_DELAY_MAX", "4.5"))


class Charge(BaseModel):
    bookingId: str
    amount: float


class Mode(BaseModel):
    mode: str


@app.middleware("http")
async def correlation_middleware(request: Request, call_next):
    cid = request.headers.get("X-Correlation-Id") or str(uuid.uuid4())
    correlation_id_var.set(cid)
    span = trace.get_current_span()
    if span and span.is_recording():
        span.set_attribute("correlation.id", cid)
    log.info("request %s %s", request.method, request.url.path)
    response = await call_next(request)
    response.headers["X-Correlation-Id"] = cid
    log.info("response %s", response.status_code)
    return response


ALLOWED_MODES = ("ok", "down", "slow", "flaky", "limbo", "mystery")


def _sync_mode_gauge() -> None:
    cur = state["mode"]
    for m in ALLOWED_MODES:
        metrics.GATEWAY_MODE_ACTIVE.labels(mode=m).set(1 if m == cur else 0)


def gateway_error(code: str, message: str, mode: str, started: float):
    elapsed = time.perf_counter() - started
    exemplar = metrics._trace_exemplar()
    metrics.GATEWAY_CHARGE_REQUESTS_TOTAL.labels(mode=mode, outcome="error", error_code=code).inc(
        exemplar=exemplar
    )
    metrics.GATEWAY_CHARGE_DURATION_SECONDS.labels(mode=mode, outcome="error").observe(
        elapsed, exemplar=exemplar
    )
    span = trace.get_current_span()
    if span and span.is_recording():
        span.set_attribute("error.code", code)
        span.set_attribute("gateway.outcome", code)
        span.set_status(Status(StatusCode.ERROR, message))
    log.warning("gateway returning 503 %s: %s", code, message)
    return JSONResponse(
        status_code=503,
        content={
            "code": code,
            "message": message,
            "correlationId": correlation_id_var.get(),
        },
    )


@app.get("/health")
def health():
    return {
        "status": "UP",
        "service": SERVICE_NAME,
        "mode": state["mode"],
    }


@app.post("/charge")
async def charge(body: Charge):
    mode = state["mode"]
    started = time.perf_counter()
    with tracer.start_as_current_span("gateway.charge") as span:
        span.set_attribute("booking.id", body.bookingId)
        span.set_attribute("payment.amount_inr", float(body.amount))
        span.set_attribute("gateway.mode", mode)

        # Existing failure modes
        if mode == "down":
            return gateway_error("GATEWAY_DOWN", "Gateway is down", mode, started)

        if mode == "slow":
            await asyncio.sleep(10)

        # Intermittent failures and random tail latency
        elif mode == "flaky":
            if random.random() < FLAKY_FAILURE_RATE:
                return gateway_error(
                    "GATEWAY_INTERMITTENT_FAILURE",
                    "Temporary gateway failure",
                    mode,
                    started,
                )

            if random.random() < 0.30:
                await asyncio.sleep(
                    random.uniform(FLAKY_SPIKE_MIN, FLAKY_SPIKE_MAX)
                )

        # Gateway approves only after the booking hold may have expired.
        # This intentionally creates a delayed-approval scenario.
        elif mode == "limbo":
            await asyncio.sleep(LIMBO_DELAY_SECONDS)

        # Combined hidden fault: intermittent 503 + random latency.
        elif mode == "mystery":
            await asyncio.sleep(
                random.uniform(MYSTERY_DELAY_MIN, MYSTERY_DELAY_MAX)
            )

            if random.random() < MYSTERY_FAILURE_RATE:
                return gateway_error(
                    "MYSTERY_GATEWAY_FAILURE",
                    "Unexpected payment gateway response",
                    mode,
                    started,
                )

        elapsed = time.perf_counter() - started
        exemplar = metrics._trace_exemplar()
        metrics.GATEWAY_CHARGE_REQUESTS_TOTAL.labels(mode=mode, outcome="approved", error_code="NONE").inc(
            exemplar=exemplar
        )
        metrics.GATEWAY_CHARGE_DURATION_SECONDS.labels(mode=mode, outcome="approved").observe(
            elapsed, exemplar=exemplar
        )
        span.set_attribute("gateway.outcome", "APPROVED")
        return {
            "status": "APPROVED",
            "bookingId": body.bookingId,
            "amount": body.amount,
        }


@app.post("/admin/mode")
def set_mode(body: Mode):
    if body.mode not in ALLOWED_MODES:
        return JSONResponse(
            status_code=400,
            content={
                "code": "VALIDATION_ERROR",
                "message": f"mode must be one of: {', '.join(ALLOWED_MODES)}",
                "correlationId": correlation_id_var.get(),
            },
        )

    state["mode"] = body.mode
    _sync_mode_gauge()
    log.info("gateway mode switched to %s", state["mode"])
    return {"mode": state["mode"]}


_sync_mode_gauge()
metrics.setup_metrics(app, refresh_fn=_sync_mode_gauge)
setup_telemetry(app, SERVICE_NAME, instrument_sqlalchemy=False)
