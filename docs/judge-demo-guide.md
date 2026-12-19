# LocalPulse 2.0 — Judge Demonstration & Mystery Chaos Triage Guide

## 1. Endpoints at a Glance

- **Commuter Storefront & LocalPulse 2.0 Command Center**: http://localhost:8080 (click **Ops Command Center** in the top bar or visit `http://localhost:8080/?view=ops`)
- **Grafana (Anonymous Admin)**: http://localhost:3000 (`LocalPulse 2.0` folder — 6 dashboards + 5 Unified Alerts)
- **Prometheus**: http://localhost:9090
- **Official `mcp-grafana` Endpoint**: http://localhost:8006/mcp
- **Ops & MCP BFF API Docs**: http://localhost:8007/docs

## 2. 8-Stage Guided Demo Flow (Also Built into UI -> *Privacy, Chaos & Demo*)

1. **Normal System Operation**: Open **Ops Command Center -> Railway Service Map**. Verify all 6 stations (`Booking Junction`, `Seat Central`, `Payment Terminal`, `Gateway Express`, `Notification Station`, `Database Depot`) are green (`HEALTHY`) and Reliability Score is `>= 90`.
2. **Successful Booking**: Switch to **Commuter Storefront**, choose a corridor (Western/Central/Harbour), hold a seat, and pay. Observe the `X-Correlation-Id` strip.
3. **Distributed Trace Inspection**: Switch back to **Ops Command Center -> Time Machine & Traces**. Select the trace to inspect the 5-service W3C waterfall (`booking -> seat -> payment -> mock-gateway -> notification`) and MySQL spans.
4. **Controlled Chaos or Judge Mystery Chaos**:
   - Official simulator: `python scripts/rush_hour_sim.py --mode chaos --rps 4 --duration 30`
   - Or organizer sets `/admin/mode` (e.g., `mystery`, `limbo`, `flaky`, `down`, `slow`) on `http://localhost:8005`.
5. **Automatic Incident Detection**: Check **Rupee Risk & Incidents** or Grafana `05 - SRE Command Center` to see Unified Alerts firing (`Paid Without Ticket (REFUND_REQUIRED)`, `Gateway 5xx Error Rate SLO Burn`, or `Gateway P95 Latency SLO Burn`).
6. **Financial Impact Visualization**: Inspect **Rupee Risk Radar** to see exact `INR at risk`, affected `bookingId`s, affected corridors, and exposure trend.
7. **AI-Assisted MCP Root-Cause Investigation**: Open **AI Incident Investigator (MCP)** and ask *"Why are bookings failing?"* or *"How much money is at risk?"*. Review the `mcp-grafana` tool audit, Verified Facts, failing service hop, trace IDs, and export the Markdown Incident Report.
8. **Recovery Verification**: Reset `mock-gateway` to `ok` (`POST http://localhost:8005/admin/mode {"mode":"ok"}` or click **Reset Healthy** in Chaos Lab), run steady traffic, and verify error rate drops, alerts return to `inactive`, and Reliability Score recovers.

## 3. Reset Instructions (Only When Desired)

- Reset gateway mode to healthy: `curl -X POST http://localhost:8005/admin/mode -H "Content-Type: application/json" -d "{\"mode\":\"ok\"}"`
- Reset notification degradation: `curl -X POST http://localhost:8004/admin/degrade -H "Content-Type: application/json" -d "{\"delay_seconds\":0.5,\"failure_rate\":0.10}"`
- Full database reset (wipes volumes): `docker compose down -v && docker compose up --build -d`
