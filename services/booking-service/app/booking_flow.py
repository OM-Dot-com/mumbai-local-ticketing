"""The booking flow: Booking coordinates Seat, Payment and Notification.

    create : validate -> Seat.hold -> save booking HELD                     (201)
    pay    : idempotency -> BR3 -> claim -> Payment.charge -> Seat.confirm
             -> booking CONFIRMED -> Notification (best effort)          (200)
    cancel : state check -> booking CANCELLED -> Seat.release            (200)
    expire : every HELD booking past its hold -> EXPIRED                 (200)

Business rules live in rules.py, SQL in db.py, HTTP calls in clients.py.
This file only decides the ORDER of the steps and what to undo when one fails.
"""
import json
import logging
import uuid
from datetime import timedelta

from . import clients, clock, config, db, metrics, rules
from .errors import AppError, error_body
from .telemetry import (
    corridor_meta,
    current_traceparent,
    get_tracer,
    link_from_traceparent,
    record_span_error,
)

log = logging.getLogger("booking-service")
tracer = get_tracer("booking-service")


def _view(b: dict) -> dict:
    """The JSON shape of a booking returned by every endpoint."""
    return {
        "bookingId": b["id"],
        "eventId": b["event_id"],
        "seats": b["seats"],
        "customerEmail": b["customer_email"],
        "amount": b["amount"],
        "status": b["status"],
        "holdExpiresAt": clock.iso(b["hold_expires_at"]),
        "paymentId": b.get("payment_id"),
        "createdAt": clock.iso(b["created_at"]),
    }


def _stale_before(now):
    return now - timedelta(seconds=config.PAY_LOCK_TTL_SECONDS)


def _load(booking_id: str) -> dict:
    """Read a booking, 404 if missing. A HELD booking whose time is up is marked EXPIRED here
    (lazy expiry), so a reader never sees a HELD booking that can no longer be paid."""
    b = db.get_booking(booking_id)
    if b is None:
        raise AppError(404, "BOOKING_NOT_FOUND", f"Booking {booking_id} does not exist")
    now = clock.now()
    if b["status"] == rules.HELD and rules.is_hold_expired(b["hold_expires_at"], now):
        if db.mark_expired(booking_id, now, _stale_before(now)):
            c_code = corridor_meta(b["event_id"])[0]
            metrics.BOOKINGS_STATE_TRANSITIONS_TOTAL.labels(corridor=c_code, status=rules.EXPIRED).inc()
            log.info("booking expired (found on read)", extra={"bookingId": booking_id})
        b = db.get_booking(booking_id)
    return b


# ---------------------------------------------------------------- create
def create_booking(event_id: int, seats: list[str], customer_email: str) -> dict:
    corridor_code, corridor_name = corridor_meta(event_id)
    with tracer.start_as_current_span("booking.create") as span:
        span.set_attribute("corridor.id", event_id)
        span.set_attribute("corridor.code", corridor_code)
        span.set_attribute("corridor.name", corridor_name)

        seats = rules.check_requested_seats(seats, config.MAX_SEATS_PER_BOOKING)
        amount = rules.booking_amount(len(seats), config.SEAT_PRICE)
        booking_id = str(uuid.uuid4())   # created here so Seat can store it with the hold
        span.set_attribute("booking.id", booking_id)
        span.set_attribute("booking.seat_count", len(seats))
        span.set_attribute("booking.amount_inr", float(amount))

        # Read the clock BEFORE Seat starts its hold: our expiry is then never later than
        # Seat's, so Booking never accepts a payment for a hold that Seat already dropped.
        started = clock.now()
        hold_expires_at = started + timedelta(seconds=config.HOLD_SECONDS)

        try:
            clients.hold_seats(booking_id, event_id, seats)
        except AppError as exc:
            span.set_attribute("booking.outcome", exc.code)
            metrics.BOOKINGS_CREATED_TOTAL.labels(corridor=corridor_code, outcome=exc.code).inc()
            if exc.status_code in (409, 422):
                metrics.BOOKING_CONFLICTS_TOTAL.labels(
                    corridor=corridor_code, status_code=str(exc.status_code), error_code=exc.code
                ).inc(exemplar=metrics._trace_exemplar())
            if exc.status_code >= 500:
                # We do not know if Seat held the seats before failing; free them to be safe.
                clients.release_seats(booking_id, event_id, seats)
            log.info("booking rejected: %s", exc.code, extra={"eventId": event_id, "seats": seats})
            raise

        try:
            db.insert_booking(booking_id, event_id, customer_email, amount, seats,
                              hold_expires_at, started)
            db.save_booking_trace(booking_id, current_traceparent(), started)
        except Exception as exc:
            # Compensation: the seats are held but we could not record the booking.
            metrics.BOOKINGS_CREATED_TOTAL.labels(corridor=corridor_code, outcome="DB_ERROR").inc()
            record_span_error(exc, error_code="BOOKING_PERSIST_FAILED", span=span)
            log.exception("could not save booking; releasing seats", extra={"bookingId": booking_id})
            clients.release_seats(booking_id, event_id, seats)
            raise

        metrics.BOOKINGS_CREATED_TOTAL.labels(corridor=corridor_code, outcome="HELD").inc()
        metrics.BOOKINGS_STATE_TRANSITIONS_TOTAL.labels(corridor=corridor_code, status=rules.HELD).inc()
        span.set_attribute("booking.status", rules.HELD)
        log.info("booking created", extra={"bookingId": booking_id, "seats": seats,
                                           "status": rules.HELD})
        return _view(db.get_booking(booking_id))


