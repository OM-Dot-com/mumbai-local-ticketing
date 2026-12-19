import { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Flame,
  IndianRupee,
  Loader2,
  Presentation,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  TrainFront,
  X,
} from "lucide-react";
import { opsApi } from "../../opsApi";
import type {
  ChaosStatus,
  IncidentsData,
  InvestigationReport,
  OpsOverview,
  RupeeRiskData,
  ServiceMapData,
} from "../../opsTypes";

interface StageSpec {
  step: number;
  title: string;
  subtitle: string;
  objective: string;
}

const STAGES: StageSpec[] = [
  {
    step: 1,
    title: "Healthy Railway Network",
    subtitle: "Stage 1 of 8 — Baseline End-to-End Health",
    objective:
      "Inspect 4 independent health layers (Backend Services, Nginx Proxy, E2E Storefront Journey, and LGTM Telemetry) alongside the Mumbai Railway Service Map.",
  },
  {
    step: 2,
    title: "Successful Commuter Booking",
    subtitle: "Stage 2 of 8 — Real Booking & Idempotent Payment",
    objective:
      "Verify real commuter booking completion, revenue generation, and safe traffic flow without synthetic metrics.",
  },
  {
    step: 3,
    title: "End-to-End Distributed Trace",
    subtitle: "Stage 3 of 8 — W3C Traceparent, MySQL & Span Links",
    objective:
      "Follow bookings across all 5 microservices and MySQL 8 via Prometheus Exemplars linked directly to Tempo trace waterfalls and Loki structured logs.",
  },
  {
    step: 4,
    title: "Official Controlled Chaos Scenario",
    subtitle: "Stage 4 of 8 — Reproducible Fault Injection (Mystery Chaos Preserved)",
    objective:
      "Exercise official mock-gateway failure modes or traffic bursts cleanly inside the local sandbox while preserving independent judge chaos tests.",
  },
  {
    step: 5,
    title: "Incident Detection & Topology Degradation",
    subtitle: "Stage 5 of 8 — Real-Time SRE Triage",
    objective:
      "Watch failing station hops turn amber/red with pulsing incident rings, Grafana Unified Alert firing, and SLO burn metrics updating.",
  },
  {
    step: 6,
    title: "Rupee Risk Radar",
    subtitle: "Stage 6 of 8 — Financial Exposure Quantification",
    objective:
      "Measure exact INR at risk from REFUND_REQUIRED (paid without ticket) transactions, in-flight locks, and corridor-level exposure.",
  },
  {
    step: 7,
    title: "Grafana MCP Investigation",
    subtitle: "Stage 7 of 8 — Deterministic Evidence-Based Diagnosis",
    objective:
      "Query live Prometheus, Loki, Tempo, and Grafana Alerting through official mcp-grafana tools—blind to chaos toggles—to separate verified facts from hypotheses.",
  },
  {
    step: 8,
    title: "Recovery Verification",
    subtitle: "Stage 8 of 8 — Service Restoration vs Residual Risk",
    objective:
      "Restore healthy gateway behavior, verify proxy and backend availability return to 100%, and distinguish service recovery from any remaining refund reconciliation.",
  },
];

interface Props {
  open: boolean;
  initialStage?: number;
  overview: OpsOverview | null;
  serviceMap: ServiceMapData | null;
  rupeeRisk: RupeeRiskData | null;
  incidents: IncidentsData | null;
  chaos: ChaosStatus | null;
  onClose: () => void;
  onRefresh: () => void;
  onNavigateTab: (tab: "map" | "investigator" | "risk" | "traces" | "privacy") => void;
  onOpenCommuter: () => void;
}

