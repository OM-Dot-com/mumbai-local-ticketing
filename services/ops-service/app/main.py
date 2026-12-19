"""LocalPulse 2.0 Ops & MCP Incident Intelligence Service (port 8007)."""
import asyncio
import random
import uuid
from datetime import datetime, timezone
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from . import config, telemetry_clients as tc
from .investigator import investigate_incident

app = FastAPI(title="LocalPulse 2.0 Ops Command API", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

_sim_task: asyncio.Task | None = None
_sim_state: dict[str, Any] = {"running": False, "mode": "idle", "sent": 0, "started_at": None}


class InvestigateRequest(BaseModel):
    question: str = Field(min_length=2, max_length=500)


class ChaosModeRequest(BaseModel):
    gateway_mode: str | None = None
    notification_delay_seconds: float | None = Field(default=None, ge=0.0, le=10.0)
    notification_failure_rate: float | None = Field(default=None, ge=0.0, le=1.0)


class TrafficSimRequest(BaseModel):
    mode: str = Field(default="steady")  # steady | rush | chaos
    duration_seconds: int = Field(default=15, ge=5, le=45)
    rps: float = Field(default=2.0, ge=0.5, le=6.0)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "UP", "service": "ops-service"}


def _compute_reliability_score(
    *,
    availability_pct: float | None,
    error_rate_pct: float | None,
    p95_ms: float | None,
    completion_rate_pct: float | None,
    payment_success_pct: float | None,
) -> dict[str, Any]:
    """Transparent weighted Reliability Health Score (0-100) with UNKNOWN fallback."""
    formula = (
        "Score = 0.25*Availability + 0.25*(100 - ErrorRate*5) + 0.20*LatencyScore "
        "+ 0.15*CompletionRate + 0.15*PaymentSuccessRate"
    )
    if availability_pct is None or error_rate_pct is None:
        return {
            "score": None,
            "grade": "UNKNOWN",
            "formula": formula,
            "reason": "Required Prometheus telemetry unavailable",
            "components": {},
        }

    lat_score = 100.0
    if p95_ms is not None:
        if p95_ms <= 250:
            lat_score = 100.0
        elif p95_ms >= 3000:
            lat_score = 0.0
        else:
            lat_score = max(0.0, 100.0 * (1.0 - (p95_ms - 250.0) / 2750.0))

    err_score = max(0.0, 100.0 - error_rate_pct * 5.0)
    comp_score = completion_rate_pct if completion_rate_pct is not None else 100.0
    pay_score = payment_success_pct if payment_success_pct is not None else 100.0

    total = round(
        0.25 * availability_pct
        + 0.25 * err_score
        + 0.20 * lat_score
        + 0.15 * comp_score
        + 0.15 * pay_score,
        1,
    )
    grade = "HEALTHY" if total >= 90 else "DEGRADED" if total >= 70 else "CRITICAL"
    return {
        "score": total,
        "grade": grade,
        "formula": formula,
        "components": {
            "availability_pct": round(availability_pct, 2),
            "error_score": round(err_score, 1),
            "latency_score": round(lat_score, 1),
            "booking_completion_pct": round(comp_score, 1),
            "payment_success_pct": round(pay_score, 1),
        },
    }