def get_booking(booking_id: str) -> dict:
    with tracer.start_as_current_span("booking.get") as span:
        span.set_attribute("booking.id", booking_id)
        b = _load(booking_id)
        span.set_attribute("booking.status", b["status"])
        span.set_attribute("corridor.id", b["event_id"])
        span.set_attribute("corridor.code", corridor_meta(b["event_id"])[0])
        return _view(b)


# ------------------------------------------------------------------- pay
def pay_with_idempotency(booking_id: str, idem_key: str, path: str) -> tuple[int, dict, bool]:
    """BR4 (Booking side). Returns (status_code, body, replayed)."""
    with tracer.start_as_current_span("booking.pay_with_idempotency") as span:
        span.set_attribute("booking.id", booking_id)
        req_hash = rules.request_fingerprint("POST", path, None)
        existing = db.idem_begin(idem_key, booking_id, req_hash, clock.now())
        if existing is not None:
            b_lookup = db.get_booking(booking_id)
            c_code = corridor_meta(b_lookup["event_id"])[0] if b_lookup else "unknown"
            try:
                rules.check_idempotent_repeat(existing["request_hash"], existing["status"], req_hash)
            except AppError as exc:
                if exc.status_code in (409, 422):
                    metrics.BOOKING_CONFLICTS_TOTAL.labels(
                        corridor=c_code, status_code=str(exc.status_code), error_code=exc.code
                    ).inc(exemplar=metrics._trace_exemplar())
                if exc.status_code == 422:
                    metrics.BOOKING_VALIDATION_FAILURES_TOTAL.labels(error_code=exc.code).inc()
                raise
            metrics.BOOKING_IDEMPOTENT_REPLAYS_TOTAL.labels(
                corridor=c_code, outcome=f"http_{existing['response_code']}"
            ).inc()
            span.set_attribute("booking.idempotent_replay", True)
            span.set_attribute("http.response_code", existing["response_code"])
            log.info("idempotent replay: returning saved response",
                     extra={"bookingId": booking_id, "idempotencyKey": idem_key,
                            "savedStatus": existing["response_code"]})
            return existing["response_code"], json.loads(existing["response_body"]), True

        span.set_attribute("booking.idempotent_replay", False)
        try:
            body = pay(booking_id, idem_key)
        except AppError as exc:
            span.set_attribute("error.code", exc.code)
            if rules.is_final_outcome(exc.status_code, exc.code):
                db.idem_finish(idem_key, exc.status_code,
                               json.dumps(error_body(exc.code, exc.message)), clock.now())
            else:
                db.idem_drop(idem_key)   # retryable: same key may be sent again
            raise
        except Exception as exc:
            record_span_error(exc, error_code="INTERNAL_ERROR", span=span)
            db.idem_drop(idem_key)
            raise
        db.idem_finish(idem_key, 200, json.dumps(body), clock.now())
        return 200, body, False


