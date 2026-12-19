# LocalPulse 2.0 — Mumbai Local Tracker & SRE Command Center

**Team:** PROMPT AND PRAY • **Event:** Observability Hackathon 2026 — Grafana & Friends Mumbai • **Track 3**

**LocalPulse 2.0** upgrades the official 5-microservice Mumbai Local Ticketing starter (`booking-service`, `seat-service`, `payment-service`, `notification-service`, `mock-gateway`, MySQL 8) with complete OpenTelemetry distributed tracing, bounded rupee-weighted Prometheus metrics with OpenMetrics Exemplars, OTLP-to-Loki correlated logging, Collector noise filtering & tail-sampling, 6 provisioned Grafana dashboards, 5 Unified Alerting rules, official `mcp-grafana` read-only AI incident investigation, and a railway-inspired SRE Command Center UI.

All official `/api/v1/*` contracts ([`docs/shared-contracts.md`](docs/shared-contracts.md)), business rules BR1–BR4 ([`docs/business-rules.md`](docs/business-rules.md)), isolated MySQL schemas, and chaos/traffic simulation scripts are preserved.

---

## Services & Ports (14 Containers)

| Service | Port | Endpoint / UI | Role |
|---|---|---|---|
| `frontend` | `8080` | http://localhost:8080 | Commuter Storefront + **LocalPulse 2.0 Ops Command Center** (`?view=ops`) |
| `booking-service` | `8001` | http://localhost:8001/docs | Booking orchestration, BR3/BR4, `REFUND_REQUIRED` detection |
| `seat-service` | `8002` | http://localhost:8002/docs | Atomic seat holds (BR1), expiry background job (BR2) with Span Links |
| `payment-service` | `8003` | http://localhost:8003/docs | Payment deduplication (BR4) & gateway client |
| `notification-service` | `8004` | http://localhost:8004/docs | Best-effort notification recorder + `/admin/degrade` |
| `mock-gateway` | `8005` | http://localhost:8005/docs | Payment simulator (`ok`, `down`, `slow`, `flaky`, `limbo`, `mystery`) |
| `ops-service` | `8007` | http://localhost:8007/docs | LocalPulse 2.0 Ops & `mcp-grafana` Incident Intelligence BFF |
| `grafana` | `3000` | http://localhost:3000 | 6 provisioned dashboards (`LocalPulse 2.0` folder) + 5 Unified Alerts |
| `prometheus` | `9090` | http://localhost:9090 | RED + INR SLIs + OpenMetrics `trace_id` Exemplars |
| `loki` | `3100` | http://localhost:3100 | Structured JSON logs with `trace_id` / `correlationId` metadata |
| `tempo` | `3200` | http://localhost:3200 | Distributed traces (5 services + MySQL + Span Links) |
| `otel-collector` | `4317` / `4318` | `4317` (gRPC), `4318` (HTTP) | Probe filtering, PII defense-in-depth redaction, tail-sampling |
| `mcp-grafana` | `8006` | http://localhost:8006/mcp | Official read-only Grafana MCP server (`--disable-write`) |
| `ticket-mysql` | `3306` (internal) | — | Isolated `booking_db`, `seat_db`, `payment_db`, `notification_db` |

---

## Quick Start

```bash
cp .env.example .env            # Windows cmd: copy .env.example .env
docker compose up --build -d
docker compose ps
```

- **Commuter Storefront & Ops Command Center:** http://localhost:8080 (click **Ops Command Center** in the top bar)
- **Grafana:** http://localhost:3000 (anonymous Admin enabled; dashboards in **LocalPulse 2.0**)

## Generate Traffic & Chaos

```bash
pip install httpx
python scripts/rush_hour_sim.py --mode steady --rps 2
python scripts/rush_hour_sim.py --mode rush   --rps 5
python scripts/rush_hour_sim.py --mode chaos  --rps 8 --duration 120
```

## Documentation Suite

- [Architecture & Reused Components](docs/architecture.md)
- [Observability, Metrics & Collector Guide](docs/observability-and-metrics.md)
- [Grafana Dashboards & Unified Alerting Reference](docs/dashboards-and-alerting.md)
- [Official `mcp-grafana` & Incident Investigation Guide](docs/mcp-and-incident-investigation.md)
- [Judge Demonstration & Mystery Chaos Guide](docs/judge-demo-guide.md)
- [Official Requirements Compliance & Verification Report](docs/compliance-and-test-report.md)
- [Business Rules BR1–BR4](docs/business-rules.md) & [Shared Contracts](docs/shared-contracts.md)
- [Acknowledgments](ACKNOWLEDGMENTS.md)