@app.get("/api/ops/overview")
async def get_overview():
    svc_targets = [
        ("booking-service", f"{config.BOOKING_SERVICE_URL}/health", f"{config.FRONTEND_URL}/health/booking"),
        ("seat-service", f"{config.SEAT_SERVICE_URL}/health", f"{config.FRONTEND_URL}/health/seat"),
        ("payment-service", f"{config.PAYMENT_SERVICE_URL}/health", f"{config.FRONTEND_URL}/health/payment"),
        ("notification-service", f"{config.NOTIFICATION_SERVICE_URL}/health", f"{config.FRONTEND_URL}/health/notification"),
        ("mock-gateway", f"{config.GATEWAY_URL}/health", f"{config.FRONTEND_URL}/health/gateway"),
    ]
    backend_probes, proxy_probes, e2e_seat_probe, telemetry_probes = await asyncio.gather(
        asyncio.gather(*(tc.probe_service(u) for _, u, _ in svc_targets)),
        asyncio.gather(*(tc.probe_service(pu) for _, _, pu in svc_targets)),
        tc.probe_service(f"{config.FRONTEND_URL}/api/v1/events/1/seats"),
        asyncio.gather(
            tc.probe_service(f"{config.PROMETHEUS_URL}/-/healthy"),
            tc.probe_service(f"{config.LOKI_URL}/ready"),
            tc.probe_service(f"{config.TEMPO_URL}/ready"),
        ),
    )

    backend_up_count = sum(1 for ok, _, _ in backend_probes if ok)
    proxy_up_count = sum(1 for ok, _, _ in proxy_probes if ok)
    backend_avail_pct = round((backend_up_count / len(svc_targets)) * 100.0, 1)
    proxy_avail_pct = round((proxy_up_count / len(svc_targets)) * 100.0, 1)
    e2e_ok_raw, e2e_lat_ms, e2e_body = e2e_seat_probe
    e2e_seats_ok = bool(e2e_ok_raw and isinstance(e2e_body, list) and len(e2e_body) > 0)
    availability_pct = round(min(backend_avail_pct, proxy_avail_pct), 1)
    if not e2e_seats_ok and availability_pct >= 100.0:
        availability_pct = 80.0

    prom_healthy, loki_healthy, tempo_healthy = telemetry_probes

    prom_ok, req_rate = await tc.prom_scalar('sum(rate(http_requests_total[2m]))')
    _, err_rate_s = await tc.prom_scalar('sum(rate(http_errors_total{status_code=~"5.."}[2m]))')
    _, p95_s = await tc.prom_scalar(
        'histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[2m])) by (le))'
    )
    _, comp_pct = await tc.prom_scalar(
        '100 * (sum(booking_state_current{status="CONFIRMED"}) / clamp_min(sum(booking_state_current{status=~"CONFIRMED|EXPIRED|CANCELLED"}), 1))'
    )
    _, pay_pct = await tc.prom_scalar(
        '100 * (sum(payments_processed_total{outcome="APPROVED"}) / clamp_min(sum(payments_processed_total{outcome=~"APPROVED|FAILED_GATEWAY"}), 1))'
    )
    _, rev_inr = await tc.prom_scalar("sum(booking_inr_revenue_total)")
    _, risk_inr = await tc.prom_scalar('sum(booking_inr_at_risk{risk_type="refund_required"})')
    _, refund_cnt = await tc.prom_scalar("sum(booking_refund_required_current)")

    # Early Warning Intelligence (Feature F): explainable trend slopes
    _, gw_lat_slope = await tc.prom_scalar(
        'deriv(histogram_quantile(0.95, sum(rate(gateway_charge_duration_seconds_bucket[2m])) by (le))[5m:30s])'
    )
    _, pay_fail_slope = await tc.prom_scalar(
        'deriv(sum(rate(payments_processed_total{outcome="FAILED_GATEWAY"}[2m]))[5m:30s])'
    )
    _, expiry_slope = await tc.prom_scalar(
        'deriv(sum(rate(seat_holds_expired_total[2m]))[5m:30s])'
    )
    _, risk_slope = await tc.prom_scalar(
        'deriv(sum(booking_inr_at_risk{risk_type="refund_required"})[5m:30s])'
    )

    warnings: list[dict[str, str]] = []
    if gw_lat_slope is not None and gw_lat_slope > 0.01:
        warnings.append({
            "metric": "Gateway P95 Latency",
            "label": "TREND WARNING (not guaranteed prediction)",
            "detail": f"Positive 5m latency slope (+{gw_lat_slope:.4f} s/s) observed on mock-gateway.",
        })
    if pay_fail_slope is not None and pay_fail_slope > 0.005:
        warnings.append({
            "metric": "Payment Failures",
            "label": "TREND WARNING (not guaranteed prediction)",
            "detail": f"Payment failure rate trending upward (+{pay_fail_slope:.4f} req/s^2).",
        })
    if expiry_slope is not None and expiry_slope > 0.005:
        warnings.append({
            "metric": "Hold Expiries",
            "label": "TREND WARNING (not guaranteed prediction)",
            "detail": f"Seat hold expiry rate rising (+{expiry_slope:.4f} expiries/s^2).",
        })
    if risk_slope is not None and risk_slope > 0.0:
        warnings.append({
            "metric": "INR Financial Exposure",
            "label": "TREND WARNING (not guaranteed prediction)",
            "detail": f"REFUND_REQUIRED exposure increasing (+{risk_slope:.3f} INR/s).",
        })

    err_pct = None
    if prom_ok:
        if req_rate and req_rate > 0:
            err_pct = round(((err_rate_s or 0.0) / req_rate) * 100.0, 2)
        else:
            err_pct = 0.0

    p95_ms = round(p95_s * 1000.0, 1) if p95_s is not None else None
    health_score = _compute_reliability_score(
        availability_pct=availability_pct if prom_ok else None,
        error_rate_pct=err_pct,
        p95_ms=p95_ms,
        completion_rate_pct=comp_pct,
        payment_success_pct=pay_pct,
    )
    if health_score.get("grade") == "HEALTHY" and (not e2e_seats_ok or proxy_avail_pct < 100.0):
        health_score["grade"] = "DEGRADED"
        health_score["reason"] = "Frontend reverse proxy or end-to-end seat journey impaired"

    _, alerts = await tc.get_grafana_alerts()
    firing_alerts = [a for a in alerts if a["state"] == "firing"]

    e2e_status = (
        "HEALTHY"
        if (e2e_seats_ok and proxy_avail_pct == 100.0 and backend_avail_pct == 100.0)
        else "CRITICAL"
        if (backend_up_count == 0 or not e2e_seats_ok)
        else "DEGRADED"
    )
    health_layers = {
        "backend_services": {
            "up": backend_up_count,
            "total": len(svc_targets),
            "pct": backend_avail_pct,
            "status": "HEALTHY" if backend_up_count == len(svc_targets) else "CRITICAL" if backend_up_count == 0 else "DEGRADED",
        },
        "frontend_proxy": {
            "up": proxy_up_count,
            "total": len(svc_targets),
            "pct": proxy_avail_pct,
            "status": "HEALTHY" if proxy_up_count == len(svc_targets) else "CRITICAL" if proxy_up_count == 0 else "DEGRADED",
        },
        "end_to_end_journey": {
            "ok": e2e_seats_ok,
            "latency_ms": e2e_lat_ms,
            "status": e2e_status,
            "detail": (
                f"Western Line returned {len(e2e_body)} seats via reverse proxy"
                if e2e_seats_ok
                else f"Storefront proxy seat lookup failed ({e2e_body})"
            ),
        },
        "telemetry_stack": {
            "prometheus": bool(prom_ok and prom_healthy[0]),
            "loki": bool(loki_healthy[0]),
            "tempo": bool(tempo_healthy[0]),
            "status": "HEALTHY" if (prom_ok and loki_healthy[0] and tempo_healthy[0]) else "DEGRADED" if (prom_ok or loki_healthy[0] or tempo_healthy[0]) else "UNKNOWN",
        },
    }

    return {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "prometheus_connected": prom_ok,
        "health_layers": health_layers,
        "kpis": {
            "availability_pct": availability_pct,
            "backend_availability_pct": backend_avail_pct,
            "proxy_availability_pct": proxy_avail_pct,
            "end_to_end_status": e2e_status,
            "request_rate_rps": round(req_rate or 0.0, 2),
            "error_rate_5xx_pct": err_pct,
            "p95_latency_ms": p95_ms,
            "booking_completion_pct": round(comp_pct, 1) if comp_pct is not None else None,
            "payment_success_pct": round(pay_pct, 1) if pay_pct is not None else None,
            "confirmed_revenue_inr": round(rev_inr or 0.0, 2),
            "inr_at_risk": round(risk_inr or 0.0, 2),
            "active_refund_required": int(refund_cnt or 0),
            "firing_alerts_count": len(firing_alerts),
        },
        "reliability_score": health_score,
        "early_warnings": warnings,
        "alerts": alerts,
        "grafana_url": config.GRAFANA_PUBLIC_URL,
    }


