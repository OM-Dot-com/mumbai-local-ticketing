"""Business rules for this service live here (one function per rule).

Tag every rule with its id, for example:
    # BR1: a seat belongs to one booking at a time
and write a test named test_BR1_... so the report can trace rule -> code -> test.

The rule checks themselves are the WHERE clauses in db.py; a refused UPDATE changes nothing.
Only after that do we read the seats, to explain the refusal (404 vs 409, which seat).
"""
from datetime import datetime, timedelta, timezone
from typing import Optional

from opentelemetry import trace

from . import config, db, metrics
from .errors import AppError
from .telemetry import corridor_meta, current_traceparent, get_tracer, link_from_traceparent

tracer = get_tracer("seat-service")


def _now() -> datetime:
    """Naive UTC, whole seconds (MySQL DATETIME has no fraction, so what we return is what we store)."""
    return datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)


def _iso(t) -> Optional[str]:
    if isinstance(t, str):  # SQLite (tests) returns DATETIME as text
        t = datetime.fromisoformat(t)
    return t.isoformat() + "Z" if t else None


def _require_seats(event_id: int, seat_nos: list[str]) -> dict[str, dict]:
    """404 if the event or any seat does not exist; else the seats' current state."""
    if not db.event_exists(event_id):
        raise AppError(404, "EVENT_NOT_FOUND", f"Event {event_id} does not exist")
    found = db.get_seats(event_id, seat_nos)
    missing = [s for s in seat_nos if s not in found]
    if missing:
        raise AppError(404, "SEAT_NOT_FOUND", f"Seat {', '.join(missing)} does not exist for event {event_id}")
    return found


def _seats_phrase(seat_nos: list[str]) -> str:
    return f"Seat {seat_nos[0]} is" if len(seat_nos) == 1 else f"Seats {', '.join(seat_nos)} are"


def _result(booking_id: str, event_id: int, seat_nos: list[str], status: str, **extra) -> dict:
    return {"bookingId": booking_id, "eventId": event_id, "seats": seat_nos, "status": status, **extra}


def list_seats(event_id: int) -> list[dict]:
    with tracer.start_as_current_span("seat.list") as span:
        corridor_code, _ = corridor_meta(event_id)
        span.set_attribute("corridor.id", event_id)
        span.set_attribute("corridor.code", corridor_code)
        if not db.event_exists(event_id):
            raise AppError(404, "EVENT_NOT_FOUND", f"Event {event_id} does not exist")
        result = [{**s, "holdExpiresAt": _iso(s["holdExpiresAt"])} for s in db.list_seats(event_id)]
        span.set_attribute("seat.count", len(result))
        return result


# BR1: a seat belongs to one booking at a time (all requested seats are held, or none)
def hold_seats(booking_id: str, event_id: int, seat_nos: list[str]) -> dict:
    with tracer.start_as_current_span("seat.hold") as span:
        corridor_code, _ = corridor_meta(event_id)
        span.set_attribute("booking.id", booking_id)
        span.set_attribute("corridor.id", event_id)
        span.set_attribute("corridor.code", corridor_code)
        span.set_attribute("seat.count", len(seat_nos))

        now = _now()
        expires_at = now + timedelta(seconds=config.HOLD_SECONDS)
        if not db.hold_seats(event_id, seat_nos, booking_id, expires_at):
            found = _require_seats(event_id, seat_nos)
            held = [s for s in seat_nos if found[s]["status"] == db.HELD]
            sold = [s for s in seat_nos if found[s]["status"] == db.SOLD]
            parts = ([f"{_seats_phrase(held)} already held"] if held else []) + \
                    ([f"{_seats_phrase(sold)} already sold"] if sold else [])
            detail = "; ".join(parts) or "A seat was taken by another booking"
            span.set_attribute("seat.outcome", "SEAT_UNAVAILABLE")
            metrics.SEAT_OPERATIONS_TOTAL.labels(operation="hold", corridor=corridor_code, outcome="SEAT_UNAVAILABLE").inc()
            raise AppError(409, "SEAT_UNAVAILABLE", detail)

        db.save_hold_trace(booking_id, current_traceparent(), now)
        metrics.SEAT_OPERATIONS_TOTAL.labels(operation="hold", corridor=corridor_code, outcome="HELD").inc()
        span.set_attribute("seat.outcome", db.HELD)
        return _result(booking_id, event_id, seat_nos, db.HELD, holdExpiresAt=_iso(expires_at))


