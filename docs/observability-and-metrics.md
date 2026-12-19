# LocalPulse 2.0 — Observability, Metrics & Collector Guide

## 1. OpenTelemetry Instrumentation (All 5 Services)

Each service (`booking-service`, `seat-service`, `payment-service`, `notification-service`, `mock-gateway`) initializes OpenTelemetry in `app/telemetry.py`:
- **FastAPI**: `FastAPIInstrumentor.instrument_app(app)`
- **HTTP Client**: `HTTPXClientInstrumentor().instrument()` (automatic W3C `traceparent` / `tracestate` injection)
- **MySQL**: `SQLAlchemyInstrumentor().instrument()` across `booking_db`, `seat_db`, `payment_db`, and `notification_db`
- **Custom Business Spans**:
  - `booking-service`: `booking.create`, `booking.get`, `booking.pay_with_idempotency`, `booking.pay`, `booking.refund_required`, `booking.cancel`, `booking.expire_due`, `client.seat.*`, `client.payment.charge`, `client.notification.send`
  - `seat-service`: `seat.list`, `seat.hold`, `seat.confirm`, `seat.release`, `seat.expiry_job.expire_holds` (with OpenTelemetry **Span Links** to originating `seat.hold` contexts)
  - `payment-service`: `payment.process`, `payment.gateway_charge`
  - `notification-service`: `notification.create`, `notification.list`
  - `mock-gateway`: `gateway.charge`
- **PII Masking**: `RedactingSpanExporter` masks sensitive keys (`customerEmail`, `recipient`, etc.) as `[REDACTED_PII]` and regex-masks email addresses (`[REDACTED_EMAIL]`) on attributes, span events, and status descriptions before OTLP export.

## 2. Prometheus Metrics & Bounded Cardinality Reference

All 5 services expose `/metrics` in both Prometheus text and OpenMetrics 1.0.0 formats (scraped every `5s` by Prometheus). Prohibited high-cardinality labels (`bookingId`, `booking_id`, `seat_no`, `customerEmail`, `idem_key`, `trace_id`) are blocked at registration via `_assert_bounded_labels()`.

### Technical RED Metrics (All 5 Services)
| Metric | Type | Bounded Labels | Exemplars |
|---|---|---|---|
| `http_requests_total` | Counter | `service`, `method`, `route`, `status_code`, `status_class` | — |
| `http_errors_total` | Counter | `service`, `method`, `route`, `status_code`, `error_code` | `trace_id` |
| `http_request_duration_seconds` | Histogram | `service`, `method`, `route`, `status_class` | `trace_id` |
| `service_up` | Gauge | `service` | — |

