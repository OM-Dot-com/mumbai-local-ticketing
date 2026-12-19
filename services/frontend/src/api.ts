import type {
  ApiErrorBody,
  Booking,
  NotificationRecord,
  SeatSlot,
  ServiceHealth,
  TraceLogEntry,
} from "./types";

export class ApiRequestError extends Error {
  status: number;
  code: string;
  correlationId: string;

  constructor(status: number, code: string, message: string, correlationId: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
    this.correlationId = correlationId;
  }
}

export type TraceRecorder = (entry: TraceLogEntry) => void;

function makeCorrelationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ui-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function requestJson<T>(
  method: string,
  path: string,
  recordTrace: TraceRecorder,
  options?: { body?: unknown; idempotencyKey?: string }
): Promise<{ data: T; correlationId: string; replayed: boolean }> {
  const clientCid = makeCorrelationId();
  const headers: Record<string, string> = {
    "X-Correlation-Id": clientCid,
  };
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options?.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }

  const started = performance.now();
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch (err) {
    const durationMs = Math.round(performance.now() - started);
    recordTrace({
      id: makeCorrelationId(),
      time: new Date().toLocaleTimeString(),
      method,
      path,
      status: 0,
      durationMs,
      correlationId: clientCid,
      errorCode: "NETWORK_ERROR",
    });
    throw new ApiRequestError(
      0,
      "NETWORK_ERROR",
      err instanceof Error ? err.message : "Service unreachable",
      clientCid
    );
  }

  const durationMs = Math.round(performance.now() - started);
  const responseCid = response.headers.get("X-Correlation-Id") || clientCid;
  const replayed = response.headers.get("Idempotent-Replayed") === "true";

  let parsed: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      const looksLikeHtml = /<!doctype|<html|<head|<body/i.test(text);
      parsed = {
        message: looksLikeHtml
          ? `Reverse proxy or upstream service returned an unexpected HTTP ${response.status} response. Please retry.`
          : text.slice(0, 280),
      };
    }
  }

  if (!response.ok) {
    const errObj = (parsed ?? {}) as ApiErrorBody;
    const code = errObj.code || `HTTP_${response.status}`;
    const rawMsg =
      errObj.message ||
      (typeof errObj.detail === "string" ? errObj.detail : `Request failed with HTTP ${response.status}`);
    const message = /<!doctype|<html/i.test(rawMsg)
      ? `Reverse proxy or upstream service returned an unexpected HTTP ${response.status} response. Please retry.`
      : rawMsg;
    const cid =
      errObj.correlationId && errObj.correlationId !== "-"
        ? errObj.correlationId
        : responseCid;
    recordTrace({
      id: makeCorrelationId(),
      time: new Date().toLocaleTimeString(),
      method,
      path,
      status: response.status,
      durationMs,
      correlationId: cid,
      errorCode: code,
    });
    throw new ApiRequestError(response.status, code, message, cid);
  }

  recordTrace({
    id: makeCorrelationId(),
    time: new Date().toLocaleTimeString(),
    method,
    path,
    status: response.status,
    durationMs,
    correlationId: responseCid,
    replayed,
  });

  return { data: parsed as T, correlationId: responseCid, replayed };
}

export async function fetchSeats(eventId: number, recordTrace: TraceRecorder): Promise<SeatSlot[]> {
  const res = await requestJson<SeatSlot[]>("GET", `/api/v1/events/${eventId}/seats`, recordTrace);
  return res.data;
}

export async function createBooking(
  payload: { eventId: number; seats: string[]; customerEmail: string },
  recordTrace: TraceRecorder
): Promise<Booking> {
  const res = await requestJson<Booking>("POST", "/api/v1/bookings", recordTrace, { body: payload });
  return res.data;
}

export async function getBooking(bookingId: string, recordTrace: TraceRecorder): Promise<Booking> {
  const res = await requestJson<Booking>(
    "GET",
    `/api/v1/bookings/${encodeURIComponent(bookingId)}`,
    recordTrace
  );
  return res.data;
}

export async function payBooking(
  bookingId: string,
  idempotencyKey: string,
  recordTrace: TraceRecorder
): Promise<{ booking: Booking; replayed: boolean; correlationId: string }> {
  const res = await requestJson<Booking>(
    "POST",
    `/api/v1/bookings/${encodeURIComponent(bookingId)}/pay`,
    recordTrace,
    { idempotencyKey }
  );
  return { booking: res.data, replayed: res.replayed, correlationId: res.correlationId };
}

export async function cancelBooking(bookingId: string, recordTrace: TraceRecorder): Promise<Booking> {
  const res = await requestJson<Booking>(
    "POST",
    `/api/v1/bookings/${encodeURIComponent(bookingId)}/cancel`,
    recordTrace
  );
  return res.data;
}

export async function expireBookings(
  recordTrace: TraceRecorder
): Promise<{ expiredCount: number }> {
  const res = await requestJson<{ expiredCount: number }>(
    "POST",
    "/api/v1/bookings/expire",
    recordTrace
  );
  return res.data;
}

export async function fetchNotifications(
  bookingId: string,
  recordTrace: TraceRecorder
): Promise<NotificationRecord[]> {
  const res = await requestJson<NotificationRecord[]>(
    "GET",
    `/api/v1/notifications/${encodeURIComponent(bookingId)}`,
    recordTrace
  );
  return res.data;
}

const HEALTH_TARGETS: Array<{ key: string; label: string; url: string }> = [
  { key: "booking", label: "Booking", url: "/health/booking" },
  { key: "seat", label: "Seat", url: "/health/seat" },
  { key: "payment", label: "Payment", url: "/health/payment" },
  { key: "notification", label: "Notify", url: "/health/notification" },
  { key: "gateway", label: "Gateway", url: "/health/gateway" },
];

export async function checkAllServicesHealth(): Promise<ServiceHealth[]> {
  return Promise.all(
    HEALTH_TARGETS.map(async (target) => {
      const started = performance.now();
      try {
        const res = await fetch(target.url, { cache: "no-store" });
        const latencyMs = Math.round(performance.now() - started);
        if (!res.ok) {
          return { key: target.key, label: target.label, up: false, latencyMs };
        }
        const json = (await res.json()) as { status?: string };
        return {
          key: target.key,
          label: target.label,
          up: json.status === "UP",
          latencyMs,
        };
      } catch {
        return {
          key: target.key,
          label: target.label,
          up: false,
          latencyMs: Math.round(performance.now() - started),
        };
      }
    })
  );
}