# BR2: a seat is sold only while this booking's hold is still valid; a retry of a sale is a no-op
def confirm_seats(booking_id: str, event_id: int, seat_nos: list[str]) -> dict:
    with tracer.start_as_current_span("seat.confirm") as span:
        corridor_code, _ = corridor_meta(event_id)
        span.set_attribute("booking.id", booking_id)
        span.set_attribute("corridor.id", event_id)
        span.set_attribute("corridor.code", corridor_code)
        span.set_attribute("seat.count", len(seat_nos))

        if not db.confirm_seats(event_id, seat_nos, booking_id, _now()):
            found = _require_seats(event_id, seat_nos)
            lost = [s for s in seat_nos
                    if not (found[s]["bookingId"] == booking_id and found[s]["status"] in (db.HELD, db.SOLD))]
            detail = (f"{_seats_phrase(lost)} no longer held by this booking" if lost
                      else "The hold has expired")
            span.set_attribute("seat.outcome", "HOLD_EXPIRED")
            metrics.SEAT_OPERATIONS_TOTAL.labels(operation="confirm", corridor=corridor_code, outcome="HOLD_EXPIRED").inc()
            raise AppError(409, "HOLD_EXPIRED", detail)

        db.delete_hold_traces([booking_id])
        metrics.SEAT_OPERATIONS_TOTAL.labels(operation="confirm", corridor=corridor_code, outcome="SOLD").inc()
        span.set_attribute("seat.outcome", db.SOLD)
        return _result(booking_id, event_id, seat_nos, db.SOLD)


# BR2: a paid (SOLD) seat is never released; releasing twice is a no-op
def release_seats(booking_id: str, event_id: int, seat_nos: list[str]) -> dict:
    with tracer.start_as_current_span("seat.release") as span:
        corridor_code, _ = corridor_meta(event_id)
        span.set_attribute("booking.id", booking_id)
        span.set_attribute("corridor.id", event_id)
        span.set_attribute("corridor.code", corridor_code)
        _require_seats(event_id, seat_nos)  # seats are never deleted, so this check cannot go stale
        released = db.release_seats(event_id, seat_nos, booking_id)
        if released > 0:
            db.delete_hold_traces([booking_id])
        metrics.SEAT_OPERATIONS_TOTAL.labels(
            operation="release", corridor=corridor_code, outcome="RELEASED" if released > 0 else "NOOP"
        ).inc()
        span.set_attribute("seat.released_count", released)
        return _result(booking_id, event_id, seat_nos, db.AVAILABLE, releasedCount=released)


# BR2: a hold expires after HOLD_SECONDS; a paid (SOLD) seat is never released
def expire_holds() -> dict:
    now = _now()
    expiring = db.get_expiring_hold_traces(now)
    has_parent = trace.get_current_span().get_span_context().is_valid
    if not expiring and not has_parent:
        return {"expiredCount": db.expire_holds(now)}

    links = [
        lnk for bid, eid, tp in expiring
        if (lnk := link_from_traceparent(
            tp,
            {"booking.id": bid, "corridor.id": eid, "link.reason": "hold_expired"},
        ))
    ]
    with tracer.start_as_current_span("seat.expiry_job.expire_holds", links=links) as span:
        count = db.expire_holds(now)
        expired_bookings = [bid for bid, _, _ in expiring]
        span.set_attribute("seat.expired_count", count)
        span.set_attribute("seat.expired_bookings_count", len(expired_bookings))
        span.set_attribute("seat.linked_traces_count", len(links))
        for bid, eid, tp in expiring:
            c_code = corridor_meta(eid)[0]
            metrics.SEAT_HOLDS_EXPIRED_TOTAL.labels(corridor=c_code).inc()
            span.add_event(
                "seat.hold.expired",
                attributes={
                    "booking.id": bid,
                    "corridor.id": eid,
                    "corridor.code": c_code,
                    "has_trace_link": bool(tp),
                },
            )
        db.delete_hold_traces(expired_bookings)
        return {"expiredCount": count}
