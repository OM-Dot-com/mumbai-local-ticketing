# LocalPulse 2.0 — Intelligent Railway Observability & Incident Command Center

> **Observe. Detect. Diagnose. Recover.**

| | |
|---|---|
| **Team** | **PROMPT AND PRAY** |
| **Event** | Observability Hackathon 2026 — Grafana & Friends Mumbai |
| **Track** | Track 3 — Mumbai Local Tracker: End-to-End Observability for Ticketing & Payments |
| **Repository** | https://github.com/OM-Dot-com/mumbai-local-ticketing |

---

## 1. Problem Statement & Solution

The official Mumbai Local Ticketing starter kit runs five microservices (`booking-service`, `seat-service`, `payment-service`, `notification-service`, `mock-gateway`) backed by isolated MySQL 8 schemas alongside an empty Grafana LGTM stack. Without instrumentation, rush-hour storms, gateway slowdowns/503s, hold-expiry races, and paid-but-unissued tickets (`REFUND_REQUIRED` / money in limbo) remain invisible.

**LocalPulse 2.0** transforms the starter kit into a production-minded observability platform while preserving all official `/api/v1/*` contracts ([`docs/shared-contracts.md`](docs/shared-contracts.md)), business rules BR1–BR4 ([`docs/business-rules.md`](docs/business-rules.md)), isolated MySQL schemas, and official evaluation/chaos scripts:

- **End-to-End Distributed Tracing (Tempo):** Full OpenTelemetry instrumentation across all 5 FastAPI services, HTTPX client hops, MySQL SQLAlchemy queries, W3C `traceparent` propagation, and **Span Links** connecting background `expiry_job` & `REFUND_REQUIRED` limbo events back to originating bookings.
- **Rupee-Weighted Bounded Metrics & Exemplars (Prometheus):** RED metrics plus business/financial SLIs (`HELD`, `CONFIRMED`, `CANCELLED`, `EXPIRED`, `REFUND_REQUIRED`, `INR` at risk, idempotent replays, `409`/`422` conflicts) with strictly bounded labels and OpenMetrics `1.0.0` `trace_id` **Exemplars**.
- **Correlated Logging & Collector Hygiene (Loki + OTel Collector):** Structured JSON logs shipped via OTLP with `trace_id`, `span_id`, and `correlationId`, low-cardinality stream labels, PII masking before export, `/health` noise filtering, and tail-sampling retaining `100%` of errors, slow operations, and `REFUND_REQUIRED` traces.
- **Grafana Dashboards & Unified Alerting:** 6 provisioned dashboards (`LocalPulse 2.0` folder) and 5 noise-guarded Unified Alerting rules covering `REFUND_REQUIRED`, Gateway 5xx/P95 SLO burn, Hold-Expiry Spike, and Microservice Unavailability.
- **Official `mcp-grafana` Integration:** Read-only (`--disable-write`) Model Context Protocol server (`mcp/grafana:latest`) enabling live Prometheus, Loki, Tempo, and Grafana Alert queries for incident triage.

---

## 2. Key Innovations (Features A–K)

All 11 features are integrated inside the **Ops Command Center** (`http://localhost:8080/?view=ops`) backed by live telemetry via `ops-service`:

