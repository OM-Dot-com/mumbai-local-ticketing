"""Evidence-driven AI Incident Investigation engine powered by official mcp-grafana.

Strictly deterministic and blind to configured chaos modes: root cause is inferred
solely from live Prometheus metrics, Loki logs, Tempo traces, Grafana alerts,
and non-PII booking_db risk records.
"""
from datetime import datetime, timezone
from typing import Any

from . import config, telemetry_clients as tc
from .mcp_client import GrafanaMcpClient


async def investigate_incident(question: str) -> dict[str, Any]:
    """Run live read-only MCP queries against Prometheus, Loki, Tempo, and Grafana Alerts
    and synthesize a strictly evidence-backed diagnosis without inventing missing facts."""
    mcp = GrafanaMcpClient()
    tool_calls = [
        ("check_datasources_health", {}),
        ("alerting_manage_rules", {"operation": "list"}),
        (
            "query_prometheus",
            {
                "datasourceUid": "prometheus",
                "expr": "sum(booking_inr_at_risk) by (risk_type)",
                "queryType": "instant",
                "endTime": "now",
            },
        ),
        (
            "query_prometheus",
            {
                "datasourceUid": "prometheus",
                "expr": "sum(rate(http_errors_total[5m])) by (service, error_code)",
                "queryType": "instant",
                "endTime": "now",
            },
        ),
        (
            "query_prometheus",
            {
                "datasourceUid": "prometheus",
                "expr": "histogram_quantile(0.95, sum(rate(gateway_charge_duration_seconds_bucket[5m])) by (le))",
                "queryType": "instant",
                "endTime": "now",
            },
        ),
        (
            "query_loki_logs",
            {
                "datasourceUid": "loki",
                "logql": '{service_name=~".+"} | severity_number >= 13',
                "startRfc3339": "now-1h",
                "endRfc3339": "now",
                "limit": 20,
            },
        ),
        (
            "grafana_api_request",
            {
                "method": "GET",
                "endpoint": "/api/datasources/proxy/uid/tempo/api/search?limit=15",
            },
        ),
    ]

    mcp_ok, mcp_results, mcp_err = await mcp.call_sequence(tool_calls)
    db_snap = tc.get_db_financial_details()
    _, tempo_traces = await tc.search_tempo(minutes=60, limit=20)
    _, loki_err_logs = await tc.query_loki('{service_name=~".+"} | severity_number >= 13', minutes=60, limit=20)

    # Also check reverse-proxy path health so proxy failures are never hidden
    _, _, proxy_seats_body = await tc.probe_service(f"{config.FRONTEND_URL}/api/v1/events/1/seats")
    proxy_seats_ok = isinstance(proxy_seats_body, list)

    alerts_data: list[dict[str, Any]] = []
    risk_by_type: dict[str, float] = {}
    errors_by_svc: list[dict[str, Any]] = []
    gw_p95_s: float | None = None
    mcp_loki_rows: list[dict[str, Any]] = []

    for entry in mcp_results:
        if entry["isError"]:
            continue
        tname = entry["tool"]
        data = entry["data"]
        if tname == "alerting_manage_rules" and isinstance(data, list):
            alerts_data = data
        elif tname == "query_prometheus" and isinstance(data, dict):
            expr = entry["arguments"].get("expr", "")
            rows = data.get("data", [])
            if "booking_inr_at_risk" in expr:
                for r in rows:
                    rt = r.get("metric", {}).get("risk_type", "unknown")
                    risk_by_type[rt] = float(r.get("value", [0, 0])[1])
            elif "http_errors_total" in expr:
                for r in rows:
                    m = r.get("metric", {})
                    val = float(r.get("value", [0, 0])[1])
                    if val > 0:
                        errors_by_svc.append(
                            {
                                "service": m.get("service", "unknown"),
                                "error_code": m.get("error_code", "UNKNOWN"),
                                "rate_per_sec": round(val, 4),
                            }
                        )
            elif "gateway_charge_duration_seconds" in expr and rows:
                try:
                    v = float(rows[0].get("value", [0, "nan"])[1])
                    if v == v:
                        gw_p95_s = round(v, 3)
                except Exception:
                    pass
        elif tname == "query_loki_logs" and isinstance(data, dict):
            mcp_loki_rows = data.get("data", [])

    firing_alerts = [a for a in alerts_data if str(a.get("state", "")).lower() == "firing"]
    refund_rows = db_snap.get("refund_required_rows", [])
    refund_inr = round(risk_by_type.get("refund_required", sum(r["amount_inr"] for r in refund_rows)), 2)
    in_flight_inr = round(risk_by_type.get("payment_in_flight", 0.0), 2)
    held_inr = round(risk_by_type.get("held_pending", 0.0), 2)

    trace_ids: list[str] = []
    booking_ids: list[str] = []
    for row in mcp_loki_rows:
        sm = row.get("structuredMetadata", {})
        tid = sm.get("trace_id") or ""
        bid = sm.get("bookingId") or ""
        if tid and tid not in trace_ids:
            trace_ids.append(tid)
        if bid and bid not in booking_ids:
            booking_ids.append(bid)
    for lrow in loki_err_logs:
        if lrow.get("trace_id") and lrow["trace_id"] not in trace_ids:
            trace_ids.append(lrow["trace_id"])
        if lrow.get("booking_id") and lrow["booking_id"] not in booking_ids:
            booking_ids.append(lrow["booking_id"])
    for rrow in refund_rows:
        if rrow["booking_id"] not in booking_ids:
            booking_ids.append(rrow["booking_id"])
    for tr in tempo_traces:
        if tr.get("has_error") and tr["trace_id"] not in trace_ids:
            trace_ids.append(tr["trace_id"])

    failing_service = "none_detected"
    failing_hop = "none_detected"
    verified_facts: list[str] = []
    hypotheses: list[str] = []
    missing_evidence: list[str] = []
    recommended_actions: list[str] = []

    if not proxy_seats_ok:
        failing_service = "frontend (nginx reverse proxy)"
        failing_hop = "frontend :8080 -> upstream microservice proxy"
        verified_facts.append(
            "End-to-end commuter API probe via frontend reverse proxy (/api/v1/events/1/seats) failed."
        )
        recommended_actions.append(
            "READ-ONLY CHECK: Inspect frontend Nginx error logs and upstream DNS resolution."
        )

    if firing_alerts:
        verified_facts.append(
            f"Grafana Unified Alerting reports {len(firing_alerts)} firing alert(s): "
            + ", ".join(a.get("title", "Unknown") for a in firing_alerts)
            + "."
        )
    else:
        verified_facts.append("Grafana Unified Alerting reports 0 firing alerts at evaluation time.")

    if refund_rows or refund_inr > 0:
        if failing_service == "none_detected":
            failing_service = "booking-service -> seat-service (post-payment confirmation)"
            failing_hop = "booking-service POST /api/v1/seats/confirm -> seat-service (HOLD_EXPIRED)"
        verified_facts.append(
            f"Confirmed {len(refund_rows)} REFUND_REQUIRED booking(s) totaling INR {refund_inr:.2f} at risk "
            f"where payment succeeded after seat hold expiry."
        )
        recommended_actions.append(
            "READ-ONLY CHECK: Audit affected booking_ids in booking_db.booking_financial_risks for refund reconciliation."
        )

    if errors_by_svc:
        top_err = sorted(errors_by_svc, key=lambda x: x["rate_per_sec"], reverse=True)[0]
        if failing_service == "none_detected":
            failing_service = top_err["service"]
            failing_hop = f"{top_err['service']} ({top_err['error_code']})"
        verified_facts.append(
            "Prometheus 5m error rates observed: "
            + "; ".join(f"{e['service']} [{e['error_code']}] = {e['rate_per_sec']}/s" for e in errors_by_svc[:4])
        )

    if gw_p95_s is not None:
        verified_facts.append(f"Observed mock-gateway /charge P95 latency (5m) is {gw_p95_s:.3f}s.")
        if gw_p95_s > 1.5:
            if failing_service == "none_detected":
                failing_service = "mock-gateway"
                failing_hop = "payment-service -> mock-gateway /charge (elevated tail latency)"
            hypotheses.append(
                f"Observed gateway tail latency ({gw_p95_s:.3f}s P95) exceeds normal baseline and can trigger 503 timeouts or hold-expiry races (REFUND_REQUIRED)."
            )

    if not mcp_ok:
        missing_evidence.append(f"mcp-grafana connection issue ({mcp_err}); fell back to direct LGTM/DB telemetry.")
    if not loki_err_logs and not mcp_loki_rows:
        missing_evidence.append("No WARN/ERROR log records found in Loki for the last 1h window.")
    if not trace_ids:
        missing_evidence.append("No error trace IDs matched in Tempo/Loki over the last 1h.")

    if trace_ids:
        top_trace_detail = await tc.get_tempo_trace(trace_ids[0])
        if top_trace_detail:
            err_spans = [s for s in top_trace_detail["spans"] if s["status"] == "ERROR"]
            if err_spans:
                sp = err_spans[0]
                verified_facts.append(
                    f"Tempo trace {trace_ids[0][:12]}... shows ERROR span in {sp['service_name']} "
                    f"({sp['operation_name']}; error.code={sp['attributes'].get('error.code', 'N/A')})."
                )
                if failing_hop == "none_detected":
                    failing_hop = f"{sp['service_name']} :: {sp['operation_name']}"

    has_incident = bool(
        not proxy_seats_ok or firing_alerts or errors_by_svc or refund_rows or (gw_p95_s and gw_p95_s > 1.5)
    )
    if not has_incident:
        summary = "System appears healthy based on current Prometheus, Loki, Tempo, proxy probes, and Grafana Alerting telemetry."
        confidence = "HIGH (verified nominal telemetry)" if mcp_ok else "MEDIUM (MCP unavailable, direct probes nominal)"
        if not recommended_actions:
            recommended_actions.append("No remediation needed. Continue monitoring SLI dashboards.")
    else:
        q_lower = question.lower()
        if "money" in q_lower or "inr" in q_lower or "risk" in q_lower or "rupee" in q_lower:
            summary = (
                f"Financial exposure verified: INR {refund_inr:.2f} in REFUND_REQUIRED limbo "
                f"across {len(refund_rows)} booking(s), plus INR {in_flight_inr:.2f} in-flight and INR {held_inr:.2f} held pending."
            )
        elif "recover" in q_lower:
            slo_firing = [a for a in firing_alerts if "REFUND_REQUIRED" not in str(a.get("title", ""))]
            summary = (
                f"Recovery status: {len(slo_firing)} SLO/availability alert(s) firing; "
                f"ongoing financial exposure is INR {refund_inr:.2f} ({len(refund_rows)} unreconciled booking(s)). "
                f"Observed gateway P95 is {gw_p95_s if gw_p95_s is not None else 'N/A'}s."
            )
        else:
            summary = (
                f"Active incident evidence points to {failing_service} (hop: {failing_hop}). "
                f"INR at risk (REFUND_REQUIRED): {refund_inr:.2f}."
            )
        confidence = "HIGH" if (mcp_ok and trace_ids and (loki_err_logs or mcp_loki_rows)) else "MEDIUM"
        recommended_actions.append(
            "READ-ONLY DRILLDOWN: Open the linked Tempo trace waterfall and Loki logs in Grafana Explore to verify exact span timing."
        )

    evidence_links = {
        "grafana_executive": f"{config.GRAFANA_PUBLIC_URL}/d/lp2-executive-overview",
        "grafana_payments": f"{config.GRAFANA_PUBLIC_URL}/d/lp2-payment-intelligence",
        "grafana_sre": f"{config.GRAFANA_PUBLIC_URL}/d/lp2-sre-command-center",
        "tempo_trace": (
            f"{config.GRAFANA_PUBLIC_URL}/explore?left=%7B%22datasource%22:%22tempo%22,%22queries%22:%5B%7B%22query%22:%22{trace_ids[0]}%22%7D%5D%7D"
            if trace_ids else f"{config.GRAFANA_PUBLIC_URL}/explore"
        ),
        "loki_errors": f"{config.GRAFANA_PUBLIC_URL}/explore?left=%7B%22datasource%22:%22loki%22,%22queries%22:%5B%7B%22expr%22:%22%7Bservice_name%3D~%5C%22.%2B%5C%22%7D%20%7C%20severity_number%20%3E%3D%2013%22%7D%5D%7D",
    }

    report_md = "\n".join([
        "# LocalPulse 2.0 — Evidence-Backed Incident Report",
        f"**Generated:** {datetime.now(timezone.utc).isoformat()}",
        "**Reasoning Mode:** Deterministic Evidence-Based Analysis via Official mcp-grafana (no LLM / no chaos-mode peeking)",
        f"**Operator Question:** {question}",
        f"**Confidence:** {confidence}",
        "",
        "## Incident Summary",
        summary,
        "",
        "## Scope & Attribution",
        f"- **Failing Service:** {failing_service}",
        f"- **Failing Service Hop:** {failing_hop}",
        f"- **Affected Booking IDs:** {', '.join(booking_ids[:10]) if booking_ids else 'None observed'}",
        f"- **Trace IDs:** {', '.join(trace_ids[:10]) if trace_ids else 'None observed'}",
        "",
        "## Financial Impact (INR)",
        f"- **REFUND_REQUIRED at Risk:** INR {refund_inr:.2f} ({len(refund_rows)} booking(s))",
        f"- **In-Flight Payments:** INR {in_flight_inr:.2f}",
        f"- **Pending Holds:** INR {held_inr:.2f}",
        "",
        "## Verified Facts (Observed Telemetry)",
        *[f"- {f}" for f in verified_facts],
        "",
        "## Supported Hypotheses",
        *([f"- {h}" for h in hypotheses] if hypotheses else ["- No speculative hypotheses required; telemetry is direct."]),
        "",
        "## Missing Evidence / Caveats",
        *([f"- {m}" for m in missing_evidence] if missing_evidence else ["- All core telemetry backends (Prometheus, Loki, Tempo, Grafana Alerts) responded."]),
        "",
        "## Recommended Actions (Read-Only)",
        *[f"- {a}" for a in recommended_actions],
    ])

    return {
        "question": question,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "reasoning_mode": "Deterministic Evidence-Based Reasoning (official mcp-grafana, blind to chaos config)",
        "mcp_connected": mcp_ok,
        "mcp_error": mcp_err,
        "mcp_tools_executed": [
            {"tool": r["tool"], "isError": r["isError"]} for r in mcp_results
        ],
        "incident_summary": summary,
        "failing_service": failing_service,
        "failing_hop": failing_hop,
        "affected_booking_ids": booking_ids[:15],
        "trace_ids": trace_ids[:15],
        "supporting_logs": loki_err_logs[:10],
        "financial_impact": {
            "refund_required_inr": refund_inr,
            "refund_required_count": len(refund_rows),
            "in_flight_inr": in_flight_inr,
            "held_pending_inr": held_inr,
        },
        "verified_facts": verified_facts,
        "hypotheses": hypotheses,
        "missing_evidence": missing_evidence,
        "confidence": confidence,
        "recommended_actions": recommended_actions,
        "evidence_links": evidence_links,
        "report_markdown": report_md,
    }