export function JudgePresentationModal({
  open,
  initialStage = 1,
  overview,
  serviceMap,
  rupeeRisk,
  incidents,
  chaos,
  onClose,
  onRefresh,
  onNavigateTab,
  onOpenCommuter,
}: Props) {
  const [stage, setStage] = useState<number>(initialStage);
  const [busy, setBusy] = useState<boolean>(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [mcpReport, setMcpReport] = useState<InvestigationReport | null>(null);

  useEffect(() => {
    if (open) {
      setStage(initialStage);
      setActionMsg(null);
    }
  }, [open, initialStage]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") setStage((s) => Math.min(8, s + 1));
      else if (e.key === "ArrowLeft") setStage((s) => Math.max(1, s - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const current = STAGES[stage - 1] ?? STAGES[0];
  const k = overview?.kpis;
  const firingAlerts = overview?.alerts.filter((a) => a.state === "firing") ?? [];

  const runSteadyTraffic = async () => {
    setBusy(true);
    setActionMsg(null);
    try {
      const r = await opsApi.startTrafficSim("steady", 12, 2);
      setActionMsg(r.started ? "Triggered 12s steady booking traffic burst (2 rps)." : "Simulation already running.");
      onRefresh();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : "Failed to trigger traffic");
    } finally {
      setBusy(false);
    }
  };

  const triggerChaos = async (mode: string) => {
    setBusy(true);
    setActionMsg(null);
    try {
      await opsApi.setChaosMode({ gateway_mode: mode });
      if (mode !== "ok") {
        await opsApi.startTrafficSim("chaos", 12, 3).catch(() => null);
      }
      setActionMsg(`Gateway mode set to "${mode}"${mode !== "ok" ? " + 12s chaos traffic launched" : ""}.`);
      onRefresh();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : "Failed to update chaos mode");
    } finally {
      setBusy(false);
    }
  };

  const runMcpTriage = async () => {
    setBusy(true);
    setActionMsg(null);
    try {
      const rep = await opsApi.investigate("Why are bookings failing or degraded, and how much INR is at risk?");
      setMcpReport(rep);
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : "MCP investigation failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Judge Presentation Mode"
      className="fixed inset-0 z-50 flex flex-col bg-[#05080F]/95 text-slate-100 backdrop-blur-md"
    >
      {/* Presentation Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-[#0B111E] px-6 py-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-purple-500/40 bg-purple-500/15 text-purple-300">
            <Presentation className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-bold uppercase tracking-wider text-purple-300">
                Judge Presentation Mode
              </span>
              <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                Live Telemetry Only
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Use <kbd className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px]">←</kbd>{" "}
              <kbd className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px]">→</kbd> to step stages,{" "}
              <kbd className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px]">Esc</kbd> to exit
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-slate-500"
        >
          <X className="h-4 w-4" />
          Exit Presentation
        </button>
      </header>

      {/* Stage Stepper */}
      <nav className="border-b border-slate-800/80 bg-[#080C14] px-6 py-2.5 overflow-x-auto">
        <div className="mx-auto flex max-w-6xl items-center gap-1.5">
          {STAGES.map((st) => {
            const active = st.step === stage;
            const done = st.step < stage;
            return (
              <button
                key={st.step}
                type="button"
                onClick={() => setStage(st.step)}
                className={`flex shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? "border-cyan-400 bg-cyan-500/15 text-cyan-200"
                    : done
                      ? "border-emerald-500/30 bg-emerald-950/20 text-emerald-300"
                      : "border-slate-800 bg-[#0F1623] text-slate-400 hover:text-slate-200"
                }`}
              >
                <span className="font-mono font-bold">{st.step}.</span>
                <span className="hidden md:inline">{st.title}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Stage Content Body */}
      <main className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-5xl space-y-5">
          <div className="rounded-2xl border border-slate-800 bg-[#0F1623] p-6">
            <div className="text-xs font-mono uppercase tracking-wider text-cyan-300">{current.subtitle}</div>
            <h2 className="mt-1 text-2xl font-bold text-slate-100">{current.title}</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-300">{current.objective}</p>
          </div>

          {actionMsg && (
            <div className="rounded-xl border border-cyan-500/40 bg-cyan-950/25 px-4 py-2.5 text-xs text-cyan-200">
              {actionMsg}
            </div>
          )}

          {/* Stage-Specific Live Evidence Panels */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4">
              <div className="text-xs text-slate-400">End-to-End Journey &amp; Score</div>
              <div className="mt-1.5 font-mono text-2xl font-bold text-emerald-400">
                {overview?.reliability_score.score !== null && overview?.reliability_score.score !== undefined
                  ? `${overview.reliability_score.score}/100`
                  : "UNKNOWN"}
              </div>
              <div className="mt-1 text-xs text-slate-300">
                Backend {k?.backend_availability_pct ?? k?.availability_pct ?? "—"}% • Proxy{" "}
                {k?.proxy_availability_pct ?? k?.availability_pct ?? "—"}% • E2E:{" "}
                <span className="font-semibold text-cyan-300">{k?.end_to_end_status ?? "—"}</span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4">
              <div className="text-xs text-slate-400">Live Throughput &amp; 5xx Rate</div>
              <div className="mt-1.5 font-mono text-2xl font-bold text-cyan-300">
                {k ? `${k.request_rate_rps} rps` : "—"}
              </div>
              <div className="mt-1 text-xs text-slate-300">
                Error Rate: <span className="font-mono">{k?.error_rate_5xx_pct ?? 0}%</span> • P95:{" "}
                <span className="font-mono">{k?.p95_latency_ms ?? "—"} ms</span>
              </div>
            </div>

            <div className="rounded-xl border border-red-500/30 bg-[#0F1623] p-4">
              <div className="text-xs text-slate-400">INR Financial Exposure</div>
              <div className={`mt-1.5 font-mono text-2xl font-bold ${(rupeeRisk?.inr_at_risk ?? 0) > 0 ? "text-red-400" : "text-emerald-400"}`}>
                ₹{(rupeeRisk?.inr_at_risk ?? 0).toFixed(2)}
              </div>
              <div className="mt-1 text-xs text-slate-300">
                REFUND_REQUIRED: <span className="font-mono">{rupeeRisk?.refund_required_count ?? 0}</span> • Alerts Firing:{" "}
                <span className="font-mono">{firingAlerts.length}</span>
              </div>
            </div>
          </div>

          {/* Interactive Stage Actions */}
          <div className="rounded-2xl border border-slate-800 bg-[#0F1623] p-5 space-y-4">
            {stage === 1 && (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {serviceMap?.stations.map((st) => (
                  <div key={st.service} className="rounded-lg border border-slate-800 bg-[#080C14] p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-100">{st.station_name}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          st.status === "healthy"
                            ? "bg-emerald-500/20 text-emerald-300"
                            : st.status === "degraded"
                              ? "bg-amber-500/20 text-amber-300"
                              : st.status === "critical"
                                ? "bg-red-500/20 text-red-300"
                                : "bg-slate-700 text-slate-300"
                        }`}
                      >
                        {st.status}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-400">
                      backend:{st.up ? "up" : "down"} • proxy:{st.proxy_up ? "up" : "down"} • {st.rps.toFixed(2)} rps
                    </div>
                  </div>
                ))}
              </div>
            )}

            {stage === 2 && (
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenCommuter();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
                >
                  <TrainFront className="h-4 w-4" />
                  Open Commuter Storefront
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runSteadyTraffic()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  <Activity className="h-4 w-4" />
                  Run 12s Live Steady Bookings
                </button>
              </div>
            )}

            {stage === 3 && (
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateTab("traces");
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
                >
                  Inspect Prometheus Exemplars &amp; Tempo Waterfalls
                </button>
                <a
                  href={`${overview?.grafana_url || "http://localhost:3000"}/d/lp2-executive-overview`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-200"
                >
                  Open Grafana Tempo Explore <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            )}

            {stage === 4 && (
              <div className="space-y-2">
                <div className="text-xs text-slate-400">
                  Current Mock Gateway mode:{" "}
                  <span className="font-mono font-bold text-amber-300">{chaos?.gateway_mode ?? "unknown"}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(["limbo", "down", "flaky", "slow", "ok"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      disabled={busy}
                      onClick={() => void triggerChaos(m)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 font-mono text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                    >
                      <Flame className="h-3.5 w-3.5" />
                      Set Gateway "{m}"
                    </button>
                  ))}
                </div>
              </div>
            )}

            {stage === 5 && (
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-200">
                    Failing Hops:{" "}
                    <span className="font-mono text-red-300">
                      {serviceMap?.failing_hops && serviceMap.failing_hops.length > 0
                        ? serviceMap.failing_hops.join(", ")
                        : "None currently failing"}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateTab("map");
                    }}
                    className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-cyan-200"
                  >
                    Inspect Railway Topology
                  </button>
                </div>
                {firingAlerts.map((a) => (
                  <div key={a.name} className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-950/20 px-3 py-2 text-red-200">
                    <AlertTriangle className="h-4 w-4 text-red-400" />
                    <span className="font-semibold">{a.name}</span>
                  </div>
                ))}
              </div>
            )}

            {stage === 6 && (
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 font-semibold text-slate-200">
                    <IndianRupee className="h-4 w-4 text-red-400" />
                    Affected Corridors:{" "}
                    <span className="font-mono text-amber-300">
                      {rupeeRisk?.affected_corridors.join(", ") || "None"}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateTab("risk");
                    }}
                    className="rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-red-200"
                  >
                    Open Full Rupee Risk Radar
                  </button>
                </div>
              </div>
            )}

            {stage === 7 && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runMcpTriage()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-4 py-2 text-xs font-semibold text-white hover:bg-purple-500 disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Bot className="h-4 w-4" />}
                    Execute Live mcp-grafana Investigation
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateTab("investigator");
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/40 bg-purple-500/15 px-3 py-2 text-xs font-semibold text-purple-200"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Open Full AI Investigator Tab
                  </button>
                </div>
                {mcpReport && (
                  <div className="rounded-xl border border-purple-500/30 bg-[#080C14] p-4 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-purple-300">{mcpReport.reasoning_mode || "Deterministic Evidence-Based Reasoning"}</span>
                      <span className="font-mono text-slate-400">Failing Hop: {mcpReport.failing_hop}</span>
                    </div>
                    <p className="text-slate-200">{mcpReport.incident_summary}</p>
                  </div>
                )}
              </div>
            )}

            {stage === 8 && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-slate-300">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  <span>
                    Service Health:{" "}
                    <strong className="text-emerald-300">{overview?.health_layers?.end_to_end_journey.status || "—"}</strong>{" "}
                    • Remaining Financial Reconciliation:{" "}
                    <strong className="text-amber-300">₹{(rupeeRisk?.inr_at_risk ?? 0).toFixed(2)}</strong>
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void triggerChaos("ok")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  <RotateCcw className="h-4 w-4" />
                  Restore Gateway Healthy &amp; Re-Verify
                </button>
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Footer Stage Controls */}
      <footer className="flex items-center justify-between border-t border-slate-800 bg-[#0B111E] px-6 py-3">
        <button
          type="button"
          disabled={stage <= 1}
          onClick={() => setStage((s) => Math.max(1, s - 1))}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-slate-500 disabled:opacity-40"
        >
          <ChevronLeft className="h-4 w-4" />
          Previous Stage
        </button>

        <div className="flex items-center gap-2 text-xs text-slate-400">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          <span>{incidents?.firing_count ?? 0} alerts firing</span>
        </div>

        <button
          type="button"
          disabled={stage >= 8}
          onClick={() => setStage((s) => Math.min(8, s + 1))}
          className="inline-flex items-center gap-1 rounded-lg bg-cyan-500 px-4 py-1.5 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-40"
        >
          Next Stage
          <ChevronRight className="h-4 w-4" />
        </button>
      </footer>
    </div>
  );
}
