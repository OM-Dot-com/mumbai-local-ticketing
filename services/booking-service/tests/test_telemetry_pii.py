"""Tests for OpenTelemetry PII masking, RedactingSpanExporter, and Span Links."""
from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import encode_spans
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import Status, StatusCode

from app.telemetry import (
    RedactingSpanExporter,
    current_traceparent,
    link_from_traceparent,
    mask_pii_text,
    scrub_mapping,
)


def test_mask_pii_text_and_scrub_mapping():
    assert mask_pii_text("Email a.user+1@rail.in failed") == "Email [REDACTED_EMAIL] failed"
    assert mask_pii_text("Bearer secret-tok-123") == "Bearer [REDACTED_TOKEN]"
    scrubbed = scrub_mapping(
        {
            "customerEmail": "commuter@example.com",
            "recipient": "commuter@example.com",
            "booking.id": "b-123",
            "note": "Contact commuter@example.com for refund",
        }
    )
    assert scrubbed["customerEmail"] == "[REDACTED_PII]"
    assert scrubbed["recipient"] == "[REDACTED_PII]"
    assert scrubbed["booking.id"] == "b-123"
    assert "commuter@example.com" not in scrubbed["note"]
    assert "[REDACTED_EMAIL]" in scrubbed["note"]


def test_redacting_span_exporter_masks_and_encodes_otlp():
    mem = InMemorySpanExporter()
    redacting = RedactingSpanExporter(mem)
    tp = TracerProvider()
    tp.add_span_processor(SimpleSpanProcessor(redacting))
    tr = tp.get_tracer("test")

    with tr.start_as_current_span("op") as span:
        span.set_attribute("customerEmail", "secret@example.com")
        span.set_attribute("booking.id", "b-42")
        span.add_event("notify", {"recipient": "secret@example.com", "info": "sent to secret@example.com"})
        span.set_status(Status(StatusCode.ERROR, "failed for secret@example.com"))

    spans = mem.get_finished_spans()
    assert len(spans) == 1
    s = spans[0]
    assert s.attributes["customerEmail"] == "[REDACTED_PII]"
    assert s.attributes["booking.id"] == "b-42"
    assert s.events[0].attributes["recipient"] == "[REDACTED_PII]"
    assert "secret@example.com" not in s.events[0].attributes["info"]
    assert "secret@example.com" not in (s.status.description or "")

    # Verify OTLP protobuf serialization succeeds on the redacted wrapper
    encoded = encode_spans(spans)
    assert "secret@example.com" not in str(encoded)


def test_link_from_traceparent_connects_originating_context():
    tp = TracerProvider()
    tr = tp.get_tracer("test-links")
    with tr.start_as_current_span("origin") as origin:
        parent_tp = current_traceparent()
        origin_tid = origin.get_span_context().trace_id
        origin_sid = origin.get_span_context().span_id

    assert parent_tp is not None
    link = link_from_traceparent(parent_tp, {"booking.id": "b-99", "customerEmail": "x@y.com"})
    assert link is not None
    assert link.context.trace_id == origin_tid
    assert link.context.span_id == origin_sid
    assert link.attributes["customerEmail"] == "[REDACTED_PII]"
