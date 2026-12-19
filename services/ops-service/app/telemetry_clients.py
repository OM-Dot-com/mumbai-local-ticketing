"""Direct LGTM, health probe, and read-only MySQL aggregate telemetry clients."""
import base64
import json
import re
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from sqlalchemy import create_engine, text

from . import config

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")

CORRIDOR_NAMES = {
    1: ("western", "Western Line: Churchgate - Virar"),
    2: ("central", "Central Line: CSMT - Kalyan"),
    3: ("harbour", "Harbour Line: CSMT - Panvel"),
}

PROHIBITED_LABELS = {
    "bookingid", "booking_id", "seat_no", "seatno",
    "customeremail", "customer_email", "idem_key", "idempotency_key", "trace_id",
}

_db_engine = create_engine(config.BOOKING_DB_URL, pool_pre_ping=True) if config.BOOKING_DB_URL else None


def mask_pii(val: str) -> str:
    return _EMAIL_RE.sub("[REDACTED_EMAIL]", val)


def parse_range(minutes: int = 15) -> tuple[datetime, datetime, str]:
    minutes = max(5, min(minutes, 1440))
    end = datetime.now(timezone.utc)
    start = end - timedelta(minutes=minutes)
    step = "15s" if minutes <= 15 else "30s" if minutes <= 60 else "120s"
    return start, end, step


async def prom_instant(query: str) -> tuple[bool, list[dict[str, Any]]]:
    try:
        async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
            r = await client.get(f"{config.PROMETHEUS_URL}/api/v1/query", params={"query": query})
            if r.status_code != 200:
                return False, []
            return True, r.json().get("data", {}).get("result", [])
    except Exception:
        return False, []


async def prom_scalar(query: str) -> tuple[bool, float | None]:
    ok, res = await prom_instant(query)
    if not ok:
        return False, None
    if not res:
        return True, None
    try:
        val = float(res[0]["value"][1])
        if val != val:
            return True, None
        return True, val
    except Exception:
        return True, None


async def prom_range(query: str, minutes: int = 15) -> tuple[bool, list[dict[str, Any]]]:
    start, end, step = parse_range(minutes)
    try:
        async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
            r = await client.get(
                f"{config.PROMETHEUS_URL}/api/v1/query_range",
                params={
                    "query": query,
                    "start": start.timestamp(),
                    "end": end.timestamp(),
                    "step": step,
                },
            )
            if r.status_code != 200:
                return False, []
            results = r.json().get("data", {}).get("result", [])
            if not results:
                return True, []
            pts = []
            for ts, raw_v in results[0].get("values", []):
                v = float(raw_v)
                if v != v:
                    v = 0.0
                pts.append(
                    {
                        "timestamp": datetime.fromtimestamp(float(ts), tz=timezone.utc).isoformat(),
                        "value": round(v, 4),
                    }
                )
            return True, pts
    except Exception:
        return False, []


async def query_loki(
    logql: str,
    minutes: int = 30,
    limit: int = 60,
) -> tuple[bool, list[dict[str, Any]]]:
    start, end, _ = parse_range(minutes)
    try:
        async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
            r = await client.get(
                f"{config.LOKI_URL}/loki/api/v1/query_range",
                params={
                    "query": logql,
                    "start": int(start.timestamp() * 1_000_000_000),
                    "end": int(end.timestamp() * 1_000_000_000),
                    "limit": limit,
                    "direction": "backward",
                },
            )
            if r.status_code != 200:
                return False, []
            streams = r.json().get("data", {}).get("result", [])
            out: list[dict[str, Any]] = []
            for st in streams:
                labels = st.get("stream", {})
                svc = labels.get("service_name") or labels.get("service") or "unknown"
                lvl = (labels.get("severity_text") or labels.get("detected_level") or "INFO").upper()
                for ts_ns, line in st.get("values", []):
                    ts_iso = datetime.fromtimestamp(int(ts_ns) / 1_000_000_000, tz=timezone.utc).isoformat()
                    out.append(
                        {
                            "timestamp": ts_iso,
                            "service": svc,
                            "level": lvl,
                            "trace_id": labels.get("trace_id", ""),
                            "span_id": labels.get("span_id", ""),
                            "correlation_id": labels.get("correlationId", ""),
                            "booking_id": labels.get("bookingId", ""),
                            "message": mask_pii(line),
                        }
                    )
            out.sort(key=lambda x: x["timestamp"], reverse=True)
            return True, out[:limit]
    except Exception:
        return False, []


