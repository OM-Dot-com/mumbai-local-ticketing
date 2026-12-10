# Track 3 Challenge: Mumbai Local Tracker — End-to-End Observability for Ticketing & Payments

## Context
You are given a working 5-microservice ticketing & payment stack (`booking-service`, `seat-service`, `payment-service`, `notification-service`, `mock-gateway`, backed by MySQL) paired with an empty Grafana LGTM stack (`Grafana`, `Prometheus`, `Tempo`, `Loki`, `OpenTelemetry Collector`).

Right now, you have zero visibility across transactions:
- Services only emit local JSON logs with `X-Correlation-Id`; there is **no OpenTelemetry instrumentation**, **no distributed tracing**, **no Prometheus `/metrics`**, and **no Loki ingestion**.
- Grafana starts with empty datasources — **zero dashboards and zero alert rules**.
- Under peak Mumbai Local rush-hour traffic and payment gateway faults, real failures go unseen or hard to isolate: **paid-but-unissued tickets (`REFUND_REQUIRED` / money in limbo)** when a hold expires mid-payment, **gateway slowdowns/503 bursts**, **DB contention / expiry races**, **notification drops**, and **commuter double-tap retries & `409`/`422` duplicate-booking storms**.

AI coding tools are allowed, so we expect real distributed-systems instrumentation, strict metric cardinality hygiene, noise-free rupee-aware alerting, and live verification at the judging table.

## Mandatory Deliverables (3 to 4 Hours Target)

1. **End-to-End Distributed Tracing & PII Redaction (Tempo):**
   - Instrument `booking-service`, `seat-service`, `payment-service`, `notification-service`, and `mock-gateway` with OpenTelemetry (W3C `traceparent` propagation across HTTP calls, MySQL database operations, and pre-planted failures).
   - Connect `seat-service`'s background `expiry_job` and `REFUND_REQUIRED` limbo events back to the originating booking via trace attributes or OpenTelemetry **Span Links**.
   - Redact/mask `customerEmail` and other PII before spans or logs reach Tempo and Loki. Judges will query Loki and Tempo directly to check for leaks.

2. **Rupee-Weighted Bounded Metrics & Exemplars (Prometheus):**
   - Export RED metrics (`http` request rate, error rate, p95/p99 transaction latency) plus business-outcome SLIs: **booking completion rate** (`HELD`, `CONFIRMED`, `CANCELLED`, `EXPIRED`), **payment success rate**, idempotent replays vs `409`/`422` conflicts, and **`REFUND_REQUIRED` / INR (`₹`) in limbo**.
   - Keep metric cardinality strictly bounded (e.g., `service`, `route_corridor`, `status`, `error_code` — **never `bookingId`, `seat_no`, `customerEmail`, or `idem_key`** on Prometheus labels). Optionally enrich station/corridor metadata with public Mumbai transit data (e.g., Western/Central/Harbour lines or BEST feeder stops).
   - Attach **Prometheus Exemplars** (`trace_id`) so clicking a latency or error spike opens the exact Tempo waterfall.

3. **Log Correlation & Collector Hygiene (Loki + OTel Collector):**
   - Ship structured JSON logs from all 5 services into Loki with clean low-cardinality labels and derived `trace_id` / `correlationId` fields linking Grafana Explore logs <-> Tempo traces.
   - Configure Collector/Alloy filtering or sampling (such as dropping `/health` probe spans/logs or tail-sampling routine `200`s while keeping `100%` of errors, slow calls, and `REFUND_REQUIRED` traces) and show before/after telemetry savings.

4. **Mumbai Local SRE Dashboards & Actionable Grafana Alerting:**
   - Build Grafana dashboards covering corridor/booking funnel health, gateway latency/failures, and `₹` at risk / silent limbo transactions.
   - Configure Grafana Unified Alerting rules (such as **`REFUND_REQUIRED` / Paid-Without-Ticket alert**, Payment Gateway 5xx/latency SLO burn rate, and High Hold-Expiry Spike) with low-traffic noise guards and direct drill-down links to Tempo traces and Loki logs.

5. **Grafana MCP (`mcp-grafana`) Setup & Live Mystery Chaos Triage:**
   - Configure the official Grafana MCP server (`mcp-grafana`) against your local Grafana stack so an AI assistant can query live Prometheus, Loki, and Tempo telemetry during an incident.
   - At judging, we will trigger a live chaos scenario on your running stack. You must catch it in Grafana + `mcp-grafana` and prove the root cause, failing service hop, affected `bookingId`, and `₹` impact directly from live traces, logs, and metrics.

> **Rule:** Running `docker compose up` on the unmodified starter repo without custom OpenTelemetry instrumentation, PII masking, bounded Prometheus metrics, log-trace correlation, alerts, and `mcp-grafana` triage will not qualify.
