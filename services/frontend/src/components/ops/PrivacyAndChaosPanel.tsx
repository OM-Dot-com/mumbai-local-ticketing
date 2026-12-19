import { useState } from "react";
import { CheckCircle2, Flame, Lock, Play, Presentation, RotateCcw, ShieldCheck, Sparkles } from "lucide-react";
import { opsApi } from "../../opsApi";
import type { ChaosStatus, PrivacyGuardianData } from "../../opsTypes";

const DEMO_STAGES = [
  { step: 1, title: "Normal System Operation", desc: "Verify all 6 railway stations are green and Reliability Score is nominal." },
  { step: 2, title: "Successful Booking", desc: "Switch to Commuter Storefront (or run Steady Traffic) and hold + pay a seat." },
  { step: 3, title: "Distributed Trace Inspection", desc: "Open Traces & Time Machine to verify 5-service W3C propagation + MySQL spans." },
  { step: 4, title: "Controlled Chaos Trigger", desc: "Enable Gateway 'limbo' or 'down' mode below + run Chaos traffic burst." },
  { step: 5, title: "Automatic Incident Detection", desc: "Observe Grafana Unified Alerts fire on Gateway 5xx / REFUND_REQUIRED." },
  { step: 6, title: "Financial Impact Visualization", desc: "Open Rupee Risk Radar to quantify exact INR at risk and affected corridors." },
  { step: 7, title: "AI-Assisted MCP Root Cause", desc: "Run AI Incident Investigator to get MCP-verified facts, failing hop, and trace IDs." },
  { step: 8, title: "Recovery Verification", desc: "Reset Gateway to 'ok', run steady bookings, and confirm alerts/SLOs recover." },
];

interface Props {
  privacy: PrivacyGuardianData | null;
  chaos: ChaosStatus | null;
  onRefresh: () => void;
  onNavigateTab: (tab: "map" | "investigator" | "risk" | "traces" | "privacy") => void;
  onLaunchPresentation?: (stage?: number) => void;
}

