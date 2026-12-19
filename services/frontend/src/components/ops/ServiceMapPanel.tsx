import { useState } from "react";
import {
  Activity,
  AlertTriangle,
  Database,
  ExternalLink,
  Maximize2,
  Minimize2,
  Server,
  TrainFront,
} from "lucide-react";
import type { HealthStatus, ServiceMapData, StationNode } from "../../opsTypes";

const STATUS_STYLE: Record<HealthStatus, { stroke: string; badge: string; dot: string; label: string }> = {
  healthy: { stroke: "#10B981", badge: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40", dot: "bg-emerald-400", label: "HEALTHY" },
  degraded: { stroke: "#F59E0B", badge: "bg-amber-500/15 text-amber-300 border-amber-500/40", dot: "bg-amber-400", label: "DEGRADED" },
  critical: { stroke: "#EF4444", badge: "bg-red-500/15 text-red-300 border-red-500/40", dot: "bg-red-400", label: "CRITICAL" },
  unknown: { stroke: "#64748B", badge: "bg-slate-500/15 text-slate-300 border-slate-500/40", dot: "bg-slate-400", label: "UNKNOWN" },
};

const STATION_COORDS: Record<string, { x: number; y: number; code: string }> = {
  "booking-service": { x: 80, y: 155, code: "BKJ" },
  "seat-service": { x: 325, y: 55, code: "STC" },
  "payment-service": { x: 325, y: 155, code: "PMT" },
  "notification-service": { x: 325, y: 265, code: "NTF" },
  "mock-gateway": { x: 585, y: 155, code: "GWX" },
  mysql: { x: 585, y: 265, code: "DBD" },
};

interface Props {
  data: ServiceMapData | null;
  onInspectTraces?: (service: string) => void;
  onInspectLogs?: (service: string) => void;
}

export function ServiceMapPanel({ data, onInspectTraces, onInspectLogs }: Props) {
  const [selectedService, setSelectedService] = useState<string>("booking-service");
  const [fullscreen, setFullscreen] = useState<boolean>(false);

  if (!data) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0F1623] p-6 text-sm text-slate-400">
        Loading Mumbai Railway Live Service Map...
      </div>
    );
  }

  const selected: StationNode =
    data.stations.find((s) => s.service === selectedService) ?? data.stations[0];
  const selStyle = STATUS_STYLE[selected.status] ?? STATUS_STYLE.unknown;
  const failingHops = data.failing_hops ?? [];

  const topologyCard = (
    <div className={`${fullscreen ? "flex-1 flex flex-col" : "lg:col-span-8"} rounded-xl border border-slate-800 bg-[#0F1623] p-4`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <TrainFront className="h-4 w-4 text-cyan-400" />
            Mumbai Railway Live Service Map
            {failingHops.length > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-red-300">
                <AlertTriangle className="h-3 w-3" />
                Failing Hop: {failingHops[0]}
              </span>
            )}
          </h2>
          <p className="text-xs text-slate-400">
            6 stations backed by Prometheus RPS/error/P95, container health &amp; reverse-proxy checks. Select a station to highlight dependency paths.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-400" />Healthy</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-400" />Degraded</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-red-400" />Critical</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-slate-400" />Unknown</span>
          <button
            type="button"
            onClick={() => setFullscreen((f) => !f)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#080C14] px-2.5 py-1 text-slate-200 hover:border-cyan-400"
            title={fullscreen ? "Exit fullscreen topology" : "Fullscreen topology view"}
          >
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            {fullscreen ? "Exit" : "Fullscreen"}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-x-auto rounded-lg border border-slate-800 bg-[#080C14] p-2">
        <svg viewBox="0 0 770 340" className={`${fullscreen ? "h-full min-h-[420px]" : "h-[330px]"} w-full min-w-[640px]`}>
          <defs>
            <marker id="lp2-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#38BDF8" />
            </marker>
            <filter id="lp2-glow" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Subtle Track Grid Lines */}
          <line x1="20" y1="84" x2="750" y2="84" stroke="#0F172A" strokeWidth="1" />
          <line x1="20" y1="184" x2="750" y2="184" stroke="#0F172A" strokeWidth="1" />
          <line x1="20" y1="294" x2="750" y2="294" stroke="#0F172A" strokeWidth="1" />

          {/* Railway Tracks */}
          {data.tracks.map((tr, idx) => {
            const a = STATION_COORDS[tr.from];
            const b = STATION_COORDS[tr.to];
            if (!a || !b) return null;
            const x1 = a.x + 82;
            const y1 = a.y + 29;
            const x2 = b.x + (b.x === a.x ? 82 : 0);
            const y2 = b.y + 29;
            const st = STATUS_STYLE[tr.status] ?? STATUS_STYLE.unknown;
            const isConnectedToSelected = tr.from === selected.service || tr.to === selected.service;
            const isFailingTrack = tr.status === "critical" || tr.status === "degraded";
            const d = `M ${x1} ${y1} L ${x2} ${y2}`;
            const dur = tr.rps > 2 ? "1.1s" : tr.rps > 0.5 ? "1.7s" : "2.4s";
            return (
              <g key={`track-${idx}`}>
                <path
                  d={d}
                  stroke={isFailingTrack ? st.stroke : tr.active ? st.stroke : "#1E293B"}
                  strokeWidth={isConnectedToSelected ? 3.5 : tr.active ? 2.8 : 1.8}
                  strokeDasharray={tr.to === "mysql" ? "5 4" : undefined}
                  fill="none"
                  markerEnd="url(#lp2-arrow)"
                  opacity={isConnectedToSelected ? 1 : tr.active ? 0.78 : 0.4}
                />
                {/* Animate flow particles ONLY when observed traffic rps > 0 */}
                {tr.active && tr.rps > 0 && (
                  <>
                    <circle r="4" fill={isFailingTrack ? st.stroke : "#22D3EE"} filter="url(#lp2-glow)">
                      <animateMotion dur={dur} repeatCount="indefinite" path={d} />
                    </circle>
                    {tr.rps >= 0.5 && (
                      <circle r="3" fill="#38BDF8" opacity="0.75">
                        <animateMotion dur={dur} begin="0.7s" repeatCount="indefinite" path={d} />
                      </circle>
                    )}
                  </>
                )}
              </g>
            );
          })}

          {/* Railway Stations */}
          {data.stations.map((st) => {
            const pos = STATION_COORDS[st.service] ?? { x: 20, y: 20, code: "SVC" };
            const style = STATUS_STYLE[st.status] ?? STATUS_STYLE.unknown;
            const isSel = selected.service === st.service;
            const hasIncident = st.status === "critical" || st.status === "degraded";
            return (
              <g
                key={st.service}
                transform={`translate(${pos.x}, ${pos.y})`}
                onClick={() => setSelectedService(st.service)}
                className="cursor-pointer"
              >
                {/* Pulsing ring ONLY on degraded/critical incidents */}
                {hasIncident && (
                  <rect
                    x="-4"
                    y="-4"
                    width="173"
                    height="66"
                    rx="13"
                    fill="none"
                    stroke={style.stroke}
                    strokeWidth="2"
                  >
                    <animate attributeName="opacity" values="0.85;0.15;0.85" dur="1.5s" repeatCount="indefinite" />
                  </rect>
                )}

                <rect
                  width="165"
                  height="58"
                  rx="10"
                  fill={isSel ? "#17253B" : "#0F1623"}
                  stroke={style.stroke}
                  strokeWidth={isSel ? 2.6 : 1.6}
                />
                <rect x="8" y="8" width="32" height="16" rx="4" fill="#080C14" stroke={style.stroke} strokeWidth="1" />
                <text x="24" y="19" textAnchor="middle" fill="#E2E8F0" fontSize="9" fontFamily="monospace" fontWeight="700">
                  {pos.code}
                </text>
                <text x="46" y="19" fill="#F8FAFC" fontSize="11" fontWeight="700">
                  {st.station_name}
                </text>
                <text x="10" y="37" fill="#94A3B8" fontSize="9.5" fontFamily="monospace">
                  {st.rps.toFixed(2)} rps • err {st.error_rate_pct.toFixed(1)}%
                </text>
                <text x="10" y="50" fill={style.stroke} fontSize="9.5" fontFamily="monospace" fontWeight="600">
                  {style.label} • p95 {st.p95_latency_ms.toFixed(0)}ms
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );

  const inspectorCard = (
    <div className={`${fullscreen ? "w-full lg:w-96 shrink-0" : "lg:col-span-4"} rounded-xl border border-slate-800 bg-[#0F1623] p-4`}>
      <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-3">
        <div>
          <div className="flex items-center gap-2">
            {selected.service === "mysql" ? (
              <Database className="h-4 w-4 text-cyan-400" />
            ) : (
              <Server className="h-4 w-4 text-cyan-400" />
            )}
            <h3 className="text-sm font-bold text-slate-100">{selected.station_name}</h3>
          </div>
          <p className="mt-0.5 font-mono text-[11px] text-slate-400">
            {selected.service} • {selected.role}
          </p>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold ${selStyle.badge}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${selStyle.dot}`} />
          {selStyle.label}
        </span>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5 text-xs">
        <div className="rounded-lg border border-slate-800 bg-[#080C14] p-2.5">
          <div className="text-[11px] text-slate-400">Request Rate</div>
          <div className="mt-1 font-mono text-base font-bold text-cyan-300">{selected.rps.toFixed(2)} rps</div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-[#080C14] p-2.5">
          <div className="text-[11px] text-slate-400">5xx Error Rate</div>
          <div className={`mt-1 font-mono text-base font-bold ${selected.error_rate_pct > 1 ? "text-red-400" : "text-slate-100"}`}>
            {selected.error_rate_pct.toFixed(2)}%
          </div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-[#080C14] p-2.5">
          <div className="text-[11px] text-slate-400">Backend Direct Probe</div>
          <div className={`mt-1 font-mono text-xs font-bold ${selected.up ? "text-emerald-300" : "text-red-400"}`}>
            {selected.up ? "UP" : "DOWN"} ({selected.p95_latency_ms.toFixed(0)}ms P95)
          </div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-[#080C14] p-2.5">
          <div className="text-[11px] text-slate-400">Frontend Proxy Route</div>
          <div className={`mt-1 font-mono text-xs font-bold ${selected.proxy_up === false ? "text-red-400" : "text-emerald-300"}`}>
            {selected.proxy_up === false ? `FAIL (${selected.proxy_error ?? "ERR"})` : `OK (${selected.proxy_latency_ms?.toFixed(0) ?? "—"}ms)`}
          </div>
        </div>
      </div>

      {selected.extra && Object.keys(selected.extra).length > 0 && (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#080C14] p-2.5 font-mono text-[11px] text-slate-300">
          <span className="truncate">{JSON.stringify(selected.extra)}</span>
          <Activity className="h-3.5 w-3.5 shrink-0 text-slate-500" />
        </div>
      )}

      <div className="mt-4 space-y-2">
        <div className="grid grid-cols-2 gap-2">
          {onInspectTraces && selected.service !== "mysql" && (
            <button
              type="button"
              onClick={() => {
                setFullscreen(false);
                onInspectTraces(selected.service);
              }}
              className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
            >
              Inspect Traces
            </button>
          )}
          {onInspectLogs && selected.service !== "mysql" && (
            <button
              type="button"
              onClick={() => {
                setFullscreen(false);
                onInspectLogs(selected.service);
              }}
              className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-2 text-xs font-semibold text-blue-300 hover:bg-blue-500/20"
            >
              Inspect Logs
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2 pt-1 text-[11px]">
          <a
            href={selected.grafana_dashboard}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
          >
            Grafana Dashboard <ExternalLink className="h-3 w-3" />
          </a>
          <a
            href={selected.tempo_link}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
          >
            Tempo Explore <ExternalLink className="h-3 w-3" />
          </a>
          <a
            href={selected.loki_link}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
          >
            Loki Logs <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>
    </div>
  );

  if (fullscreen) {
    return (
      <div className="fixed inset-0 z-40 flex flex-col gap-4 bg-[#05080F]/95 p-5 backdrop-blur-md lg:flex-row">
        {topologyCard}
        {inspectorCard}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {topologyCard}
      {inspectorCard}
    </div>
  );
}