def pay(booking_id: str, idem_key: str) -> dict:
    with tracer.start_as_current_span("booking.pay") as span:
        span.set_attribute("booking.id", booking_id)
        b = _load(booking_id)
        corridor_code, corridor_name = corridor_meta(b["event_id"])
        span.set_attribute("corridor.id", b["event_id"])
        span.set_attribute("corridor.code", corridor_code)
        span.set_attribute("corridor.name", corridor_name)
        span.set_attribute("booking.amount_inr", float(b["amount"]))

        now = clock.now()
        # BR3: only a HELD, unexpired booking can be paid.
        try:
            rules.check_payable(b["status"], b["hold_expires_at"], now)
        except AppError as exc:
            if exc.status_code in (409, 422):
                metrics.BOOKING_CONFLICTS_TOTAL.labels(
                    corridor=corridor_code, status_code=str(exc.status_code), error_code=exc.code
                ).inc(exemplar=metrics._trace_exemplar())
            raise

        # The same check again, but atomic in the database, so two payments with
        # DIFFERENT keys for the same booking cannot both go ahead.
        if not db.claim_for_payment(booking_id, idem_key, now, _stale_before(now)):
            b = _load(booking_id)
            try:
                rules.check_payable(b["status"], b["hold_expires_at"], clock.now())
            except AppError as exc:
                if exc.status_code in (409, 422):
                    metrics.BOOKING_CONFLICTS_TOTAL.labels(
                        corridor=corridor_code, status_code=str(exc.status_code), error_code=exc.code
                    ).inc(exemplar=metrics._trace_exemplar())
                raise
            metrics.BOOKING_CONFLICTS_TOTAL.labels(
                corridor=corridor_code, status_code="409", error_code="PAYMENT_IN_PROGRESS"
            ).inc(exemplar=metrics._trace_exemplar())
            raise AppError(409, "PAYMENT_IN_PROGRESS",
                           "Another payment for this booking is in progress")

        # Step 1: charge. On any failure the booking stays HELD and can be paid again.
        try:
            payment = clients.charge(booking_id, b["amount"], idem_key)
        except AppError as exc:
            db.release_pay_lock(booking_id, idem_key, clock.now())
            if exc.status_code in (409, 422):
                metrics.BOOKING_CONFLICTS_TOTAL.labels(
                    corridor=corridor_code, status_code=str(exc.status_code), error_code=exc.code
                ).inc(exemplar=metrics._trace_exemplar())
            span.set_attribute("booking.outcome", exc.code)
            log.warning("payment failed; booking stays HELD: %s", exc.code,
                        extra={"bookingId": booking_id})
            raise
        payment_id = str(payment.get("paymentId") or payment.get("id") or "") or None
        if payment_id:
            span.set_attribute("payment.id", payment_id)
        log.info("payment approved", extra={"bookingId": booking_id, "paymentId": payment_id})

        # Step 2: confirm the seats (only after the money is taken).
        try:
            clients.confirm_seats(booking_id, b["event_id"], b["seats"])
        except clients.SeatConfirmRejected as rej:
            # Known gap (report section 9): the payment went through but Seat has
            # already released the hold. A real system would refund automatically.
            now_err = clock.now()
            db.release_pay_lock(booking_id, idem_key, now_err)
            if db.mark_expired(booking_id, now_err, _stale_before(now_err)):
                metrics.BOOKINGS_STATE_TRANSITIONS_TOTAL.labels(
                    corridor=corridor_code, status=rules.EXPIRED
                ).inc()
            newly_recorded = db.record_financial_risk(
                booking_id, b["event_id"], float(b["amount"]), payment_id, now_err
            )
            exemplar = metrics._trace_exemplar()
            metrics.BOOKING_REFUND_REQUIRED_TOTAL.labels(
                corridor=corridor_code, error_code=rej.code
            ).inc(exemplar=exemplar)
            if newly_recorded:
                metrics.BOOKING_REFUND_REQUIRED_INR_TOTAL.labels(
                    corridor=corridor_code
                ).inc(float(b["amount"]))
            metrics.BOOKING_CONFLICTS_TOTAL.labels(
                corridor=corridor_code, status_code="409", error_code="REFUND_REQUIRED"
            ).inc(exemplar=exemplar)
            orig_tp = db.get_booking_trace(booking_id)
            orig_link = link_from_traceparent(
                orig_tp, {"booking.id": booking_id, "link.reason": "originating_booking_hold"}
            )
            links = [orig_link] if orig_link else []
            with tracer.start_as_current_span("booking.refund_required", links=links) as limbo_span:
                limbo_span.set_attribute("booking.id", booking_id)
                limbo_span.set_attribute("corridor.id", b["event_id"])
                limbo_span.set_attribute("corridor.code", corridor_code)
                limbo_span.set_attribute("financial.refund_required", True)
                limbo_span.set_attribute("financial.amount_inr", float(b["amount"]))
                limbo_span.set_attribute("seat.rejection_code", rej.code)
                if payment_id:
                    limbo_span.set_attribute("payment.id", payment_id)
                record_span_error(rej, error_code="REFUND_REQUIRED", span=limbo_span)
            log.error("REFUND_REQUIRED: paid but seats could not be confirmed (%s)", rej.code,
                      extra={"bookingId": booking_id, "paymentId": payment_id,
                             "corridor": corridor_code, "amountInr": float(b["amount"])})
            raise AppError(409, "HOLD_EXPIRED",
                           f"Seats were released before confirmation; payment {payment_id} "
                           "must be refunded")
        except AppError as exc:
            # Seat is down. Booking stays HELD; a retry with the SAME key replays the
            # payment (no second charge) and tries to confirm again.
            db.release_pay_lock(booking_id, idem_key, clock.now())
            span.set_attribute("booking.outcome", exc.code)
            log.warning("payment taken but Seat unavailable; retry with the same key",
                        extra={"bookingId": booking_id, "paymentId": payment_id})
            raise

        # Step 3: HELD -> CONFIRMED.
        if not db.mark_confirmed(booking_id, idem_key, payment_id, clock.now()):
            log.error("could not mark booking CONFIRMED after payment",
                      extra={"bookingId": booking_id, "paymentId": payment_id})
            raise AppError(409, "INVALID_STATE_CHANGE", "Booking changed while it was being paid")
        metrics.BOOKINGS_STATE_TRANSITIONS_TOTAL.labels(
            corridor=corridor_code, status=rules.CONFIRMED
        ).inc()
        metrics.BOOKING_CONFIRMED_REVENUE_INR_TOTAL.labels(
            corridor=corridor_code
        ).inc(float(b["amount"]))
        span.set_attribute("booking.status", rules.CONFIRMED)
        log.info("booking confirmed", extra={"bookingId": booking_id, "status": rules.CONFIRMED,
                                             "corridor": corridor_code, "amountInr": float(b["amount"])})

        # Step 4: notification is best effort and cannot undo the booking.
        clients.notify(booking_id, "BOOKING_CONFIRMED",
                       f"Booking {booking_id} confirmed for seats {', '.join(b['seats'])}",
                       b["customer_email"])
        return _view(db.get_booking(booking_id))


