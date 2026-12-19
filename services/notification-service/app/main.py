"""Notification Service - entry point.

Run:  uvicorn app.main:app --port 8004 --reload
Docs: http://localhost:8004/docs
"""
import asyncio
import os
import random
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from opentelemetry import trace
from opentelemetry.trace import Status, StatusCode
from pydantic import BaseModel
from fastapi.exceptions import RequestValidationError
from . import config, db, metrics
from .api import router as notifications_router
from .errors import (AppError, app_error_handler, validation_error_handler,
                     unhandled_error_handler)
from .logging_setup import correlation_id_var, setup_logging
from .telemetry import setup_telemetry

SERVICE_NAME = "notification-service"
log = setup_logging(SERVICE_NAME)


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    log.info("notification_db tables ensured")
    yield


app = FastAPI(title="Notification Service", version="1.0.0", lifespan=lifespan)
app.add_exception_handler(AppError, app_error_handler)
app.add_exception_handler(RequestValidationError, validation_error_handler)
app.add_exception_handler(Exception, unhandled_error_handler)


@app.middleware("http")
async def correlation_middleware(request: Request, call_next):
    cid = request.headers.get("X-Correlation-Id") or str(uuid.uuid4())
    request.state.correlation_id = cid
    tok = correlation_id_var.set(cid)
    span = trace.get_current_span()
    if span and span.is_recording():
        span.set_attribute("correlation.id", cid)
    log.info("request %s %s", request.method, request.url.path)
    try:
        response = await call_next(request)
        response.headers["X-Correlation-Id"] = cid
        log.info("response %s", response.status_code)
        return response
    finally:
        correlation_id_var.reset(tok)


# --- Pre-planted degradation hook (hackathon fault injection) ---------------
# Notifications are best-effort for the booking flow, so slowing or failing this
# service does NOT break bookings; it only shows up as latency / warnings when
# attendees trace booking -> seat -> payment -> notification.
degradation = {
    "delay_seconds": float(os.getenv("NOTIFICATION_DELAY_SECONDS", "0")),
    "failure_rate": float(os.getenv("NOTIFICATION_FAILURE_RATE", "0")),
}


class Degradation(BaseModel):
    delay_seconds: float = 0
    failure_rate: float = 0


@app.middleware("http")
async def degradation_middleware(request: Request, call_next):
    if request.url.path.startswith("/api/v1/notifications") and request.method == "POST":
        span = trace.get_current_span()
        if degradation["delay_seconds"] > 0:
            if span and span.is_recording():
                span.set_attribute("notification.degraded", True)
                span.set_attribute("notification.delay_seconds", degradation["delay_seconds"])
            await asyncio.sleep(degradation["delay_seconds"])
        if random.random() < degradation["failure_rate"]:
            request.state.error_code = "NOTIFICATION_UNAVAILABLE"
            metrics.NOTIFICATIONS_SENT_TOTAL.labels(type="ANY", outcome="DEGRADED_503").inc(
                exemplar=metrics._trace_exemplar()
            )
            if span and span.is_recording():
                span.set_attribute("notification.degraded", True)
                span.set_attribute("error.code", "NOTIFICATION_UNAVAILABLE")
                span.set_status(Status(StatusCode.ERROR, "Notification provider temporarily unavailable"))
            log.warning("degradation hook injected 503 NOTIFICATION_UNAVAILABLE")
            return JSONResponse(
                status_code=503,
                content={"code": "NOTIFICATION_UNAVAILABLE",
                         "message": "Notification provider temporarily unavailable",
                         "correlationId": correlation_id_var.get()},
            )
    return await call_next(request)


def _sync_degradation_gauges() -> None:
    metrics.NOTIFICATION_DEGRADATION_ACTIVE.labels(parameter="delay_seconds").set(degradation["delay_seconds"])
    metrics.NOTIFICATION_DEGRADATION_ACTIVE.labels(parameter="failure_rate").set(degradation["failure_rate"])


_sync_degradation_gauges()


@app.post("/admin/degrade", tags=["admin"])
def set_degradation(body: Degradation):
    """Toggle notification delay / 503s at runtime, e.g.
    curl -X POST localhost:8004/admin/degrade -H 'Content-Type: application/json' -d '{"delay_seconds":3,"failure_rate":0.3}'
    """
    degradation["delay_seconds"] = max(0.0, body.delay_seconds)
    degradation["failure_rate"] = min(1.0, max(0.0, body.failure_rate))
    _sync_degradation_gauges()
    return degradation


@app.get("/health", tags=["health"])
def health():
    return {"status": "UP", "service": SERVICE_NAME}


app.include_router(notifications_router)
metrics.setup_metrics(app)
setup_telemetry(app, SERVICE_NAME)
