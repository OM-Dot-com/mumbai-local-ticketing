"""Payment Service - entry point.

Run:  uvicorn app.main:app --port 8003 --reload
Docs: http://localhost:8003/docs
"""
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from opentelemetry import trace
from . import config, db, metrics
from .api.payments import router as payments_router
from .errors import (AppError, app_error_handler, validation_error_handler,
                     unhandled_error_handler)
from .logging_setup import correlation_id_var, setup_logging
from .telemetry import setup_telemetry

SERVICE_NAME = "payment-service"
log = setup_logging(SERVICE_NAME)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Creates payment_db tables from schema.sql if missing. Safe to run every
    # startup (CREATE TABLE IF NOT EXISTS) - a fresh clone needs no manual
    # `mysql ... < schema.sql` step, matching seat-service and
    # notification-service.
    db.init_db()
    log.info("payment_db tables ensured")
    yield


app = FastAPI(title="Payment Service", version="1.0.0", lifespan=lifespan)
app.include_router(payments_router)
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


@app.get("/health", tags=["health"])
def health():
    return {"status": "UP", "service": SERVICE_NAME}


metrics.setup_metrics(app)
setup_telemetry(app, SERVICE_NAME)
