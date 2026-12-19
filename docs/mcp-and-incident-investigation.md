# LocalPulse 2.0 — Official `mcp-grafana` & Incident Investigation Guide

## 1. Architecture & Read-Only Safety

The official `mcp/grafana:latest` MCP server runs inside Docker Compose (`mcp-grafana` on host port `8006`, container port `8000`) connected to `http://grafana:3000` with **`--disable-write`** enabled so AI investigations are strictly read-only.

Configuration templates for external AI clients (Claude Desktop, Cursor, Antigravity, etc.) are provided in [observability/mcp/mcp_config.json](file:///c:/Users/chaur/Downloads/mumbai-local-ticketing/observability/mcp/mcp_config.json):
- **Streamable HTTP**: `http://localhost:8006/mcp`
- **Stdio Docker transport**: `docker run --rm -i --network mumbai-local-ticketing_default -e GRAFANA_URL=http://grafana:3000 mcp/grafana:latest -t stdio --disable-write`

## 2. Verified MCP Capabilities (52 Tools)

Verified tools used during live incident investigation:
- `check_datasources_health` — Confirms Prometheus, Loki, and Tempo datasource connectivity.
- `alerting_manage_rules` (`operation="list"`) — Retrieves live Grafana Unified Alerting rule states (`firing` vs `inactive`).
- `query_prometheus` (`datasourceUid="prometheus"`, `queryType="instant"`, `endTime="now"`) — Queries RED error rates, Gateway P95 latency, `gateway_mode_active`, and `booking_inr_at_risk`.
- `query_loki_logs` (`datasourceUid="loki"`, `startRfc3339="now-1h"`, `endRfc3339="now"`) — Searches structured `WARN`/`ERROR` logs and extracts `trace_id` / `bookingId` metadata.
- `grafana_api_request` (`method="GET"`, `endpoint="/api/datasources/proxy/uid/tempo/api/search?limit=15"` and `/api/traces/{traceId}`) — Queries Tempo trace search and span waterfalls through Grafana's authenticated proxy.
- `search_dashboards` — Locates provisioned LocalPulse 2.0 dashboards.

## 3. Evidence-Driven Triage Rules

The `ops-service` AI Incident Investigator (`POST /api/ops/investigate`) enforces:
1. **Verified Facts vs. Hypotheses**: Only statements directly observed in Prometheus, Loki, Tempo, Grafana Alerts, or `booking_financial_risks` appear under *Verified Facts*. Inferences appear under *Supported Hypotheses*.
2. **Missing Evidence Disclosure**: If logs or error traces are absent, or if `mcp-grafana` is unreachable, the response explicitly discloses the gap and lowers confidence rather than inventing a root cause.
3. **Zero PII Exposure**: Customer email addresses are redacted before logs/traces leave services and are never queried or returned by `ops-service`.
4. **Read-Only Remediation**: Suggested recovery steps never auto-mutate production state; operators explicitly choose recovery actions.
