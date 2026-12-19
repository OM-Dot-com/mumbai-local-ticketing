import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Bot, CheckCircle2, Download, ExternalLink, FileText, Loader2, Search, Shield, Sparkles } from "lucide-react";
import { opsApi } from "../../opsApi";
import type { InvestigationReport } from "../../opsTypes";

const PRESET_QUESTIONS = [
  "Why are bookings failing?",
  "Which service is causing the incident?",
  "How much money is at risk?",
  "Show the evidence behind this failure.",
  "Has the system recovered?",
];

interface Props {
  onSelectTrace?: (traceId: string) => void;
  autoQuestion?: string | null;
  autoTriggerKey?: number;
}

export function InvestigatorPanel({ onSelectTrace, autoQuestion, autoTriggerKey }: Props) {
  const [question, setQuestion] = useState<string>(PRESET_QUESTIONS[0]);
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<InvestigationReport | null>(null);

  const run = useCallback(async (q?: string) => {
    const query = (q ?? question).trim();
    if (!query || busy) return;
    if (q) setQuestion(q);
    setBusy(true);
    setError(null);
    try {
      const res = await opsApi.investigate(query);
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "MCP investigation failed");
    } finally {
      setBusy(false);
    }
  }, [busy, question]);

  useEffect(() => {
    if (autoTriggerKey && autoTriggerKey > 0) {
      const q = autoQuestion || PRESET_QUESTIONS[0];
      setQuestion(q);
      void run(q);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoTriggerKey]);

  const downloadMarkdown = () => {
    if (!report) return;
    const blob = new Blob([report.report_markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `localpulse-incident-report-${report.generated_at.slice(0, 19).replace(/[:T]/g, "-")}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-purple-500/30 bg-[#0F1623] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-purple-300">
              <Bot className="h-4 w-4 text-purple-400" />
              AI Incident Investigator (Powered by Official mcp-grafana)
            </h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>Queries live Prometheus metrics, Loki logs, Tempo traces, and Grafana Unified Alerts via read-only MCP tools.</span>
              <span className="inline-flex items-center gap-1 rounded border border-purple-500/30 bg-purple-950/30 px-2 py-0.5 font-mono text-[10px] text-purple-200">
                <Shield className="h-3 w-3" />
                {report?.reasoning_mode || "Deterministic Evidence-Based Reasoning (no LLM, blind to chaos config)"}
              </span>
            </p>
          </div>
          {report && (
            <div className="flex items-center gap-2">
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                  report.mcp_connected
                    ? "border-purple-500/40 bg-purple-500/15 text-purple-300"
                    : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                }`}
              >
                {report.mcp_connected ? `MCP Connected (${report.mcp_tools_executed.length} tool calls)` : "MCP Fallback Mode"}
              </span>
              <button
                type="button"
                onClick={downloadMarkdown}
                className="inline-flex items-center gap-1 rounded-lg border border-purple-500/40 bg-purple-500/15 px-2.5 py-1 text-xs font-semibold text-purple-200 hover:bg-purple-500/25"
              >
                <Download className="h-3.5 w-3.5" />
                Export Report (.md)
              </button>
            </div>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
          className="mt-3 flex flex-col gap-2 sm:flex-row"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about active failures, failing hops, INR at risk, or recovery..."
            className="flex-1 rounded-lg border border-slate-700 bg-[#080C14] px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-purple-400 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-purple-600 px-4 py-2 text-xs font-semibold text-white hover:bg-purple-500 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            Investigate Live Telemetry
          </button>
        </form>

        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {PRESET_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => void run(q)}
              className="rounded-full border border-slate-700 bg-[#080C14] px-2.5 py-1 text-[11px] text-slate-300 hover:border-purple-400 hover:text-purple-200"
            >
              {q}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-950/30 p-3 text-xs text-red-200">
          {error}
        </div>
      )}

      {!report && !busy && (
        <div className="rounded-xl border border-dashed border-slate-800 bg-[#0F1623] p-8 text-center text-xs text-slate-400">
          Select a prompt above or ask your own question to trigger a live <code className="text-purple-300">mcp-grafana</code> investigation.
        </div>
      )}

      {report && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8">
            {/* Summary & Attribution */}
            <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-100">Diagnosis Summary</h3>
                <span className="rounded border border-purple-500/40 bg-purple-500/10 px-2 py-0.5 font-mono text-[11px] text-purple-200">
                  Confidence: {report.confidence}
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-200">{report.incident_summary}</p>

              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs">
                <div className="rounded-lg border border-slate-800 bg-[#080C14] p-2.5">
                  <div className="text-[11px] text-slate-400">Failing Service</div>
                  <div className="mt-1 font-mono font-semibold text-red-300">{report.failing_service}</div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#080C14] p-2.5">
                  <div className="text-[11px] text-slate-400">Failing Hop</div>
                  <div className="mt-1 font-mono text-[11px] font-semibold text-amber-300">{report.failing_hop}</div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#080C14] p-2.5">
                  <div className="text-[11px] text-slate-400">INR at Risk (REFUND_REQUIRED)</div>
                  <div className="mt-1 font-mono text-sm font-bold text-red-300">
                    ₹{report.financial_impact.refund_required_inr.toFixed(2)} ({report.financial_impact.refund_required_count})
                  </div>
                </div>
              </div>
            </div>

            {/* Verified Facts vs Hypotheses */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-emerald-500/30 bg-[#0F1623] p-4">
                <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Verified Facts (Direct Telemetry)
                </h4>
                <ul className="mt-2.5 space-y-2 text-xs text-slate-200">
                  {report.verified_facts.map((fact, idx) => (
                    <li key={idx} className="rounded border border-slate-800 bg-[#080C14] p-2">
                      {fact}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-xl border border-amber-500/30 bg-[#0F1623] p-4">
                <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-300">
                  <Search className="h-3.5 w-3.5" />
                  Supported Hypotheses &amp; Caveats
                </h4>
                <ul className="mt-2.5 space-y-2 text-xs text-slate-300">
                  {report.hypotheses.length > 0 ? (
                    report.hypotheses.map((h, idx) => (
                      <li key={idx} className="rounded border border-amber-500/20 bg-[#080C14] p-2">
                        {h}
                      </li>
                    ))
                  ) : (
                    <li className="rounded border border-slate-800 bg-[#080C14] p-2 text-slate-400">
                      No speculative hypotheses needed; root signals are directly observed.
                    </li>
                  )}
                  {report.missing_evidence.map((m, idx) => (
                    <li key={`m-${idx}`} className="flex items-start gap-1.5 rounded border border-slate-800 bg-[#080C14] p-2 text-slate-400">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span>{m}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Read-Only Recommended Actions */}
            <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4">
              <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-cyan-300">
                <FileText className="h-3.5 w-3.5" />
                Recommended Actions (Read-Only Safe Guidance)
              </h4>
              <ul className="mt-2 space-y-1.5 text-xs text-slate-200">
                {report.recommended_actions.map((act, idx) => (
                  <li key={idx} className="rounded border border-slate-800 bg-[#080C14] px-3 py-2">
                    {act}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Evidence IDs, Trace Links & MCP Audit */}
          <div className="space-y-4 lg:col-span-4">
            <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4 text-xs">
              <h4 className="font-bold text-slate-100">Affected Booking IDs</h4>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {report.affected_booking_ids.length === 0 ? (
                  <span className="text-slate-500">None observed</span>
                ) : (
                  report.affected_booking_ids.map((id) => (
                    <span key={id} className="rounded border border-slate-700 bg-[#080C14] px-2 py-0.5 font-mono text-[11px] text-amber-300">
                      {id.slice(0, 14)}…
                    </span>
                  ))
                )}
              </div>

              <h4 className="mt-4 font-bold text-slate-100">Evidence Trace IDs</h4>
              <div className="mt-2 space-y-1.5">
                {report.trace_ids.length === 0 ? (
                  <span className="text-slate-500">No error traces in window</span>
                ) : (
                  report.trace_ids.slice(0, 6).map((tid) => (
                    <button
                      key={tid}
                      type="button"
                      onClick={() => onSelectTrace?.(tid)}
                      className="block w-full truncate rounded border border-cyan-500/30 bg-[#080C14] px-2.5 py-1.5 text-left font-mono text-[11px] text-cyan-300 hover:bg-cyan-950/30"
                    >
                      {tid}
                    </button>
                  ))
                )}
              </div>

              <h4 className="mt-4 font-bold text-slate-100">Grafana Evidence Links</h4>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {Object.entries(report.evidence_links).map(([k, url]) => (
                  <a
                    key={k}
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                  >
                    {k} <ExternalLink className="h-3 w-3" />
                  </a>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4 text-xs">
              <h4 className="font-bold text-slate-100">MCP Tool Execution Audit</h4>
              <div className="mt-2 space-y-1">
                {report.mcp_tools_executed.map((t, idx) => (
                  <div key={idx} className="flex items-center justify-between rounded bg-[#080C14] px-2.5 py-1 font-mono text-[11px]">
                    <span className="text-purple-300">{t.tool}</span>
                    <span className={t.isError ? "text-red-400" : "text-emerald-400"}>
                      {t.isError ? "ERR" : "OK"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