### Business & Financial Metrics
| Metric | Service | Bounded Labels | Description |
|---|---|---|---|
| `bookings_created_total` | `booking-service` | `corridor`, `outcome` | Booking creation outcomes (`HELD`, `SEAT_UNAVAILABLE`, etc.) |
| `bookings_state_transitions_total` | `booking-service` | `corridor`, `status` | Lifecycle transitions (`HELD`, `CONFIRMED`, `CANCELLED`, `EXPIRED`) |
| `booking_state_current` | `booking-service` | `corridor`, `status` | Live count of bookings per state from `booking_db` |
| `booking_inr_revenue_total` | `booking-service` | `corridor` | Live confirmed INR revenue per corridor (`western`, `central`, `harbour`) |
| `booking_inr_at_risk` | `booking-service` | `corridor`, `risk_type` | INR exposure by `refund_required`, `payment_in_flight`, `held_pending` |
| `booking_confirmed_revenue_inr_total` | `booking-service` | `corridor` | Cumulative confirmed INR (never double-counted on idempotent replay) |
| `booking_idempotent_replays_total` | `booking-service` | `corridor`, `outcome` | Safe BR4 replays (`Idempotent-Replayed: true`) |
| `booking_conflicts_total` | `booking-service` | `corridor`, `status_code`, `error_code` | `409`/`422` conflicts (with `trace_id` Exemplars) |
| `booking_validation_failures_total` | `booking-service` | `error_code` | `400`/`422` validation failures |
| `booking_refund_required_total` | `booking-service` | `corridor`, `error_code` | Paid-without-ticket limbo incidents (with `trace_id` Exemplars) |
| `booking_refund_required_inr_total` | `booking-service` | `corridor` | Cumulative INR placed in `REFUND_REQUIRED` limbo (idempotent per `booking_id`) |
| `booking_refund_required_current` | `booking-service` | `corridor` | Current count of unrecovered `REFUND_REQUIRED` bookings |
| `seat_operations_total` | `seat-service` | `operation`, `corridor`, `outcome` | Seat hold/confirm/release outcomes |
| `seat_holds_expired_total` | `seat-service` | `corridor` | Holds expired by BR2 background job |
| `seat_inventory_current` | `seat-service` | `corridor`, `status` | Live `AVAILABLE`/`HELD`/`SOLD` inventory |
| `payments_processed_total` | `payment-service` | `outcome`, `error_code` | Payment outcomes (`APPROVED`, `FAILED_GATEWAY`, `REPLAYED`, `IDEMPOTENCY_REUSED`) |
| `payment_gateway_duration_seconds` | `payment-service` | `outcome` | Gateway charge duration observed by payment-service (`trace_id` Exemplars) |
| `payments_amount_inr_total` | `payment-service` | `outcome` | INR processed per outcome (excluding replays) |
| `gateway_charge_requests_total` | `mock-gateway` | `mode`, `outcome`, `error_code` | Mock gateway `/charge` counts (`trace_id` Exemplars) |
| `gateway_charge_duration_seconds` | `mock-gateway` | `mode`, `outcome` | Gateway `/charge` latency (`trace_id` Exemplars) |
| `gateway_mode_active` | `mock-gateway` | `mode` | Currently active mode (`1` for active, `0` otherwise) |
| `notifications_sent_total` | `notification-service` | `type`, `outcome` | Notification deliveries vs `DEGRADED_503` |
| `notification_degradation_active` | `notification-service` | `parameter` | Current `delay_seconds` and `failure_rate` |

## 3. Loki Structured Logging & OTel Collector Hygiene

- **Log Shipping**: All 5 services emit JSON logs to stdout AND via OTLP HTTP (`http://otel-collector:4318/v1/logs`) to Loki with low-cardinality stream labels (`service_name`, `deployment_environment`, `service_namespace`) and structured metadata (`trace_id`, `span_id`, `correlationId`, `bookingId`, `paymentId`, `corridor`).
- **Collector Pipeline (`observability/otel-collector-config.yml`)**:
  1. `memory_limiter` (`limit_mib: 192`, `spike_limit_mib: 48`)
  2. `filter/drop_noise`: Drops `/health` and `/metrics` spans and routine INFO probe logs (`severity_number < 13`).
  3. `transform/redact_pii`: Regex-masks any email patterns in span attributes or log bodies as defense-in-depth.
  4. `tail_sampling`: Retains **100%** of `ERROR` spans, slow traces (`>450ms`), HTTP `>=400` responses, critical `error.code` traces (`REFUND_REQUIRED`, `HOLD_EXPIRED`, `PAYMENT_GATEWAY_UNAVAILABLE`, `SEAT_UNAVAILABLE`, etc.), and `seat.expiry_job.expire_holds` / `booking.refund_required` spans, while sampling **25%** of routine `200` traces.
- **Measured Before/After Collector Savings (Phase 4 Baseline)**:
  - Traces: `1,261` spans accepted -> `536` probe spans dropped (`42.5%`) + tail-sampling -> `454` spans exported to Tempo (**64.0% total span reduction**, with **100%** error/slow trace retention verified).
  - Logs: `438` log records accepted -> `130` probe logs dropped -> `308` exported to Loki (**29.7% log reduction**, `0` unmasked email leaks).