def _b64_or_hex(val: str) -> str:
    if not val:
        return ""
    if all(c in "0123456789abcdefABCDEF" for c in val) and len(val) in (16, 32):
        return val.lower()
    try:
        return base64.b64decode(val).hex()
    except Exception:
        return val


async def search_tempo(
    *,
    service: str | None = None,
    only_errors: bool = False,
    minutes: int = 30,
    limit: int = 25,
) -> tuple[bool, list[dict[str, Any]]]:
    start, end, _ = parse_range(minutes)
    params: dict[str, Any] = {
        "start": int(start.timestamp()),
        "end": int(end.timestamp()),
        "limit": limit,
    }
    if service and service != "ALL":
        params["tags"] = f'service.name="{service}"'
    try:
        async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
            r = await client.get(f"{config.TEMPO_URL}/api/search", params=params)
            if r.status_code != 200:
                return False, []
            traces = []
            for item in r.json().get("traces", []):
                tid = item.get("traceID", "")
                root_svc = item.get("rootServiceName", "unknown")
                root_op = item.get("rootTraceName", "span")
                start_ns = int(item.get("startTimeUnixNano", 0))
                dur_ms = float(item.get("durationMs", 0))
                span_sets = item.get("spanSets", [])
                services = sorted({s.get("serviceName", root_svc) for s in span_sets} or {root_svc})
                span_count = sum(len(ss.get("spans", [])) for ss in span_sets) or 1
                has_err = any(
                    any(
                        attr.get("key") == "error"
                        or (
                            attr.get("key") == "http.status_code"
                            and int(attr.get("value", {}).get("intValue", 200)) >= 500
                        )
                        or (
                            attr.get("key") == "error.code"
                            and str(attr.get("value", {}).get("stringValue", "")) in (
                                "REFUND_REQUIRED", "PAYMENT_GATEWAY_UNAVAILABLE", "GATEWAY_DOWN", "INTERNAL_ERROR"
                            )
                        )
                        for attr in sp.get("attributes", [])
                    )
                    for ss in span_sets
                    for sp in ss.get("spans", [])
                )
                if only_errors and not has_err:
                    continue
                traces.append(
                    {
                        "trace_id": tid,
                        "root_service": root_svc,
                        "root_operation": root_op,
                        "start_time": datetime.fromtimestamp(start_ns / 1_000_000_000, tz=timezone.utc).isoformat()
                        if start_ns else datetime.now(timezone.utc).isoformat(),
                        "duration_ms": round(dur_ms, 2),
                        "span_count": span_count,
                        "has_error": has_err,
                        "services": services,
                    }
                )
            return True, traces
    except Exception:
        return False, []