| Feature | Description |
|---|---|
| **A. Mumbai Railway Live Service Map** | Interactive 6-station topology (*Booking Junction, Seat Central, Payment Terminal, Gateway Express, Notification Station, Database Depot*) with live RPS/error/P95, animated traffic particles only when `rps > 0`, pulsing incident rings, failing-hop indicators, proxy vs backend status, and **Fullscreen** toggle |
| **B. Incident Investigator (`mcp-grafana`)** | Natural-language Q&A powered by official read-only `mcp-grafana` tools separating **Verified Facts** from **Hypotheses**; clearly labeled as *Deterministic Evidence-Based Reasoning (no LLM, blind to chaos config)* |
| **C. Rupee Risk Radar** | Real-time `INR` exposure from `REFUND_REQUIRED` transactions, in-flight locks, pending holds, affected corridors, exposure trends, and incident duration |
| **D. Incident Command Center** | Active Incident Hero Banner distinguishing ongoing financial exposure from recovered service availability, plus a 4-layer health strip (Backend Services, Frontend Nginx Proxy, End-to-End Storefront, LGTM Stack) |
| **E. Incident Time Machine** | Chronological playback of real timestamped Loki anomalies, Tempo error/slow spans, financial risk events, and alerts |
| **F. Early Warning Intelligence** | Explainable trend-slope indicators (`deriv(...)`) for gateway latency, payment failures, hold expiries, and `INR` exposure (labeled as trend warnings, not guaranteed predictions) |
| **G. Privacy Guardian** | Automated audit verifying `0` unmasked email leaks in Loki, `0` prohibited high-cardinality Prometheus labels, and live OTel Collector span/log drop savings |
| **H. Reliability Health Score** | Transparent weighted 0–100 score formula combining availability, error rate, P95 latency, booking completion, and payment success (displays `UNKNOWN` when telemetry is unavailable) |
| **I. Exportable Incident Report** | One-click Markdown (`.md`) download containing summary, failing hop, affected booking IDs, trace IDs, `INR` impact, MCP tool audit, and safe read-only recovery guidance |
| **J. Controlled Chaos Demo Lab** | Wraps official `mock-gateway` modes (`ok`, `down`, `slow`, `flaky`, `limbo`) and traffic bursts while preserving organizer mystery chaos evaluation |
| **K. Judge Presentation Mode** | Fullscreen 8-stage guided walkthrough with keyboard navigation (`←`, `→`, `Esc`) and live telemetry at every stage |

---

## 3. System Architecture & Observability Pipeline

```text
Commuter Storefront / Ops Command Center (React + Nginx :8080, dynamic Docker DNS)
        │
        ├── /api/v1/*, /health/* ──► booking-service (:8001) ──► seat-service (:8002)
        │                                  │                  ├──► payment-service (:8003) ──► mock-gateway (:8005)
        │                                  │                  └──► notification-service (:8004)
        │                                  └──► MySQL 8 (4 isolated schemas: booking_db, seat_db, payment_db, notification_db)
        │
        └── /api/ops/* ──► ops-service (:8007) ──► mcp-grafana (:8006, read-only) + Prometheus / Loki / Tempo / MySQL (RO)

Observability Pipeline:
  All 5 FastAPI services ──(OTLP gRPC/HTTP, PII masked)──► otel-collector (:4317/:4318) ──► Tempo (:3200) & Loki (:3100)
  All 5 FastAPI services ──(/metrics, OpenMetrics 1.0.0 + trace_id Exemplars)──────────► Prometheus (:9090)
  Prometheus + Loki + Tempo ────────────────────────────────────────────────────────────► Grafana (:3000, 6 dashboards, 5 alerts)
```

### Technology Stack
- **Backend:** Python 3.11 / 3.12, FastAPI, SQLAlchemy, PyMySQL, HTTPX, MySQL 8
- **Frontend:** React, TypeScript, Vite, Tailwind CSS, Nginx 1.27 Alpine
- **Observability:** OpenTelemetry SDK & Collector Contrib `0.114.0`, Prometheus `v2.55.1` (exemplar storage enabled), Tempo `2.6.1`, Loki `3.3.2`, Grafana `11.4.0`, `mcp/grafana:latest`
- **Containerization:** Docker Compose (14 services)

---

## 4. Services & Application URLs (14 Containers)

| Service | Port | URL | Role |
|---|---|---|---|
| `frontend` | `8080` | http://localhost:8080 | Commuter Storefront + Ops Command Center (`?view=ops`) |
| `booking-service` | `8001` | http://localhost:8001/docs | Booking orchestration, BR3/BR4, `REFUND_REQUIRED` detection |
| `seat-service` | `8002` | http://localhost:8002/docs | Atomic seat holds (BR1), expiry job (BR2) with Span Links |
| `payment-service` | `8003` | http://localhost:8003/docs | Payment deduplication (BR4) & gateway client |
| `notification-service` | `8004` | http://localhost:8004/docs | Best-effort notification recorder + `/admin/degrade` |
| `mock-gateway` | `8005` | http://localhost:8005/docs | Payment simulator (`ok`, `down`, `slow`, `flaky`, `limbo`, `mystery`) |
| `ops-service` | `8007` | http://localhost:8007/docs | Ops Command Center & `mcp-grafana` Incident BFF |
| `grafana` | `3000` | http://localhost:3000 | 6 provisioned dashboards + 5 Unified Alerts |
| `prometheus` | `9090` | http://localhost:9090 | RED + INR SLIs + OpenMetrics `trace_id` Exemplars |
| `loki` | `3100` | http://localhost:3100 | Structured JSON logs with `trace_id` & `correlationId` |
| `tempo` | `3200` | http://localhost:3200 | Distributed traces (5 services + MySQL + Span Links) |
| `otel-collector` | `4317`/`4318` | — | Noise filtering, PII redaction, tail-sampling |
| `mcp-grafana` | `8006` | http://localhost:8006/mcp | Official read-only Grafana MCP server |
| `ticket-mysql` | `3306` (internal) | — | Isolated `booking_db`, `seat_db`, `payment_db`, `notification_db` |