@app.get("/api/ops/service-map")
async def get_service_map():
    """Feature A: Mumbai Railway Live Service Map (6 stations + live telemetry)."""
    specs = [
        ("booking-service", "Booking Junction", "Orchestration & Idempotency", f"{config.BOOKING_SERVICE_URL}/health", f"{config.FRONTEND_URL}/health/booking", "lp2-executive-overview"),
        ("seat-service", "Seat Central", "Inventory Locks & Expiry Job", f"{config.SEAT_SERVICE_URL}/health", f"{config.FRONTEND_URL}/health/seat", "lp2-corridor-health"),
        ("payment-service", "Payment Terminal", "Payment Deduplication", f"{config.PAYMENT_SERVICE_URL}/health", f"{config.FRONTEND_URL}/health/payment", "lp2-payment-intelligence"),
        ("mock-gateway", "Gateway Express", "External Payment Provider", f"{config.GATEWAY_URL}/health", f"{config.FRONTEND_URL}/health/gateway", "lp2-payment-intelligence"),
        ("notification-service", "Notification Station", "Best-Effort Commuter Alerts", f"{config.NOTIFICATION_SERVICE_URL}/health", f"{config.FRONTEND_URL}/health/notification", "lp2-microservice-reliability"),
    ]
    probes, proxy_probes = await asyncio.gather(
        asyncio.gather(*(tc.probe_service(u) for _, _, _, u, _, _ in specs)),
        asyncio.gather(*(tc.probe_service(pu) for _, _, _, _, pu, _ in specs)),
    )

    prom_ok, rps_rows = await tc.prom_instant("sum(rate(http_requests_total[2m])) by (service)")
    _, err_rows = await tc.prom_instant(
        '100 * (sum(rate(http_errors_total{status_code=~"5.."}[2m])) by (service) / clamp_min(sum(rate(http_requests_total[2m])) by (service), 0.001))'
    )
    _, p95_rows = await tc.prom_instant(
        "1000 * histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[2m])) by (le, service))"
    )
    db_snap = tc.get_db_financial_details()

    rps_map = {r["metric"].get("service"): round(float(r["value"][1]), 3) for r in rps_rows}
    err_map = {r["metric"].get("service"): round(float(r["value"][1]), 2) for r in err_rows if r["value"][1] != "NaN"}
    p95_map = {r["metric"].get("service"): round(float(r["value"][1]), 1) for r in p95_rows if r["value"][1] != "NaN"}

    stations = []
    failing_hops: list[str] = []
    for (svc, station_name, role, _, _, dash_uid), (up, probe_ms, body), (proxy_up, proxy_ms, proxy_body) in zip(specs, probes, proxy_probes):
        rps = rps_map.get(svc, 0.0)
        err_pct = err_map.get(svc, 0.0)
        p95_ms = p95_map.get(svc, probe_ms)
        if not up or err_pct >= 15.0:
            status = "critical"
        elif not proxy_up:
            status = "degraded"
        elif not prom_ok:
            status = "unknown"
        elif err_pct >= 2.0 or p95_ms > 1200.0 or (svc == "mock-gateway" and isinstance(body, dict) and body.get("mode", "ok") != "ok"):
            status = "degraded"
        else:
            status = "healthy"

        if not proxy_up:
            failing_hops.append(f"frontend-proxy -> {svc}")
        elif status in ("critical", "degraded"):
            parent = "payment-service" if svc == "mock-gateway" else "booking-service"
            failing_hops.append(f"{parent} -> {svc}" if svc != "booking-service" else f"frontend-proxy -> {svc}")

        stations.append(
            {
                "service": svc,
                "station_name": station_name,
                "role": role,
                "status": status,
                "up": up,
                "proxy_up": proxy_up,
                "proxy_latency_ms": proxy_ms,
                "proxy_error": None if proxy_up else (proxy_body.get("code") or proxy_body.get("error") if isinstance(proxy_body, dict) else "PROXY_ERROR"),
                "rps": rps,
                "error_rate_pct": err_pct,
                "p95_latency_ms": p95_ms,
                "extra": body,
                "grafana_dashboard": f"{config.GRAFANA_PUBLIC_URL}/d/{dash_uid}",
                "loki_link": f"{config.GRAFANA_PUBLIC_URL}/explore?left=%7B%22datasource%22:%22loki%22,%22queries%22:%5B%7B%22expr%22:%22%7Bservice_name%3D%5C%22{svc}%5C%22%7D%22%7D%5D%7D",
                "tempo_link": f"{config.GRAFANA_PUBLIC_URL}/explore?left=%7B%22datasource%22:%22tempo%22,%22queries%22:%5B%7B%22query%22:%22%7Bresource.service.name%3D%5C%22{svc}%5C%22%7D%22,%22queryType%22:%22traceql%22%7D%5D%7D",
            }
        )

    db_up = bool(db_snap.get("connected"))
    if not db_up:
        failing_hops.append("services -> mysql")
    stations.append(
        {
            "service": "mysql",
            "station_name": "Database Depot",
            "role": "Isolated MySQL 8 Schemas",
            "status": "healthy" if db_up else "critical",
            "up": db_up,
            "proxy_up": db_up,
            "proxy_latency_ms": 0.0,
            "proxy_error": None,
            "rps": 0.0,
            "error_rate_pct": 0.0 if db_up else 100.0,
            "p95_latency_ms": 0.0,
            "extra": {"schemas": ["booking_db", "seat_db", "payment_db", "notification_db"]},
            "grafana_dashboard": f"{config.GRAFANA_PUBLIC_URL}/d/lp2-microservice-reliability",
            "loki_link": f"{config.GRAFANA_PUBLIC_URL}/explore",
            "tempo_link": f"{config.GRAFANA_PUBLIC_URL}/explore?left=%7B%22datasource%22:%22tempo%22,%22queries%22:%5B%7B%22query%22:%22%7Bspan.db.system%3D%5C%22mysql%5C%22%7D%22,%22queryType%22:%22traceql%22%7D%5D%7D",
        }
    )

    by_svc = {s["service"]: s for s in stations}
    tracks = [
        {"from": "booking-service", "to": "seat-service", "active": by_svc["seat-service"]["rps"] > 0, "rps": by_svc["seat-service"]["rps"], "status": by_svc["seat-service"]["status"]},
        {"from": "booking-service", "to": "payment-service", "active": by_svc["payment-service"]["rps"] > 0, "rps": by_svc["payment-service"]["rps"], "status": by_svc["payment-service"]["status"]},
        {"from": "payment-service", "to": "mock-gateway", "active": by_svc["mock-gateway"]["rps"] > 0, "rps": by_svc["mock-gateway"]["rps"], "status": by_svc["mock-gateway"]["status"]},
        {"from": "booking-service", "to": "notification-service", "active": by_svc["notification-service"]["rps"] > 0, "rps": by_svc["notification-service"]["rps"], "status": by_svc["notification-service"]["status"]},
        {"from": "booking-service", "to": "mysql", "active": by_svc["booking-service"]["rps"] > 0, "rps": by_svc["booking-service"]["rps"], "status": by_svc["mysql"]["status"]},
        {"from": "seat-service", "to": "mysql", "active": by_svc["seat-service"]["rps"] > 0, "rps": by_svc["seat-service"]["rps"], "status": by_svc["mysql"]["status"]},
        {"from": "payment-service", "to": "mysql", "active": by_svc["payment-service"]["rps"] > 0, "rps": by_svc["payment-service"]["rps"], "status": by_svc["mysql"]["status"]},
        {"from": "notification-service", "to": "mysql", "active": by_svc["notification-service"]["rps"] > 0, "rps": by_svc["notification-service"]["rps"], "status": by_svc["mysql"]["status"]},
    ]
    return {
        "stations": stations,
        "tracks": tracks,
        "prometheus_connected": prom_ok,
        "failing_hops": failing_hops,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/ops/rupee-risk")
async def get_rupee_risk(minutes: int = Query(30, ge=5, le=1440)):
    """Feature C: Rupee Risk Radar from actual DB state and Prometheus."""
    db_snap = tc.get_db_financial_details()
    _, exposure_series = await tc.prom_range(
        'sum(booking_inr_at_risk{risk_type="refund_required"})', minutes=minutes
    )
    _, revenue_series = await tc.prom_range("sum(booking_inr_revenue_total)", minutes=minutes)
    _, alerts = await tc.get_grafana_alerts()

    refund_rows = db_snap["refund_required_rows"]
    in_flight_rows = db_snap["in_flight_rows"]
    affected_corridors = sorted({r["corridor"] for r in refund_rows})
    refund_inr = round(sum(r["amount_inr"] for r in refund_rows), 2)
    in_flight_inr = round(sum(r["amount_inr"] for r in in_flight_rows), 2)

    confirmed_inr = round(
        sum(r["amount_inr"] for r in db_snap["corridor_summary"] if r["status"] == "CONFIRMED"), 2
    )
    held_inr = round(
        sum(r["amount_inr"] for r in db_snap["corridor_summary"] if r["status"] == "HELD"), 2
    )

    refund_alert = next((a for a in alerts if "REFUND_REQUIRED" in str(a.get("name", ""))), None)
    incident_duration_sec = None
    if refund_alert and refund_alert.get("active_at"):
        try:
            dt = datetime.fromisoformat(refund_alert["active_at"].replace("Z", "+00:00"))
            incident_duration_sec = max(0, int((datetime.now(timezone.utc) - dt).total_seconds()))
        except Exception:
            pass

    return {
        "inr_at_risk": refund_inr,
        "in_flight_inr": in_flight_inr,
        "held_pending_inr": held_inr,
        "confirmed_revenue_inr": confirmed_inr,
        "refund_required_count": len(refund_rows),
        "affected_corridors": affected_corridors,
        "incident_duration_seconds": incident_duration_sec,
        "refund_transactions": refund_rows,
        "in_flight_transactions": in_flight_rows,
        "corridor_breakdown": db_snap["corridor_summary"],
        "exposure_trend": exposure_series,
        "revenue_trend": revenue_series,
    }


@app.get("/api/ops/incidents")
async def get_incidents():
    """Feature D: Incident Command Center."""
    _, alerts = await tc.get_grafana_alerts()
    _, err_logs = await tc.query_loki('{service_name=~".+"} | severity_number >= 13', minutes=60, limit=25)
    _, err_traces = await tc.search_tempo(only_errors=True, minutes=60, limit=15)
    db_snap = tc.get_db_financial_details()
    refund_inr = round(sum(r["amount_inr"] for r in db_snap["refund_required_rows"]), 2)

    return {
        "alerts": alerts,
        "firing_count": sum(1 for a in alerts if a["state"] == "firing"),
        "financial_impact_inr": refund_inr,
        "error_traces": err_traces,
        "error_logs": err_logs,
        "grafana_alerting_url": f"{config.GRAFANA_PUBLIC_URL}/alerting/list",
    }


@app.get("/api/ops/time-machine")
async def get_time_machine(minutes: int = Query(30, ge=5, le=240)):
    """Feature E: Reconstruct incident timeline from real timestamped telemetry."""
    _, err_logs = await tc.query_loki('{service_name=~".+"} | severity_number >= 13', minutes=minutes, limit=40)
    _, traces = await tc.search_tempo(minutes=minutes, limit=30)
    _, alerts = await tc.get_grafana_alerts()
    db_snap = tc.get_db_financial_details()

    events: list[dict[str, Any]] = []
    for l in err_logs:
        events.append({
            "timestamp": l["timestamp"],
            "kind": "LOG_ANOMALY",
            "severity": "critical" if l["level"] == "ERROR" else "warning",
            "service": l["service"],
            "title": l["message"][:120],
            "trace_id": l["trace_id"],
            "booking_id": l["booking_id"],
        })
    for t in traces:
        if t["has_error"] or t["duration_ms"] >= 1000:
            events.append({
                "timestamp": t["start_time"],
                "kind": "TRACE_SPIKE",
                "severity": "critical" if t["has_error"] else "warning",
                "service": t["root_service"],
                "title": f"{t['root_operation']} ({t['duration_ms']}ms)",
                "trace_id": t["trace_id"],
                "booking_id": "",
            })
    for r in db_snap["refund_required_rows"]:
        if r["created_at"]:
            events.append({
                "timestamp": r["created_at"],
                "kind": "FINANCIAL_RISK",
                "severity": "critical",
                "service": "booking-service",
                "title": f"REFUND_REQUIRED INR {r['amount_inr']:.2f} ({r['corridor']})",
                "trace_id": "",
                "booking_id": r["booking_id"],
            })
    for a in alerts:
        if a["state"] == "firing" and a.get("active_at"):
            events.append({
                "timestamp": a["active_at"],
                "kind": "ALERT_FIRING",
                "severity": a["labels"].get("severity", "critical"),
                "service": a["labels"].get("service", "platform"),
                "title": f"Alert Firing: {a['name']}",
                "trace_id": "",
                "booking_id": "",
            })

    events.sort(key=lambda e: e["timestamp"])
    return {
        "window_minutes": minutes,
        "event_count": len(events),
        "events": events,
    }


@app.get("/api/ops/privacy-guardian")
async def get_privacy_guardian():
    """Feature G: Automated PII masking, cardinality, and collector filtering audit."""
    label_names: list[str] = []
    prom_ok = False
    try:
        async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
            r = await client.get(f"{config.PROMETHEUS_URL}/api/v1/labels")
            if r.status_code == 200:
                prom_ok = True
                label_names = r.json().get("data", [])
    except Exception:
        pass

    violations = [lbl for lbl in label_names if lbl.lower() in tc.PROHIBITED_LABELS]

    _, loki_pii_hits = await tc.query_loki('{service_name=~".+"} |= "@"', minutes=60, limit=20)
    unmasked_loki_emails = [
        h for h in loki_pii_hits
        if tc._EMAIL_RE.search(h["message"])
    ]

    _, span_acc = await tc.prom_scalar("sum(otelcol_receiver_accepted_spans)")
    _, span_drop = await tc.prom_scalar("sum(otelcol_processor_filter_spans_filtered)")
    _, span_sent = await tc.prom_scalar("sum(otelcol_exporter_sent_spans)")
    _, log_acc = await tc.prom_scalar("sum(otelcol_receiver_accepted_log_records)")
    _, log_drop = await tc.prom_scalar("sum(otelcol_processor_filter_logs_filtered)")
    _, log_sent = await tc.prom_scalar("sum(otelcol_exporter_sent_log_records)")

    span_reduction_pct = (
        round(100.0 * (1.0 - (span_sent or 0.0) / span_acc), 1)
        if span_acc and span_acc > 0 else None
    )
    log_reduction_pct = (
        round(100.0 * (1.0 - (log_sent or 0.0) / log_acc), 1)
        if log_acc and log_acc > 0 else None
    )

    return {
        "prometheus_connected": prom_ok,
        "cardinality_compliant": len(violations) == 0,
        "prohibited_labels_checked": sorted(tc.PROHIBITED_LABELS),
        "prohibited_labels_found": violations,
        "prometheus_label_count": len(label_names),
        "loki_pii_leaks_detected": len(unmasked_loki_emails),
        "pii_masking_compliant": len(unmasked_loki_emails) == 0,
        "collector_efficiency": {
            "spans_accepted": int(span_acc or 0),
            "spans_filtered_noise": int(span_drop or 0),
            "spans_exported_tempo": int(span_sent or 0),
            "span_reduction_pct": span_reduction_pct,
            "logs_accepted": int(log_acc or 0),
            "logs_filtered_noise": int(log_drop or 0),
            "logs_exported_loki": int(log_sent or 0),
            "log_reduction_pct": log_reduction_pct,
        },
    }


@app.get("/api/ops/traces")
async def list_traces(
    service: str | None = None,
    only_errors: bool = False,
    minutes: int = Query(30, ge=5, le=240),
):
    ok, traces = await tc.search_tempo(service=service, only_errors=only_errors, minutes=minutes, limit=30)
    return {"tempo_connected": ok, "traces": traces}


@app.get("/api/ops/traces/{trace_id}")
async def trace_detail(trace_id: str):
    detail = await tc.get_tempo_trace(trace_id)
    if not detail:
        raise HTTPException(status_code=404, detail=f"Trace {trace_id} not found in Tempo")
    _, logs = await tc.query_loki(f'{{service_name=~".+"}} | trace_id="{trace_id}"', minutes=120, limit=50)
    return {"trace": detail, "logs": logs}


@app.get("/api/ops/exemplars")
async def list_exemplars(minutes: int = Query(30, ge=5, le=240)):
    ok, exemplars = await tc.query_exemplars("http_request_duration_seconds_bucket", minutes=minutes)
    return {"prometheus_connected": ok, "exemplars": exemplars}


@app.get("/api/ops/logs")
async def list_logs(
    service: str | None = None,
    trace_id: str | None = None,
    q: str | None = None,
    only_errors: bool = False,
    minutes: int = Query(30, ge=5, le=240),
):
    matcher = f'service_name="{service}"' if service and service != "ALL" else 'service_name=~".+"'
    logql = "{" + matcher + "}"
    if only_errors:
        logql += " | severity_number >= 13"
    if trace_id:
        safe_t = trace_id.replace('"', '\\"')
        logql += f' | trace_id = "{safe_t}"'
    if q:
        safe_q = q.replace('"', '\\"')
        logql += f' |= "{safe_q}"'
    ok, logs = await tc.query_loki(logql, minutes=minutes, limit=80)
    return {"loki_connected": ok, "logs": logs}


@app.post("/api/ops/investigate")
async def run_investigation(body: InvestigateRequest):
    """Features B & I: MCP-powered AI Incident Investigator & Report."""
    return await investigate_incident(body.question)


@app.get("/api/ops/chaos/status")
async def chaos_status():
    if not config.CHAOS_LAB_ENABLED:
        raise HTTPException(status_code=403, detail="Chaos Lab is disabled")
    _, _, gw_health = await tc.probe_service(f"{config.GATEWAY_URL}/health")
    _, _, notif_health = await tc.probe_service(f"{config.NOTIFICATION_SERVICE_URL}/health")
    return {
        "enabled": config.CHAOS_LAB_ENABLED,
        "gateway_mode": gw_health.get("mode", "unknown"),
        "notification_health": notif_health,
        "simulator": _sim_state,
    }


@app.post("/api/ops/chaos/mode")
async def chaos_set_mode(body: ChaosModeRequest):
    if not config.CHAOS_LAB_ENABLED:
        raise HTTPException(status_code=403, detail="Chaos Lab is disabled")
    result: dict[str, Any] = {}
    async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
        if body.gateway_mode is not None:
            r = await client.post(f"{config.GATEWAY_URL}/admin/mode", json={"mode": body.gateway_mode})
            if r.status_code >= 400:
                raise HTTPException(status_code=r.status_code, detail=r.text)
            result["gateway"] = r.json()
        if body.notification_delay_seconds is not None or body.notification_failure_rate is not None:
            r = await client.post(
                f"{config.NOTIFICATION_SERVICE_URL}/admin/degrade",
                json={
                    "delay_seconds": body.notification_delay_seconds or 0.0,
                    "failure_rate": body.notification_failure_rate or 0.0,
                },
            )
            result["notification"] = r.json()
    return result


async def _run_traffic_burst(mode: str, duration_s: int, rps: float) -> None:
    _sim_state.update({"running": True, "mode": mode, "sent": 0, "started_at": datetime.now(timezone.utc).isoformat()})
    corridors = {
        1: [f"W{i:03d}" for i in range(100, 220)],
        2: [f"C{i:03d}" for i in range(100, 220)],
        3: [f"H{i:03d}" for i in range(100, 220)],
    }
    interval = 1.0 / max(rps, 0.5)
    deadline = asyncio.get_event_loop().time() + duration_s
    try:
        async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
            idx = 0
            while asyncio.get_event_loop().time() < deadline:
                idx += 1
                eid = random.choice([1, 2, 3])
                seat = random.choice(corridors[eid][:8] if mode in ("rush", "chaos") and idx % 4 == 0 else corridors[eid])
                try:
                    r = await client.post(
                        f"{config.BOOKING_SERVICE_URL}/api/v1/bookings",
                        headers={"X-Correlation-Id": f"chaoslab-{mode}-{idx}"},
                        json={"eventId": eid, "seats": [seat], "customerEmail": f"sim{idx}@example.com"},
                    )
                    _sim_state["sent"] += 1
                    if r.status_code == 201:
                        bid = r.json().get("bookingId")
                        if bid:
                            key = f"sim-{uuid.uuid4().hex[:10]}"
                            await client.post(
                                f"{config.BOOKING_SERVICE_URL}/api/v1/bookings/{bid}/pay",
                                headers={"Idempotency-Key": key, "X-Correlation-Id": f"chaoslab-{mode}-{idx}-pay"},
                            )
                            if mode in ("rush", "chaos") and idx % 5 == 0:
                                await client.post(
                                    f"{config.BOOKING_SERVICE_URL}/api/v1/bookings/{bid}/pay",
                                    headers={"Idempotency-Key": key, "X-Correlation-Id": f"chaoslab-{mode}-{idx}-replay"},
                                )
                except Exception:
                    pass
                await asyncio.sleep(interval)
    finally:
        _sim_state["running"] = False


@app.post("/api/ops/chaos/simulate")
async def chaos_simulate(body: TrafficSimRequest):
    global _sim_task
    if not config.CHAOS_LAB_ENABLED:
        raise HTTPException(status_code=403, detail="Chaos Lab is disabled")
    if body.mode not in ("steady", "rush", "chaos"):
        raise HTTPException(status_code=400, detail="mode must be steady, rush, or chaos")
    if _sim_task and not _sim_task.done():
        return {"started": False, "reason": "Simulation already running", "simulator": _sim_state}
    _sim_task = asyncio.create_task(_run_traffic_burst(body.mode, body.duration_seconds, body.rps))
    return {"started": True, "simulator": _sim_state}