async def get_tempo_trace(trace_id: str) -> dict[str, Any] | None:
    try:
        async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
            r = await client.get(f"{config.TEMPO_URL}/api/traces/{trace_id}")
            if r.status_code != 200:
                return None
            payload = r.json()
    except Exception:
        return None

    spans: list[dict[str, Any]] = []
    services: set[str] = set()
    for batch in payload.get("batches", []):
        res_attrs = {
            a.get("key"): a.get("value", {}).get("stringValue")
            for a in batch.get("resource", {}).get("attributes", [])
        }
        svc = res_attrs.get("service.name") or "unknown"
        services.add(svc)
        for ss in batch.get("scopeSpans", []):
            for sp in ss.get("spans", []):
                span_id = _b64_or_hex(sp.get("spanId", ""))
                parent_id = _b64_or_hex(sp.get("parentSpanId", "")) or None
                start_ns = int(sp.get("startTimeUnixNano", 0))
                end_ns = int(sp.get("endTimeUnixNano", start_ns))
                dur_ms = max(0.1, (end_ns - start_ns) / 1_000_000)

                attrs: dict[str, Any] = {}
                for a in sp.get("attributes", []):
                    vo = a.get("value", {})
                    raw_val = (
                        vo.get("stringValue")
                        if "stringValue" in vo else
                        vo.get("intValue")
                        if "intValue" in vo else
                        vo.get("doubleValue")
                        if "doubleValue" in vo else
                        vo.get("boolValue")
                        if "boolValue" in vo else ""
                    )
                    attrs[a.get("key", "")] = mask_pii(str(raw_val))

                st_obj = sp.get("status", {})
                st_code = str(st_obj.get("code", "UNSET")).replace("STATUS_CODE_", "")
                if st_code not in ("OK", "ERROR", "UNSET"):
                    st_code = "ERROR" if st_code == "2" else "OK" if st_code == "1" else "UNSET"
                err_msg = st_obj.get("message")
                if err_msg:
                    err_msg = mask_pii(str(err_msg))

                links = []
                for lnk in sp.get("links", []):
                    links.append(
                        {
                            "trace_id": _b64_or_hex(lnk.get("traceId", "")),
                            "span_id": _b64_or_hex(lnk.get("spanId", "")),
                        }
                    )

                spans.append(
                    {
                        "span_id": span_id,
                        "parent_span_id": parent_id,
                        "service_name": svc,
                        "operation_name": sp.get("name", "span"),
                        "start_time_unix_nano": start_ns,
                        "duration_ms": round(dur_ms, 2),
                        "status": st_code,
                        "attributes": attrs,
                        "error_message": err_msg,
                        "links": links,
                        "depth": 0,
                    }
                )

    if not spans:
        return None
    by_id = {s["span_id"]: s for s in spans}
    for sp in spans:
        depth = 0
        curr = sp.get("parent_span_id")
        seen = set()
        while curr and curr in by_id and curr not in seen and depth < 10:
            seen.add(curr)
            depth += 1
            curr = by_id[curr].get("parent_span_id")
        sp["depth"] = depth

    spans.sort(key=lambda s: s["start_time_unix_nano"])
    min_s = min(s["start_time_unix_nano"] for s in spans)
    max_e = max(s["start_time_unix_nano"] + int(s["duration_ms"] * 1_000_000) for s in spans)
    return {
        "trace_id": trace_id,
        "root_service": spans[0]["service_name"],
        "duration_ms": round(max(0.1, (max_e - min_s) / 1_000_000), 2),
        "span_count": len(spans),
        "failed_span_count": sum(1 for s in spans if s["status"] == "ERROR"),
        "services": sorted(services),
        "start_time": datetime.fromtimestamp(min_s / 1_000_000_000, tz=timezone.utc).isoformat(),
        "spans": spans,
    }


async def probe_service(url: str) -> tuple[bool, float, Any]:
    import time
    t0 = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=2.5, trust_env=False) as client:
            r = await client.get(url)
            lat = round((time.perf_counter() - t0) * 1000, 1)
            body: Any = {}
            try:
                body = r.json()
            except Exception:
                body = {"status_code": r.status_code}
            return r.status_code < 400, lat, body
    except Exception as exc:
        lat = round((time.perf_counter() - t0) * 1000, 1)
        return False, lat, {"error": type(exc).__name__}


async def query_exemplars(metric_query: str, minutes: int = 30) -> tuple[bool, list[dict[str, Any]]]:
    start, end, _ = parse_range(minutes)
    try:
        async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
            r = await client.get(
                f"{config.PROMETHEUS_URL}/api/v1/query_exemplars",
                params={
                    "query": metric_query,
                    "start": int(start.timestamp()),
                    "end": int(end.timestamp()),
                },
            )
            if r.status_code != 200:
                return False, []
            out: list[dict[str, Any]] = []
            for series in r.json().get("data", []):
                labels = series.get("seriesLabels", {})
                for ex in series.get("exemplars", []):
                    tid = ex.get("labels", {}).get("trace_id")
                    if tid:
                        out.append(
                            {
                                "trace_id": tid,
                                "value": float(ex.get("value", 0)),
                                "timestamp": datetime.fromtimestamp(
                                    float(ex.get("timestamp", 0)), tz=timezone.utc
                                ).isoformat(),
                                "service": labels.get("service", ""),
                                "route": labels.get("route", ""),
                            }
                        )
            out.sort(key=lambda x: x["timestamp"], reverse=True)
            return True, out[:20]
    except Exception:
        return False, []


