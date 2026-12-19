import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  Search,
  Ticket,
  TrainFront,
  XCircle,
} from "lucide-react";
import { CommandCenter } from "./components/ops/CommandCenter";
import {
  ApiRequestError,
  cancelBooking,
  checkAllServicesHealth,
  createBooking,
  expireBookings,
  fetchNotifications,
  fetchSeats,
  getBooking,
  payBooking,
} from "./api";
import type {
  Booking,
  Corridor,
  NotificationRecord,
  SeatSlot,
  SeatStatus,
  ServiceHealth,
  TraceLogEntry,
} from "./types";

const SEAT_PRICE_INR = 35;
const MAX_SEATS = 6;
const PAGE_SIZE = 60;

const CORRIDORS: Corridor[] = [
  {
    id: 1,
    name: "Western Line",
    route: "Churchgate ⇄ Virar",
    code: "WR",
    accentBg: "bg-blue-600",
    accentText: "text-blue-700",
    accentBorder: "border-blue-600",
  },
  {
    id: 2,
    name: "Central Line",
    route: "CSMT ⇄ Kalyan",
    code: "CR",
    accentBg: "bg-rose-600",
    accentText: "text-rose-700",
    accentBorder: "border-rose-600",
  },
  {
    id: 3,
    name: "Harbour Line",
    route: "CSMT ⇄ Panvel",
    code: "HR",
    accentBg: "bg-teal-600",
    accentText: "text-teal-700",
    accentBorder: "border-teal-600",
  },
];

function makeIdemKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `pay-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `pay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function formatRemaining(holdExpiresAt: string | null, nowMs: number): number | null {
  if (!holdExpiresAt) return null;
  const target = Date.parse(holdExpiresAt);
  if (Number.isNaN(target)) return null;
  return Math.max(0, Math.ceil((target - nowMs) / 1000));
}