# ---------------------------------------------------------------- cancel
def cancel(booking_id: str) -> dict:
    with tracer.start_as_current_span("booking.cancel") as span:
        span.set_attribute("booking.id", booking_id)
        b = _load(booking_id)
        corridor_code, _ = corridor_meta(b["event_id"])
        span.set_attribute("corridor.id", b["event_id"])
        span.set_attribute("corridor.code", corridor_code)
        try:
            rules.ensure_transition(b["status"], rules.CANCELLED)
        except AppError as exc:
            metrics.BOOKING_CONFLICTS_TOTAL.labels(
                corridor=corridor_code, status_code=str(exc.status_code), error_code=exc.code
            ).inc(exemplar=metrics._trace_exemplar())
            raise

        now = clock.now()
        if not db.mark_cancelled(booking_id, now, _stale_before(now)):
            b = _load(booking_id)
            rules.ensure_transition(b["status"], rules.CANCELLED)   # it changed meanwhile
            metrics.BOOKING_CONFLICTS_TOTAL.labels(
                corridor=corridor_code, status_code="409", error_code="PAYMENT_IN_PROGRESS"
            ).inc(exemplar=metrics._trace_exemplar())
            raise AppError(409, "PAYMENT_IN_PROGRESS",
                           "Booking is being paid right now and cannot be cancelled")
        metrics.BOOKINGS_STATE_TRANSITIONS_TOTAL.labels(
            corridor=corridor_code, status=rules.CANCELLED
        ).inc()
        span.set_attribute("booking.status", rules.CANCELLED)
        log.info("booking cancelled", extra={"bookingId": booking_id, "status": rules.CANCELLED})

        # Booking is CANCELLED first, seats freed second: if the release call fails,
        # Seat's expiry job frees them within HOLD_SECONDS, and nobody can pay meanwhile.
        clients.release_seats(booking_id, b["event_id"], b["seats"])
        clients.notify(booking_id, "BOOKING_CANCELLED", f"Booking {booking_id} cancelled",
                       b["customer_email"])
        return _view(db.get_booking(booking_id))


# ---------------------------------------------------------------- expire
def expire_due() -> dict:
    """Mark every HELD booking whose hold time has passed as EXPIRED. Safe to run twice."""
    now = clock.now()
    stale_before = _stale_before(now)
    trace_rows = db.get_expiring_booking_traces(now, stale_before)
    links = [
        lnk for bid, eid, tp in trace_rows
        if (lnk := link_from_traceparent(tp, {"booking.id": bid, "corridor.id": eid, "link.reason": "hold_expired"}))
    ]
    with tracer.start_as_current_span("booking.expire_due", links=links) as span:
        count = db.expire_due_bookings(now, stale_before)
        if count:
            for _bid, eid, _tp in trace_rows:
                metrics.BOOKINGS_STATE_TRANSITIONS_TOTAL.labels(
                    corridor=corridor_meta(eid)[0], status=rules.EXPIRED
                ).inc()
        span.set_attribute("booking.expired_count", count)
        span.set_attribute("booking.linked_traces_count", len(links))
        log.info("expiry run", extra={"expiredCount": count})
        return {"expiredCount": count}