async def get_grafana_alerts() -> tuple[bool, list[dict[str, Any]]]:
    try:
        async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
            r = await client.get(f"{config.GRAFANA_INTERNAL_URL}/api/prometheus/grafana/api/v1/rules")
            if r.status_code != 200:
                return False, []
            out = []
            for grp in r.json().get("data", {}).get("groups", []):
                for rule in grp.get("rules", []):
                    alerts = rule.get("alerts", [])
                    active_at = None
                    if alerts:
                        active_at = alerts[0].get("activeAt")
                    out.append(
                        {
                            "name": rule.get("name"),
                            "state": rule.get("state", "inactive"),
                            "health": rule.get("health", "ok"),
                            "labels": rule.get("labels", {}),
                            "annotations": rule.get("annotations", {}),
                            "active_at": active_at,
                            "last_evaluation": rule.get("lastEvaluation"),
                        }
                    )
            return True, out
    except Exception:
        return False, []


def get_db_financial_details() -> dict[str, Any]:
    """Read non-PII financial risk and booking state totals from booking_db."""
    if _db_engine is None:
        return {"connected": False, "refund_required_rows": [], "in_flight_rows": [], "corridor_summary": []}
    try:
        with _db_engine.connect() as conn:
            conn.execute(text("SELECT 1"))
            refund_rows = conn.execute(
                text("""
                    SELECT booking_id, event_id, amount, payment_id, risk_status, created_at
                    FROM booking_financial_risks
                    ORDER BY created_at DESC
                    LIMIT 50
                """)
            ).mappings().all()
            in_flight_rows = conn.execute(
                text("""
                    SELECT id AS booking_id, event_id, amount, pay_locked_at, created_at
                    FROM bookings
                    WHERE status = 'HELD' AND pay_lock IS NOT NULL
                    ORDER BY pay_locked_at DESC
                    LIMIT 25
                """)
            ).mappings().all()
            summary = conn.execute(
                text("""
                    SELECT event_id, status, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_inr
                    FROM bookings
                    GROUP BY event_id, status
                """)
            ).mappings().all()

        def fmt_dt(v: Any) -> str | None:
            if v is None:
                return None
            return v.replace(tzinfo=timezone.utc).isoformat() if hasattr(v, "isoformat") else str(v)

        return {
            "connected": True,
            "refund_required_rows": [
                {
                    "booking_id": r["booking_id"],
                    "corridor": CORRIDOR_NAMES.get(int(r["event_id"]), ("unknown", "Unknown"))[0],
                    "corridor_label": CORRIDOR_NAMES.get(int(r["event_id"]), ("unknown", "Unknown"))[1],
                    "amount_inr": float(r["amount"]),
                    "payment_id": r["payment_id"],
                    "risk_status": r["risk_status"],
                    "created_at": fmt_dt(r["created_at"]),
                }
                for r in refund_rows
            ],
            "in_flight_rows": [
                {
                    "booking_id": r["booking_id"],
                    "corridor": CORRIDOR_NAMES.get(int(r["event_id"]), ("unknown", "Unknown"))[0],
                    "amount_inr": float(r["amount"]),
                    "pay_locked_at": fmt_dt(r["pay_locked_at"]),
                }
                for r in in_flight_rows
            ],
            "corridor_summary": [
                {
                    "event_id": int(r["event_id"]),
                    "corridor": CORRIDOR_NAMES.get(int(r["event_id"]), ("unknown", "Unknown"))[0],
                    "status": r["status"],
                    "count": int(r["cnt"]),
                    "amount_inr": float(r["total_inr"]),
                }
                for r in summary
            ],
        }
    except Exception as exc:
        return {
            "connected": False,
            "error": type(exc).__name__,
            "refund_required_rows": [],
            "in_flight_rows": [],
            "corridor_summary": [],
        }
