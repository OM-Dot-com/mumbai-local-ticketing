export type HealthStatus = "healthy" | "degraded" | "critical" | "unknown";

export interface OpsOverview {
  timestamp: string;
  prometheus_connected: boolean;
  health_layers?: {
    backend_services: { up: number; total: number; pct: number; status: string };
    frontend_proxy: { up: number; total: number; pct: number; status: string };
    end_to_end_journey: { ok: boolean; latency_ms: number; status: string; detail: string };
    telemetry_stack: { prometheus: boolean; loki: boolean; tempo: boolean; status: string };
  };
  kpis: {
    availability_pct: number;
    backend_availability_pct?: number;
    proxy_availability_pct?: number;
    end_to_end_status?: string;
    request_rate_rps: number;
    error_rate_5xx_pct: number | null;
    p95_latency_ms: number | null;
    booking_completion_pct: number | null;
    payment_success_pct: number | null;
    confirmed_revenue_inr: number;
    inr_at_risk: number;
    active_refund_required: number;
    firing_alerts_count: number;
  };
  reliability_score: {
    score: number | null;
    grade: string;
    formula: string;
    reason?: string;
    components: Record<string, number>;
  };
  early_warnings: Array<{
    metric: string;
    label: string;
    detail: string;
  }>;
  alerts: GrafanaAlertRule[];
  grafana_url: string;
}

export interface GrafanaAlertRule {
  name: string;
  state: string;
  health: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  active_at: string | null;
  last_evaluation: string | null;
}

export interface StationNode {
  service: string;
  station_name: string;
  role: string;
  status: HealthStatus;
  up: boolean;
  proxy_up?: boolean;
  proxy_latency_ms?: number;
  proxy_error?: string | null;
  rps: number;
  error_rate_pct: number;
  p95_latency_ms: number;
  extra: Record<string, unknown>;
  grafana_dashboard: string;
  loki_link: string;
  tempo_link: string;
}

export interface TrackEdge {
  from: string;
  to: string;
  active: boolean;
  rps: number;
  status: HealthStatus;
}

export interface ServiceMapData {
  stations: StationNode[];
  tracks: TrackEdge[];
  prometheus_connected?: boolean;
  failing_hops?: string[];
  timestamp: string;
}

export interface RupeeRiskData {
  inr_at_risk: number;
  in_flight_inr: number;
  held_pending_inr: number;
  confirmed_revenue_inr: number;
  refund_required_count: number;
  affected_corridors: string[];
  incident_duration_seconds: number | null;
  refund_transactions: Array<{
    booking_id: string;
    corridor: string;
    corridor_label: string;
    amount_inr: number;
    payment_id: string | null;
    risk_status: string;
    created_at: string | null;
  }>;
  in_flight_transactions: Array<{
    booking_id: string;
    corridor: string;
    amount_inr: number;
    pay_locked_at: string | null;
  }>;
  corridor_breakdown: Array<{
    event_id: number;
    corridor: string;
    status: string;
    count: number;
    amount_inr: number;
  }>;
  exposure_trend: Array<{ timestamp: string; value: number }>;
  revenue_trend: Array<{ timestamp: string; value: number }>;
}

export interface TempoTraceSummary {
  trace_id: string;
  root_service: string;
  root_operation: string;
  start_time: string;
  duration_ms: number;
  span_count: number;
  has_error: boolean;
  services: string[];
}

export interface TempoSpan {
  span_id: string;
  parent_span_id: string | null;
  service_name: string;
  operation_name: string;
  start_time_unix_nano: number;
  duration_ms: number;
  status: "OK" | "ERROR" | "UNSET";
  attributes: Record<string, string>;
  error_message: string | null;
  links: Array<{ trace_id: string; span_id: string }>;
  depth: number;
}

export interface TempoTraceDetail {
  trace_id: string;
  root_service: string;
  duration_ms: number;
  span_count: number;
  failed_span_count: number;
  services: string[];
  start_time: string;
  spans: TempoSpan[];
}

export interface LokiLogRow {
  timestamp: string;
  service: string;
  level: string;
  trace_id: string;
  span_id: string;
  correlation_id: string;
  booking_id: string;
  message: string;
}

export interface IncidentsData {
  alerts: GrafanaAlertRule[];
  firing_count: number;
  financial_impact_inr: number;
  error_traces: TempoTraceSummary[];
  error_logs: LokiLogRow[];
  grafana_alerting_url: string;
}

export interface TimeMachineData {
  window_minutes: number;
  event_count: number;
  events: Array<{
    timestamp: string;
    kind: string;
    severity: string;
    service: string;
    title: string;
    trace_id: string;
    booking_id: string;
  }>;
}

export interface PrivacyGuardianData {
  prometheus_connected: boolean;
  cardinality_compliant: boolean;
  prohibited_labels_checked: string[];
  prohibited_labels_found: string[];
  prometheus_label_count: number;
  loki_pii_leaks_detected: number;
  pii_masking_compliant: boolean;
  collector_efficiency: {
    spans_accepted: number;
    spans_filtered_noise: number;
    spans_exported_tempo: number;
    span_reduction_pct: number | null;
    logs_accepted: number;
    logs_filtered_noise: number;
    logs_exported_loki: number;
    log_reduction_pct: number | null;
  };
}

export interface PrometheusExemplar {
  trace_id: string;
  value: number;
  timestamp: string;
  service: string;
  route: string;
}

export interface InvestigationReport {
  question: string;
  generated_at: string;
  reasoning_mode?: string;
  mcp_connected: boolean;
  mcp_error: string | null;
  mcp_tools_executed: Array<{ tool: string; isError: boolean }>;
  incident_summary: string;
  failing_service: string;
  failing_hop: string;
  affected_booking_ids: string[];
  trace_ids: string[];
  supporting_logs: LokiLogRow[];
  financial_impact: {
    refund_required_inr: number;
    refund_required_count: number;
    in_flight_inr: number;
    held_pending_inr: number;
  };
  verified_facts: string[];
  hypotheses: string[];
  missing_evidence: string[];
  confidence: string;
  recommended_actions: string[];
  evidence_links: Record<string, string>;
  report_markdown: string;
}

export interface ChaosStatus {
  enabled: boolean;
  gateway_mode: string;
  notification_health: Record<string, unknown>;
  simulator: {
    running: boolean;
    mode: string;
    sent: number;
    started_at: string | null;
  };
}
