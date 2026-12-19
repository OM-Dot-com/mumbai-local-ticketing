# LocalPulse 2.0 — System Architecture

## 1. Overview

**LocalPulse 2.0** transforms the official Track 3 `mumbai-local-ticketing` 5-microservice starter into an end-to-end observable, rupee-aware Mumbai suburban railway ticketing and SRE incident command platform while preserving every official `/api/v1/*` contract, MySQL 8 database isolation boundary, business rule (`BR1`–`BR4`), and chaos/traffic simulation mechanism.

## 2. Container Topology (14 Containers)

| Container | Port | Role | Database / Storage |
|---|---|---|---|
| `frontend` | `8080` | React 18 + Vite 6 + Tailwind v4 UI (Commuter Storefront + LocalPulse 2.0 Ops Command Center) & Nginx reverse proxy | Stateless |
| `booking-service` | `8001` | Booking orchestration (`HELD` / `CONFIRMED` / `CANCELLED` / `EXPIRED`), idempotency (`BR4`), `REFUND_REQUIRED` detection | `booking_db` (MySQL 8) |
| `seat-service` | `8002` | Atomic seat holds (`BR1`), confirmation/release, background `expiry_job` (`BR2`) with OpenTelemetry Span Links | `seat_db` (MySQL 8) |
| `payment-service` | `8003` | Payment deduplication (`BR4`) and gateway client | `payment_db` (MySQL 8) |
| `notification-service` | `8004` | Best-effort notification recording + pre-planted `/admin/degrade` hook | `notification_db` (MySQL 8) |
| `mock-gateway` | `8005` | Payment provider simulator with `ok`, `down`, `slow`, `flaky`, `limbo`, `mystery` chaos modes | In-memory state |
| `ops-service` | `8007` | Read-only-first LocalPulse 2.0 Ops & MCP Incident Intelligence BFF (`/api/ops/*`) | Read-only `booking_db` aggregates + LGTM + MCP |
| `ticket-mysql` | `3306` (internal) | MySQL 8 hosting 4 isolated per-service schemas | `mysql_data` volume |
| `otel-collector` | `4317` / `4318` / `8888` | OTLP receiver, `/health`+`/metrics` noise filter, PII redaction, tail-sampling, batching | Stateless |
| `prometheus` | `9090` | Scrapes `/metrics` (5s interval) with OpenMetrics `trace_id` Exemplars + Collector internal metrics | In-memory TSDB |
| `tempo` | `3200` | Distributed trace storage (OTLP gRPC/HTTP) | `tempo_data` volume |
| `loki` | `3100` | Structured JSON log storage via OTLP HTTP with structured metadata (`trace_id`, `span_id`, `correlationId`, `bookingId`) | `loki_data` volume |
| `grafana` | `3000` | Provisioned datasources (Prometheus/Loki/Tempo cross-links), 6 dashboards, 5 Unified Alerting rules | Provisioned as code |
| `mcp-grafana` | `8006` (`8000` internal) | Official `mcp/grafana` MCP server (`--disable-write`, `streamable-http` + `stdio`) | Connects to `grafana:3000` |

## 3. Transaction & Telemetry Propagation Flow

1. **Commuter / Simulator Request** enters `booking-service` (`POST /api/v1/bookings` or `POST /api/v1/bookings/{id}/pay`) with `X-Correlation-Id` and W3C `traceparent` (created at edge if absent).
2. **`booking-service`** starts business spans (`booking.create`, `booking.pay_with_idempotency`, `booking.pay`), records MySQL spans via `SQLAlchemyInstrumentor`, stores the originating `traceparent` in `booking_trace_contexts`, and calls downstream services via `httpx` (`HTTPXClientInstrumentor` injects `traceparent`).
3. **`seat-service`** persists `hold_trace_contexts` on `seat.hold`. When the background `expiry_job` sweeps expired holds asynchronously, it creates a `seat.expiry_job.expire_holds` span containing OpenTelemetry **Span Links** back to every originating `seat.hold` trace context.
4. **Limbo / `REFUND_REQUIRED` Detection**: When `mock-gateway` delays approval (`limbo` or `mystery` mode) past `HOLD_SECONDS`, `payment-service` charges successfully, `seat-service` rejects `confirm` with `409 HOLD_EXPIRED`, and `booking-service`:
   - Records `booking_financial_risks` idempotently (preventing double counting on retries).
   - Opens a `booking.refund_required` span linked to the originating hold `traceparent` with `error.code="REFUND_REQUIRED"` and `financial.amount_inr`.
   - Increments `booking_refund_required_total` and `booking_refund_required_inr_total` with a `trace_id` **Exemplar**.
5. **PII Redaction**: `RedactingSpanExporter` + `_TelemetryAndPIIFilter` mask `customerEmail`, `recipient`, emails (`[REDACTED_EMAIL]`), and Bearer tokens (`[REDACTED_TOKEN]`) before spans or logs leave any service, reinforced by Collector `transform/redact_pii`.

## 4. Reused Components from `LOCAL PULSE` (Project A)

The original `LOCAL PULSE` project was not modified. Only clean, compatible architectural patterns were adapted into `mumbai-local-ticketing`:
- **OTel Bootstrap & Log-Trace Filter Pattern** (`LOCAL PULSE/backend/shared/telemetry.py`) -> adapted per-service into `app/telemetry.py` and `app/logging_setup.py` with MySQL/PyMySQL support, `RedactingSpanExporter`, and asynchronous Span Links.
- **LGTM Async Query Clients & Tempo Waterfall Normalization** (`LOCAL PULSE/backend/gateway/telemetry_clients.py`) -> adapted into `services/ops-service/app/telemetry_clients.py` for MySQL + Tempo Span Links + Grafana Unified Alerting.
- **Dark SRE Ops UI Design Language & Trace Waterfall Pattern** (`LOCAL PULSE/frontend/src/components/ops/TraceWaterfall.tsx` & `ServiceMapPage.tsx`) -> adapted into Tailwind v4 components under `services/frontend/src/components/ops/` with Mumbai Railway station topology, `mcp-grafana` AI Investigator, Rupee Risk Radar, Privacy Guardian, and Judge Demo Mode.