---

## 5. Quick Start (Docker Compose)

```bash
git clone https://github.com/OM-Dot-com/mumbai-local-ticketing.git
cd mumbai-local-ticketing
cp .env.example .env            # Windows cmd: copy .env.example .env
docker compose up --build -d
docker compose ps
```

- Open **Commuter Storefront:** http://localhost:8080
- Open **Ops Command Center:** click **Ops Command Center** in the header (or visit http://localhost:8080/?view=ops)
- Open **Grafana:** http://localhost:3000 (anonymous Admin enabled for local demo; dashboards are in the **LocalPulse 2.0** folder)

> **Note:** `services/frontend/nginx.conf` uses Docker's internal DNS (`resolver 127.0.0.11 valid=5s ipv6=off;`) with variable-based `proxy_pass` upstreams so backend container recreations never cause stale-IP `502 Bad Gateway` errors.

---

## 6. Grafana Dashboards & Unified Alerting

All 6 dashboards are provisioned from [`observability/grafana/provisioning/dashboards/json/`](observability/grafana/provisioning/dashboards/json):
1. **01 - Executive Overview (LocalPulse 2.0)** — booking volume, confirmed revenue, `INR` at risk, active incidents
2. **02 - Railway Corridor Health (Western / Central / Harbour)** — corridor rates, failures, booking funnel
3. **03 - Microservice Reliability (RED & Dependencies)** — RPS, 5xx rate, P95/P99 latency, service health
4. **04 - Payment Intelligence & Rupee Exposure** — payment success, gateway latency/errors, `REFUND_REQUIRED` exposure
5. **05 - SRE Command Center (SLIs, SLOs & Burn Rates)** — SLOs, error budgets, burn rates, active alerts
6. **06 - Telemetry Efficiency & Collector Hygiene** — span/log volume, drop savings, cardinality compliance

All 5 Unified Alerting rules are provisioned from [`observability/grafana/provisioning/alerting/alerts.yml`](observability/grafana/provisioning/alerting/alerts.yml):
- `Paid Without Ticket (REFUND_REQUIRED)`
- `Gateway 5xx Error Rate SLO Burn`
- `Gateway P95 Latency SLO Burn`
- `High Hold-Expiry Spike`
- `Microservice Unavailability`

---

## 7. Official `mcp-grafana` Integration

`mcp-grafana` runs automatically in Docker (`mcp/grafana:latest --disable-write`) on port `8006` (`http://localhost:8006/mcp`). Sanitized client templates (HTTP and stdio, no embedded tokens) are available in [`observability/mcp/mcp_config.json`](observability/mcp/mcp_config.json). See [`docs/mcp-and-incident-investigation.md`](docs/mcp-and-incident-investigation.md) for setup and tool details.

---

## 8. Live Incident Demonstration Guide

```bash
pip install httpx

# 1. Baseline steady traffic
python scripts/rush_hour_sim.py --booking http://localhost:8080 --mode steady --rps 2 --duration 15

# 2. Trigger official mystery chaos scenario
curl -X POST http://localhost:8005/admin/mode -H "Content-Type: application/json" -d '{"mode":"mystery"}'
python scripts/rush_hour_sim.py --booking http://localhost:8080 --mode chaos --rps 3 --duration 12

# 3. Inspect in Ops Command Center -> Active Incident Hero Banner -> "Investigate Incident (MCP)"
#    or launch fullscreen Judge Presentation Mode (8 stages, arrow keys + Esc)

# 4. Recover gateway and verify restoration
curl -X POST http://localhost:8005/admin/mode -H "Content-Type: application/json" -d '{"mode":"ok"}'
python scripts/rush_hour_sim.py --booking http://localhost:8080 --mode steady --rps 2 --duration 10
```

---

## 9. Verified Testing & Optimization Results

Full evidence is documented in [`docs/compliance-and-test-report.md`](docs/compliance-and-test-report.md):

- **Docker Compose & Health:** `docker compose config --quiet` exited `0`; all 14 containers running (`booking`, `seat`, `payment`, `notification`, `mock-gateway`, `ops-service`, `frontend`, `ticket-mysql` healthy).
- **Dynamic Nginx DNS Recovery:** Recreating `seat-service` (`--force-recreate`) preserved `HTTP 200` on `/health/seat` and `/api/v1/events/1/seats` through `:8080` after 6s.
- **Official E2E Booking Flow (`scripts/e2e_booking_flow.py --with-expiry --hold-seconds 32` through `:8080`):** **ALL CHECKS PASSED** (`exit=0`).
- **Official BR4 Idempotency Demo (`scripts/booking_idempotency_demo.py` through `:8080`):** **ALL CHECKS PASSED** (`exit=0`).
- **Unit & Telemetry Test Suites (host run):** `booking-service` 69 passed, `seat-service` 81 passed, `payment-service` 8 passed, `notification-service` 11 passed, `mock-gateway` 5 passed.
- **Frontend Production Build:** `tsc -b && vite build` succeeded (`1586` modules transformed, `5.82s`).
- **Headless Chrome Browser Check (`http://localhost:8080`):** Western/Central/Harbour seat loading, hold + pay + confirm, notification record, lookup, expiry sweep, cancel, Fullscreen Service Map, Active Incident Banner → MCP Investigator, Rupee Risk, Time Machine + Exemplars, and Judge Presentation Mode verified with **`0` HTTP 502s, `0` page errors, `0` console errors**.
- **Mystery Chaos + Blind MCP Investigation:** Detected `refund_required: 5`, `pay_503: 3`; `mcp-grafana` returned `mcp_connected=True`, `confidence=HIGH`, `failing_hop="booking-service POST /api/v1/seats/confirm -> seat-service (HOLD_EXPIRED)"`, `traces=10`, `risk_inr=385.0`.
- **Telemetry Optimization & Privacy Guardian:** **80.7% span reduction** and **40.7% log reduction** measured under chaos load; **`0` unmasked email leaks in Loki**; **`0` prohibited high-cardinality labels** in Prometheus.

---

## 10. Privacy, Security & Known Limitations

- **Privacy & Security:** `customerEmail` is masked before export at both application (`RedactingSpanExporter`, `_TelemetryAndPIIFilter`) and Collector (`transform/redact_pii`) layers. `.env` is gitignored; `.env.example` holds local placeholders only; `mcp-grafana` runs read-only (`--disable-write`); repo-wide secret scan returned **`0` matches**.
- **Known Limitations:**
  - The Incident Investigator performs **deterministic evidence-based correlation** over live official `mcp-grafana` tool outputs rather than calling an external hosted LLM.
  - `pytest` is not bundled inside the slim production Docker runtime images; unit suites are included in each service's `tests/` directory for local/CI execution.
  - `Paid Without Ticket (REFUND_REQUIRED)` intentionally remains `firing` after gateway recovery until unrecovered `REFUND_REQUIRED` rows in `booking_db.booking_financial_risks` are reconciled.

---

## 11. Documentation Links

- [Architecture & Reused Components](docs/architecture.md)
- [Observability, Metrics & Collector Guide](docs/observability-and-metrics.md)
- [Grafana Dashboards & Unified Alerting Reference](docs/dashboards-and-alerting.md)
- [Official `mcp-grafana` & Incident Investigation Guide](docs/mcp-and-incident-investigation.md)
- [Judge Demonstration & Mystery Chaos Guide](docs/judge-demo-guide.md)
- [Official Requirements Compliance & Verification Report](docs/compliance-and-test-report.md)
- [Business Rules BR1–BR4](docs/business-rules.md) & [Shared Contracts](docs/shared-contracts.md)
- [Acknowledgments](ACKNOWLEDGMENTS.md)
