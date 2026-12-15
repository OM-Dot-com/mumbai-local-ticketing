export type SeatStatus = "AVAILABLE" | "HELD" | "SOLD";
export type BookingStatus = "HELD" | "CONFIRMED" | "CANCELLED" | "EXPIRED";

export interface Corridor {
  id: number;
  name: string;
  route: string;
  code: string;
  accentBg: string;
  accentText: string;
  accentBorder: string;
}

export interface SeatSlot {
  seatNo: string;
  status: SeatStatus;
  bookingId: string | null;
  holdExpiresAt: string | null;
}

export interface Booking {
  bookingId: string;
  eventId: number;
  seats: string[];
  customerEmail: string;
  amount: number;
  status: BookingStatus;
  holdExpiresAt: string | null;
  paymentId: string | null;
  createdAt: string;
}

export interface NotificationRecord {
  id: number;
  bookingId: string;
  type: string;
  message: string;
  createdAt: string;
}

export interface ApiErrorBody {
  code?: string;
  message?: string;
  correlationId?: string;
  detail?: unknown;
}

export interface ServiceHealth {
  key: string;
  label: string;
  up: boolean;
  latencyMs: number;
}

export interface TraceLogEntry {
  id: string;
  time: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  correlationId: string;
  replayed?: boolean;
  errorCode?: string;
}