export function PrivacyAndChaosPanel({ privacy, chaos, onRefresh, onNavigateTab, onLaunchPresentation }: Props) {
  const [busy, setBusy] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [demoStage, setDemoStage] = useState<number>(1);

  const setGwMode = async (mode: string) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      await opsApi.setChaosMode({ gateway_mode: mode });
      setStatusMsg(`Mock gateway switched to "${mode}" mode.`);
      onRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to switch mode");
    } finally {
      setBusy(false);
    }
  };

  const triggerSim = async (mode: "steady" | "rush" | "chaos") => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await opsApi.startTrafficSim(mode, 15, mode === "steady" ? 2 : 4);
      setStatusMsg(
        res.started
          ? `Started 15s ${mode.toUpperCase()} traffic burst.`
          : "A simulation burst is already running."
      );
      onRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to start simulation");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Feature G — Privacy Guardian */}
      <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-slate-100">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              Privacy Guardian &amp; Telemetry Hygiene Audit
            </h2>
            <p className="text-xs text-slate-400">
              Live automated inspection of Prometheus labels, Loki PII masking, and OTel Collector noise filtering.
            </p>
          </div>
          {privacy && (
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-bold ${
                privacy.cardinality_compliant && privacy.pii_masking_compliant
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-red-500/40 bg-red-500/15 text-red-300"
              }`}
            >
              <Lock className="h-3.5 w-3.5" />
              {privacy.cardinality_compliant && privacy.pii_masking_compliant ? "COMPLIANT" : "VIOLATION DETECTED"}
            </span>
          )}
        </div>

        {privacy && (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-4 text-xs">
            <div className="rounded-lg border border-slate-800 bg-[#080C14] p-3">
              <div className="text-slate-400">Customer Email Masking (Loki)</div>
              <div className="mt-1 flex items-center gap-1.5 font-mono text-base font-bold text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                {privacy.loki_pii_leaks_detected} unmasked leaks
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#080C14] p-3">
              <div className="text-slate-400">Prohibited Metric Labels</div>
              <div className="mt-1 font-mono text-base font-bold text-emerald-300">
                {privacy.prohibited_labels_found.length} / {privacy.prohibited_labels_checked.length} found
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500">
                Total Prometheus labels: {privacy.prometheus_label_count}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#080C14] p-3">
              <div className="text-slate-400">Collector Span Reduction</div>
              <div className="mt-1 font-mono text-base font-bold text-cyan-300">
                {privacy.collector_efficiency.span_reduction_pct !== null
                  ? `${privacy.collector_efficiency.span_reduction_pct}%`
                  : "—"}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500">
                {privacy.collector_efficiency.spans_filtered_noise} probe spans dropped / {privacy.collector_efficiency.spans_exported_tempo} sent
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#080C14] p-3">
              <div className="text-slate-400">Collector Log Reduction</div>
              <div className="mt-1 font-mono text-base font-bold text-blue-300">
                {privacy.collector_efficiency.log_reduction_pct !== null
                  ? `${privacy.collector_efficiency.log_reduction_pct}%`
                  : "—"}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500">
                {privacy.collector_efficiency.logs_filtered_noise} /health logs dropped / {privacy.collector_efficiency.logs_exported_loki} sent
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Feature J — Controlled Chaos Demo Lab & Feature K — Judge Demo Mode */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-xl border border-amber-500/30 bg-[#0F1623] p-4 lg:col-span-6">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-bold text-amber-300">
              <Flame className="h-4 w-4 text-amber-400" />
              Controlled Chaos Demo Lab
            </h2>
            {chaos && (
              <span className="rounded border border-slate-700 bg-[#080C14] px-2 py-0.5 font-mono text-xs text-cyan-300">
                Gateway Mode: {chaos.gateway_mode}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Wraps the official <code className="text-slate-200">mock-gateway</code> modes and traffic bursts for local verification while preserving organizer mystery chaos.
          </p>

          <div className="mt-3 flex flex-wrap gap-2">
            {(["ok", "down", "slow", "flaky", "limbo"] as const).map((m) => (
              <button
                key={m}
                type="button"
                disabled={busy}
                onClick={() => void setGwMode(m)}
                className={`rounded-lg border px-3 py-1.5 font-mono text-xs font-semibold ${
                  chaos?.gateway_mode === m
                    ? "border-amber-400 bg-amber-500/20 text-amber-200"
                    : "border-slate-700 bg-[#080C14] text-slate-300 hover:border-slate-500"
                }`}
              >
                {m}
              </button>
            ))}
            <button
              type="button"
              disabled={busy}
              onClick={() => void setGwMode("ok")}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Healthy
            </button>
          </div>

          <div className="mt-4 border-t border-slate-800 pt-3">
            <div className="mb-2 text-xs font-semibold text-slate-300">Traffic Generator (15s Burst)</div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || chaos?.simulator.running}
                onClick={() => void triggerSim("steady")}
                className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5" /> Steady (2 rps)
              </button>
              <button
                type="button"
                disabled={busy || chaos?.simulator.running}
                onClick={() => void triggerSim("rush")}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-1.5 text-xs font-semibold text-blue-200 disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5" /> Rush Hour (4 rps)
              </button>
              <button
                type="button"
                disabled={busy || chaos?.simulator.running}
                onClick={() => void triggerSim("chaos")}
                className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs font-semibold text-red-200 disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5" /> Chaos Burst (4 rps)
              </button>
            </div>
            {statusMsg && <p className="mt-2 text-xs text-cyan-300">{statusMsg}</p>}
            {chaos?.simulator.running && (
              <p className="mt-1 font-mono text-xs text-amber-300">
                Running {chaos.simulator.mode} simulation… sent {chaos.simulator.sent} requests
              </p>
            )}
          </div>
        </div>

        {/* Feature K — Judge Demo Mode */}
        <div className="rounded-xl border border-purple-500/30 bg-[#0F1623] p-4 lg:col-span-6">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-bold text-purple-300">
              <Sparkles className="h-4 w-4 text-purple-400" />
              Judge Demo Mode (8-Stage Guided Walkthrough)
            </h2>
            {onLaunchPresentation && (
              <button
                type="button"
                onClick={() => onLaunchPresentation(demoStage)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-purple-500"
              >
                <Presentation className="h-3.5 w-3.5" />
                Fullscreen Mode
              </button>
            )}
          </div>

          <div className="mt-3 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {DEMO_STAGES.map((st) => {
              const active = st.step === demoStage;
              return (
                <button
                  key={st.step}
                  type="button"
                  onClick={() => {
                    setDemoStage(st.step);
                    if (st.step === 1) onNavigateTab("map");
                    else if (st.step === 3) onNavigateTab("traces");
                    else if (st.step === 5 || st.step === 6) onNavigateTab("risk");
                    else if (st.step === 7) onNavigateTab("investigator");
                  }}
                  className={`rounded-lg border p-2 text-left text-xs transition ${
                    active
                      ? "border-purple-400 bg-purple-500/15"
                      : "border-slate-800 bg-[#080C14] hover:border-slate-700"
                  }`}
                >
                  <div className="font-semibold text-slate-100">
                    {st.step}. {st.title}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">{st.desc}</div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
