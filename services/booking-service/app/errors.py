"""One error format for every service: {"code", "message", "correlationId"}."""
import logging

from fastapi import Request
from fastapi.responses import JSONResponse
from opentelemetry import trace

from .logging_setup import correlation_id_var
from .metrics import BOOKING_VALIDATION_FAILURES_TOTAL
from .telemetry import mask_pii_text, record_span_error

log = logging.getLogger("booking-service")


class AppError(Exception):
    """Raise this from business code, e.g. AppError(409, "SEAT_UNAVAILABLE", "Seat already taken")."""

    def __init__(self, status_code: int, code: str, message: str):
        self.status_code = status_code
        self.code = code
        self.message = message


def error_body(code: str, message: str, request: Request | None = None) -> dict:
    cid = correlation_id_var.get()
    if (not cid or cid == "-") and request is not None:
        cid = getattr(request.state, "correlation_id", None) or request.headers.get("X-Correlation-Id") or "-"
    return {"code": code, "message": message, "correlationId": cid}


async def app_error_handler(request: Request, exc: AppError):
    request.state.error_code = exc.code
    if exc.status_code in (400, 422):
        BOOKING_VALIDATION_FAILURES_TOTAL.labels(error_code=exc.code).inc()
    span = trace.get_current_span()
    if span and span.is_recording():
        span.set_attribute("error.code", exc.code)
        span.set_attribute("error.message", mask_pii_text(exc.message))
        is_refund = exc.code == "REFUND_REQUIRED" or "must be refunded" in exc.message.lower()
        if exc.status_code >= 500 or is_refund:
            record_span_error(
                exc,
                error_code="REFUND_REQUIRED" if is_refund else exc.code,
                mark_error_status=True,
                span=span,
            )
    return JSONResponse(status_code=exc.status_code, content=error_body(exc.code, exc.message, request))


async def validation_error_handler(request: Request, exc):
    request.state.error_code = "VALIDATION_ERROR"
    BOOKING_VALIDATION_FAILURES_TOTAL.labels(error_code="VALIDATION_ERROR").inc()
    span = trace.get_current_span()
    if span and span.is_recording():
        span.set_attribute("error.code", "VALIDATION_ERROR")
    return JSONResponse(status_code=400, content=error_body("VALIDATION_ERROR", "Request is not valid", request))


async def unhandled_error_handler(request: Request, exc: Exception):
    request.state.error_code = "INTERNAL_ERROR"
    cid = getattr(request.state, "correlation_id", None) or request.headers.get("X-Correlation-Id") or "-"
    tok = correlation_id_var.set(cid)
    try:
        log.exception("unhandled error on %s %s", request.method, request.url.path)
    finally:
        correlation_id_var.reset(tok)
    record_span_error(exc, error_code="INTERNAL_ERROR", mark_error_status=True)
    return JSONResponse(status_code=500, content=error_body("INTERNAL_ERROR", "Something went wrong", request))
