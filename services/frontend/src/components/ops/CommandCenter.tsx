import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  ExternalLink,
  Gauge,
  IndianRupee,
  Layers,
  Presentation,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TrainFront,
} from "lucide-react";
import { opsApi } from "../../opsApi";
import type {
  ChaosStatus,
  IncidentsData,
  OpsOverview,
  PrivacyGuardianData,
  RupeeRiskData,
  ServiceMapData,
} from "../../opsTypes";
import { InvestigatorPanel } from "./InvestigatorPanel";
import { JudgePresentationModal } from "./JudgePresentationModal";
import { PrivacyAndChaosPanel } from "./PrivacyAndChaosPanel";
import { RupeeRiskAndIncidentsPanel } from "./RupeeRiskAndIncidentsPanel";
import { ServiceMapPanel } from "./ServiceMapPanel";
import { TimeMachineAndTracesPanel } from "./TimeMachineAndTracesPanel";

type OpsTab = "map" | "investigator" | "risk" | "traces" | "privacy";

interface Props {
  onSwitchToCommuter?: () => void;
}

function formatDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return "Active";
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

export function CommandCenter({ onSwitchToCommuter }: Props) {
  const [tab, setTab] = useState<OpsTab>("map");
  const [overview, setOverview] = useState<OpsOverview | null>(null);
  const [serviceMap, setServiceMap] = useState<ServiceMapData | null>(null);
  const [rupeeRisk, setRupeeRisk] = useState<RupeeRiskData | null>(null);
  const [incidents, setIncidents] = useState<IncidentsData | null>(null);
  const [privacy, setPrivacy] = useState<PrivacyGuardianData | null>(null);
  const [chaos, setChaos] = useState<ChaosStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<number>(Date.now());
  const [nowMs, setNowMs] = useState<number>(Date.now());

  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [selectedService, setSelectedService] = useState<string | null>(null);
  const [investigateTrigger, setInvestigateTrigger] = useState<{ q: string; key: number }>({
    q: "Why are bookings failing or why is INR at risk?",
    key: 0,
  });
  const [presentationOpen, setPresentationOpen] = useState<boolean>(false);
  const [presentationStage, setPresentationStage] = useState<number>(1);

  const refresh = useCallback(async () => {
    try {
      const [ov, sm, rr, inc, pg, ch] = await Promise.all([
        opsApi.getOverview(),
        opsApi.getServiceMap(),
        opsApi.getRupeeRisk(30),
        opsApi.getIncidents(),
        opsApi.getPrivacyGuardian(),
        opsApi.getChaosStatus().catch(() => null),
      ]);
      setOverview(ov);
      setServiceMap(sm);
      setRupeeRisk(rr);
      setIncidents(inc);
      setPrivacy(pg);
      setChaos(ch);
      setLastFetchedAt(Date.now());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reach Ops Command API");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 5000);
    return () => clearInterval(id);
  }, [refresh]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const k = overview?.kpis;
  const layers = overview?.health_layers;
  const rel = overview?.reliability_score;
  const freshnessSec = Math.max(0, Math.round((nowMs - lastFetchedAt) / 1000));

  const relColor =
    rel?.grade === "HEALTHY"
      ? "text-emerald-400 border-emerald-500/40"
      : rel?.grade === "DEGRADED"
        ? "text-amber-300 border-amber-500/40"
        : rel?.grade === "CRITICAL"
          ? "text-red-400 border-red-500/40"
          : "text-slate-400 border-slate-700";

  const firingAlerts = overview?.alerts.filter((a) => a.state === "firing") ?? [];
  const unhealthyStations = serviceMap?.stations.filter((s) => s.status === "critical" || s.status === "degraded") ?? [];
  const proxyOrE2eImpaired = layers ? (!layers.end_to_end_journey.ok || layers.frontend_proxy.pct < 100) : false;
  const hasFinancialExposure = (k?.inr_at_risk ?? 0) > 0 || (rupeeRisk?.refund_required_count ?? 0) > 0;
  const showIncidentBanner = firingAlerts.length > 0 || unhealthyStations.length > 0 || proxyOrE2eImpaired || hasFinancialExposure;

  const servicesRecovered = !proxyOrE2eImpaired && unhealthyStations.length === 0 && (k?.availability_pct ?? 0) >= 100;
  const bannerSeverity =
    proxyOrE2eImpaired || unhealthyStations.some((s) => s.status === "critical")
      ? "CRITICAL"
      : firingAlerts.length > 0 || unhealthyStations.length > 0
        ? "INCIDENT ACTIVE"
        : "FINANCIAL EXPOSURE";

  const affectedServiceLabel =
    serviceMap?.failing_hops && serviceMap.failing_hops.length > 0
      ? serviceMap.failing_hops.join(", ")
      : unhealthyStations.length > 0
        ? unhealthyStations.map((s) => s.service).join(", ")
        : hasFinancialExposure
          ? "payment-service -> mock-gateway (residual REFUND_REQUIRED)"
          : firingAlerts[0]?.labels?.service || "mumbai-local-cluster";

  const bannerDescription = proxyOrE2eImpaired
    ? `User booking path impaired: ${layers?.end_to_end_journey.detail ?? "Storefront reverse proxy check failing."}`
    : firingAlerts.length > 0 && servicesRecovered && hasFinancialExposure
      ? `Service availability recovered (${k?.backend_availability_pct ?? k?.availability_pct}% up), while ${rupeeRisk?.refund_required_count ?? k?.active_refund_required ?? 0} REFUND_REQUIRED transactions remain for reconciliation.`
      : firingAlerts[0]?.annotations?.summary ||
        firingAlerts[0]?.annotations?.description ||
        `Alert "${firingAlerts[0]?.name ?? "System Degradation"}" firing in Grafana Unified Alerting.`;

  const triggerHeroInvestigate = () => {
    setTab("investigator");
    setInvestigateTrigger({
      q: "Why are bookings failing or why is INR at risk? Identify failing service hop, affected bookings, and recovery state.",
      key: Date.now(),
    });
  };

  return (
    <div className="min-h-screen bg-[#080C14] text-slate-100">
      <div className="mx-auto max-w-7xl space-y-4 px-4 py-5 sm:px-6">
        {/* Top Command Header & Reliability Health Score */}
        <div className="flex flex-col gap-3 rounded-2xl border border-slate-800/90 bg-[#0F1623] p-4 shadow-lg shadow-black/20 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-cyan-500/15 px-2 py-0.5 font-mono text-[11px] font-bold text-cyan-300">
                LOCALPULSE 2.0
              </span>
              <h1 className="text-base font-bold tracking-tight text-slate-100 sm:text-lg">
                Mumbai Railway SRE &amp; Financial Command Center
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                  overview?.prometheus_connected
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                }`}
              >
                <Radio className="h-3 w-3" />
                {overview?.prometheus_connected ? "LIVE TELEMETRY" : "TELEMETRY UNKNOWN"}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Observe. Detect. Diagnose. Recover. • Updated{" "}
              <span className="font-mono text-cyan-300">{freshnessSec}s ago</span>{" "}
              ({overview?.timestamp ? overview.timestamp.slice(11, 19) + "Z" : "loading..."})
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Feature H — Reliability Health Score */}
            <div
              title={rel?.reason || rel?.formula || "Reliability Health Score"}
              className={`flex items-center gap-2 rounded-lg border bg-[#080C14] px-3 py-1.5 ${relColor}`}
            >
              <Gauge className="h-4 w-4" />
              <div className="text-xs">
                <div className="text-[10px] uppercase tracking-wide text-slate-400">Reliability Score</div>
                <div className="font-mono font-bold">
                  {rel?.score !== null && rel?.score !== undefined ? `${rel.score}/100 (${rel.grade})` : "UNKNOWN"}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setPresentationStage(1);
                setPresentationOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/40 bg-purple-600/20 px-3 py-2 text-xs font-semibold text-purple-200 hover:bg-purple-600/35"
            >
              <Presentation className="h-3.5 w-3.5" />
              Judge Presentation
            </button>

            <button
              type="button"
              onClick={() => void refresh()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#080C14] px-3 py-2 text-xs font-medium text-slate-200 hover:border-cyan-400"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>

            <a
              href={overview?.grafana_url || "http://localhost:3000"}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
            >
              Grafana
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>

        {/* Task 6 — Active Incident Hero Banner */}
        {showIncidentBanner && (
          <div
            role="region"
            aria-label="Active Incident Banner"
            className={`rounded-2xl border p-4 shadow-lg ${
              bannerSeverity === "CRITICAL"
                ? "border-red-500/60 bg-gradient-to-r from-red-950/60 via-[#160B12] to-[#0F1623]"
                : servicesRecovered
                  ? "border-amber-500/50 bg-gradient-to-r from-amber-950/40 via-[#15120A] to-[#0F1623]"
                  : "border-red-500/50 bg-gradient-to-r from-red-950/45 via-[#140D12] to-[#0F1623]"
            }`}
          >
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-bold ${
                      bannerSeverity === "CRITICAL"
                        ? "bg-red-500 text-white"
                        : "bg-amber-400 text-slate-950"
                    }`}
                  >
                    <AlertTriangle className="h-3 w-3" />
                    {bannerSeverity}
                  </span>
                  {servicesRecovered ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                      <CheckCircle2 className="h-3 w-3" />
                      Services Recovered — Financial Exposure Pending
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-red-200">
                      Service Availability Impaired
                    </span>
                  )}
                  <span className="font-mono text-xs text-slate-400">
                    Duration: {formatDuration(rupeeRisk?.incident_duration_seconds)}
                  </span>
                </div>

                <p className="text-sm font-semibold text-slate-100">{bannerDescription}</p>

                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-300">
                  <span>
                    Affected Scope: <code className="font-mono text-amber-300">{affectedServiceLabel}</code>
                  </span>
                  <span>
                    Financial Impact:{" "}
                    <strong className="font-mono text-red-300">₹{(k?.inr_at_risk ?? 0).toFixed(2)}</strong>
                  </span>
                  <span>
                    Affected Bookings:{" "}
                    <strong className="font-mono text-amber-200">
                      {rupeeRisk?.refund_required_count ?? k?.active_refund_required ?? 0}
                    </strong>
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={triggerHeroInvestigate}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-purple-600 px-4 py-2.5 text-xs font-bold text-white shadow-md hover:bg-purple-500"
                >
                  <Sparkles className="h-4 w-4" />
                  Investigate Incident (MCP)
                </button>
                <button
                  type="button"
                  onClick={() => setTab("risk")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-[#080C14] px-3 py-2.5 text-xs font-semibold text-slate-200 hover:border-amber-400"
                >
                  <IndianRupee className="h-3.5 w-3.5 text-red-400" />
                  Rupee Risk
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Task 2 — 4-Layer Honest Health Strip */}
        {layers && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#0F1623] px-3.5 py-2.5">
              <div className="flex items-center gap-2 text-slate-300">
                <Layers className="h-3.5 w-3.5 text-cyan-400" />
                <span>Backend Services</span>
              </div>
              <span className={`font-mono font-bold ${layers.backend_services.status === "HEALTHY" ? "text-emerald-400" : "text-red-400"}`}>
                {layers.backend_services.up}/{layers.backend_services.total} ({layers.backend_services.pct}%)
              </span>
            </div>
            <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#0F1623] px-3.5 py-2.5">
              <div className="flex items-center gap-2 text-slate-300">
                <Layers className="h-3.5 w-3.5 text-cyan-400" />
                <span>Frontend Nginx Proxy</span>
              </div>
              <span className={`font-mono font-bold ${layers.frontend_proxy.status === "HEALTHY" ? "text-emerald-400" : "text-red-400"}`}>
                {layers.frontend_proxy.up}/{layers.frontend_proxy.total} ({layers.frontend_proxy.pct}%)
              </span>
            </div>
            <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#0F1623] px-3.5 py-2.5" title={layers.end_to_end_journey.detail}>
              <div className="flex items-center gap-2 text-slate-300">
                <Activity className="h-3.5 w-3.5 text-cyan-400" />
                <span>End-to-End Storefront</span>
              </div>
              <span className={`font-mono font-bold ${layers.end_to_end_journey.ok ? "text-emerald-400" : "text-red-400"}`}>
                {layers.end_to_end_journey.status} ({layers.end_to_end_journey.latency_ms}ms)
              </span>
            </div>
            <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#0F1623] px-3.5 py-2.5">
              <div className="flex items-center gap-2 text-slate-300">
                <Radio className="h-3.5 w-3.5 text-cyan-400" />
                <span>LGTM Stack</span>
              </div>
              <span className={`font-mono font-bold ${layers.telemetry_stack.status === "HEALTHY" ? "text-emerald-400" : "text-amber-300"}`}>
                P:{layers.telemetry_stack.prometheus ? "OK" : "?"} L:{layers.telemetry_stack.loki ? "OK" : "?"} T:{layers.telemetry_stack.tempo ? "OK" : "?"}
              </span>
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-500/40 bg-red-950/30 p-3 text-xs text-red-200">
            Ops Command Center warning: {error}
          </div>
        )}

        {/* Feature F — Early Warning Intelligence */}
        {overview && overview.early_warnings.length > 0 && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-950/20 p-3">
            <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
              <AlertTriangle className="h-4 w-4" />
              Early Warning Intelligence (Trend-Based Indicators — Not Guaranteed Predictions)
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {overview.early_warnings.map((w, idx) => (
                <div key={idx} className="rounded-lg border border-amber-500/20 bg-[#080C14] px-3 py-2 text-xs">
                  <div className="font-semibold text-amber-200">
                    {w.metric} <span className="font-mono text-[10px] text-slate-400">({w.label})</span>
                  </div>
                  <div className="mt-0.5 text-slate-300">{w.detail}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Live Telemetry KPI Strip */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-8 text-xs">
          <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-3">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">E2E Availability</div>
            <div className={`mt-1 font-mono text-base font-bold ${(k?.availability_pct ?? 0) < 100 ? "text-amber-300" : "text-emerald-400"}`}>
              {k ? `${k.availability_pct}%` : "—"}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-3">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">Throughput</div>
            <div className="mt-1 font-mono text-base font-bold text-cyan-300">
              {k ? `${k.request_rate_rps} rps` : "—"}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-3">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">5xx Error Rate</div>
            <div className={`mt-1 font-mono text-base font-bold ${(k?.error_rate_5xx_pct ?? 0) > 1 ? "text-red-400" : "text-slate-100"}`}>
              {k?.error_rate_5xx_pct !== null && k?.error_rate_5xx_pct !== undefined ? `${k.error_rate_5xx_pct}%` : "—"}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-3">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">P95 Latency</div>
            <div className="mt-1 font-mono text-base font-bold text-blue-300">
              {k?.p95_latency_ms !== null && k?.p95_latency_ms !== undefined ? `${k.p95_latency_ms}ms` : "—"}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-3">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">Payment Success</div>
            <div className="mt-1 font-mono text-base font-bold text-emerald-300">
              {k?.payment_success_pct !== null && k?.payment_success_pct !== undefined ? `${k.payment_success_pct}%` : "—"}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-3">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">Confirmed Rev</div>
            <div className="mt-1 font-mono text-base font-bold text-emerald-400">
              {k ? `₹${k.confirmed_revenue_inr.toFixed(0)}` : "—"}
            </div>
          </div>
          <div className="rounded-xl border border-red-500/30 bg-[#0F1623] p-3">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">INR at Risk</div>
            <div className={`mt-1 font-mono text-base font-bold ${(k?.inr_at_risk ?? 0) > 0 ? "text-red-400" : "text-emerald-400"}`}>
              {k ? `₹${k.inr_at_risk.toFixed(0)}` : "—"}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-3">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">Firing Alerts</div>
            <div className={`mt-1 font-mono text-base font-bold ${(k?.firing_alerts_count ?? 0) > 0 ? "text-red-400" : "text-emerald-400"}`}>
              {k ? k.firing_alerts_count : "—"}
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3 text-xs">
          {[
            { id: "map", label: "Railway Service Map", icon: TrainFront },
            { id: "investigator", label: "AI Incident Investigator (MCP)", icon: Bot },
            { id: "risk", label: "Rupee Risk & Incidents", icon: IndianRupee },
            { id: "traces", label: "Time Machine & Traces", icon: Clock },
            { id: "privacy", label: "Privacy, Chaos & Demo", icon: ShieldCheck },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            const isAi = item.id === "investigator";
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as OpsTab)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 font-semibold transition-all duration-150 ${
                  active
                    ? isAi
                      ? "border-purple-400 bg-purple-500/20 text-purple-200 shadow-sm shadow-purple-500/10"
                      : "border-cyan-400 bg-cyan-500/15 text-cyan-200 shadow-sm shadow-cyan-500/10"
                    : "border-slate-800 bg-[#0F1623] text-slate-400 hover:border-slate-700 hover:text-slate-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Active Panel */}
        <div className="transition-opacity duration-200">
          {tab === "map" && (
            <ServiceMapPanel
              data={serviceMap}
              onInspectTraces={(svc) => {
                setSelectedService(svc);
                setTab("traces");
              }}
              onInspectLogs={(svc) => {
                setSelectedService(svc);
                setTab("traces");
              }}
            />
          )}
          {tab === "investigator" && (
            <InvestigatorPanel
              autoQuestion={investigateTrigger.q}
              autoTriggerKey={investigateTrigger.key}
              onSelectTrace={(tid) => {
                setSelectedTraceId(tid);
                setTab("traces");
              }}
            />
          )}
          {tab === "risk" && (
            <RupeeRiskAndIncidentsPanel
              rupeeRisk={rupeeRisk}
              incidents={incidents}
              onSelectTrace={(tid) => {
                setSelectedTraceId(tid);
                setTab("traces");
              }}
            />
          )}
          {tab === "traces" && (
            <TimeMachineAndTracesPanel
              initialTraceId={selectedTraceId}
              initialService={selectedService}
            />
          )}
          {tab === "privacy" && (
            <PrivacyAndChaosPanel
              privacy={privacy}
              chaos={chaos}
              onRefresh={() => void refresh()}
              onNavigateTab={(t) => setTab(t)}
              onLaunchPresentation={(st) => {
                setPresentationStage(st ?? 1);
                setPresentationOpen(true);
              }}
            />
          )}
        </div>

        {/* Formula Transparency Footer */}
        <footer className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/70 bg-[#0F1623] px-4 py-2.5 text-[11px] text-slate-400">
          <span className="flex items-center gap-1.5">
            <Activity className="h-3.5 w-3.5 text-cyan-400" />
            Reliability Formula: <code className="font-mono text-slate-300">{rel?.formula}</code>
          </span>
          <span>Team PROMPT AND PRAY • Track 3 Mumbai Local Tracker</span>
        </footer>
      </div>

      <JudgePresentationModal
        open={presentationOpen}
        initialStage={presentationStage}
        overview={overview}
        serviceMap={serviceMap}
        rupeeRisk={rupeeRisk}
        incidents={incidents}
        chaos={chaos}
        onClose={() => setPresentationOpen(false)}
        onRefresh={() => void refresh()}
        onNavigateTab={(t) => setTab(t)}
        onOpenCommuter={() => onSwitchToCommuter?.()}
      />
    </div>
  );
}
