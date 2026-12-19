import { AlertTriangle, BellRing, Clock, ExternalLink, IndianRupee, ShieldAlert } from "lucide-react";
import type { IncidentsData, RupeeRiskData } from "../../opsTypes";

interface Props {
  rupeeRisk: RupeeRiskData | null;
  incidents: IncidentsData | null;
  onSelectTrace?: (traceId: string) => void;
}

function Sparkline({ points, stroke }: { points: Array<{ timestamp: string; value: number }>; stroke: string }) {
  if (!points.length) {
    return <div className="py-6 text-center text-xs text-slate-500">Waiting for Prometheus time-series samples...</div>;
  }
  const vals = points.map((p) => p.value);
  const min = Math.min(...vals, 0);
  const max = Math.max(...vals, 1);
  const span = max - min || 1;
  const w = 360;
  const h = 76;
  const coords = points
    .map((p, i) => {
      const x = (i / Math.max(points.length - 1, 1)) * w;
      const y = h - 8 - ((p.value - min) / span) * (h - 16);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-20 w-full rounded bg-[#080C14] border border-slate-800">
      <polyline fill="none" stroke={stroke} strokeWidth="2.5" points={coords} />
    </svg>
  );
}

export function RupeeRiskAndIncidentsPanel({ rupeeRisk, incidents, onSelectTrace }: Props) {
  return (
    <div className="space-y-4">
      {/* Feature C — Rupee Risk Radar */}
      <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-slate-100">
              <IndianRupee className="h-4 w-4 text-amber-400" />
              Rupee Risk Radar — Real-Time Financial Exposure
            </h2>
            <p className="text-xs text-slate-400">
              Computed directly from <code className="text-cyan-300">booking_db</code> financial states and Prometheus gauges (no fabricated values).
            </p>
          </div>
          {rupeeRisk?.incident_duration_seconds !== null && rupeeRisk?.incident_duration_seconds !== undefined && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/15 px-3 py-1 font-mono text-xs font-semibold text-red-300">
              <Clock className="h-3.5 w-3.5" />
              Active Incident Duration: {rupeeRisk.incident_duration_seconds}s
            </span>
          )}
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <div className="rounded-lg border border-red-500/30 bg-[#080C14] p-3">
            <div className="text-[11px] text-slate-400">INR at Risk (REFUND_REQUIRED)</div>
            <div className="mt-1 font-mono text-lg font-bold text-red-400">
              ₹{rupeeRisk ? rupeeRisk.inr_at_risk.toFixed(2) : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#080C14] p-3">
            <div className="text-[11px] text-slate-400">REFUND_REQUIRED Count</div>
            <div className="mt-1 font-mono text-lg font-bold text-amber-300">
              {rupeeRisk ? rupeeRisk.refund_required_count : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#080C14] p-3">
            <div className="text-[11px] text-slate-400">In-Flight Payments</div>
            <div className="mt-1 font-mono text-lg font-bold text-cyan-300">
              ₹{rupeeRisk ? rupeeRisk.in_flight_inr.toFixed(2) : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#080C14] p-3">
            <div className="text-[11px] text-slate-400">Pending Holds</div>
            <div className="mt-1 font-mono text-lg font-bold text-slate-200">
              ₹{rupeeRisk ? rupeeRisk.held_pending_inr.toFixed(2) : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-emerald-500/30 bg-[#080C14] p-3">
            <div className="text-[11px] text-slate-400">Confirmed Revenue</div>
            <div className="mt-1 font-mono text-lg font-bold text-emerald-400">
              ₹{rupeeRisk ? rupeeRisk.confirmed_revenue_inr.toFixed(2) : "—"}
            </div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs text-slate-300">
              <span>Financial Exposure Trend (REFUND_REQUIRED INR)</span>
              <span className="font-mono text-[11px] text-slate-400">
                Affected corridors: {rupeeRisk?.affected_corridors.length ? rupeeRisk.affected_corridors.join(", ") : "none"}
              </span>
            </div>
            <Sparkline points={rupeeRisk?.exposure_trend ?? []} stroke="#EF4444" />
          </div>
          <div>
            <div className="mb-1.5 text-xs text-slate-300">Confirmed Revenue Trend (INR)</div>
            <Sparkline points={rupeeRisk?.revenue_trend ?? []} stroke="#10B981" />
          </div>
        </div>

        {/* REFUND_REQUIRED Transactions Table */}
        <div className="mt-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Paid-Without-Ticket Limbo Transactions (Customer PII Redacted)
          </h3>
          {!rupeeRisk || rupeeRisk.refund_transactions.length === 0 ? (
            <div className="mt-2 rounded-lg border border-slate-800 bg-[#080C14] p-4 text-xs text-slate-400">
              Zero REFUND_REQUIRED transactions recorded.
            </div>
          ) : (
            <div className="mt-2 overflow-x-auto rounded-lg border border-slate-800 bg-[#080C14]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
                  <tr>
                    <th className="px-3 py-2">Booking ID</th>
                    <th className="px-3 py-2">Corridor</th>
                    <th className="px-3 py-2">Amount</th>
                    <th className="px-3 py-2">Risk Status</th>
                    <th className="px-3 py-2">Detected At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {rupeeRisk.refund_transactions.map((tx) => (
                    <tr key={tx.booking_id} className="hover:bg-slate-900/60">
                      <td className="px-3 py-2 font-mono text-amber-300">{tx.booking_id}</td>
                      <td className="px-3 py-2 text-slate-200">{tx.corridor_label}</td>
                      <td className="px-3 py-2 font-mono font-bold text-red-300">₹{tx.amount_inr.toFixed(2)}</td>
                      <td className="px-3 py-2">
                        <span className="rounded bg-red-500/15 px-2 py-0.5 font-mono text-[11px] text-red-300">
                          {tx.risk_status}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-400">{tx.created_at ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Feature D — Incident Command Center */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4 lg:col-span-6">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-bold text-slate-100">
              <BellRing className="h-4 w-4 text-red-400" />
              Grafana Unified Alerting Rules
            </h2>
            {incidents && (
              <a
                href={incidents.grafana_alerting_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-cyan-300 hover:underline"
              >
                Open Grafana Alerting <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>

          <div className="mt-3 space-y-2">
            {(incidents?.alerts ?? []).map((al) => {
              const firing = al.state === "firing";
              return (
                <div
                  key={al.name}
                  className={`rounded-lg border p-3 text-xs ${
                    firing
                      ? "border-red-500/40 bg-red-950/20"
                      : "border-slate-800 bg-[#080C14]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-100">{al.name}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                        firing
                          ? "bg-red-500/20 text-red-300"
                          : "bg-emerald-500/15 text-emerald-300"
                      }`}
                    >
                      {al.state}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {al.annotations.summary || al.annotations.description || "SLO / Business rule alert"}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
                    {al.annotations.tempo_explore && (
                      <a href={al.annotations.tempo_explore} target="_blank" rel="noreferrer" className="text-cyan-300 hover:underline">
                        Tempo Traces &rarr;
                      </a>
                    )}
                    {al.annotations.loki_explore && (
                      <a href={al.annotations.loki_explore} target="_blank" rel="noreferrer" className="text-blue-300 hover:underline">
                        Loki Logs &rarr;
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4 lg:col-span-6">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <ShieldAlert className="h-4 w-4 text-amber-400" />
            Recent Error Traces &amp; Correlated Logs
          </h2>
          <div className="mt-3 space-y-2">
            {!incidents || incidents.error_traces.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-[#080C14] p-4 text-xs text-slate-400">
                No error traces captured in the last 60 minutes.
              </div>
            ) : (
              incidents.error_traces.slice(0, 6).map((tr) => (
                <button
                  key={tr.trace_id}
                  type="button"
                  onClick={() => onSelectTrace?.(tr.trace_id)}
                  className="flex w-full items-center justify-between rounded-lg border border-red-500/30 bg-[#080C14] px-3 py-2 text-left text-xs hover:border-cyan-400"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
                      <span className="font-mono font-semibold text-slate-100">{tr.root_operation}</span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
                      {tr.trace_id} • {tr.services.join(" -> ")}
                    </div>
                  </div>
                  <span className="ml-2 shrink-0 font-mono text-amber-300">{tr.duration_ms}ms</span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
