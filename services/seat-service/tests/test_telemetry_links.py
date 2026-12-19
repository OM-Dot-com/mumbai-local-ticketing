"""Tests for Seat service hold trace context storage and expiry Span Links."""
from datetime import timedelta

from sqlalchemy import select

from app import db, rules
from .test_seats import API, client, expire, hold


def test_hold_saves_and_expire_cleans_trace_context(monkeypatch):
    # Ensure a valid trace context exists during hold by creating a real OTel span
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import SimpleSpanProcessor
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

    mem = InMemorySpanExporter()
    tp = TracerProvider()
    tp.add_span_processor(SimpleSpanProcessor(mem))
    monkeypatch.setattr(rules, "tracer", tp.get_tracer("seat-test"))

    r = hold("b-link-1", "A1")
    assert r.status_code == 200

    with db.engine.connect() as conn:
        saved = conn.execute(
            select(db.hold_trace_contexts.c.traceparent)
            .where(db.hold_trace_contexts.c.booking_id == "b-link-1")
        ).scalar()
    assert saved is not None and saved.startswith("00-")

    hold_span = [s for s in mem.get_finished_spans() if s.name == "seat.hold"][-1]
    hold_trace_id = hold_span.context.trace_id

    # Advance clock past hold expiry and run expire_holds
    future = rules._now() + timedelta(seconds=60)
    monkeypatch.setattr(rules, "_now", lambda: future)
    res = expire()
    assert res.status_code == 200 and res.json()["expiredCount"] == 1

    expiry_span = [s for s in mem.get_finished_spans() if s.name == "seat.expiry_job.expire_holds"][-1]
    assert any(lnk.context.trace_id == hold_trace_id for lnk in expiry_span.links)

    with db.engine.connect() as conn:
        remaining = conn.execute(
            select(db.hold_trace_contexts.c.traceparent)
            .where(db.hold_trace_contexts.c.booking_id == "b-link-1")
        ).scalar()
    assert remaining is None
