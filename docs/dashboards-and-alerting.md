# LocalPulse 2.0 — Grafana Dashboards & Unified Alerting Reference

## 1. Provisioned Grafana Dashboards (Folder: `LocalPulse 2.0`)

All 6 dashboards are provisioned automatically via [dashboards.yml](file:///c:/Users/chaur/Downloads/mumbai-local-ticketing/observability/grafana/provisioning/dashboards/dashboards.yml) and [json/](file:///c:/Users/chaur/Downloads/mumbai-local-ticketing/observability/grafana/provisioning/dashboards/json):

| Dashboard | UID | Key Panels |
|---|---|---|
| **01 - Executive Overview** | `lp2-executive-overview` | Total bookings, confirmed bookings, `409`/`422`/5xx errors, confirmed INR revenue, INR at risk (`REFUND_REQUIRED`), active `REFUND_REQUIRED` count, booking outcome rates, active alerts |
| **02 - Railway Corridor Health** | `lp2-corridor-health` | Western (`W`), Central (`C`), and Harbour (`H`) confirmed counts & INR revenue, corridor booking rates, conflict rates (`409`/`422`/`REFUND_REQUIRED`) with Tempo Exemplars, booking funnel states, live seat inventory |
| **03 - Microservice Reliability** | `lp2-microservice-reliability` | Per-service `UP` status, overall availability %, RPS by service, error rates with Exemplars, P95 & P99 latency with Exemplars, seat & notification operations |
| **04 - Payment Intelligence** | `lp2-payment-intelligence` | Payment success rate %, gateway P95 latency, `REFUND_REQUIRED` count, INR at risk (`refund_required` + `payment_in_flight`), payment outcomes, gateway P50/P95/P99 with Exemplars, active gateway chaos mode |
| **05 - SRE Command Center** | `lp2-sre-command-center` | Availability SLI %, 5xx error budget burn rate (vs 0.5% SLO), booking completion rate %, 5m hold expiry spike, gateway P95 latency, fast/trend burn rate charts, alert list, correlated Loki `WARN`/`ERROR` logs |
| **06 - Telemetry Efficiency** | `lp2-telemetry-efficiency` | Collector accepted vs filtered vs exported spans & logs, % span/log volume reduction, active metric time-series count, tail-sampling retention by policy |

## 2. Grafana Unified Alerting Rules

Provisioned in [alerts.yml](file:///c:/Users/chaur/Downloads/mumbai-local-ticketing/observability/grafana/provisioning/alerting/alerts.yml):

1. **Paid Without Ticket (`REFUND_REQUIRED`)** (`lp2-alert-refund-required`)
   - *Expression*: `sum(booking_refund_required_current) or vector(0) > 0` (`for: 0s`, `severity: critical`)
   - *Links*: Direct Grafana Explore links to Loki `REFUND_REQUIRED` logs and Tempo `booking.refund_required` traces.
2. **Gateway 5xx Error Rate SLO Burn** (`lp2-alert-gateway-5xx-slo`)
   - *Expression*: `5xx_rate > 5%` AND `increase(http_requests_total{service="payment-service"}[5m]) >= 3` (`for: 10s`, `severity: critical`)
   - *Noise Guard*: Requires `>= 3` payment requests in 5m to suppress low-traffic false positives.
3. **Gateway P95 Latency SLO Burn** (`lp2-alert-gateway-latency-slo`)
   - *Expression*: `gateway_charge_duration_seconds p95 > 1.5s` AND `increase(gateway_charge_requests_total[5m]) >= 3` (`for: 10s`, `severity: warning`)
   - *Noise Guard*: Requires `>= 3` gateway charges in 5m.
4. **High Hold-Expiry Spike** (`lp2-alert-high-hold-expiry`)
   - *Expression*: `sum(increase(seat_holds_expired_total[5m])) or vector(0) > 5` (`for: 10s`, `severity: warning`)
   - *Links*: Direct link to `seat.expiry_job.expire_holds` Span Links in Tempo.
5. **Microservice Unavailability** (`lp2-alert-service-unavailable`)
   - *Expression*: `min(up{job=~"booking-service|seat-service|payment-service|notification-service|mock-gateway"}) < 1` (`for: 15s`, `severity: critical`)

## 3. Cross-Signal Correlation Links

Provisioned in [datasources.yml](file:///c:/Users/chaur/Downloads/mumbai-local-ticketing/observability/grafana/provisioning/datasources/datasources.yml):
- **Prometheus -> Tempo**: `exemplarTraceIdDestinations` (`trace_id` -> Tempo).
- **Loki -> Tempo**: `derivedFields` on both `trace_id` structured metadata and JSON regex.
- **Tempo -> Loki & Prometheus**: `tracesToLogsV2` (`{service_name=~".+"} | trace_id = "${__trace.traceId}"`), `tracesToMetrics`, and `serviceMap` + `nodeGraph`.
