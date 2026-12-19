import type {
  ChaosStatus,
  IncidentsData,
  InvestigationReport,
  LokiLogRow,
  OpsOverview,
  PrivacyGuardianData,
  PrometheusExemplar,
  RupeeRiskData,
  ServiceMapData,
  TempoTraceDetail,
  TempoTraceSummary,
  TimeMachineData,
} from "./opsTypes";

async function opsFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(txt || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export const opsApi = {
  getOverview: () => opsFetch<OpsOverview>("/api/ops/overview"),
  getServiceMap: () => opsFetch<ServiceMapData>("/api/ops/service-map"),
  getRupeeRisk: (minutes = 30) => opsFetch<RupeeRiskData>(`/api/ops/rupee-risk?minutes=${minutes}`),
  getIncidents: () => opsFetch<IncidentsData>("/api/ops/incidents"),
  getTimeMachine: (minutes = 30) => opsFetch<TimeMachineData>(`/api/ops/time-machine?minutes=${minutes}`),
  getPrivacyGuardian: () => opsFetch<PrivacyGuardianData>("/api/ops/privacy-guardian"),
  getTraces: (params?: { service?: string; onlyErrors?: boolean; minutes?: number }) => {
    const qs = new URLSearchParams();
    if (params?.service) qs.set("service", params.service);
    if (params?.onlyErrors) qs.set("only_errors", "true");
    if (params?.minutes) qs.set("minutes", String(params.minutes));
    return opsFetch<{ tempo_connected: boolean; traces: TempoTraceSummary[] }>(`/api/ops/traces?${qs}`);
  },
  getExemplars: (minutes = 30) =>
    opsFetch<{ prometheus_connected: boolean; exemplars: PrometheusExemplar[] }>(`/api/ops/exemplars?minutes=${minutes}`),
  getTraceDetail: (traceId: string) =>
    opsFetch<{ trace: TempoTraceDetail; logs: LokiLogRow[] }>(`/api/ops/traces/${encodeURIComponent(traceId)}`),
  getLogs: (params?: { service?: string; traceId?: string; q?: string; onlyErrors?: boolean; minutes?: number }) => {
    const qs = new URLSearchParams();
    if (params?.service) qs.set("service", params.service);
    if (params?.traceId) qs.set("trace_id", params.traceId);
    if (params?.q) qs.set("q", params.q);
    if (params?.onlyErrors) qs.set("only_errors", "true");
    if (params?.minutes) qs.set("minutes", String(params.minutes));
    return opsFetch<{ loki_connected: boolean; logs: LokiLogRow[] }>(`/api/ops/logs?${qs}`);
  },
  investigate: (question: string) =>
    opsFetch<InvestigationReport>("/api/ops/investigate", {
      method: "POST",
      body: JSON.stringify({ question }),
    }),
  getChaosStatus: () => opsFetch<ChaosStatus>("/api/ops/chaos/status"),
  setChaosMode: (payload: {
    gateway_mode?: string;
    notification_delay_seconds?: number;
    notification_failure_rate?: number;
  }) =>
    opsFetch<Record<string, unknown>>("/api/ops/chaos/mode", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  startTrafficSim: (mode: "steady" | "rush" | "chaos", durationSeconds = 15, rps = 2) =>
    opsFetch<{ started: boolean; simulator: ChaosStatus["simulator"] }>("/api/ops/chaos/simulate", {
      method: "POST",
      body: JSON.stringify({ mode, duration_seconds: durationSeconds, rps }),
    }),
};