export default function App() {
  const [appMode, setAppMode] = useState<"commuter" | "ops">(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("view") === "ops"
      ? "ops"
      : "commuter"
  );
  const [corridorId, setCorridorId] = useState<number>(1);
  const [seats, setSeats] = useState<SeatSlot[]>([]);
  const [seatsLoading, setSeatsLoading] = useState<boolean>(false);
  const [seatsError, setSeatsError] = useState<{
    code: string;
    message: string;
    correlationId: string;
  } | null>(null);
  const [statusFilter, setStatusFilter] = useState<"ALL" | SeatStatus>("ALL");
  const [seatQuery, setSeatQuery] = useState<string>("");
  const [page, setPage] = useState<number>(0);

  const [selectedSeats, setSelectedSeats] = useState<string[]>([]);
  const [customerEmail, setCustomerEmail] = useState<string>("commuter@example.com");

  const [activeBooking, setActiveBooking] = useState<Booking | null>(null);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [lookupId, setLookupId] = useState<string>("");

  const [idemKey, setIdemKey] = useState<string>(makeIdemKey);
  const [lastUsedIdemKey, setLastUsedIdemKey] = useState<string>("");
  const [actionBusy, setActionBusy] = useState<boolean>(false);
  const [banner, setBanner] = useState<{
    kind: "info" | "success" | "warn" | "error";
    title: string;
    detail: string;
    correlationId?: string;
    isRefundRequired?: boolean;
  } | null>(null);

  const [healthList, setHealthList] = useState<ServiceHealth[]>([]);
  const [traces, setTraces] = useState<TraceLogEntry[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const recordTrace = useCallback((entry: TraceLogEntry) => {
    setTraces((prev) => [entry, ...prev].slice(0, 12));
  }, []);

  const copyText = useCallback((text: string) => {
    navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopiedId(text);
    setTimeout(() => setCopiedId((cur) => (cur === text ? null : cur)), 1500);
  }, []);

  const refreshHealth = useCallback(async () => {
    const res = await checkAllServicesHealth();
    setHealthList(res);
  }, []);

  const loadSeats = useCallback(
    async (eid: number) => {
      setSeatsLoading(true);
      try {
        const list = await fetchSeats(eid, recordTrace);
        setSeats(list);
        setSeatsError(null);
      } catch (err) {
        if (err instanceof ApiRequestError) {
          setSeatsError({
            code: err.code,
            message: err.message,
            correlationId: err.correlationId,
          });
          setBanner({
            kind: "error",
            title: `Could not load seats (${err.code})`,
            detail: err.message,
            correlationId: err.correlationId,
          });
        }
      } finally {
        setSeatsLoading(false);
      }
    },
    [recordTrace]
  );

  const loadNotifications = useCallback(
    async (bookingId: string) => {
      try {
        const rows = await fetchNotifications(bookingId, recordTrace);
        setNotifications(rows);
      } catch {
        setNotifications([]);
      }
    },
    [recordTrace]
  );

  useEffect(() => {
    void loadSeats(corridorId);
    setSelectedSeats([]);
    setPage(0);
  }, [corridorId, loadSeats]);

  useEffect(() => {
    void refreshHealth();
    const timer = setInterval(() => void refreshHealth(), 10000);
    return () => clearInterval(timer);
  }, [refreshHealth]);

  useEffect(() => {
    const ticker = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(ticker);
  }, []);

  const currentCorridor = useMemo(
    () => CORRIDORS.find((c) => c.id === corridorId) ?? CORRIDORS[0],
    [corridorId]
  );

  const seatCounts = useMemo(() => {
    let available = 0;
    let held = 0;
    let sold = 0;
    for (const s of seats) {
      if (s.status === "AVAILABLE") available++;
      else if (s.status === "HELD") held++;
      else sold++;
    }
    return { available, held, sold, total: seats.length };
  }, [seats]);

  const filteredSeats = useMemo(() => {
    const q = seatQuery.trim().toUpperCase();
    return seats.filter((s) => {
      if (statusFilter !== "ALL" && s.status !== statusFilter) return false;
      if (q && !s.seatNo.includes(q)) return false;
      return true;
    });
  }, [seats, statusFilter, seatQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredSeats.length / PAGE_SIZE));
  const pagedSeats = useMemo(() => {
    const safePage = Math.min(page, totalPages - 1);
    return filteredSeats.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  }, [filteredSeats, page, totalPages]);

  const toggleSeat = (seat: SeatSlot) => {
    if (seat.status !== "AVAILABLE") return;
    setSelectedSeats((prev) => {
      if (prev.includes(seat.seatNo)) {
        return prev.filter((item) => item !== seat.seatNo);
      }
      if (prev.length >= MAX_SEATS) {
        setBanner({
          kind: "warn",
          title: `Maximum ${MAX_SEATS} seats per booking`,
          detail: "Track 3 enforces MAX_SEATS_PER_BOOKING=6.",
        });
        return prev;
      }
      return [...prev, seat.seatNo];
    });
  };

  const handleCreateBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedSeats.length === 0 || actionBusy) return;
    setActionBusy(true);
    setBanner(null);
    try {
      const booking = await createBooking(
        {
          eventId: corridorId,
          seats: selectedSeats,
          customerEmail: customerEmail.trim(),
        },
        recordTrace
      );
      setActiveBooking(booking);
      setLookupId(booking.bookingId);
      setNotifications([]);
      setSelectedSeats([]);
      setIdemKey(makeIdemKey());
      setBanner({
        kind: "info",
        title: `Seats held for ${booking.seats.join(", ")}`,
        detail: `Pay ₹${booking.amount.toFixed(2)} before hold expires.`,
      });
      await loadSeats(corridorId);
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setBanner({
          kind: "error",
          title: `Booking failed (${err.code})`,
          detail: err.message,
          correlationId: err.correlationId,
        });
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handlePay = async (overrideKey?: string) => {
    if (!activeBooking || actionBusy) return;
    const keyToUse = (overrideKey ?? idemKey).trim();
    if (!keyToUse) {
      setBanner({
        kind: "warn",
        title: "Idempotency-Key required",
        detail: "Provide a valid key before paying.",
      });
      return;
    }
    setActionBusy(true);
    setBanner(null);
    setLastUsedIdemKey(keyToUse);
    try {
      const { booking, replayed, correlationId } = await payBooking(
        activeBooking.bookingId,
        keyToUse,
        recordTrace
      );
      setActiveBooking(booking);
      await loadNotifications(booking.bookingId);
      await loadSeats(booking.eventId);
      setBanner({
        kind: "success",
        title: replayed ? "Idempotent Replay (No Double Charge)" : "Ticket Confirmed!",
        detail: replayed
          ? `Returned saved CONFIRMED state for key "${keyToUse}" (Idempotent-Replayed: true).`
          : `Seats ${booking.seats.join(", ")} issued for ₹${booking.amount.toFixed(2)}.`,
        correlationId,
      });
    } catch (err) {
      if (err instanceof ApiRequestError) {
        const refundNeeded = err.message.toLowerCase().includes("must be refunded");
        setBanner({
          kind: "error",
          title: refundNeeded
            ? "REFUND_REQUIRED — Paid After Hold Expired"
            : `Payment Error (${err.code})`,
          detail: err.message,
          correlationId: err.correlationId,
          isRefundRequired: refundNeeded,
        });
        try {
          const updated = await getBooking(activeBooking.bookingId, recordTrace);
          setActiveBooking(updated);
          await loadSeats(updated.eventId);
        } catch {
          /* ignore secondary lookup errors */
        }
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!activeBooking || actionBusy) return;
    setActionBusy(true);
    setBanner(null);
    try {
      const cancelled = await cancelBooking(activeBooking.bookingId, recordTrace);
      setActiveBooking(cancelled);
      await loadNotifications(cancelled.bookingId);
      await loadSeats(cancelled.eventId);
      setBanner({
        kind: "info",
        title: "Booking Cancelled",
        detail: `Seats ${cancelled.seats.join(", ")} released back to corridor inventory.`,
      });
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setBanner({
          kind: "error",
          title: `Cancel rejected (${err.code})`,
          detail: err.message,
          correlationId: err.correlationId,
        });
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = lookupId.trim();
    if (!id || actionBusy) return;
    setActionBusy(true);
    setBanner(null);
    try {
      const booking = await getBooking(id, recordTrace);
      setActiveBooking(booking);
      setCorridorId(booking.eventId);
      await loadNotifications(booking.bookingId);
      setBanner({
        kind: "info",
        title: `Loaded booking ${booking.bookingId.slice(0, 8)}...`,
        detail: `Status: ${booking.status} • Seats: ${booking.seats.join(", ")}`,
      });
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setBanner({
          kind: "error",
          title: `Lookup failed (${err.code})`,
          detail: err.message,
          correlationId: err.correlationId,
        });
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleExpireSweep = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      const res = await expireBookings(recordTrace);
      await loadSeats(corridorId);
      if (activeBooking) {
        const refreshed = await getBooking(activeBooking.bookingId, recordTrace);
        setActiveBooking(refreshed);
      }
      setBanner({
        kind: "info",
        title: "Expiry Sweep Completed",
        detail: `Expired holds updated: ${res.expiredCount}`,
      });
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setBanner({
          kind: "error",
          title: `Sweep failed (${err.code})`,
          detail: err.message,
          correlationId: err.correlationId,
        });
      }
    } finally {
      setActionBusy(false);
    }
  };

  const remainingSeconds = activeBooking
    ? formatRemaining(activeBooking.holdExpiresAt, nowMs)
    : null;

  if (appMode === "ops") {
    return (
      <div className="min-h-screen bg-[#080C14]">
        <div className="border-b border-slate-800 bg-[#0F1623]">
          <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-2.5 sm:px-6">
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <TrainFront className="h-4 w-4 text-cyan-400" />
              <span className="font-bold text-slate-100">LocalPulse 2.0</span>
              <span className="text-slate-500">|</span>
              <span className="text-slate-400">Observability Hackathon 2026 • Track 3</span>
            </div>
            <button
              type="button"
              onClick={() => setAppMode("commuter")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#080C14] px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-cyan-400"
            >
              <Ticket className="h-3.5 w-3.5 text-emerald-400" />
              Switch to Commuter Storefront
            </button>
          </div>
        </div>
        <CommandCenter onSwitchToCommuter={() => setAppMode("commuter")} />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Bar & Live System Health Strip */}
      <header className="border-b border-slate-200 bg-white sticky top-0 z-20">
        <div className="mx-auto max-w-7xl px-4 py-3 sm:px-6">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white shadow-xs">
                <TrainFront className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-bold tracking-tight text-slate-900 sm:text-lg">
                  Mumbai Local Tracker
                </h1>
                <p className="text-xs text-slate-500">
                  Suburban Rail Seat &amp; Pass Ticketing • ₹{SEAT_PRICE_INR}/slot
                </p>
              </div>
            </div>

            {/* Live Service Health Pills (Non-Spoiler) */}
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Service health">
              {healthList.map((svc) => (
                <span
                  key={svc.key}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
                    svc.up
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : "border-red-200 bg-red-50 text-red-800"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      svc.up ? "bg-emerald-500" : "bg-red-500"
                    }`}
                  />
                  {svc.label}
                  <span className="font-mono text-[11px] opacity-75">{svc.latencyMs}ms</span>
                </span>
              ))}

              <button
                type="button"
                onClick={() => void refreshHealth()}
                className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                title="Refresh service health"
              >
                <RefreshCw className="h-3 w-3" />
                Health
              </button>

              <button
                type="button"
                onClick={() => setAppMode("ops")}
                className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-cyan-600 bg-cyan-600 px-3 py-1 text-xs font-semibold text-white hover:bg-cyan-700"
              >
                <Activity className="h-3 w-3" />
                Ops Command Center
              </button>

              <a
                href="http://localhost:3000"
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-slate-900 bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800"
              >
                Grafana
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:px-6">
        {/* Global Status / Error Banner */}
        {banner && (
          <div
            role="status"
            aria-live="polite"
            className={`rounded-xl border p-4 shadow-xs ${
              banner.isRefundRequired || banner.kind === "error"
                ? "border-red-300 bg-red-50 text-red-950"
                : banner.kind === "success"
                  ? "border-emerald-300 bg-emerald-50 text-emerald-950"
                  : banner.kind === "warn"
                    ? "border-amber-300 bg-amber-50 text-amber-950"
                    : "border-blue-200 bg-blue-50 text-blue-950"
            }`}
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-2.5">
                {banner.kind === "success" ? (
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                ) : banner.kind === "error" ? (
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
                ) : (
                  <Clock className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" />
                )}
                <div>
                  <p className="text-sm font-semibold">{banner.title}</p>
                  <p className="mt-0.5 text-xs opacity-90">{banner.detail}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {banner.kind === "error" && (
                  <button
                    type="button"
                    onClick={() => {
                      void loadSeats(corridorId);
                      void refreshHealth();
                    }}
                    className="inline-flex items-center gap-1.5 self-start rounded-lg border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Retry
                  </button>
                )}
                {banner.correlationId && (
                  <button
                    type="button"
                    onClick={() => copyText(banner.correlationId!)}
                    className="inline-flex items-center gap-1.5 self-start rounded-lg border border-current/20 bg-white/80 px-2.5 py-1 font-mono text-xs hover:bg-white"
                  >
                    {copiedId === banner.correlationId ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    CID: {banner.correlationId}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Primary Workspace Grid */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* LEFT: Corridor Selector & Seat Map */}
          <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5 lg:col-span-7">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900">1. Select Corridor &amp; Seats</h2>
                <p className="text-xs text-slate-500">
                  Choose up to {MAX_SEATS} available slots on a Mumbai Local corridor.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleExpireSweep()}
                  disabled={actionBusy}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Clock className="h-3.5 w-3.5" />
                  Run Expiry Sweep
                </button>
                <button
                  type="button"
                  onClick={() => void loadSeats(corridorId)}
                  disabled={seatsLoading}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${seatsLoading ? "animate-spin" : ""}`} />
                  Refresh
                </button>
              </div>
            </div>

            {/* 3 Corridors Tabs */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {CORRIDORS.map((c) => {
                const active = c.id === corridorId;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setCorridorId(c.id)}
                    className={`flex items-center justify-between rounded-xl border p-3 text-left transition ${
                      active
                        ? `${c.accentBorder} bg-slate-50 ring-1 ring-inset`
                        : "border-slate-200 bg-white hover:bg-slate-50"
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold text-white ${c.accentBg}`}
                        >
                          {c.code}
                        </span>
                        <span className="text-sm font-semibold text-slate-900">{c.name}</span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500">{c.route}</p>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Inventory Counters & Search Filter */}
            <div className="flex flex-col gap-2.5 rounded-xl bg-slate-50 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium text-slate-700">{currentCorridor.name}:</span>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("ALL");
                    setPage(0);
                  }}
                  className={`rounded-md px-2 py-1 font-medium ${
                    statusFilter === "ALL" ? "bg-slate-900 text-white" : "bg-white text-slate-600 border border-slate-200"
                  }`}
                >
                  All ({seatCounts.total})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("AVAILABLE");
                    setPage(0);
                  }}
                  className={`rounded-md px-2 py-1 font-medium ${
                    statusFilter === "AVAILABLE"
                      ? "bg-emerald-600 text-white"
                      : "bg-white text-emerald-700 border border-emerald-200"
                  }`}
                >
                  Avail ({seatCounts.available})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("HELD");
                    setPage(0);
                  }}
                  className={`rounded-md px-2 py-1 font-medium ${
                    statusFilter === "HELD"
                      ? "bg-amber-600 text-white"
                      : "bg-white text-amber-700 border border-amber-200"
                  }`}
                >
                  Held ({seatCounts.held})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("SOLD");
                    setPage(0);
                  }}
                  className={`rounded-md px-2 py-1 font-medium ${
                    statusFilter === "SOLD"
                      ? "bg-slate-700 text-white"
                      : "bg-white text-slate-600 border border-slate-200"
                  }`}
                >
                  Sold ({seatCounts.sold})
                </button>
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={seatQuery}
                  onChange={(e) => {
                    setSeatQuery(e.target.value);
                    setPage(0);
                  }}
                  placeholder="Find seat (e.g. W042)"
                  className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs focus:border-slate-900 focus:outline-none sm:w-44"
                />
              </div>
            </div>

            {/* Seat Grid */}
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 md:grid-cols-8">
              {pagedSeats.map((s) => {
                const isSelected = selectedSeats.includes(s.seatNo);
                const avail = s.status === "AVAILABLE";
                const held = s.status === "HELD";
                return (
                  <button
                    key={s.seatNo}
                    type="button"
                    disabled={!avail}
                    onClick={() => toggleSeat(s)}
                    title={
                      avail
                        ? `Select ${s.seatNo}`
                        : `${s.seatNo} (${s.status}${s.bookingId ? ` • ${s.bookingId.slice(0, 8)}` : ""})`
                    }
                    className={`flex min-h-[44px] flex-col items-center justify-center rounded-lg border px-1.5 py-1.5 text-xs font-semibold transition ${
                      isSelected
                        ? "border-slate-900 bg-slate-900 text-white shadow-xs"
                        : avail
                          ? "border-slate-200 bg-white text-slate-800 hover:border-blue-500 hover:bg-blue-50"
                          : held
                            ? "cursor-not-allowed border-amber-200 bg-amber-50 text-amber-800"
                            : "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400 line-through"
                    }`}
                  >
                    <span>{s.seatNo}</span>
                    <span className="text-[9px] font-normal uppercase opacity-80">
                      {isSelected ? "Picked" : avail ? "Open" : s.status}
                    </span>
                  </button>
                );
              })}
              {pagedSeats.length === 0 && (
                <div className="col-span-full rounded-xl border border-slate-200 bg-slate-50 p-6 text-center">
                  {seatsError ? (
                    <div className="mx-auto max-w-md space-y-2.5">
                      <div className="inline-flex items-center gap-1.5 rounded-full bg-red-100 px-2.5 py-1 text-xs font-semibold text-red-800">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Seat Inventory Unavailable ({seatsError.code})
                      </div>
                      <p className="text-xs text-slate-600">{seatsError.message}</p>
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => void loadSeats(corridorId)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Retry Seat Load
                        </button>
                        <button
                          type="button"
                          onClick={() => copyText(seatsError.correlationId)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100"
                        >
                          <Copy className="h-3 w-3" />
                          {seatsError.correlationId}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">No seats match the current filter.</p>
                  )}
                </div>
              )}
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-600">
                <span>
                  Page {Math.min(page + 1, totalPages)} of {totalPages} ({filteredSeats.length} slots)
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={page === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    className="rounded-lg border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
                  >
                    Prev
                  </button>
                  <button
                    type="button"
                    disabled={page + 1 >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                    className="rounded-lg border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}

            {/* Commuter Hold Form */}
            <form
              onSubmit={(e) => void handleCreateBooking(e)}
              className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 sm:flex-row sm:items-end"
            >
              <div className="flex-1">
                <label
                  htmlFor="commuter-email"
                  className="block text-xs font-medium text-slate-700"
                >
                  Commuter Email
                </label>
                <input
                  id="commuter-email"
                  type="email"
                  required
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-between gap-3 sm:justify-end">
                <div className="text-right">
                  <p className="text-xs text-slate-500">
                    {selectedSeats.length > 0 ? selectedSeats.join(", ") : "No seats selected"}
                  </p>
                  <p className="text-base font-bold text-slate-900">
                    ₹{(selectedSeats.length * SEAT_PRICE_INR).toFixed(2)}
                  </p>
                </div>

                <button
                  type="submit"
                  disabled={selectedSeats.length === 0 || actionBusy}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Ticket className="h-4 w-4" />
                  Hold Seats
                </button>
              </div>
            </form>
          </section>

          {/* RIGHT: Active Ticket Checkout, Idempotency Testing & Notifications */}
          <aside className="space-y-4 lg:col-span-5">
            {/* Lookup Booking Bar */}
            <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <h2 className="text-sm font-semibold text-slate-900">Lookup Any Booking</h2>
              <form onSubmit={(e) => void handleLookup(e)} className="mt-2 flex gap-2">
                <input
                  type="text"
                  value={lookupId}
                  onChange={(e) => setLookupId(e.target.value)}
                  placeholder="Paste bookingId UUID..."
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-slate-900 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!lookupId.trim() || actionBusy}
                  className="rounded-lg border border-slate-900 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                >
                  Load
                </button>
              </form>
            </section>

            {/* Active Ticket Panel */}
            <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-slate-900">2. Checkout &amp; Ticket Status</h2>
                {activeBooking && (
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                      activeBooking.status === "CONFIRMED"
                        ? "bg-emerald-100 text-emerald-800"
                        : activeBooking.status === "HELD"
                          ? "bg-amber-100 text-amber-800"
                          : activeBooking.status === "EXPIRED"
                            ? "bg-red-100 text-red-800"
                            : "bg-slate-200 text-slate-700"
                    }`}
                  >
                    {activeBooking.status}
                  </span>
                )}
              </div>

              {!activeBooking ? (
                <div className="mt-4 rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                  Hold seat(s) on the left or load an existing <code className="font-mono">bookingId</code> to pay, cancel, or inspect notifications.
                </div>
              ) : (
                <div className="mt-4 space-y-4">
                  <div className="space-y-2 rounded-xl bg-slate-50 p-3.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Booking ID</span>
                      <button
                        type="button"
                        onClick={() => copyText(activeBooking.bookingId)}
                        className="inline-flex items-center gap-1 font-mono font-medium text-slate-800 hover:text-blue-700"
                      >
                        {activeBooking.bookingId.slice(0, 18)}…
                        {copiedId === activeBooking.bookingId ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Corridor / Seats</span>
                      <span className="font-semibold text-slate-900">
                        Event #{activeBooking.eventId} • {activeBooking.seats.join(", ")}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Fare Total</span>
                      <span className="font-bold text-slate-900">
                        ₹{activeBooking.amount.toFixed(2)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Commuter</span>
                      <span className="text-slate-700">{activeBooking.customerEmail}</span>
                    </div>
                    {activeBooking.status === "HELD" && remainingSeconds !== null && (
                      <div className="flex items-center justify-between border-t border-slate-200 pt-2">
                        <span className="text-slate-600">Hold Countdown</span>
                        <span
                          className={`font-mono text-sm font-bold ${
                            remainingSeconds <= 5 ? "text-red-600" : "text-amber-700"
                          }`}
                        >
                          {remainingSeconds}s left
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Idempotency Key Controls */}
                  <div>
                    <div className="flex items-center justify-between">
                      <label htmlFor="idem-key" className="text-xs font-medium text-slate-700">
                        Idempotency-Key Header
                      </label>
                      <div className="flex gap-2">
                        {lastUsedIdemKey && (
                          <button
                            type="button"
                            onClick={() => setIdemKey(lastUsedIdemKey)}
                            className="text-[11px] font-medium text-blue-600 hover:underline"
                          >
                            Use Previous Key
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setIdemKey(makeIdemKey())}
                          className="text-[11px] font-medium text-slate-600 hover:underline"
                        >
                          New Key
                        </button>
                      </div>
                    </div>
                    <input
                      id="idem-key"
                      type="text"
                      value={idemKey}
                      onChange={(e) => setIdemKey(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-slate-900 focus:outline-none"
                    />
                  </div>

                  {/* Checkout Action Buttons */}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handlePay()}
                      className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                    >
                      <CreditCard className="h-4 w-4" />
                      Pay ₹{activeBooking.amount.toFixed(2)}
                    </button>

                    {lastUsedIdemKey && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handlePay(lastUsedIdemKey)}
                        className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                        title="Replay last Idempotency-Key (BR4)"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Double-Tap Replay
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={actionBusy || activeBooking.status !== "HELD"}
                      onClick={() => void handleCancel()}
                      className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-40"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Notifications History Panel */}
            <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Bell className="h-4 w-4 text-slate-700" />
                  <h2 className="text-sm font-semibold text-slate-900">3. Notification Records</h2>
                </div>
                {activeBooking && (
                  <button
                    type="button"
                    onClick={() => void loadNotifications(activeBooking.bookingId)}
                    className="text-xs font-medium text-blue-600 hover:underline"
                  >
                    Refresh
                  </button>
                )}
              </div>

              {!activeBooking ? (
                <p className="mt-2 text-xs text-slate-500">
                  Notification logs for the loaded booking appear here.
                </p>
              ) : notifications.length === 0 ? (
                <div
                  className={`mt-3 rounded-xl border p-3 text-xs ${
                    activeBooking.status === "CONFIRMED"
                      ? "border-amber-200 bg-amber-50 text-amber-900"
                      : "border-slate-200 bg-slate-50 text-slate-600"
                  }`}
                >
                  {activeBooking.status === "CONFIRMED"
                    ? "Booking is CONFIRMED, but 0 notification records were saved (best-effort notification may have failed or timed out — check service traces/logs)."
                    : "No notifications recorded for this booking yet."}
                </div>
              ) : (
                <ul className="mt-3 space-y-2">
                  {notifications.map((n) => (
                    <li
                      key={n.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs"
                    >
                      <div className="flex items-center justify-between font-semibold text-slate-800">
                        <span>{n.type}</span>
                        <span className="font-mono text-[11px] font-normal text-slate-500">
                          {n.createdAt}
                        </span>
                      </div>
                      <p className="mt-1 text-slate-600">{n.message}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>
        </div>

        {/* Bottom Strip: Live X-Correlation-Id Inspector (Strictly Non-Spoiler) */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                X-Correlation-Id Activity Strip
              </h2>
              <p className="text-xs text-slate-500">
                Copy any <code className="font-mono">X-Correlation-Id</code> below to trace requests across logs and Grafana once instrumented.
              </p>
            </div>
            {traces.length > 0 && (
              <button
                type="button"
                onClick={() => setTraces([])}
                className="self-start text-xs font-medium text-slate-500 hover:text-slate-800"
              >
                Clear
              </button>
            )}
          </div>

          {traces.length === 0 ? (
            <p className="mt-3 text-xs text-slate-400">No API calls recorded yet.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[600px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-1.5 pr-3 font-medium">Time</th>
                    <th className="py-1.5 pr-3 font-medium">Request</th>
                    <th className="py-1.5 pr-3 font-medium">Status</th>
                    <th className="py-1.5 pr-3 font-medium">Latency</th>
                    <th className="py-1.5 font-medium">X-Correlation-Id</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {traces.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50">
                      <td className="py-2 pr-3 font-mono text-slate-500">{t.time}</td>
                      <td className="py-2 pr-3 font-mono text-slate-800">
                        <span className="font-semibold">{t.method}</span> {t.path}
                      </td>
                      <td className="py-2 pr-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono font-semibold ${
                            t.status >= 200 && t.status < 300
                              ? "bg-emerald-100 text-emerald-800"
                              : t.status === 409 || t.status === 422
                                ? "bg-amber-100 text-amber-800"
                                : "bg-red-100 text-red-800"
                          }`}
                        >
                          {t.status || "ERR"}
                          {t.errorCode ? ` ${t.errorCode}` : ""}
                          {t.replayed ? " (REPLAY)" : ""}
                        </span>
                      </td>
                      <td className="py-2 pr-3 font-mono text-slate-600">{t.durationMs}ms</td>
                      <td className="py-2">
                        <button
                          type="button"
                          onClick={() => copyText(t.correlationId)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100"
                        >
                          {copiedId === t.correlationId ? (
                            <Check className="h-3 w-3 text-emerald-600" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          {t.correlationId}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
