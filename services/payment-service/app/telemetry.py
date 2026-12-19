"""OpenTelemetry distributed tracing, W3C propagation, Span Links, and PII redaction."""
import os
import re
from typing import Any, Mapping, Sequence

from fastapi import FastAPI
from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
from opentelemetry.propagate import get_global_textmap, set_global_textmap
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import Event, ReadableSpan, TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor, SpanExporter, SpanExportResult
from opentelemetry.trace import Link, Status, StatusCode
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_BEARER_RE = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*")
_SENSITIVE_KEYS = {
    "customeremail",
    "customer_email",
    "email",
    "recipient",
    "password",
    "passwd",
    "secret",
    "authorization",
    "cookie",
    "set_cookie",
    "x_api_key",
}

CORRIDOR_MAP: dict[int, tuple[str, str]] = {
    1: ("western", "Western Line: Churchgate - Virar"),
    2: ("central", "Central Line: CSMT - Kalyan"),
    3: ("harbour", "Harbour Line: CSMT - Panvel"),
}

_TRACE_INITIALIZED = False
_HTTPX_INSTRUMENTED = False
_SQLALCHEMY_INSTRUMENTED = False


def corridor_meta(event_id: int) -> tuple[str, str]:
    return CORRIDOR_MAP.get(event_id, (f"event_{event_id}", f"Event {event_id}"))


def mask_pii_text(value: str) -> str:
    masked = _EMAIL_RE.sub("[REDACTED_EMAIL]", value)
    return _BEARER_RE.sub("Bearer [REDACTED_TOKEN]", masked)


def _is_sensitive_key(key: str) -> bool:
    norm = key.lower().replace("-", "_").replace(".", "_")
    if norm in _SENSITIVE_KEYS:
        return True
    return norm.endswith("_email") or norm.endswith("_password") or norm.endswith("_secret")


def scrub_value(key: str, value: Any) -> Any:
    if _is_sensitive_key(key):
        return "[REDACTED_PII]"
    if isinstance(value, str):
        return mask_pii_text(value)
    if isinstance(value, (list, tuple)):
        return type(value)(mask_pii_text(v) if isinstance(v, str) else v for v in value)
    return value


def scrub_mapping(attrs: Mapping[str, Any] | None) -> dict[str, Any]:
    if not attrs:
        return {}
    return {str(k): scrub_value(str(k), v) for k, v in attrs.items()}


class _RedactedSpan:
    """Proxy wrapping ReadableSpan so PII is masked before OTLP export."""

    def __init__(self, span: ReadableSpan) -> None:
        self._span = span
        self._attributes = scrub_mapping(span.attributes)
        self._events = [
            Event(
                name=ev.name,
                attributes=scrub_mapping(ev.attributes),
                timestamp=ev.timestamp,
            )
            for ev in (span.events or ())
        ]
        if span.status:
            desc = mask_pii_text(span.status.description) if span.status.description else None
            self._status = Status(span.status.status_code, desc)
        else:
            self._status = Status(StatusCode.UNSET)

    @property
    def attributes(self):
        return self._attributes

    @property
    def events(self):
        return self._events

    @property
    def status(self):
        return self._status

    def __getattr__(self, item: str) -> Any:
        return getattr(self._span, item)


class RedactingSpanExporter(SpanExporter):
    """SpanExporter decorator that masks customer emails and secrets prior to export."""

    def __init__(self, delegate: SpanExporter) -> None:
        self._delegate = delegate

    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        sanitized = [_RedactedSpan(s) for s in spans]
        return self._delegate.export(sanitized)  # type: ignore[arg-type]

    def shutdown(self) -> None:
        self._delegate.shutdown()

    def force_flush(self, timeout_millis: int = 30000) -> bool:
        return self._delegate.force_flush(timeout_millis)


def current_trace_id() -> str:
    span = trace.get_current_span()
    ctx = span.get_span_context() if span else None
    if ctx and ctx.is_valid:
        return f"{ctx.trace_id:032x}"
    return ""


def current_span_id() -> str:
    span = trace.get_current_span()
    ctx = span.get_span_context() if span else None
    if ctx and ctx.is_valid:
        return f"{ctx.span_id:016x}"
    return ""


def current_traceparent() -> str | None:
    span = trace.get_current_span()
    ctx = span.get_span_context() if span else None
    if not ctx or not ctx.is_valid:
        return None
    carrier: dict[str, str] = {}
    get_global_textmap().inject(carrier)
    return carrier.get("traceparent")


def link_from_traceparent(traceparent: str | None, attributes: Mapping[str, Any] | None = None) -> Link | None:
    if not traceparent:
        return None
    ctx = get_global_textmap().extract({"traceparent": traceparent})
    span_ctx = trace.get_current_span(ctx).get_span_context()
    if not span_ctx or not span_ctx.is_valid:
        return None
    return Link(span_ctx, attributes=scrub_mapping(attributes))


def record_span_error(
    exc: BaseException,
    *,
    error_code: str | None = None,
    mark_error_status: bool = True,
    span: trace.Span | None = None,
) -> None:
    target = span or trace.get_current_span()
    if not target or not target.is_recording():
        return
    if error_code:
        target.set_attribute("error.code", error_code)
    if mark_error_status:
        target.record_exception(exc)
        target.set_status(Status(StatusCode.ERROR, mask_pii_text(str(exc))))


def get_tracer(name: str) -> trace.Tracer:
    return trace.get_tracer(name)


def setup_telemetry(
    app: FastAPI,
    service_name: str,
    *,
    instrument_sqlalchemy: bool = True,
) -> None:
    global _TRACE_INITIALIZED, _HTTPX_INSTRUMENTED, _SQLALCHEMY_INSTRUMENTED

    set_global_textmap(TraceContextTextMapPropagator())

    if not _TRACE_INITIALIZED:
        resource = Resource.create(
            {
                "service.name": service_name,
                "service.namespace": "mumbai-local-ticketing",
                "service.version": "2.0.0",
                "deployment.environment": os.getenv("ENVIRONMENT", "local"),
            }
        )
        tracer_provider = TracerProvider(resource=resource)
        otlp_endpoint = os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT", "").strip()
        otel_enabled = os.getenv("OTEL_ENABLED", "true" if otlp_endpoint else "false").lower() == "true"
        if otel_enabled and otlp_endpoint:
            exporter = RedactingSpanExporter(
                OTLPSpanExporter(endpoint=otlp_endpoint, insecure=True)
            )
            tracer_provider.add_span_processor(BatchSpanProcessor(exporter))
        trace.set_tracer_provider(tracer_provider)
        _TRACE_INITIALIZED = True

    if not getattr(app, "_otel_fast_instrumented", False):
        excluded = os.getenv("OTEL_EXCLUDE_URLS", "")
        FastAPIInstrumentor.instrument_app(app, excluded_urls=excluded or None)
        app._otel_fast_instrumented = True  # type: ignore[attr-defined]

    if not _HTTPX_INSTRUMENTED:
        HTTPXClientInstrumentor().instrument()
        _HTTPX_INSTRUMENTED = True

    if instrument_sqlalchemy and not _SQLALCHEMY_INSTRUMENTED:
        from opentelemetry.instrumentation.sqlalchemy import SQLAlchemyInstrumentor

        SQLAlchemyInstrumentor().instrument()
        _SQLALCHEMY_INSTRUMENTED = True
