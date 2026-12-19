"""JSON logs to stdout and OTLP/Loki, with correlationId, trace_id, span_id, and PII masking."""
import logging
import os
import sys
from contextvars import ContextVar

from opentelemetry.exporter.otlp.proto.http._log_exporter import OTLPLogExporter
from opentelemetry.sdk._logs import LoggerProvider, LoggingHandler
from opentelemetry.sdk._logs.export import BatchLogRecordProcessor
from opentelemetry.sdk.resources import Resource
from pythonjsonlogger import jsonlogger

from .telemetry import current_span_id, current_trace_id, mask_pii_text, scrub_value

correlation_id_var: ContextVar[str] = ContextVar("correlation_id", default="-")

_STANDARD_RECORD_ATTRS = frozenset(logging.LogRecord("", 0, "", 0, "", (), None).__dict__.keys()) | {
    "message",
    "asctime",
    "correlationId",
    "trace_id",
    "span_id",
    "service",
}

_LOGGER_PROVIDER: LoggerProvider | None = None


class _TelemetryAndPIIFilter(logging.Filter):
    def __init__(self, service_name: str) -> None:
        super().__init__()
        self.service_name = service_name

    def filter(self, record: logging.LogRecord) -> bool:
        record.service = self.service_name
        record.correlationId = correlation_id_var.get()
        record.trace_id = current_trace_id()
        record.span_id = current_span_id()

        if isinstance(record.msg, str):
            record.msg = mask_pii_text(record.msg)
        if record.args:
            if isinstance(record.args, tuple):
                record.args = tuple(
                    mask_pii_text(a) if isinstance(a, str) else a for a in record.args
                )
            elif isinstance(record.args, dict):
                record.args = {
                    k: scrub_value(str(k), v) for k, v in record.args.items()
                }

        for key in list(record.__dict__.keys()):
            if key not in _STANDARD_RECORD_ATTRS:
                record.__dict__[key] = scrub_value(key, record.__dict__[key])
        return True


def _get_logger_provider(service_name: str) -> LoggerProvider | None:
    global _LOGGER_PROVIDER
    logs_ep = os.getenv("OTEL_EXPORTER_OTLP_LOGS_ENDPOINT", "").strip()
    if not logs_ep:
        base_ep = os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT", "").strip()
        if base_ep:
            logs_ep = base_ep.replace(":4317", ":4318").rstrip("/") + "/v1/logs"
    otel_enabled = os.getenv("OTEL_ENABLED", "true" if logs_ep else "false").lower() == "true"
    if not otel_enabled or not logs_ep:
        return None
    if _LOGGER_PROVIDER is None:
        resource = Resource.create(
            {
                "service.name": service_name,
                "service.namespace": "mumbai-local-ticketing",
                "deployment.environment": os.getenv("ENVIRONMENT", "local"),
            }
        )
        provider = LoggerProvider(resource=resource)
        provider.add_log_record_processor(
            BatchLogRecordProcessor(OTLPLogExporter(endpoint=logs_ep))
        )
        _LOGGER_PROVIDER = provider
    return _LOGGER_PROVIDER


def setup_logging(service_name: str) -> logging.Logger:
    logger = logging.getLogger(service_name)
    if getattr(logger, "_lp_configured", False):
        return logger

    pii_filter = _TelemetryAndPIIFilter(service_name)

    stream_handler = logging.StreamHandler(sys.stdout)
    stream_handler.setFormatter(
        jsonlogger.JsonFormatter(
            "%(asctime)s %(levelname)s %(name)s %(service)s %(correlationId)s %(trace_id)s %(span_id)s %(message)s"
        )
    )
    stream_handler.addFilter(pii_filter)
    handlers: list[logging.Handler] = [stream_handler]

    provider = _get_logger_provider(service_name)
    if provider is not None:
        otel_handler = LoggingHandler(level=logging.INFO, logger_provider=provider)
        otel_handler.addFilter(pii_filter)
        handlers.append(otel_handler)

    logger.handlers = handlers
    logger.setLevel(logging.INFO)
    logger.propagate = False
    logger._lp_configured = True  # type: ignore[attr-defined]
    return logger
