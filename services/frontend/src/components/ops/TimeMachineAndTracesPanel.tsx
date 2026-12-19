import { useEffect, useState } from "react";
import { Clock, ExternalLink, FileSearch, GitCommitHorizontal, Link2, Play, Pause, RefreshCw, Sparkles } from "lucide-react";
import { opsApi } from "../../opsApi";
import type { LokiLogRow, PrometheusExemplar, TempoTraceDetail, TempoTraceSummary, TimeMachineData } from "../../opsTypes";

interface Props {
  initialTraceId?: string | null;
  initialService?: string | null;
}

export function TimeMachineAndTracesPanel({ initialTraceId, initialService }: Props) {
  const [timeMachine, setTimeMachine] = useState<TimeMachineData | null>(null);
  const [playbackIdx, setPlaybackIdx] = useState<number>(0);
  const [playing, setPlaying] = useState<boolean>(false);

  const [serviceFilter, setServiceFilter] = useState<string>(initialService || "ALL");
  const [onlyErrors, setOnlyErrors] = useState<boolean>(false);
  const [traces, setTraces] = useState<TempoTraceSummary[]>([]);
  const [selectedTraceId, setSelectedTraceId] = useState<string>(initialTraceId || "");
  const [traceDetail, setTraceDetail] = useState<TempoTraceDetail | null>(null);
  const [traceLogs, setTraceLogs] = useState<LokiLogRow[]>([]);
  const [logs, setLogs] = useState<LokiLogRow[]>([]);
  const [exemplars, setExemplars] = useState<PrometheusExemplar[]>([]);

  const loadAll = async () => {
    const [tm, tr, lg, ex] = await Promise.all([
      opsApi.getTimeMachine(60).catch(() => null),
      opsApi.getTraces({ service: serviceFilter === "ALL" ? undefined : serviceFilter, onlyErrors, minutes: 60 }).catch(() => null),
      opsApi.getLogs({ service: serviceFilter === "ALL" ? undefined : serviceFilter, onlyErrors, minutes: 60 }).catch(() => null),
      opsApi.getExemplars(60).catch(() => null),
    ]);
    if (ex) setExemplars(ex.exemplars);
    if (tm) {
      setTimeMachine(tm);
      setPlaybackIdx(Math.max(0, tm.events.length - 1));
    }
    if (tr) {
      setTraces(tr.traces);
      if (!selectedTraceId && tr.traces.length > 0) {
        setSelectedTraceId(tr.traces[0].trace_id);
      }
    }
    if (lg) setLogs(lg.logs);
  };

  useEffect(() => {
    if (initialTraceId) setSelectedTraceId(initialTraceId);
  }, [initialTraceId]);

  useEffect(() => {
    if (initialService) setServiceFilter(initialService);
  }, [initialService]);

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceFilter, onlyErrors]);

  useEffect(() => {
    if (!selectedTraceId) return;
    opsApi
      .getTraceDetail(selectedTraceId)
      .then((res) => {
        setTraceDetail(res.trace);
        setTraceLogs(res.logs);
      })
      .catch(() => {
        setTraceDetail(null);
        setTraceLogs([]);
      });
  }, [selectedTraceId]);

  useEffect(() => {
    if (!playing || !timeMachine || timeMachine.events.length === 0) return;
    const id = setInterval(() => {
      setPlaybackIdx((prev) => {
        if (prev >= timeMachine.events.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 900);
    return () => clearInterval(id);
  }, [playing, timeMachine]);

  const visibleEvents = timeMachine ? timeMachine.events.slice(0, playbackIdx + 1) : [];

  return (
    <div className="space-y-4">
      {/* Feature E — Incident Time Machine */}
      <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-slate-100">
              <Clock className="h-4 w-4 text-cyan-400" />
              Incident Time Machine (Real Timestamped Telemetry Playback)
            </h2>
            <p className="text-xs text-slate-400">
              Chronological reconstruction from Loki anomalies, Tempo error/slow spans, financial risk events, and Grafana alerts.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (!playing && timeMachine && playbackIdx >= timeMachine.events.length - 1) {
                  setPlaybackIdx(0);
                }
                setPlaying((p) => !p);
              }}
              disabled={!timeMachine || timeMachine.events.length === 0}
              className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40"
            >
              {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {playing ? "Pause" : "Replay Timeline"}
            </button>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>
        </div>

        {!timeMachine || timeMachine.events.length === 0 ? (
          <div className="mt-3 rounded-lg border border-slate-800 bg-[#080C14] p-4 text-xs text-slate-400">
            No abnormal events recorded in the last 60 minutes. Trigger traffic or chaos mode to populate timeline events.
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            <input
              type="range"
              min={0}
              max={Math.max(0, timeMachine.events.length - 1)}
              value={playbackIdx}
              onChange={(e) => {
                setPlaying(false);
                setPlaybackIdx(Number(e.target.value));
              }}
              className="w-full accent-cyan-400"
            />
            <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
              {visibleEvents.map((ev, idx) => (
                <div
                  key={`${ev.timestamp}-${idx}`}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                    ev.severity === "critical"
                      ? "border-red-500/30 bg-red-950/20"
                      : "border-amber-500/30 bg-amber-950/15"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                    <span className="font-mono text-[11px] text-slate-400">{ev.timestamp.slice(11, 19)}Z</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">{ev.kind}</span>
                    <span className="font-mono text-[11px] text-slate-200">{ev.service}</span>
                    <span className="truncate text-slate-300">{ev.title}</span>
                  </div>
                  {ev.trace_id && (
                    <button
                      type="button"
                      onClick={() => setSelectedTraceId(ev.trace_id)}
                      className="font-mono text-[11px] text-cyan-300 hover:underline"
                    >
                      Trace {ev.trace_id.slice(0, 10)}…
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Prometheus Exemplars -> Tempo Trace Navigation */}
      <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
              <Sparkles className="h-4 w-4 text-cyan-400" />
              Prometheus Exemplars → Tempo Traces
            </h3>
            <p className="text-xs text-slate-400">
              Live sampled <code className="text-cyan-300">trace_id</code> exemplars attached to Prometheus latency buckets. Click any exemplar to load its waterfall below.
            </p>
          </div>
          <a
            href="http://localhost:3000/explore"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
          >
            Grafana Explore <ExternalLink className="h-3 w-3" />
          </a>
        </div>
        {exemplars.length === 0 ? (
          <div className="mt-2 rounded-lg border border-slate-800 bg-[#080C14] p-3 text-xs text-slate-400">
            No exemplars in the last 60 minutes yet. Generate bookings to attach live <code className="text-slate-300">trace_id</code> exemplars.
          </div>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {exemplars.slice(0, 10).map((ex, idx) => (
              <button
                key={`${ex.trace_id}-${idx}`}
                type="button"
                onClick={() => setSelectedTraceId(ex.trace_id)}
                className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left font-mono text-[11px] transition ${
                  selectedTraceId === ex.trace_id
                    ? "border-cyan-400 bg-cyan-950/40 text-cyan-200"
                    : "border-slate-800 bg-[#080C14] text-slate-300 hover:border-cyan-500/50"
                }`}
              >
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-cyan-300">{ex.service || "svc"}</span>
                <span className="text-slate-200">{ex.route || "/"}</span>
                <span className="text-emerald-300">{(ex.value * 1000).toFixed(1)}ms</span>
                <span className="text-slate-400">{ex.trace_id.slice(0, 10)}…</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Trace Waterfall & Correlated Logs */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4 lg:col-span-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
              <FileSearch className="h-4 w-4 text-cyan-400" />
              Tempo Traces
            </h3>
            <label className="flex items-center gap-1.5 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={onlyErrors}
                onChange={(e) => setOnlyErrors(e.target.checked)}
                className="accent-red-500"
              />
              Errors only
            </label>
          </div>
          <select
            value={serviceFilter}
            onChange={(e) => setServiceFilter(e.target.value)}
            className="mt-2 w-full rounded-lg border border-slate-700 bg-[#080C14] px-2.5 py-1.5 text-xs text-slate-200"
          >
            <option value="ALL">All Services</option>
            <option value="booking-service">booking-service</option>
            <option value="seat-service">seat-service</option>
            <option value="payment-service">payment-service</option>
            <option value="mock-gateway">mock-gateway</option>
            <option value="notification-service">notification-service</option>
          </select>

          <div className="mt-3 max-h-96 space-y-1.5 overflow-y-auto pr-1">
            {traces.map((tr) => (
              <button
                key={tr.trace_id}
                type="button"
                onClick={() => setSelectedTraceId(tr.trace_id)}
                className={`w-full rounded-lg border p-2.5 text-left text-xs ${
                  selectedTraceId === tr.trace_id
                    ? "border-cyan-400 bg-cyan-950/25"
                    : tr.has_error
                      ? "border-red-500/30 bg-[#080C14]"
                      : "border-slate-800 bg-[#080C14] hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-slate-100">{tr.root_operation}</span>
                  <span className={`font-mono ${tr.has_error ? "text-red-300" : "text-emerald-300"}`}>
                    {tr.duration_ms}ms
                  </span>
                </div>
                <div className="mt-1 truncate font-mono text-[10px] text-slate-400">
                  {tr.root_service} • {tr.trace_id}
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4 lg:col-span-8">
          <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4">
            <h3 className="text-sm font-bold text-slate-100">Distributed Trace Waterfall</h3>
            {!traceDetail ? (
              <div className="mt-3 text-xs text-slate-400">Select a trace on the left to inspect its spans and Span Links.</div>
            ) : (
              <div className="mt-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2 text-xs">
                  <span className="font-mono text-cyan-300">{traceDetail.trace_id}</span>
                  <span className="font-mono text-slate-300">
                    {traceDetail.span_count} spans • {traceDetail.services.join(", ")} • {traceDetail.duration_ms}ms
                  </span>
                </div>
                <div className="max-h-72 space-y-1 overflow-y-auto pr-1">
                  {(() => {
                    const minStart = Math.min(...traceDetail.spans.map((s) => s.start_time_unix_nano));
                    const totalNs = Math.max(traceDetail.duration_ms * 1_000_000, 1);
                    return traceDetail.spans.map((sp) => {
                      const offset = Math.max(0, Math.min(95, ((sp.start_time_unix_nano - minStart) / totalNs) * 100));
                      const width = Math.max(2, Math.min(100 - offset, ((sp.duration_ms * 1_000_000) / totalNs) * 100));
                      const isErr = sp.status === "ERROR";
                      return (
                        <div
                          key={sp.span_id}
                          className={`grid grid-cols-12 items-center gap-2 rounded border px-2.5 py-1.5 text-[11px] ${
                            isErr ? "border-red-500/40 bg-red-950/20" : "border-slate-800 bg-[#080C14]"
                          }`}
                        >
                          <div className="col-span-5 flex items-center gap-1.5 truncate" style={{ paddingLeft: `${sp.depth * 10}px` }}>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                              {sp.service_name}
                            </span>
                            <span className="truncate font-mono text-slate-200">{sp.operation_name}</span>
                            {sp.links.length > 0 && (
                              <span title={`Linked to ${sp.links[0].trace_id}`} className="inline-flex items-center gap-0.5 rounded bg-purple-500/20 px-1 text-[10px] text-purple-300">
                                <Link2 className="h-2.5 w-2.5" />{sp.links.length}
                              </span>
                            )}
                          </div>
                          <div className="col-span-5 relative h-3 rounded bg-slate-900 overflow-hidden">
                            <div
                              className={`absolute top-0.5 bottom-0.5 rounded-sm ${isErr ? "bg-red-500" : "bg-emerald-400"}`}
                              style={{ left: `${offset}%`, width: `${width}%` }}
                            />
                          </div>
                          <div className="col-span-2 text-right font-mono text-slate-300">
                            {sp.duration_ms}ms
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-4">
            <h3 className="text-sm font-bold text-slate-100">
              {traceLogs.length > 0 ? "Correlated Loki Logs for Selected Trace" : "Recent Loki Structured Logs"}
            </h3>
            <div className="mt-2 max-h-56 space-y-1 overflow-y-auto font-mono text-[11px]">
              {(traceLogs.length > 0 ? traceLogs : logs).slice(0, 25).map((l, i) => (
                <div key={i} className="rounded border border-slate-800 bg-[#080C14] px-2.5 py-1.5 text-slate-300">
                  <span className="text-slate-500">{l.timestamp.slice(11, 19)} </span>
                  <span className={l.level === "ERROR" ? "text-red-400" : l.level === "WARN" ? "text-amber-300" : "text-emerald-300"}>
                    [{l.level}]
                  </span>{" "}
                  <span className="text-cyan-300">{l.service}</span>: {l.message}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
