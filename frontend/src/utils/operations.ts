import type { ReactNode } from "react";
import type { BranchComparisonRow } from "../components/operations/BranchComparisonTable.tsx";
import type { OperationsKpiItem } from "../components/operations/OperationsKpiGrid.tsx";
import type {
  AuthUser,
  BookingFinancialSummary,
  BookingPaymentsResponse,
  BookingSource,
  BookingStatus,
  BookingType,
  BookingsListResponse,
  CreateBookingPayload,
  CreateCustomerPayload,
  CreatePaymentPayload,
  DashboardNotificationRecord,
  PaymentMethod,
  PaymentRecord,
  PaymentStatus,
  PaymentSummaryResponse,
  PublicAvailabilityResponse,
  PublicAvailableRoom,
  PublicBranch,
  RefundPaymentPayload,
  RoomStatus,
  StaffBooking,
  StaffRoom,
  UpdateBookingPayload,
  UserRole,
} from "../types/api";
import type { StaffAvailabilityParams } from "../services/inventoryApi.ts";
import { validateAvailabilityInput } from "./availability.ts";
import {
  normalizePhoneCountryCode,
  validateContactEmail,
  validateContactFullName,
  validateContactPhone,
} from "./authValidation.ts";
import { formatInr } from "./format.ts";
import {
  PROPERTY_TIME_ZONE,
  PROPERTY_TIME_ZONE_OFFSET,
  parsePropertyDateTimeLocalToDate,
  parseValidDateKey,
} from "./propertyTime.ts";

export { PROPERTY_TIME_ZONE };

export interface LocalDayBoundaries {
  date: string;
  from: string;
  to: string;
}

export interface RoomStatusSummary {
  totalRooms: number;
  activeRooms: number;
  inactiveRooms: number;
  available: number;
  occupied: number;
  cleaning: number;
  maintenance: number;
  out_of_service: number;
}

const propertyDateKeyFormatter = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: PROPERTY_TIME_ZONE,
});

const propertyDateTimeLocalFormatter = new Intl.DateTimeFormat("en-GB", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZone: PROPERTY_TIME_ZONE,
});

const dateTimeFormatter = new Intl.DateTimeFormat("en-IN", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: PROPERTY_TIME_ZONE,
});

const dateOnlyFormatter = new Intl.DateTimeFormat("en-IN", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: PROPERTY_TIME_ZONE,
});

const timeOnlyFormatter = new Intl.DateTimeFormat("en-IN", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: PROPERTY_TIME_ZONE,
});

const occupancyPercentFormatter = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 1,
});

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function pad3(value: number): string {
  return String(value).padStart(3, "0");
}

function formatTimezoneOffset(offsetMinutesBehindUtc: number): string {
  const totalMinutes = -offsetMinutesBehindUtc;
  const sign = totalMinutes >= 0 ? "+" : "-";
  const absMinutes = Math.abs(totalMinutes);
  const hours = Math.floor(absMinutes / 60);
  const minutes = absMinutes % 60;
  return `${sign}${pad2(hours)}:${pad2(minutes)}`;
}

function formatLocalDatePart(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/**
 * Format a Date as a timezone-aware ISO-8601 timestamp preserving its local offset.
 */
export function formatLocalIsoTimestamp(date: Date): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error("Invalid Date provided for timestamp formatting.");
  }
  const datePart = formatLocalDatePart(date);
  const timePart = `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
  const msPart = date.getMilliseconds() > 0 ? `.${pad3(date.getMilliseconds())}` : "";
  const offset = formatTimezoneOffset(date.getTimezoneOffset());
  return `${datePart}T${timePart}${msPart}${offset}`;
}

/**
 * Return local calendar-day start and end ISO timestamps with local timezone offsets
 * compatible with the backend booking and payment-summary date filters.
 */
export function getLocalDayBoundaries(referenceDate: Date = new Date()): LocalDayBoundaries {
  if (!(referenceDate instanceof Date) || Number.isNaN(referenceDate.getTime())) {
    throw new Error("Invalid reference Date provided for local day boundaries.");
  }

  const year = referenceDate.getFullYear();
  const month = referenceDate.getMonth();
  const day = referenceDate.getDate();

  const dayStart = new Date(year, month, day, 0, 0, 0, 0);
  const dayEnd = new Date(year, month, day, 23, 59, 59, 999);

  return {
    date: formatLocalDatePart(dayStart),
    from: formatLocalIsoTimestamp(dayStart),
    to: formatLocalIsoTimestamp(dayEnd),
  };
}

export interface PropertyDateRangeValidation {
  valid: boolean;
  error: string | null;
}

/**
 * Return the YYYY-MM-DD calendar date in Asia/Kolkata for the given instant.
 */
export function getPropertyCurrentDateKey(referenceDate: Date = new Date()): string {
  if (!(referenceDate instanceof Date) || Number.isNaN(referenceDate.getTime())) {
    throw new Error("Invalid reference Date provided for property date key.");
  }

  const parts = propertyDateKeyFormatter.formatToParts(referenceDate);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;

  if (!year || !month || !day) {
    throw new Error("Unable to resolve Asia/Kolkata date parts.");
  }

  return `${year}-${month}-${day}`;
}

/**
 * Format an authoritative ISO-8601 timestamp into an Asia/Kolkata datetime-local string
 * (YYYY-MM-DDTHH:mm, or YYYY-MM-DDTHH:mm:ss when seconds are non-zero) without local-TZ drift.
 */
export function isoToPropertyDateTimeLocal(
  isoTimestamp: string | null | undefined
): string {
  if (typeof isoTimestamp !== "string" || !isoTimestamp.trim()) {
    return "";
  }
  const parsed = new Date(isoTimestamp.trim());
  if (Number.isNaN(parsed.getTime())) {
    return "";
  }
  const parts = propertyDateTimeLocalFormatter.formatToParts(parsed);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hour = get("hour") === "24" ? "00" : get("hour");
  const minute = get("minute");
  const second = get("second");
  if (!year || !month || !day || !hour || !minute) {
    return "";
  }
  const base = `${year}-${month}-${day}T${hour}:${minute}`;
  return second && second !== "00" ? `${base}:${second}` : base;
}

/**
 * Convert an Asia/Kolkata datetime-local string (YYYY-MM-DDTHH:mm[:ss]) or timezone-aware
 * ISO-8601 timestamp into a normalized UTC ISO-8601 string (ending in Z), or null if invalid.
 */
export function propertyDateTimeLocalToIsoUtc(rawValue: string): string | null {
  const parsed = parsePropertyDateTimeLocalToDate(rawValue);
  return parsed ? formatUtcIsoString(parsed) : null;
}

/**
 * Convert a validated YYYY-MM-DD date into the Asia/Kolkata day-start ISO timestamp.
 */
export function propertyDateToStartBound(dateStr: string): string | null {
  const validKey = parseValidDateKey(dateStr);
  return validKey ? `${validKey}T00:00:00${PROPERTY_TIME_ZONE_OFFSET}` : null;
}

/**
 * Convert a validated YYYY-MM-DD date into the Asia/Kolkata day-end ISO timestamp.
 */
export function propertyDateToEndBound(dateStr: string): string | null {
  const validKey = parseValidDateKey(dateStr);
  return validKey ? `${validKey}T23:59:59.999999${PROPERTY_TIME_ZONE_OFFSET}` : null;
}

/**
 * Convert a validated YYYY-MM-DD date into inclusive Asia/Kolkata start/end ISO bounds.
 */
export function propertyDateToIsoRange(
  dateStr: string
): { from: string; to: string } | null {
  const validKey = parseValidDateKey(dateStr);
  if (!validKey) {
    return null;
  }
  return {
    from: `${validKey}T00:00:00${PROPERTY_TIME_ZONE_OFFSET}`,
    to: `${validKey}T23:59:59.999999${PROPERTY_TIME_ZONE_OFFSET}`,
  };
}

/**
 * Validate optional check-in date bounds (YYYY-MM-DD) ensuring valid calendar dates
 * and that check_in_from is not later than check_in_to.
 */
export function validatePropertyDateRange(
  checkInFrom: string | null | undefined,
  checkInTo: string | null | undefined
): PropertyDateRangeValidation {
  const hasFrom = typeof checkInFrom === "string" && checkInFrom.trim().length > 0;
  const hasTo = typeof checkInTo === "string" && checkInTo.trim().length > 0;

  const validFrom = hasFrom ? parseValidDateKey(checkInFrom) : null;
  if (hasFrom && !validFrom) {
    return {
      valid: false,
      error: "Check-in start date must be a valid YYYY-MM-DD calendar date.",
    };
  }

  const validTo = hasTo ? parseValidDateKey(checkInTo) : null;
  if (hasTo && !validTo) {
    return {
      valid: false,
      error: "Check-in end date must be a valid YYYY-MM-DD calendar date.",
    };
  }

  if (validFrom && validTo && validFrom > validTo) {
    return {
      valid: false,
      error: "Check-in start date cannot be later than check-in end date.",
    };
  }

  return { valid: true, error: null };
}

/**
 * Summarize physical rooms by operational status while excluding inactive rooms
 * from active operational totals. Distinct from time-slot booking availability.
 */
export function summarizeRoomOperationalStatuses(
  rooms: readonly StaffRoom[]
): RoomStatusSummary {
  const summary: RoomStatusSummary = {
    totalRooms: rooms.length,
    activeRooms: 0,
    inactiveRooms: 0,
    available: 0,
    occupied: 0,
    cleaning: 0,
    maintenance: 0,
    out_of_service: 0,
  };

  for (const room of rooms) {
    if (!room.is_active) {
      summary.inactiveRooms += 1;
      continue;
    }

    summary.activeRooms += 1;
    switch (room.status) {
      case "available":
        summary.available += 1;
        break;
      case "occupied":
        summary.occupied += 1;
        break;
      case "cleaning":
        summary.cleaning += 1;
        break;
      case "maintenance":
        summary.maintenance += 1;
        break;
      case "out_of_service":
        summary.out_of_service += 1;
        break;
    }
  }

  return summary;
}

/**
 * Count active physically available rooms that currently hold at least one
 * upcoming confirmed booking slot (never marked "occupied" prior to check-in).
 */
export function countReservedAvailableRooms(rooms: readonly StaffRoom[]): number {
  let count = 0;
  for (const room of rooms) {
    if (room.is_active && room.status === "available" && Boolean(room.is_reserved)) {
      count += 1;
    }
  }
  return count;
}

export function getBookingOverallPaymentStatusLabel(
  paymentStatus: string | null | undefined
): string {
  switch (paymentStatus) {
    case "paid":
      return "Paid";
    case "partially_paid":
      return "Partially Paid";
    case "refunded":
      return "Refunded";
    case "unpaid":
      return "Unpaid";
    default:
      return "Unpaid";
  }
}

export function getBookingOverallPaymentStatusBadgeClass(
  paymentStatus: string | null | undefined
): string {
  switch (paymentStatus) {
    case "paid":
      return "badge-success";
    case "partially_paid":
      return "badge-warning";
    case "refunded":
      return "badge-neutral";
    case "unpaid":
    default:
      return "badge-gold";
  }
}

/**
 * Calculate live operational occupancy percentage (occupied / activeRooms * 100),
 * rounded to 1 decimal place and safe when activeRooms is zero.
 */
export function calculateOperationalOccupancy(
  occupiedRooms: number,
  activeRooms: number
): number {
  if (
    !Number.isFinite(occupiedRooms) ||
    !Number.isFinite(activeRooms) ||
    activeRooms <= 0 ||
    occupiedRooms <= 0
  ) {
    return 0;
  }
  const rawPercent = (occupiedRooms / activeRooms) * 100;
  return Math.min(100, Math.round(rawPercent * 10) / 10);
}

export function formatOccupancyPercent(occupancyPercent: number): string {
  if (!Number.isFinite(occupancyPercent) || occupancyPercent < 0) {
    return "0%";
  }
  return `${occupancyPercentFormatter.format(occupancyPercent)}%`;
}

export function getRoomStatusLabel(status: RoomStatus | string | null | undefined): string {
  switch (status) {
    case "available":
      return "Available";
    case "occupied":
      return "Occupied";
    case "cleaning":
      return "Cleaning";
    case "maintenance":
      return "Maintenance";
    case "out_of_service":
      return "Out of Service";
    default:
      return "Unknown";
  }
}

export function getBookingStatusLabel(
  status: BookingStatus | string | null | undefined
): string {
  switch (status) {
    case "pending":
      return "Pending";
    case "confirmed":
      return "Confirmed";
    case "checked_in":
      return "Checked In";
    case "checked_out":
      return "Checked Out";
    case "cancelled":
      return "Cancelled";
    case "no_show":
      return "No-Show";
    default:
      return "Unknown";
  }
}

export function getBookingSourceLabel(
  source: BookingSource | string | null | undefined
): string {
  switch (source) {
    case "online":
      return "Online";
    case "offline":
      return "Offline";
    case "walk_in":
      return "Walk-In";
    default:
      return "Unknown";
  }
}

export function getBookingTypeLabel(
  bookingType: BookingType | string | null | undefined
): string {
  switch (bookingType) {
    case "hourly":
      return "Hourly";
    case "full_day":
      return "Full-Day";
    default:
      return "Unknown";
  }
}

export function resolveEffectiveCancellationInitiator(booking: {
  status?: string | null;
  booking_source?: string | null;
  cancellation_initiator?: string | null;
  cancellation_reason?: string | null;
  cancelled_by_user?: { role?: string | null } | null;
  cancellation_audit?: { initiated_by?: string | null } | null;
}): "customer" | "manager" | "owner" | "system" | null {
  const explicit =
    booking.cancellation_audit?.initiated_by ?? booking.cancellation_initiator;
  if (
    explicit === "customer" ||
    explicit === "manager" ||
    explicit === "owner" ||
    explicit === "system"
  ) {
    return explicit;
  }
  if (booking.cancellation_reason?.toLowerCase().startsWith("automatically cancelled")) {
    return "system";
  }
  if (booking.cancelled_by_user?.role === "owner") {
    return "owner";
  }
  if (booking.cancelled_by_user?.role === "branch_manager") {
    return "manager";
  }
  if (booking.cancelled_by_user?.role === "customer") {
    return "customer";
  }
  if (booking.status === "cancelled") {
    return booking.booking_source === "online" ? "customer" : "system";
  }
  return null;
}

export function getCancellationInitiatorLabel(
  initiator: string | null | undefined,
  actorUser?: { full_name?: string | null; role?: string | null } | null
): string {
  if (actorUser?.full_name?.trim()) {
    const roleLabel =
      initiator === "owner" || actorUser.role === "owner"
        ? "Owner"
        : initiator === "manager" || actorUser.role === "branch_manager"
          ? "Manager"
          : "Customer";
    return `${roleLabel} (${actorUser.full_name.trim()})`;
  }
  switch (initiator) {
    case "owner":
      return "Owner";
    case "manager":
      return "Branch Manager";
    case "customer":
      return "Customer";
    case "system":
      return "Automated System";
    default:
      return "Recorded";
  }
}

export function getCancellationSourceLabel(source: string | null | undefined): string {
  switch ((source ?? "").trim().toLowerCase()) {
    case "guest_self_service":
      return "Guest Self-Service";
    case "customer_portal":
      return "Customer Portal";
    case "manager_dashboard":
      return "Manager Dashboard";
    case "owner_dashboard":
      return "Owner Dashboard";
    case "auto_unpaid_grace":
      return "30-Min Unpaid Auto-Cancel";
    case "system":
      return "Automated System";
    default:
      return source ? source.replace(/_/g, " ") : "Direct";
  }
}

export function getBookingStatusBadgeClass(
  status: BookingStatus | string | null | undefined
): string {
  switch (status) {
    case "pending":
      return "badge-warning";
    case "confirmed":
      return "badge-gold";
    case "checked_in":
      return "badge-navy";
    case "checked_out":
      return "badge-success";
    case "cancelled":
    case "no_show":
      return "badge-danger";
    default:
      return "badge-non-ac";
  }
}

function parseIsoTimestamp(isoTimestamp: string | null | undefined): Date | null {
  if (typeof isoTimestamp !== "string" || !isoTimestamp.trim()) {
    return null;
  }
  const parsed = new Date(isoTimestamp.trim());
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed;
}

/**
 * Format an ISO-8601 timestamp in the hotel property timezone (Asia/Kolkata),
 * or "—" if missing or invalid.
 */
export function formatBookingDateTime(isoTimestamp: string | null | undefined): string {
  const date = parseIsoTimestamp(isoTimestamp);
  if (!date) {
    return "—";
  }
  return dateTimeFormatter.format(date);
}

/**
 * Format duration units with appropriate hourly or full-day units.
 */
export function formatBookingDuration(
  bookingType: BookingType | string | null | undefined,
  durationUnits: number | null | undefined
): string {
  if (typeof durationUnits !== "number" || !Number.isFinite(durationUnits) || durationUnits < 1) {
    return "—";
  }
  if (bookingType === "hourly") {
    return `${durationUnits} hr${durationUnits === 1 ? "" : "s"}`;
  }
  if (bookingType === "full_day") {
    return `${durationUnits} day${durationUnits === 1 ? "" : "s"}`;
  }
  return `${durationUnits} unit${durationUnits === 1 ? "" : "s"}`;
}

/**
 * Format a check-in / check-out range in the hotel property timezone (Asia/Kolkata)
 * while highlighting same-day hourly windows cleanly.
 */
export function formatBookingTimeRange(
  checkInAt: string | null | undefined,
  checkOutAt: string | null | undefined,
  bookingType?: BookingType | string | null
): string {
  const start = parseIsoTimestamp(checkInAt);
  const end = parseIsoTimestamp(checkOutAt);
  if (!start && !end) {
    return "—";
  }
  if (!start || !end) {
    return `${start ? dateTimeFormatter.format(start) : "—"} → ${
      end ? dateTimeFormatter.format(end) : "—"
    }`;
  }

  const samePropertyDay = dateOnlyFormatter.format(start) === dateOnlyFormatter.format(end);
  if (bookingType === "hourly" && samePropertyDay) {
    return `${dateOnlyFormatter.format(start)}, ${timeOnlyFormatter.format(start)} – ${timeOnlyFormatter.format(end)}`;
  }

  return `${dateTimeFormatter.format(start)} → ${dateTimeFormatter.format(end)}`;
}

/**
 * Format a known monetary figure as INR, returning "—" when unloaded or unavailable
 * instead of fabricating zero balances.
 */
export function formatOptionalInr(amount: number | null | undefined): string {
  if (typeof amount !== "number" || !Number.isFinite(amount)) {
    return "—";
  }
  return formatInr(amount);
}

export interface OperationsRoleScope {
  role: UserRole | null;
  isOwner: boolean;
  isBranchManager: boolean;
  canSelectBranch: boolean;
  effectiveBranchId: number | null;
  missingAssignedBranch: boolean;
}

export type OperationsKpiId =
  | "operational-occupancy"
  | "today-net-collections"
  | "checked-in-stays"
  | "today-check-ins";

export interface OperationsKpiMetricsInput {
  roomSummary: RoomStatusSummary | null | undefined;
  paymentSummary: PaymentSummaryResponse | null | undefined;
  checkedInStaysCount: number | null | undefined;
  todayCheckInsCount?: number | null | undefined;
  scopeLabel?: string | null;
  icons?: Partial<Record<OperationsKpiId, ReactNode>>;
}

export interface BranchOperationalMetricsInput {
  paymentSummary?: PaymentSummaryResponse | null;
  bookingsResponse?: Pick<BookingsListResponse, "pagination"> | null;
  bookingTotal?: number | null;
}

function normalizePositiveBranchId(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    return null;
  }
  return value;
}

function formatOptionalCount(value: number | null | undefined): string | number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return "—";
  }
  return Math.trunc(value);
}

/**
 * Resolve branch scoping and selection permissions strictly from the authenticated role.
 */
export function resolveOperationsScope(
  user: AuthUser | null,
  selectedBranchId?: number | null
): OperationsRoleScope {
  if (!user) {
    return {
      role: null,
      isOwner: false,
      isBranchManager: false,
      canSelectBranch: false,
      effectiveBranchId: null,
      missingAssignedBranch: false,
    };
  }

  if (user.role === "owner") {
    return {
      role: "owner",
      isOwner: true,
      isBranchManager: false,
      canSelectBranch: true,
      effectiveBranchId: normalizePositiveBranchId(selectedBranchId),
      missingAssignedBranch: false,
    };
  }

  if (user.role === "branch_manager") {
    const assignedBranchId = normalizePositiveBranchId(user.branch_id);
    return {
      role: "branch_manager",
      isOwner: false,
      isBranchManager: true,
      canSelectBranch: false,
      effectiveBranchId: assignedBranchId,
      missingAssignedBranch: assignedBranchId === null,
    };
  }

  return {
    role: user.role,
    isOwner: false,
    isBranchManager: false,
    canSelectBranch: false,
    effectiveBranchId: null,
    missingAssignedBranch: false,
  };
}

function buildCoreOperationalKpiItems(
  input: OperationsKpiMetricsInput
): OperationsKpiItem[] {
  const { roomSummary, paymentSummary, checkedInStaysCount, scopeLabel, icons } = input;

  const occupancyValue = roomSummary
    ? formatOccupancyPercent(
        calculateOperationalOccupancy(roomSummary.occupied, roomSummary.activeRooms)
      )
    : "—";

  const occupancyDescription = roomSummary
    ? roomSummary.activeRooms > 0
      ? `${roomSummary.occupied} of ${roomSummary.activeRooms} active rooms occupied (operational status)`
      : "No active rooms configured for operational tracking"
    : "Operational room status unavailable";

  const occupancyBadgeLabel = roomSummary
    ? `${roomSummary.available} available`
    : undefined;

  const collectionsValue = paymentSummary
    ? formatOptionalInr(paymentSummary.net_collected_amount)
    : "—";

  const collectionsDescription = paymentSummary
    ? `Gross ${formatOptionalInr(paymentSummary.gross_collected_amount)} · Refunds ${formatOptionalInr(
        paymentSummary.total_refunded_amount
      )} (by payment creation date in IST)`
    : "Payment collections summary unavailable (by payment creation date)";

  const collectionsBadgeLabel = paymentSummary
    ? `${paymentSummary.total_payments} payment${paymentSummary.total_payments === 1 ? "" : "s"}`
    : undefined;

  const checkedInValue = formatOptionalCount(checkedInStaysCount);
  const checkedInDescription =
    checkedInValue === "—"
      ? "Checked-in stay count unavailable"
      : scopeLabel
        ? `Active checked-in bookings · ${scopeLabel}`
        : "Active checked-in bookings from server total";

  return [
    {
      id: "operational-occupancy",
      label: "Operational Room Occupancy",
      value: occupancyValue,
      description: occupancyDescription,
      accent: "navy",
      badgeLabel: occupancyBadgeLabel,
      badgeTone: roomSummary && roomSummary.available > 0 ? "positive" : "neutral",
      icon: icons?.["operational-occupancy"],
    },
    {
      id: "today-net-collections",
      label: "Today's Net Payment Collections",
      value: collectionsValue,
      description: collectionsDescription,
      accent: "gold",
      badgeLabel: collectionsBadgeLabel,
      badgeTone:
        paymentSummary && paymentSummary.net_collected_amount > 0 ? "positive" : "neutral",
      icon: icons?.["today-net-collections"],
    },
    {
      id: "checked-in-stays",
      label: "Currently Checked-In Stays",
      value: checkedInValue,
      description: checkedInDescription,
      accent: "default",
      badgeLabel: checkedInValue === "—" ? undefined : "Live bookings",
      badgeTone: "neutral",
      icon: icons?.["checked-in-stays"],
    },
  ];
}

/**
 * Build the 3-column Owner KPI cards from live operational, payment, and server booking counts.
 */
export function buildOwnerOperationsKpis(
  input: OperationsKpiMetricsInput
): OperationsKpiItem[] {
  return buildCoreOperationalKpiItems(input);
}

/**
 * Build the 4-column Branch Manager KPI cards including today's scheduled check-ins in IST.
 */
export function buildBranchManagerOperationsKpis(
  input: OperationsKpiMetricsInput
): OperationsKpiItem[] {
  const { todayCheckInsCount, scopeLabel, icons } = input;
  const checkInsValue = formatOptionalCount(todayCheckInsCount);

  return [
    ...buildCoreOperationalKpiItems(input),
    {
      id: "today-check-ins",
      label: "Scheduled Check-Ins Today",
      value: checkInsValue,
      description:
        checkInsValue === "—"
          ? "Today's scheduled check-in count unavailable"
          : scopeLabel
            ? `Pending & confirmed check-ins today (IST) · ${scopeLabel}`
            : "Pending & confirmed check-ins today (IST)",
      accent: "default",
      badgeLabel: checkInsValue === "—" ? undefined : "Asia/Kolkata",
      badgeTone: "neutral",
      icon: icons?.["today-check-ins"],
    },
  ];
}

/**
 * Assemble Owner branch comparison rows strictly for active branches, preserving null ("—")
 * for any missing room, payment, or server-total booking metrics.
 */
export function buildBranchComparisonRows(
  branches: readonly PublicBranch[],
  rooms: readonly StaffRoom[] | null | undefined,
  branchMetricsById: Readonly<Record<number, BranchOperationalMetricsInput>> = {}
): BranchComparisonRow[] {
  const hasRoomsLoaded = Array.isArray(rooms);
  const roomsByBranch = new Map<number, StaffRoom[]>();

  if (hasRoomsLoaded) {
    for (const room of rooms) {
      const existing = roomsByBranch.get(room.branch_id);
      if (existing) {
        existing.push(room);
      } else {
        roomsByBranch.set(room.branch_id, [room]);
      }
    }
  }

  return branches.map((branch) => {
    const branchRooms = hasRoomsLoaded ? roomsByBranch.get(branch.id) ?? [] : null;
    const roomSummary = branchRooms ? summarizeRoomOperationalStatuses(branchRooms) : null;
    const metrics = branchMetricsById[branch.id];

    const todayRevenue =
      metrics?.paymentSummary &&
      typeof metrics.paymentSummary.net_collected_amount === "number" &&
      Number.isFinite(metrics.paymentSummary.net_collected_amount)
        ? metrics.paymentSummary.net_collected_amount
        : null;

    let bookingCount: number | null = null;
    if (typeof metrics?.bookingTotal === "number" && Number.isFinite(metrics.bookingTotal)) {
      bookingCount = Math.max(0, Math.trunc(metrics.bookingTotal));
    } else if (
      metrics?.bookingsResponse?.pagination &&
      typeof metrics.bookingsResponse.pagination.total === "number" &&
      Number.isFinite(metrics.bookingsResponse.pagination.total)
    ) {
      bookingCount = Math.max(0, Math.trunc(metrics.bookingsResponse.pagination.total));
    }

    return {
      branchId: branch.id,
      branchName: branch.name,
      branchCode: branch.code,
      city: branch.city,
      activeRooms: roomSummary ? roomSummary.activeRooms : null,
      occupiedRooms: roomSummary ? roomSummary.occupied : null,
      availableRooms: roomSummary ? roomSummary.available : null,
      cleaningRooms: roomSummary ? roomSummary.cleaning : null,
      maintenanceRooms: roomSummary ? roomSummary.maintenance : null,
      occupancyPercent: roomSummary
        ? calculateOperationalOccupancy(roomSummary.occupied, roomSummary.activeRooms)
        : null,
      todayRevenue,
      bookingCount,
    };
  });
}

export type ManualRoomStatusTarget = Exclude<RoomStatus, "occupied">;

export const MANUAL_ROOM_STATUS_TARGETS: readonly ManualRoomStatusTarget[] = [
  "available",
  "cleaning",
  "maintenance",
  "out_of_service",
];

export interface RoomStatusActionDescriptor {
  targetStatus: ManualRoomStatusTarget;
  label: string;
  requiresConfirmation: boolean;
  isCleaningCompletion: boolean;
}

/**
 * Type guard checking whether a status is one of the 4 staff-selectable operational statuses
 * (never "occupied", which is managed exclusively by booking check-in).
 */
export function isManualRoomStatusTarget(
  status: RoomStatus | string | null | undefined
): status is ManualRoomStatusTarget {
  return (
    status === "available" ||
    status === "cleaning" ||
    status === "maintenance" ||
    status === "out_of_service"
  );
}

/**
 * Determine whether a room's operational status can be updated manually by staff.
 * Rooms currently marked "occupied" or with unknown status cannot be manually transitioned.
 */
export function canManuallyUpdateRoomStatus(
  roomOrStatus: Pick<StaffRoom, "status"> | RoomStatus | string | null | undefined
): boolean {
  const status =
    typeof roomOrStatus === "object" && roomOrStatus !== null
      ? roomOrStatus.status
      : roomOrStatus;
  return isManualRoomStatusTarget(status);
}

/**
 * Return allowed manual target statuses for a room, excluding "occupied" and its current status.
 */
export function getAllowedManualRoomStatusTargets(
  roomOrStatus: Pick<StaffRoom, "status"> | RoomStatus | string | null | undefined
): ManualRoomStatusTarget[] {
  const status =
    typeof roomOrStatus === "object" && roomOrStatus !== null
      ? roomOrStatus.status
      : roomOrStatus;
  if (!isManualRoomStatusTarget(status)) {
    return [];
  }
  return MANUAL_ROOM_STATUS_TARGETS.filter((target) => target !== status);
}

/**
 * Return true when completing cleaning (cleaning -> available) applies to this room.
 */
export function canCompleteRoomCleaning(
  roomOrStatus: Pick<StaffRoom, "status"> | RoomStatus | string | null | undefined
): boolean {
  const status =
    typeof roomOrStatus === "object" && roomOrStatus !== null
      ? roomOrStatus.status
      : roomOrStatus;
  return status === "cleaning";
}

/**
 * Return true when setting a target status takes a room out of sellable inventory
 * and warrants staff confirmation.
 */
export function doesRoomStatusTransitionRequireConfirmation(
  targetStatus: RoomStatus | string | null | undefined
): boolean {
  return targetStatus === "maintenance" || targetStatus === "out_of_service";
}

/**
 * Return the primary quick status action descriptor for a room (cleaning -> available),
 * or null when no one-click transition applies.
 */
export function getPrimaryRoomStatusAction(
  roomOrStatus: Pick<StaffRoom, "status"> | RoomStatus | string | null | undefined
): RoomStatusActionDescriptor | null {
  if (!canCompleteRoomCleaning(roomOrStatus)) {
    return null;
  }
  return {
    targetStatus: "available",
    label: "Complete Cleaning",
    requiresConfirmation: false,
    isCleaningCompletion: true,
  };
}

/**
 * Explain why a booking cannot be checked in right now, or return null when eligible.
 * Requires booking status "confirmed" and assigned room operational status "available".
 */
export function getCheckInBlockReason(
  booking: Pick<StaffBooking, "status" | "room"> | null | undefined
): string | null {
  if (!booking) {
    return "Booking details are unavailable.";
  }

  if (booking.status !== "confirmed") {
    switch (booking.status) {
      case "pending":
        return "Booking must be confirmed before checking in.";
      case "checked_in":
        return "Guest is already checked in.";
      case "checked_out":
        return "Checked-out bookings cannot be checked in again.";
      case "cancelled":
      case "no_show":
        return `${getBookingStatusLabel(booking.status)} bookings cannot be checked in.`;
      default:
        return "Booking must be confirmed before checking in.";
    }
  }

  if (!booking.room) {
    return "Assigned room status is unavailable; refresh before checking in.";
  }

  switch (booking.room.status) {
    case "available":
      return null;
    case "cleaning":
      return "Room is currently cleaning. Complete housekeeping before checking in.";
    case "occupied":
      return "Room is currently occupied by an active checked-in stay.";
    case "maintenance":
      return "Room is under maintenance and cannot accept check-ins.";
    case "out_of_service":
      return "Room is out of service and cannot accept check-ins.";
    default:
      return "Assigned room must be operationally available before checking in.";
  }
}

/**
 * Return true when a booking is eligible for front-desk check-in ("confirmed" + "available" room).
 */
export function canCheckInBooking(
  booking: Pick<StaffBooking, "status" | "room"> | null | undefined
): boolean {
  return getCheckInBlockReason(booking) === null;
}

/**
 * Explain why a booking cannot be checked out right now, or return null when eligible.
 * Requires booking status "checked_in".
 */
export function getCheckOutBlockReason(
  booking: Pick<StaffBooking, "status"> | null | undefined
): string | null {
  if (!booking) {
    return "Booking details are unavailable.";
  }

  if (booking.status === "checked_in") {
    return null;
  }

  switch (booking.status) {
    case "pending":
    case "confirmed":
      return "Only checked-in stays can be checked out.";
    case "checked_out":
      return "Guest is already checked out.";
    case "cancelled":
    case "no_show":
      return `${getBookingStatusLabel(booking.status)} bookings cannot be checked out.`;
    default:
      return "Booking must be checked in before checking out.";
  }
}

/**
 * Return true when a booking is eligible for front-desk check-out ("checked_in").
 */
export function canCheckOutBooking(
  booking: Pick<StaffBooking, "status"> | null | undefined
): boolean {
  return getCheckOutBlockReason(booking) === null;
}

const MAX_CURRENCY_PAISE = 9_999_999_999; // INR 99,999,999.99 backend limit

function formatUtcIsoString(date: Date): string {
  return date.toISOString().replace(/\.000Z$/, "Z");
}

function isSupportedBookingType(value: unknown): value is BookingType {
  return value === "hourly" || value === "full_day";
}

/* -------------------------------------------------------------------------- */
/* Day 10 Phase 5C Step 4: Payment Metadata, Validation, Refunds & Receipts   */
/* -------------------------------------------------------------------------- */

export const MAX_INR_CURRENCY_AMOUNT = 99_999_999.99;
export const MAX_TRANSACTION_REFERENCE_LENGTH = 100;

export const SUPPORTED_PAYMENT_METHODS: readonly PaymentMethod[] = [
  "cash",
  "upi",
  "card",
  "bank_transfer",
  "wallet",
];

export const SUPPORTED_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  "pending",
  "completed",
  "failed",
  "partially_refunded",
  "refunded",
];

const DISALLOWED_BOOKING_PAYMENT_STATUSES: ReadonlySet<string> = new Set([
  "cancelled",
  "no_show",
]);

const VALID_BOOKING_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "confirmed",
  "checked_in",
  "checked_out",
  "cancelled",
  "no_show",
]);

const SUCCESSFUL_PAYMENT_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "partially_refunded",
  "refunded",
]);

const REFUNDABLE_PAYMENT_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "partially_refunded",
]);

const STRICT_POSITIVE_INR_PATTERN = /^(\d+)(?:\.(\d+))?$/;

export function isSupportedPaymentMethod(method: unknown): method is PaymentMethod {
  return typeof method === "string" && (SUPPORTED_PAYMENT_METHODS as readonly string[]).includes(method);
}

export function isSupportedPaymentStatus(status: unknown): status is PaymentStatus {
  return typeof status === "string" && (SUPPORTED_PAYMENT_STATUSES as readonly string[]).includes(status);
}

export function getPaymentMethodLabel(
  method: PaymentMethod | string | null | undefined
): string {
  switch (method) {
    case "cash":
      return "Cash";
    case "upi":
      return "UPI";
    case "card":
      return "Card";
    case "bank_transfer":
      return "Bank Transfer";
    case "netbanking":
      return "NetBanking";
    case "wallet":
      return "Wallet";
    default:
      return "Unknown";
  }
}

export function getPaymentStatusLabel(
  status: PaymentStatus | string | null | undefined
): string {
  switch (status) {
    case "pending":
      return "Pending";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "partially_refunded":
      return "Partially Refunded";
    case "refunded":
      return "Refunded";
    default:
      return "Unknown";
  }
}

export function getPaymentStatusBadgeClass(
  status: PaymentStatus | string | null | undefined
): string {
  switch (status) {
    case "pending":
      return "badge-warning";
    case "completed":
      return "badge-success";
    case "failed":
      return "badge-danger";
    case "partially_refunded":
      return "badge-gold";
    case "refunded":
      return "badge-navy";
    default:
      return "badge-neutral";
  }
}

export interface PaymentMethodMetadata {
  value: PaymentMethod | null;
  label: string;
  supported: boolean;
}

export interface PaymentStatusMetadata {
  value: PaymentStatus | null;
  label: string;
  badgeClass: string;
  supported: boolean;
  countsTowardPaid: boolean;
  refundable: boolean;
}

export function getPaymentMethodMeta(
  method: PaymentMethod | string | null | undefined
): PaymentMethodMetadata {
  const supported = isSupportedPaymentMethod(method);
  return {
    value: supported ? method : null,
    label: getPaymentMethodLabel(method),
    supported,
  };
}

export function getPaymentStatusMeta(
  status: PaymentStatus | string | null | undefined
): PaymentStatusMetadata {
  const supported = isSupportedPaymentStatus(status);
  return {
    value: supported ? status : null,
    label: getPaymentStatusLabel(status),
    badgeClass: getPaymentStatusBadgeClass(status),
    supported,
    countsTowardPaid: supported && SUCCESSFUL_PAYMENT_STATUSES.has(status),
    refundable: supported && REFUNDABLE_PAYMENT_STATUSES.has(status),
  };
}

/**
 * Convert an authoritative API numeric or string monetary amount into non-negative integer paise.
 * Avoids floating-point drift on serialized Decimal fields (e.g. 1799.98), returning null if invalid.
 */
function parseApiMoneyToPaise(value: unknown, allowZero = true): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) {
      return null;
    }
    if (!allowZero && value <= 0) {
      return null;
    }
    const scaled = value * 100;
    const rounded = Math.round(scaled);
    if (Math.abs(scaled - rounded) > 1e-4) {
      return null;
    }
    if (!Number.isSafeInteger(rounded) || rounded > MAX_CURRENCY_PAISE) {
      return null;
    }
    return rounded;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    const match = STRICT_POSITIVE_INR_PATTERN.exec(trimmed);
    if (!match || (match[2]?.length ?? 0) > 2) {
      return null;
    }
    const paise = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
    if (!Number.isSafeInteger(paise) || paise > MAX_CURRENCY_PAISE) {
      return null;
    }
    if (!allowZero && paise <= 0) {
      return null;
    }
    return paise;
  }

  return null;
}

export function paiseToInrAmount(paise: number): number {
  return Math.round(paise) / 100;
}

export interface ParsedInrInputResult {
  paise: number | null;
  amount: number | null;
  error: string | null;
}

/**
 * Strictly parse user-entered INR amounts (string or number) into integer paise without silent rounding.
 * Enforces positive values (> 0), at most 2 decimal places, and max INR 99,999,999.99.
 */
export function parseInrInputToPaise(
  value: unknown,
  fieldLabel = "Amount"
): ParsedInrInputResult {
  if (value === null || value === undefined || typeof value === "boolean") {
    return { paise: null, amount: null, error: `${fieldLabel} is required.` };
  }

  let normalizedStr: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return {
        paise: null,
        amount: null,
        error: `${fieldLabel} must be a valid finite number.`,
      };
    }
    if (value <= 0) {
      return {
        paise: null,
        amount: null,
        error: `${fieldLabel} must be greater than ₹0.00.`,
      };
    }
    normalizedStr = String(value);
  } else if (typeof value === "string") {
    normalizedStr = value.trim();
    if (!normalizedStr) {
      return { paise: null, amount: null, error: `${fieldLabel} is required.` };
    }
    if (normalizedStr.startsWith("-")) {
      return {
        paise: null,
        amount: null,
        error: `${fieldLabel} must be greater than ₹0.00.`,
      };
    }
  } else {
    return {
      paise: null,
      amount: null,
      error: `${fieldLabel} must be a valid INR amount.`,
    };
  }

  const match = STRICT_POSITIVE_INR_PATTERN.exec(normalizedStr);
  if (!match) {
    return {
      paise: null,
      amount: null,
      error: `${fieldLabel} must be a positive numeric amount with at most 2 decimal places.`,
    };
  }

  const wholePart = match[1];
  const fracPart = match[2] ?? "";
  if (fracPart.length > 2) {
    return {
      paise: null,
      amount: null,
      error: `${fieldLabel} must have at most 2 decimal places.`,
    };
  }

  const paddedFrac = fracPart.padEnd(2, "0");
  const paise = Number(wholePart) * 100 + Number(paddedFrac);
  if (!Number.isSafeInteger(paise) || paise > MAX_CURRENCY_PAISE) {
    return {
      paise: null,
      amount: null,
      error: `${fieldLabel} must not exceed ₹99,999,999.99.`,
    };
  }

  if (paise <= 0) {
    return {
      paise: null,
      amount: null,
      error: `${fieldLabel} must be greater than ₹0.00.`,
    };
  }

  return {
    paise,
    amount: paiseToInrAmount(paise),
    error: null,
  };
}

/**
 * Explain why recording a new payment against a booking is blocked, or return null if eligible.
 * Mirrors backend POST /api/payments rules (blocked for cancelled/no_show or zero remaining balance).
 */
export function getCollectBookingPaymentBlockReason(
  booking: Partial<StaffBooking> | null | undefined,
  financialSummary?: Partial<BookingFinancialSummary> | null
): string | null {
  if (!booking || typeof booking !== "object") {
    return "Booking details are unavailable.";
  }

  if (typeof booking.status !== "string" || !VALID_BOOKING_STATUSES.has(booking.status)) {
    return "Booking status is invalid or unavailable for payments.";
  }

  if (DISALLOWED_BOOKING_PAYMENT_STATUSES.has(booking.status)) {
    return `Cannot record payment for a ${getBookingStatusLabel(booking.status).toLowerCase()} booking.`;
  }

  if (financialSummary && typeof financialSummary === "object") {
    if (
      typeof booking.id === "number" &&
      typeof financialSummary.booking_id === "number" &&
      financialSummary.booking_id !== booking.id
    ) {
      return "Financial summary does not match the selected booking.";
    }
    if (financialSummary.outstanding_balance !== undefined) {
      const outstandingPaise = parseApiMoneyToPaise(financialSummary.outstanding_balance, true);
      if (outstandingPaise === null) {
        return "Booking outstanding balance is unavailable.";
      }
      if (outstandingPaise <= 0) {
        return "Booking balance is already settled.";
      }
      return null;
    }
  }

  if (booking.total_amount !== undefined) {
    const totalPaise = parseApiMoneyToPaise(booking.total_amount, true);
    if (totalPaise === null || totalPaise <= 0) {
      return "Booking has no collectable balance.";
    }
  }

  return null;
}

export function canCollectBookingPayment(
  booking: Partial<StaffBooking> | null | undefined,
  financialSummary?: Partial<BookingFinancialSummary> | null
): boolean {
  return getCollectBookingPaymentBlockReason(booking, financialSummary) === null;
}

/**
 * Explain why a payment cannot be marked completed, or return null when eligible.
 * Mirrors backend PATCH /api/payments/:id/status (pending only; blocks cancelled/no_show bookings and overpayments).
 */
export function getCompletePendingPaymentBlockReason(
  payment: Partial<PaymentRecord> | null | undefined,
  booking?: Partial<StaffBooking> | null,
  outstandingBalance?: number | null
): string | null {
  if (!payment || typeof payment !== "object") {
    return "Payment details are unavailable.";
  }

  if (payment.status !== "pending") {
    return `Only pending payments can be marked completed (current status: ${getPaymentStatusLabel(
      payment.status
    )}).`;
  }

  const paymentPaise = parseApiMoneyToPaise(payment.amount, false);
  if (paymentPaise === null) {
    return "Payment amount is invalid.";
  }

  if (booking && typeof booking === "object") {
    if (
      typeof payment.booking_id === "number" &&
      typeof booking.id === "number" &&
      payment.booking_id !== booking.id
    ) {
      return "Payment does not belong to the selected booking.";
    }
    if (typeof booking.status !== "string" || !VALID_BOOKING_STATUSES.has(booking.status)) {
      return "Associated booking status is invalid.";
    }
    if (DISALLOWED_BOOKING_PAYMENT_STATUSES.has(booking.status)) {
      return `Cannot complete payment for a ${getBookingStatusLabel(booking.status).toLowerCase()} booking.`;
    }
  }

  if (outstandingBalance !== undefined && outstandingBalance !== null) {
    const outstandingPaise = parseApiMoneyToPaise(outstandingBalance, true);
    if (outstandingPaise === null) {
      return "Outstanding booking balance is invalid.";
    }
    if (paymentPaise > outstandingPaise) {
      return `Payment amount (${formatInr(paiseToInrAmount(paymentPaise))}) exceeds outstanding balance (${formatInr(paiseToInrAmount(outstandingPaise))}).`;
    }
  }

  return null;
}

export function canCompletePendingPayment(
  payment: Partial<PaymentRecord> | null | undefined,
  booking?: Partial<StaffBooking> | null,
  outstandingBalance?: number | null
): boolean {
  return getCompletePendingPaymentBlockReason(payment, booking, outstandingBalance) === null;
}

/**
 * Return true when a payment is in "pending" status and can transition to "failed".
 */
export function canFailPendingPayment(
  payment: Partial<PaymentRecord> | null | undefined
): boolean {
  return Boolean(payment && typeof payment === "object" && payment.status === "pending");
}

function getRemainingRefundablePaise(
  payment: Partial<PaymentRecord> | null | undefined
): number | null {
  if (!payment || typeof payment !== "object") {
    return null;
  }
  const amountPaise = parseApiMoneyToPaise(payment.amount, false);
  const refundedPaise = parseApiMoneyToPaise(payment.refunded_amount ?? 0, true);
  if (amountPaise === null || refundedPaise === null || refundedPaise > amountPaise) {
    return null;
  }
  const computedRemaining = amountPaise - refundedPaise;
  if (payment.refundable_amount !== undefined) {
    const reportedRemaining = parseApiMoneyToPaise(payment.refundable_amount, true);
    if (reportedRemaining === null) {
      return null;
    }
    return Math.min(computedRemaining, reportedRemaining);
  }
  return computedRemaining;
}

export function getRemainingRefundableAmount(
  payment: Partial<PaymentRecord> | null | undefined
): number {
  const remainingPaise = getRemainingRefundablePaise(payment);
  return remainingPaise !== null && remainingPaise > 0 ? paiseToInrAmount(remainingPaise) : 0;
}

/**
 * Explain why a payment cannot be refunded right now, or return null when eligible.
 * Mirrors backend POST /api/payments/:id/refund (completed or partially_refunded with remaining refundable > 0).
 */
export function getRefundBlockReason(
  payment: Partial<PaymentRecord> | null | undefined
): string | null {
  if (!payment || typeof payment !== "object") {
    return "Payment details are unavailable.";
  }

  if (typeof payment.status !== "string" || !REFUNDABLE_PAYMENT_STATUSES.has(payment.status)) {
    return `Only completed or partially refunded payments can be refunded (current status: ${getPaymentStatusLabel(
      payment.status
    )}).`;
  }

  const remainingPaise = getRemainingRefundablePaise(payment);
  if (remainingPaise === null) {
    return "Payment refund balance metadata is invalid.";
  }
  if (remainingPaise <= 0) {
    return "No refundable balance remains on this payment.";
  }

  return null;
}

export function canRefundPayment(
  payment: Partial<PaymentRecord> | null | undefined
): boolean {
  return getRefundBlockReason(payment) === null;
}

export interface TextFieldValidationResult<T = string | null> {
  valid: boolean;
  value: T;
  error: string | null;
}

export function validateTransactionReference(
  rawReference: unknown
): TextFieldValidationResult<string | null> {
  if (rawReference === null || rawReference === undefined) {
    return { valid: true, value: null, error: null };
  }
  if (typeof rawReference !== "string") {
    return {
      valid: false,
      value: null,
      error: "Transaction reference must be text.",
    };
  }
  const cleaned = rawReference.trim();
  if (!cleaned) {
    return { valid: true, value: null, error: null };
  }
  if (cleaned.length > MAX_TRANSACTION_REFERENCE_LENGTH) {
    return {
      valid: false,
      value: null,
      error: `Transaction reference must not exceed ${MAX_TRANSACTION_REFERENCE_LENGTH} characters.`,
    };
  }
  return { valid: true, value: cleaned, error: null };
}

export function validatePaymentNotes(
  rawNotes: unknown
): TextFieldValidationResult<string | null> {
  if (rawNotes === null || rawNotes === undefined) {
    return { valid: true, value: null, error: null };
  }
  if (typeof rawNotes !== "string") {
    return {
      valid: false,
      value: null,
      error: "Payment notes must be text.",
    };
  }
  const cleaned = rawNotes.trim();
  return {
    valid: true,
    value: cleaned ? cleaned : null,
    error: null,
  };
}

export function validateRefundReason(
  rawReason: unknown,
  options?: { allowBlankAsOmitted?: boolean }
): TextFieldValidationResult<string | undefined> {
  const allowBlankAsOmitted = options?.allowBlankAsOmitted ?? true;
  if (rawReason === null || rawReason === undefined) {
    return { valid: true, value: undefined, error: null };
  }
  if (typeof rawReason !== "string") {
    return {
      valid: false,
      value: undefined,
      error: "Refund reason must be text.",
    };
  }
  const cleaned = rawReason.trim();
  if (!cleaned) {
    if (allowBlankAsOmitted) {
      return { valid: true, value: undefined, error: null };
    }
    return {
      valid: false,
      value: undefined,
      error: "Refund reason must be non-empty when provided.",
    };
  }
  return { valid: true, value: cleaned, error: null };
}

export interface PaymentCreationValidationResult {
  valid: boolean;
  error: string | null;
  amountPaise: number | null;
  remainingBalanceAfterPayment: number | null;
  payload: CreatePaymentPayload | null;
}

export function validatePaymentCreationInput(params: {
  booking: Partial<StaffBooking> | null | undefined;
  financialSummary?: Partial<BookingFinancialSummary> | null;
  amountInput: unknown;
  paymentMethod: unknown;
  status?: unknown;
  transactionReference?: unknown;
  notes?: unknown;
}): PaymentCreationValidationResult {
  const {
    booking,
    financialSummary = null,
    amountInput,
    paymentMethod,
    status = "completed",
    transactionReference = null,
    notes = null,
  } = params;

  const eligibilityError = getCollectBookingPaymentBlockReason(booking, financialSummary);
  if (eligibilityError || !booking || typeof booking.id !== "number" || !Number.isSafeInteger(booking.id) || booking.id < 1) {
    return {
      valid: false,
      error: eligibilityError ?? "Booking identifier is invalid.",
      amountPaise: null,
      remainingBalanceAfterPayment: null,
      payload: null,
    };
  }

  if (!isSupportedPaymentMethod(paymentMethod)) {
    return {
      valid: false,
      error: "Select a supported payment method (Cash, UPI, Card, Bank Transfer, or Wallet).",
      amountPaise: null,
      remainingBalanceAfterPayment: null,
      payload: null,
    };
  }

  if (status !== "pending" && status !== "completed") {
    return {
      valid: false,
      error: "Payment creation status must be Pending or Completed.",
      amountPaise: null,
      remainingBalanceAfterPayment: null,
      payload: null,
    };
  }

  const parsedAmount = parseInrInputToPaise(amountInput, "Payment amount");
  if (parsedAmount.paise === null || parsedAmount.amount === null) {
    return {
      valid: false,
      error: parsedAmount.error ?? "Invalid payment amount.",
      amountPaise: null,
      remainingBalanceAfterPayment: null,
      payload: null,
    };
  }

  const authoritativeBalanceSource =
    financialSummary?.outstanding_balance !== undefined
      ? financialSummary.outstanding_balance
      : booking.total_amount;
  const maxBalancePaise = parseApiMoneyToPaise(authoritativeBalanceSource, true);
  if (maxBalancePaise === null) {
    return {
      valid: false,
      error: "Authoritative booking balance is unavailable.",
      amountPaise: null,
      remainingBalanceAfterPayment: null,
      payload: null,
    };
  }

  if (parsedAmount.paise > maxBalancePaise) {
    return {
      valid: false,
      error: `Payment amount (${formatInr(parsedAmount.amount)}) exceeds outstanding booking balance (${formatInr(
        paiseToInrAmount(maxBalancePaise)
      )}).`,
      amountPaise: null,
      remainingBalanceAfterPayment: null,
      payload: null,
    };
  }

  const refValidation = validateTransactionReference(transactionReference);
  if (!refValidation.valid) {
    return {
      valid: false,
      error: refValidation.error,
      amountPaise: null,
      remainingBalanceAfterPayment: null,
      payload: null,
    };
  }

  const notesValidation = validatePaymentNotes(notes);
  if (!notesValidation.valid) {
    return {
      valid: false,
      error: notesValidation.error,
      amountPaise: null,
      remainingBalanceAfterPayment: null,
      payload: null,
    };
  }

  // Pending payments do not reduce the settled outstanding balance immediately.
  const remainingPaise =
    status === "completed" ? Math.max(0, maxBalancePaise - parsedAmount.paise) : maxBalancePaise;

  const payload: CreatePaymentPayload = {
    booking_id: booking.id,
    amount: parsedAmount.amount,
    payment_method: paymentMethod,
    currency: "INR",
    status,
    ...(refValidation.value !== null ? { transaction_reference: refValidation.value } : {}),
    ...(notesValidation.value !== null ? { notes: notesValidation.value } : {}),
  };

  return {
    valid: true,
    error: null,
    amountPaise: parsedAmount.paise,
    remainingBalanceAfterPayment: paiseToInrAmount(remainingPaise),
    payload,
  };
}

export interface PaymentRefundValidationResult {
  valid: boolean;
  error: string | null;
  refundAmountPaise: number | null;
  remainingRefundableAfterRefund: number | null;
  resultingStatus: "partially_refunded" | "refunded" | null;
  payload: RefundPaymentPayload | null;
}

export function validatePaymentRefundInput(params: {
  payment: Partial<PaymentRecord> | null | undefined;
  refundAmountInput: unknown;
  refundReason?: unknown;
}): PaymentRefundValidationResult {
  const { payment, refundAmountInput, refundReason } = params;

  const blockReason = getRefundBlockReason(payment);
  if (blockReason || !payment) {
    return {
      valid: false,
      error: blockReason ?? "Payment details are unavailable.",
      refundAmountPaise: null,
      remainingRefundableAfterRefund: null,
      resultingStatus: null,
      payload: null,
    };
  }

  const parsedRefund = parseInrInputToPaise(refundAmountInput, "Refund amount");
  if (parsedRefund.paise === null || parsedRefund.amount === null) {
    return {
      valid: false,
      error: parsedRefund.error ?? "Invalid refund amount.",
      refundAmountPaise: null,
      remainingRefundableAfterRefund: null,
      resultingStatus: null,
      payload: null,
    };
  }

  const remainingRefundablePaise = getRemainingRefundablePaise(payment);
  if (remainingRefundablePaise === null || remainingRefundablePaise <= 0) {
    return {
      valid: false,
      error: "No refundable balance remains on this payment.",
      refundAmountPaise: null,
      remainingRefundableAfterRefund: null,
      resultingStatus: null,
      payload: null,
    };
  }

  if (parsedRefund.paise > remainingRefundablePaise) {
    return {
      valid: false,
      error: `Refund amount (${formatInr(parsedRefund.amount)}) exceeds remaining refundable amount (${formatInr(
        paiseToInrAmount(remainingRefundablePaise)
      )}).`,
      refundAmountPaise: null,
      remainingRefundableAfterRefund: null,
      resultingStatus: null,
      payload: null,
    };
  }

  const reasonValidation = validateRefundReason(refundReason, { allowBlankAsOmitted: true });
  if (!reasonValidation.valid) {
    return {
      valid: false,
      error: reasonValidation.error,
      refundAmountPaise: null,
      remainingRefundableAfterRefund: null,
      resultingStatus: null,
      payload: null,
    };
  }

  const nextRemainingPaise = remainingRefundablePaise - parsedRefund.paise;
  const resultingStatus = nextRemainingPaise === 0 ? "refunded" : "partially_refunded";

  const payload: RefundPaymentPayload = {
    refund_amount: parsedRefund.amount,
    ...(reasonValidation.value !== undefined ? { refund_reason: reasonValidation.value } : {}),
  };

  return {
    valid: true,
    error: null,
    refundAmountPaise: parsedRefund.paise,
    remainingRefundableAfterRefund: paiseToInrAmount(nextRemainingPaise),
    resultingStatus,
    payload,
  };
}

export function calculateRemainingBalanceAfterPayment(
  outstandingBalance: unknown,
  paymentAmountInput: unknown
): { remainingBalance: number | null; remainingPaise: number | null; settlesFullBalance: boolean } {
  const outstandingPaise = parseApiMoneyToPaise(outstandingBalance, true);
  if (outstandingPaise === null) {
    return { remainingBalance: null, remainingPaise: null, settlesFullBalance: false };
  }
  const parsedPayment = parseInrInputToPaise(paymentAmountInput, "Payment amount");
  if (parsedPayment.paise === null || parsedPayment.paise > outstandingPaise) {
    return { remainingBalance: null, remainingPaise: null, settlesFullBalance: false };
  }
  const remainingPaise = Math.max(0, outstandingPaise - parsedPayment.paise);
  return {
    remainingBalance: paiseToInrAmount(remainingPaise),
    remainingPaise,
    settlesFullBalance: remainingPaise === 0,
  };
}

/**
 * Compute booking balance breakdown in integer paise mirroring backend availability.compute_booking_balance().
 * Pending and failed payments do not reduce outstanding_balance.
 */
export function calculateBookingBalanceFromPayments(
  bookingTotal: unknown,
  payments: readonly Partial<PaymentRecord>[]
): {
  bookingTotal: number;
  paidAmount: number;
  refundedAmount: number;
  outstandingBalance: number;
} | null {
  const bookingTotalPaise = parseApiMoneyToPaise(bookingTotal, true);
  if (bookingTotalPaise === null) {
    return null;
  }

  let paidPaise = 0;
  let refundedPaise = 0;

  for (const payment of payments) {
    if (!payment || typeof payment !== "object") {
      return null;
    }
    if (typeof payment.status !== "string" || !SUCCESSFUL_PAYMENT_STATUSES.has(payment.status)) {
      continue;
    }
    const pAmountPaise = parseApiMoneyToPaise(payment.amount, false);
    const pRefundedPaise = parseApiMoneyToPaise(payment.refunded_amount ?? 0, true);
    if (pAmountPaise === null || pRefundedPaise === null || pRefundedPaise > pAmountPaise) {
      return null;
    }
    paidPaise += pAmountPaise - pRefundedPaise;
    refundedPaise += pRefundedPaise;
  }

  const outstandingPaise = Math.max(0, bookingTotalPaise - paidPaise);
  return {
    bookingTotal: paiseToInrAmount(bookingTotalPaise),
    paidAmount: paiseToInrAmount(paidPaise),
    refundedAmount: paiseToInrAmount(refundedPaise),
    outstandingBalance: paiseToInrAmount(outstandingPaise),
  };
}

export interface PrintableReceiptPaymentLine {
  id: number;
  amount: number;
  amountFormatted: string;
  refundedAmount: number;
  refundedAmountFormatted: string;
  netPaidAmount: number;
  netPaidAmountFormatted: string;
  currency: string;
  paymentMethod: string;
  paymentMethodLabel: string;
  status: string;
  statusLabel: string;
  transactionReference: string | null;
  paidAt: string | null;
  paidAtFormatted: string;
  refundedAt: string | null;
  refundedAtFormatted: string;
  refundReason: string | null;
  notes: string | null;
}

export interface PrintableBookingReceipt {
  bookingId: number;
  bookingReference: string;
  bookingStatus: string;
  bookingStatusLabel: string;
  bookingType: string;
  bookingTypeLabel: string;
  bookingSource: string;
  bookingSourceLabel: string;
  customerName: string;
  customerPhone: string | null;
  customerEmail: string | null;
  roomNumber: string | null;
  roomCategoryName: string | null;
  checkInAt: string | null;
  checkInFormatted: string;
  checkOutAt: string | null;
  checkOutFormatted: string;
  durationLabel: string;
  currency: "INR";
  bookingTotal: number;
  bookingTotalFormatted: string;
  paidAmount: number;
  paidAmountFormatted: string;
  refundedAmount: number;
  refundedAmountFormatted: string;
  outstandingBalance: number;
  outstandingBalanceFormatted: string;
  selectedPayment: PrintableReceiptPaymentLine | null;
  paymentHistory: PrintableReceiptPaymentLine[];
}

function buildPrintablePaymentLine(
  payment: PaymentRecord,
  expectedBookingId: number
): PrintableReceiptPaymentLine | null {
  if (
    !payment ||
    typeof payment !== "object" ||
    typeof payment.id !== "number" ||
    !Number.isSafeInteger(payment.id) ||
    payment.id < 1 ||
    payment.booking_id !== expectedBookingId
  ) {
    return null;
  }

  const amountPaise = parseApiMoneyToPaise(payment.amount, false);
  const refundedPaise = parseApiMoneyToPaise(payment.refunded_amount ?? 0, true);
  if (amountPaise === null || refundedPaise === null || refundedPaise > amountPaise) {
    return null;
  }
  const computedNetPaise = SUCCESSFUL_PAYMENT_STATUSES.has(payment.status)
    ? amountPaise - refundedPaise
    : 0;
  const reportedNetPaise = parseApiMoneyToPaise(payment.net_paid_amount, true);
  const netPaidPaise = reportedNetPaise !== null ? reportedNetPaise : computedNetPaise;

  const amount = paiseToInrAmount(amountPaise);
  const refundedAmount = paiseToInrAmount(refundedPaise);
  const netPaidAmount = paiseToInrAmount(netPaidPaise);

  return {
    id: payment.id,
    amount,
    amountFormatted: formatInr(amount),
    refundedAmount,
    refundedAmountFormatted: formatInr(refundedAmount),
    netPaidAmount,
    netPaidAmountFormatted: formatInr(netPaidAmount),
    currency: typeof payment.currency === "string" && payment.currency.trim() ? payment.currency : "INR",
    paymentMethod: payment.payment_method,
    paymentMethodLabel: getPaymentMethodLabel(payment.payment_method),
    status: payment.status,
    statusLabel: getPaymentStatusLabel(payment.status),
    transactionReference:
      typeof payment.transaction_reference === "string" && payment.transaction_reference.trim()
        ? payment.transaction_reference.trim()
        : null,
    paidAt: payment.paid_at ?? null,
    paidAtFormatted: formatBookingDateTime(payment.paid_at),
    refundedAt: payment.refunded_at ?? null,
    refundedAtFormatted: formatBookingDateTime(payment.refunded_at),
    refundReason:
      typeof payment.refund_reason === "string" && payment.refund_reason.trim()
        ? payment.refund_reason.trim()
        : null,
    notes:
      typeof payment.notes === "string" && payment.notes.trim() ? payment.notes.trim() : null,
  };
}

/**
 * Prepare a printable booking receipt summary strictly from authoritative backend responses
 * (StaffBooking, BookingPaymentsResponse, and optional selected PaymentRecord).
 * Returns null if required inputs are missing or inconsistent; never fabricates receipt numbers, taxes, or confirmations.
 */
export function buildBookingReceiptSummary(params: {
  booking: StaffBooking | null | undefined;
  bookingPayments: BookingPaymentsResponse | null | undefined;
  selectedPayment?: PaymentRecord | null | undefined;
  selectedPaymentId?: number | null | undefined;
}): PrintableBookingReceipt | null {
  const { booking, bookingPayments, selectedPayment = null, selectedPaymentId = null } = params;

  if (!booking || !bookingPayments || typeof booking !== "object" || typeof bookingPayments !== "object") {
    return null;
  }

  if (
    typeof booking.id !== "number" ||
    !Number.isSafeInteger(booking.id) ||
    booking.id < 1 ||
    booking.id !== bookingPayments.booking_id
  ) {
    return null;
  }

  if (
    booking.booking_reference &&
    bookingPayments.booking_reference &&
    booking.booking_reference.trim() !== bookingPayments.booking_reference.trim()
  ) {
    return null;
  }

  const bookingTotalPaise = parseApiMoneyToPaise(bookingPayments.booking_total, true);
  const paidAmountPaise = parseApiMoneyToPaise(bookingPayments.paid_amount, true);
  const refundedAmountPaise = parseApiMoneyToPaise(bookingPayments.refunded_amount, true);
  const outstandingBalancePaise = parseApiMoneyToPaise(bookingPayments.outstanding_balance, true);

  if (
    bookingTotalPaise === null ||
    paidAmountPaise === null ||
    refundedAmountPaise === null ||
    outstandingBalancePaise === null ||
    !Array.isArray(bookingPayments.payments)
  ) {
    return null;
  }

  const paymentHistory: PrintableReceiptPaymentLine[] = [];
  for (const payment of bookingPayments.payments) {
    const line = buildPrintablePaymentLine(payment, booking.id);
    if (!line) {
      return null;
    }
    paymentHistory.push(line);
  }

  let resolvedSelectedPayment: PrintableReceiptPaymentLine | null = null;
  const targetPaymentId = selectedPaymentId ?? selectedPayment?.id ?? null;
  if (selectedPayment !== null && selectedPayment.booking_id !== booking.id) {
    return null;
  }
  if (targetPaymentId !== null) {
    const matched = paymentHistory.find((line) => line.id === targetPaymentId) ?? null;
    if (!matched) {
      return null;
    }
    resolvedSelectedPayment = matched;
  }

  const bookingTotal = paiseToInrAmount(bookingTotalPaise);
  const paidAmount = paiseToInrAmount(paidAmountPaise);
  const refundedAmount = paiseToInrAmount(refundedAmountPaise);
  const outstandingBalance = paiseToInrAmount(outstandingBalancePaise);

  const customerName = booking.customer?.full_name?.trim() || `Customer #${booking.user_id}`;

  return {
    bookingId: booking.id,
    bookingReference: booking.booking_reference || bookingPayments.booking_reference,
    bookingStatus: bookingPayments.booking_status || booking.status,
    bookingStatusLabel: getBookingStatusLabel(bookingPayments.booking_status || booking.status),
    bookingType: booking.booking_type,
    bookingTypeLabel: getBookingTypeLabel(booking.booking_type),
    bookingSource: booking.booking_source,
    bookingSourceLabel: getBookingSourceLabel(booking.booking_source),
    customerName,
    customerPhone: booking.customer?.phone?.trim() || null,
    customerEmail: booking.customer?.email?.trim() || null,
    roomNumber: booking.room?.room_number?.trim() || null,
    roomCategoryName: booking.room?.category_name?.trim() || null,
    checkInAt: booking.check_in_at,
    checkInFormatted: formatBookingDateTime(booking.check_in_at),
    checkOutAt: booking.check_out_at,
    checkOutFormatted: formatBookingDateTime(booking.check_out_at),
    durationLabel: formatBookingDuration(booking.booking_type, booking.duration_units),
    currency: "INR",
    bookingTotal,
    bookingTotalFormatted: formatInr(bookingTotal),
    paidAmount,
    paidAmountFormatted: formatInr(paidAmount),
    refundedAmount,
    refundedAmountFormatted: formatInr(refundedAmount),
    outstandingBalance,
    outstandingBalanceFormatted: formatInr(outstandingBalance),
    selectedPayment: resolvedSelectedPayment,
    paymentHistory,
  };
}

/* -------------------------------------------------------------------------- */
/* Day 11 Stage 1: Staff Booking Lifecycle, Search, Creation & Edit Helpers   */
/* -------------------------------------------------------------------------- */

export type StaffBookingSource = Extract<BookingSource, "offline" | "walk_in">;

export const STAFF_BOOKING_SOURCES: readonly StaffBookingSource[] = ["offline", "walk_in"];
export const MAX_CUSTOMER_SEARCH_LENGTH = 120;
export const MAX_BOOKING_SEARCH_LENGTH = 120;
export const MAX_BOOKING_REFERENCE_LENGTH = 32;
export const MAX_SPECIAL_REQUESTS_LENGTH = 1000;

function parsePositiveIntegerId(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 1 ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
  }
  return null;
}

function getBookingScopeBlockReason(
  booking: Partial<StaffBooking> | null | undefined,
  scope: OperationsRoleScope | null | undefined,
  actionDescription: string
): string | null {
  if (!booking || typeof booking !== "object") {
    return "Booking details are unavailable.";
  }

  if (
    booking.id !== undefined &&
    (typeof booking.id !== "number" || !Number.isSafeInteger(booking.id) || booking.id < 1)
  ) {
    return "Booking identifier is invalid.";
  }

  if (!scope) {
    return null;
  }

  if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    return `Your account does not have an authorized branch scope to ${actionDescription}.`;
  }

  if (
    scope.isBranchManager &&
    (typeof booking.branch_id !== "number" ||
      !Number.isSafeInteger(booking.branch_id) ||
      booking.branch_id !== scope.effectiveBranchId)
  ) {
    return "Branch managers can only manage bookings in their assigned branch.";
  }

  return null;
}

function resolveBranchScopeForBookingInput(
  scope: OperationsRoleScope | null | undefined,
  rawBranchId: unknown,
  options: { requireBranchId: boolean; actionLabel: string }
): { valid: true; branchId: number | null } | { valid: false; error: string } {
  if (!scope || (!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    return {
      valid: false,
      error: `Your account does not have an authorized branch scope to ${options.actionLabel}.`,
    };
  }

  const hasSuppliedBranch =
    rawBranchId !== null &&
    rawBranchId !== undefined &&
    !(typeof rawBranchId === "string" && rawBranchId.trim() === "");

  const parsedSuppliedBranchId = hasSuppliedBranch ? parsePositiveIntegerId(rawBranchId) : null;
  if (hasSuppliedBranch && parsedSuppliedBranchId === null) {
    return { valid: false, error: "Select a valid branch." };
  }

  if (scope.isBranchManager) {
    if (
      parsedSuppliedBranchId !== null &&
      parsedSuppliedBranchId !== scope.effectiveBranchId
    ) {
      return {
        valid: false,
        error: "Branch managers can only manage bookings in their assigned branch.",
      };
    }
    return { valid: true, branchId: scope.effectiveBranchId };
  }

  const effectiveOwnerBranchId =
    parsedSuppliedBranchId ?? normalizePositiveBranchId(scope.effectiveBranchId);
  if (options.requireBranchId && effectiveOwnerBranchId === null) {
    return { valid: false, error: "Select a valid branch before continuing." };
  }
  return { valid: true, branchId: effectiveOwnerBranchId };
}

/**
 * Explain why a booking cannot be confirmed right now, or return null when eligible.
 * Only pending bookings may be confirmed.
 */
export function getConfirmBookingBlockReason(
  booking: Partial<StaffBooking> | null | undefined,
  scope?: OperationsRoleScope | null
): string | null {
  const scopeReason = getBookingScopeBlockReason(booking, scope, "confirm this booking");
  if (scopeReason) {
    return scopeReason;
  }
  if (booking?.status === "pending") {
    return null;
  }
  switch (booking?.status) {
    case "confirmed":
      return "Booking is already confirmed.";
    case "checked_in":
    case "checked_out":
    case "cancelled":
    case "no_show":
      return `${getBookingStatusLabel(booking.status)} bookings cannot be confirmed.`;
    default:
      return "Only pending bookings can be confirmed.";
  }
}

/**
 * Return true when a booking is eligible for confirmation by the authorized scope.
 */
export function canConfirmBooking(
  booking: Partial<StaffBooking> | null | undefined,
  scope?: OperationsRoleScope | null
): boolean {
  return getConfirmBookingBlockReason(booking, scope) === null;
}

/**
 * Explain why a booking cannot be edited right now, or return null when eligible.
 * Only pending and confirmed bookings may be edited.
 */
export function getEditBookingBlockReason(
  booking: Partial<StaffBooking> | null | undefined,
  scope?: OperationsRoleScope | null
): string | null {
  const scopeReason = getBookingScopeBlockReason(booking, scope, "edit this booking");
  if (scopeReason) {
    return scopeReason;
  }
  if (booking?.status === "pending" || booking?.status === "confirmed") {
    return null;
  }
  switch (booking?.status) {
    case "checked_in":
      return "Checked-in stays cannot be edited in software. Handle stay adjustments offline at the branch.";
    case "checked_out":
    case "cancelled":
    case "no_show":
      return `${getBookingStatusLabel(booking.status)} bookings cannot be edited.`;
    default:
      return "Only pending or confirmed bookings can be edited.";
  }
}

/**
 * Return true when a booking is eligible for editing by the authorized scope.
 */
export function canEditBooking(
  booking: Partial<StaffBooking> | null | undefined,
  scope?: OperationsRoleScope | null
): boolean {
  return getEditBookingBlockReason(booking, scope) === null;
}

/**
 * Explain why a booking cannot be cancelled right now, or return null when eligible.
 * Only pending and confirmed bookings may be cancelled.
 */
export function getCancelBookingBlockReason(
  booking: Partial<StaffBooking> | null | undefined,
  scope?: OperationsRoleScope | null
): string | null {
  const scopeReason = getBookingScopeBlockReason(booking, scope, "cancel this booking");
  if (scopeReason) {
    return scopeReason;
  }
  if (booking?.status === "pending" || booking?.status === "confirmed") {
    return null;
  }
  switch (booking?.status) {
    case "checked_in":
      return "Checked-in stays cannot be cancelled; check out the guest instead.";
    case "cancelled":
      return "Booking is already cancelled.";
    case "checked_out":
    case "no_show":
      return `${getBookingStatusLabel(booking.status)} bookings cannot be cancelled.`;
    default:
      return "Only pending or confirmed bookings can be cancelled.";
  }
}

/**
 * Return true when a booking is eligible for cancellation by the authorized scope.
 */
export function canCancelBooking(
  booking: Partial<StaffBooking> | null | undefined,
  scope?: OperationsRoleScope | null
): boolean {
  return getCancelBookingBlockReason(booking, scope) === null;
}

/**
 * Explain why a booking cannot be marked as no-show right now, or return null when eligible.
 * Only confirmed bookings may be marked as no-show.
 */
export function getMarkNoShowBlockReason(
  booking: Partial<StaffBooking> | null | undefined,
  scope?: OperationsRoleScope | null
): string | null {
  const scopeReason = getBookingScopeBlockReason(booking, scope, "mark this booking as no-show");
  if (scopeReason) {
    return scopeReason;
  }
  if (booking?.status === "confirmed") {
    return null;
  }
  switch (booking?.status) {
    case "pending":
      return "Pending bookings must be confirmed before marking as no-show.";
    case "no_show":
      return "Booking is already marked as no-show.";
    case "checked_in":
    case "checked_out":
    case "cancelled":
      return `${getBookingStatusLabel(booking.status)} bookings cannot be marked as no-show.`;
    default:
      return "Only confirmed bookings can be marked as no-show.";
  }
}

/**
 * Return true when a booking is eligible to be marked as no-show by the authorized scope.
 */
export function canMarkNoShowBooking(
  booking: Partial<StaffBooking> | null | undefined,
  scope?: OperationsRoleScope | null
): boolean {
  return getMarkNoShowBlockReason(booking, scope) === null;
}

/**
 * Validate customer search text matching backend /api/customers bounds (max 120 characters).
 */
export function validateCustomerSearchQuery(
  rawQuery: unknown
): TextFieldValidationResult<string> {
  if (rawQuery === null || rawQuery === undefined) {
    return { valid: true, value: "", error: null };
  }
  if (typeof rawQuery !== "string") {
    return {
      valid: false,
      value: "",
      error: "Customer search query must be text.",
    };
  }
  const cleaned = rawQuery.trim();
  if (cleaned.length > MAX_CUSTOMER_SEARCH_LENGTH) {
    return {
      valid: false,
      value: cleaned,
      error: `Customer search query must not exceed ${MAX_CUSTOMER_SEARCH_LENGTH} characters.`,
    };
  }
  return { valid: true, value: cleaned, error: null };
}

export type WalkInCustomerPayloadWithoutPassword = Omit<CreateCustomerPayload, "password">;

export interface WalkInCustomerFieldErrors {
  fullName?: string;
  email?: string;
  phone?: string;
}

export interface WalkInCustomerValidationResult {
  valid: boolean;
  error: string | null;
  errors: WalkInCustomerFieldErrors;
  payload: WalkInCustomerPayloadWithoutPassword | null;
}

/**
 * Validate staff-entered walk-in customer fields (full name, email, phone) matching backend rules
 * without accepting, generating, or embedding any password field.
 */
export function validateWalkInCustomerInput(input: {
  fullName: unknown;
  email: unknown;
  phone: unknown;
  phoneCountry?: unknown;
}): WalkInCustomerValidationResult {
  const errors: WalkInCustomerFieldErrors = {};

  const nameCheck = validateContactFullName(typeof input.fullName === "string" ? input.fullName : "");
  if (nameCheck.error) {
    errors.fullName = nameCheck.error;
  }

  const emailCheck = validateContactEmail(typeof input.email === "string" ? input.email : "");
  if (emailCheck.error) {
    errors.email = emailCheck.error;
  }

  const normalizedCountry = normalizePhoneCountryCode(input.phoneCountry);
  const phoneCheck = validateContactPhone(
    typeof input.phone === "string" ? input.phone : "",
    typeof input.phoneCountry === "string" && input.phoneCountry.trim()
      ? input.phoneCountry
      : undefined
  );
  if (phoneCheck.error) {
    errors.phone = phoneCheck.error;
  }

  const firstError = errors.fullName ?? errors.email ?? errors.phone ?? null;
  if (firstError !== null) {
    return {
      valid: false,
      error: firstError,
      errors,
      payload: null,
    };
  }

  const payload: WalkInCustomerPayloadWithoutPassword = {
    full_name: nameCheck.value,
    email: emailCheck.value,
    phone: phoneCheck.value,
  };
  if (normalizedCountry) {
    payload.phone_country = normalizedCountry;
  }

  return {
    valid: true,
    error: null,
    errors: {},
    payload,
  };
}

export interface StaffBookingSearchValidationResult {
  valid: boolean;
  error: string | null;
  q: string;
  bookingReference: string;
  checkInFrom: string;
  checkInTo: string;
}

/**
 * Validate staff booking filter/search inputs against /api/bookings bounds and date rules.
 */
export function validateStaffBookingSearchInput(params: {
  q?: unknown;
  bookingReference?: unknown;
  checkInFrom?: string | null;
  checkInTo?: string | null;
}): StaffBookingSearchValidationResult {
  let q = "";
  if (params.q !== null && params.q !== undefined) {
    if (typeof params.q !== "string") {
      return {
        valid: false,
        error: "Booking search text must be text.",
        q: "",
        bookingReference: "",
        checkInFrom: "",
        checkInTo: "",
      };
    }
    q = params.q.trim();
    if (q.length > MAX_BOOKING_SEARCH_LENGTH) {
      return {
        valid: false,
        error: `Booking search text must not exceed ${MAX_BOOKING_SEARCH_LENGTH} characters.`,
        q,
        bookingReference: "",
        checkInFrom: "",
        checkInTo: "",
      };
    }
  }

  let bookingReference = "";
  if (params.bookingReference !== null && params.bookingReference !== undefined) {
    if (typeof params.bookingReference !== "string") {
      return {
        valid: false,
        error: "Booking reference must be text.",
        q,
        bookingReference: "",
        checkInFrom: "",
        checkInTo: "",
      };
    }
    bookingReference = params.bookingReference.trim();
    if (bookingReference.length > MAX_BOOKING_REFERENCE_LENGTH) {
      return {
        valid: false,
        error: `Booking reference must not exceed ${MAX_BOOKING_REFERENCE_LENGTH} characters.`,
        q,
        bookingReference,
        checkInFrom: "",
        checkInTo: "",
      };
    }
  }

  const checkInFrom = (params.checkInFrom ?? "").trim();
  const checkInTo = (params.checkInTo ?? "").trim();
  const dateRange = validatePropertyDateRange(checkInFrom, checkInTo);
  if (!dateRange.valid) {
    return {
      valid: false,
      error: dateRange.error,
      q,
      bookingReference,
      checkInFrom,
      checkInTo,
    };
  }

  return {
    valid: true,
    error: null,
    q,
    bookingReference,
    checkInFrom,
    checkInTo,
  };
}

/**
 * Validate optional special-requests text (trimmed; blank collapses to null).
 */
export function validateSpecialRequests(
  rawSpecialRequests: unknown
): TextFieldValidationResult<string | null> {
  if (rawSpecialRequests === null || rawSpecialRequests === undefined) {
    return { valid: true, value: null, error: null };
  }
  if (typeof rawSpecialRequests !== "string") {
    return {
      valid: false,
      value: null,
      error: "Special requests must be text.",
    };
  }
  const cleaned = rawSpecialRequests.trim();
  if (!cleaned) {
    return { valid: true, value: null, error: null };
  }
  if (cleaned.length > MAX_SPECIAL_REQUESTS_LENGTH) {
    return {
      valid: false,
      value: null,
      error: `Special requests must not exceed ${MAX_SPECIAL_REQUESTS_LENGTH} characters.`,
    };
  }
  return { valid: true, value: cleaned, error: null };
}

export interface StaffAvailabilitySearchValidationResult {
  valid: boolean;
  error: string | null;
  params: StaffAvailabilityParams | null;
}

function validatePropertyScheduleAndGuests(params: {
  bookingType: BookingType;
  checkInLocal: string;
  checkOutLocal: string;
  guestCountInput: string;
  minBookingHours?: number;
  maxOccupancy?: number;
}) {
  const normalizedCheckIn = propertyDateTimeLocalToIsoUtc(params.checkInLocal);
  const normalizedCheckOut = propertyDateTimeLocalToIsoUtc(params.checkOutLocal);
  const availabilityValidation = validateAvailabilityInput({
    bookingType: params.bookingType,
    checkInLocal: normalizedCheckIn ?? "",
    checkOutLocal: normalizedCheckOut ?? "",
    guestCountInput: params.guestCountInput,
    minBookingHours: params.minBookingHours,
    maxOccupancy: params.maxOccupancy,
  });
  if (!availabilityValidation.ok) {
    return availabilityValidation;
  }
  return {
    ...availabilityValidation,
    checkInIso: normalizedCheckIn ?? availabilityValidation.checkInIso,
    checkOutIso: normalizedCheckOut ?? availabilityValidation.checkOutIso,
  };
}

/**
 * Validate staff room availability lookup inputs before calling GET /api/rooms/availability.
 */
export function validateStaffAvailabilitySearchInput(input: {
  scope: OperationsRoleScope | null | undefined;
  branchId?: unknown;
  bookingType: unknown;
  checkInLocal: string;
  checkOutLocal: string;
  guestCountInput: unknown;
  categoryId?: unknown;
  roomId?: unknown;
  isAc?: boolean | null;
  excludeBookingId?: unknown;
  minBookingHours?: number;
  maxOccupancy?: number;
  requireBranchForOwner?: boolean;
}): StaffAvailabilitySearchValidationResult {
  const branchScope = resolveBranchScopeForBookingInput(input.scope, input.branchId, {
    requireBranchId: input.requireBranchForOwner ?? false,
    actionLabel: "search room availability",
  });
  if (!branchScope.valid) {
    return { valid: false, error: branchScope.error, params: null };
  }

  if (!isSupportedBookingType(input.bookingType)) {
    return {
      valid: false,
      error: "Booking type must be either hourly or full_day.",
      params: null,
    };
  }

  const slotValidation = validatePropertyScheduleAndGuests({
    bookingType: input.bookingType,
    checkInLocal: input.checkInLocal,
    checkOutLocal: input.checkOutLocal,
    guestCountInput: normalizeGuestCountInput(input.guestCountInput),
    minBookingHours: input.minBookingHours,
    maxOccupancy: input.maxOccupancy,
  });
  if (!slotValidation.ok) {
    return { valid: false, error: slotValidation.error, params: null };
  }

  let parsedCategoryId: number | null = null;
  if (
    input.categoryId !== null &&
    input.categoryId !== undefined &&
    !(typeof input.categoryId === "string" && input.categoryId.trim() === "")
  ) {
    parsedCategoryId = parsePositiveIntegerId(input.categoryId);
    if (parsedCategoryId === null) {
      return { valid: false, error: "Category filter must be a valid category.", params: null };
    }
  }

  let parsedRoomId: number | null = null;
  if (
    input.roomId !== null &&
    input.roomId !== undefined &&
    !(typeof input.roomId === "string" && input.roomId.trim() === "")
  ) {
    parsedRoomId = parsePositiveIntegerId(input.roomId);
    if (parsedRoomId === null) {
      return { valid: false, error: "Room filter must be a valid room.", params: null };
    }
  }

  let parsedExcludeBookingId: number | null = null;
  if (
    input.excludeBookingId !== null &&
    input.excludeBookingId !== undefined &&
    !(typeof input.excludeBookingId === "string" && input.excludeBookingId.trim() === "")
  ) {
    parsedExcludeBookingId = parsePositiveIntegerId(input.excludeBookingId);
    if (parsedExcludeBookingId === null) {
      return { valid: false, error: "Excluded booking identifier is invalid.", params: null };
    }
  }

  return {
    valid: true,
    error: null,
    params: {
      branch_id: branchScope.branchId,
      category_id: parsedCategoryId,
      room_id: parsedRoomId,
      booking_type: input.bookingType,
      check_in_at: slotValidation.checkInIso,
      check_out_at: slotValidation.checkOutIso,
      guest_count: slotValidation.guestCount,
      is_ac: input.isAc ?? null,
      exclude_booking_id: parsedExcludeBookingId,
    },
  };
}

export interface CreateStaffBookingBuildResult {
  valid: boolean;
  error: string | null;
  payload: CreateBookingPayload | null;
}

function normalizeGuestCountInput(guestCount: unknown): string {
  if (typeof guestCount === "number") {
    return Number.isSafeInteger(guestCount) ? String(guestCount) : String(guestCount);
  }
  if (typeof guestCount === "string") {
    return guestCount;
  }
  return "";
}

/**
 * Validate staff booking creation fields and construct a strict POST /api/bookings payload.
 * Never computes or includes unit_rate, total_amount, status, or password fields.
 */
export function buildCreateStaffBookingPayload(input: {
  scope: OperationsRoleScope | null | undefined;
  userId: unknown;
  branchId: unknown;
  roomId?: unknown;
  categoryId?: unknown;
  isAc?: boolean | null;
  bookingType: unknown;
  bookingSource: unknown;
  checkInLocal: string;
  checkOutLocal: string;
  guestCount: unknown;
  specialRequests?: unknown;
  minBookingHours?: number;
  maxOccupancy?: number;
  confirm?: boolean;
  initialPayment?: {
    paymentMethod: PaymentMethod | "";
    amountPaid: number;
    transactionReference?: string;
    notes?: string;
  } | null;
}): CreateStaffBookingBuildResult {
  const branchScope = resolveBranchScopeForBookingInput(input.scope, input.branchId, {
    requireBranchId: true,
    actionLabel: "create a booking",
  });
  if (!branchScope.valid || branchScope.branchId === null) {
    return {
      valid: false,
      error: branchScope.valid ? "Select a valid branch." : branchScope.error,
      payload: null,
    };
  }

  const parsedUserId = parsePositiveIntegerId(input.userId);
  if (parsedUserId === null) {
    return {
      valid: false,
      error: "Select an existing customer or create a walk-in guest profile first.",
      payload: null,
    };
  }

  const parsedRoomId = parsePositiveIntegerId(input.roomId);
  const parsedCategoryId = parsePositiveIntegerId(input.categoryId);
  if (parsedRoomId === null && parsedCategoryId === null) {
    return {
      valid: false,
      error: "Select an available room for the requested stay window.",
      payload: null,
    };
  }

  if (input.bookingSource !== "offline" && input.bookingSource !== "walk_in") {
    return {
      valid: false,
      error: "Staff booking source must be either offline or walk_in.",
      payload: null,
    };
  }

  if (!isSupportedBookingType(input.bookingType)) {
    return {
      valid: false,
      error: "Booking type must be either hourly or full_day.",
      payload: null,
    };
  }

  const slotValidation = validatePropertyScheduleAndGuests({
    bookingType: input.bookingType,
    checkInLocal: input.checkInLocal,
    checkOutLocal: input.checkOutLocal,
    guestCountInput: normalizeGuestCountInput(input.guestCount),
    minBookingHours: input.minBookingHours,
    maxOccupancy: input.maxOccupancy,
  });
  if (!slotValidation.ok) {
    return {
      valid: false,
      error: slotValidation.error,
      payload: null,
    };
  }

  const specialRequestsValidation = validateSpecialRequests(input.specialRequests);
  if (!specialRequestsValidation.valid) {
    return {
      valid: false,
      error: specialRequestsValidation.error,
      payload: null,
    };
  }

  const payload: CreateBookingPayload = {
    user_id: parsedUserId,
    branch_id: branchScope.branchId,
    ...(parsedRoomId !== null ? { room_id: parsedRoomId } : {}),
    ...(parsedRoomId === null && parsedCategoryId !== null
      ? {
          category_id: parsedCategoryId,
          ...(typeof input.isAc === "boolean" ? { is_ac: input.isAc } : {}),
        }
      : {}),
    booking_type: input.bookingType,
    booking_source: input.bookingSource,
    check_in_at: slotValidation.checkInIso,
    check_out_at: slotValidation.checkOutIso,
    guest_count: slotValidation.guestCount,
    ...(input.confirm ? { confirm: true } : {}),
  };

  if (
    input.confirm &&
    input.initialPayment &&
    input.initialPayment.amountPaid > 0 &&
    input.initialPayment.paymentMethod &&
    isSupportedPaymentMethod(input.initialPayment.paymentMethod)
  ) {
    payload.initial_payment = {
      payment_method: input.initialPayment.paymentMethod,
      amount_paid: Math.round(input.initialPayment.amountPaid * 100) / 100,
      ...(input.initialPayment.transactionReference?.trim()
        ? { transaction_reference: input.initialPayment.transactionReference.trim() }
        : {}),
      ...(input.initialPayment.notes?.trim()
        ? { notes: input.initialPayment.notes.trim() }
        : {}),
    };
  }

  if (specialRequestsValidation.value !== null) {
    payload.special_requests = specialRequestsValidation.value;
  }

  return {
    valid: true,
    error: null,
    payload,
  };
}

export interface BookingEditFieldErrors {
  guestCount?: string;
  specialRequests?: string;
}

export interface UpdateStaffBookingBuildResult {
  valid: boolean;
  error: string | null;
  fieldErrors: BookingEditFieldErrors;
  hasChanges: boolean;
  payload: UpdateBookingPayload | null;
}

/**
 * Validate editable booking fields (guest count and special requests) for pending/confirmed
 * reservations and build PUT /api/bookings/<id>.
 * Stay duration, check-in/check-out schedule, stay option, and immutable fields are excluded.
 */
export function buildUpdateStaffBookingPayload(input: {
  booking: StaffBooking | null | undefined;
  scope: OperationsRoleScope | null | undefined;
  guestCount: unknown;
  specialRequests?: unknown;
  maxOccupancy?: number;
}): UpdateStaffBookingBuildResult {
  const editBlock = getEditBookingBlockReason(input.booking, input.scope);
  if (editBlock || !input.booking) {
    return {
      valid: false,
      error: editBlock ?? "Booking details are unavailable.",
      fieldErrors: {},
      hasChanges: false,
      payload: null,
    };
  }

  const fieldErrors: BookingEditFieldErrors = {};

  const normalizedGuestStr = normalizeGuestCountInput(input.guestCount).trim();
  const parsedGuestCount = Number(normalizedGuestStr);
  const maxAllowedGuests =
    input.maxOccupancy !== undefined && input.maxOccupancy > 0 ? input.maxOccupancy : 4;
  if (!normalizedGuestStr || !Number.isInteger(parsedGuestCount) || parsedGuestCount < 1) {
    fieldErrors.guestCount = "Guest count must be a whole number of at least 1.";
  } else if (parsedGuestCount > maxAllowedGuests) {
    fieldErrors.guestCount = `Guest count cannot exceed room capacity (${maxAllowedGuests} guest${maxAllowedGuests === 1 ? "" : "s"}).`;
  }

  const specialRequestsValidation = validateSpecialRequests(input.specialRequests);
  if (!specialRequestsValidation.valid && specialRequestsValidation.error) {
    fieldErrors.specialRequests = specialRequestsValidation.error;
  }

  const firstFieldError = fieldErrors.guestCount ?? fieldErrors.specialRequests ?? null;
  if (firstFieldError) {
    return {
      valid: false,
      error: firstFieldError,
      fieldErrors,
      hasChanges: false,
      payload: null,
    };
  }

  const existingSpecialRequests = input.booking.special_requests?.trim() || null;
  const hasChanges =
    parsedGuestCount !== input.booking.guest_count ||
    specialRequestsValidation.value !== existingSpecialRequests;

  const payload: UpdateBookingPayload = {
    guest_count: parsedGuestCount,
    special_requests: specialRequestsValidation.value,
  };

  return {
    valid: true,
    error: null,
    fieldErrors: {},
    hasChanges,
    payload,
  };
}

/**
 * Safely extract selectable available rooms from a GET /api/rooms/availability payload,
 * optionally verifying every room matches an expected branch scope.
 */
export function extractSelectableAvailableRooms(
  response: PublicAvailabilityResponse | null | undefined,
  options?: { branchId?: number | null }
): PublicAvailableRoom[] {
  if (!response || typeof response !== "object" || !Array.isArray(response.available_rooms)) {
    return [];
  }

  const targetBranchId = normalizePositiveBranchId(options?.branchId);
  return response.available_rooms.filter((room) => {
    if (!room || typeof room !== "object") {
      return false;
    }
    if (typeof room.id !== "number" || !Number.isSafeInteger(room.id) || room.id < 1) {
      return false;
    }
    if (targetBranchId !== null && room.branch_id !== targetBranchId) {
      return false;
    }
    return true;
  });
}

export interface AvailableRoomEstimateSummary {
  roomId: number;
  bookingType: BookingType | null;
  durationUnits: number | null;
  durationLabel: string;
  unitRate: number | null;
  unitRateFormatted: string;
  estimatedTotal: number | null;
  estimatedTotalFormatted: string;
  isEstimate: true;
  authoritativeNote: string;
}

/**
 * Return true when an available room has valid pricing configured for the requested stay type.
 */
export function isAvailableRoomPricedForBookingType(
  room: PublicAvailableRoom | null | undefined,
  bookingType: BookingType
): boolean {
  if (!room || typeof room !== "object") {
    return false;
  }
  const effectiveRate =
    bookingType === "hourly" ? room.effective_hourly_rate : room.effective_full_day_rate;
  if (typeof effectiveRate === "number" && Number.isFinite(effectiveRate) && effectiveRate >= 0) {
    return true;
  }
  return (
    room.booking_type === bookingType &&
    typeof room.unit_rate === "number" &&
    Number.isFinite(room.unit_rate) &&
    room.unit_rate >= 0
  );
}

/**
 * Format server-returned availability estimate metadata for display without calculating
 * authoritative booking totals on the client.
 */
export function formatAvailableRoomEstimateSummary(
  room: PublicAvailableRoom | null | undefined,
  fallbackBookingType?: BookingType | null
): AvailableRoomEstimateSummary | null {
  if (!room || typeof room !== "object" || typeof room.id !== "number") {
    return null;
  }

  const bookingType = isSupportedBookingType(room.booking_type)
    ? room.booking_type
    : isSupportedBookingType(fallbackBookingType)
      ? fallbackBookingType
      : null;

  const durationUnits =
    typeof room.duration_units === "number" &&
    Number.isSafeInteger(room.duration_units) &&
    room.duration_units >= 1
      ? room.duration_units
      : null;

  const unitRate =
    typeof room.unit_rate === "number" && Number.isFinite(room.unit_rate) && room.unit_rate >= 0
      ? room.unit_rate
      : null;

  const estimatedTotal =
    typeof room.estimated_total === "number" &&
    Number.isFinite(room.estimated_total) &&
    room.estimated_total >= 0
      ? room.estimated_total
      : null;

  const durationLabel =
    bookingType && durationUnits !== null
      ? formatBookingDuration(bookingType, durationUnits)
      : "—";

  const rateSuffix = bookingType === "hourly" ? "/ hr" : bookingType === "full_day" ? "/ day" : "";
  const unitRateFormatted =
    unitRate !== null ? `${formatInr(unitRate)}${rateSuffix ? ` ${rateSuffix}` : ""}` : "—";

  return {
    roomId: room.id,
    bookingType,
    durationUnits,
    durationLabel,
    unitRate,
    unitRateFormatted,
    estimatedTotal,
    estimatedTotalFormatted: estimatedTotal !== null ? formatInr(estimatedTotal) : "—",
    isEstimate: true,
    authoritativeNote: "Server estimate shown; final booking snapshot is computed on creation.",
  };
}

export function formatNotificationTypeLabel(type: string | null | undefined): string {
  switch (type) {
    case "guest_booking_confirmed":
      return "Online Booking";
    case "booking_created":
      return "New Booking";
    case "booking_cancelled":
      return "Booking Cancelled";
    case "booking_checked_in":
      return "Guest Checked In";
    case "booking_checked_out":
      return "Guest Checked Out";
    case "payment_succeeded":
      return "Payment Succeeded";
    case "payment_failed":
      return "Payment Failed";
    case "room_unavailable":
      return "Room Unavailable";
    case "maintenance_reported":
      return "Maintenance Reported";
    case "late_payment_after_cancellation":
      return "Late Payment Review";
    case "partially_paid_no_show_review":
      return "No-Show Review";
    default:
      return "Notification";
  }
}

export function applyNotificationReadInList(
  notifications: readonly DashboardNotificationRecord[],
  updated: DashboardNotificationRecord
): DashboardNotificationRecord[] {
  return notifications.map((item) => (item.id === updated.id ? updated : item));
}

export type OperationalQueueTab = "arrivals" | "departures" | "pending" | "no_show";

export interface OperationalQueueItem {
  booking: StaffBooking;
  isTodayArrival: boolean;
  isOverdueDeparture: boolean;
  isEligibleNoShow: boolean;
}

export interface OperationalQueuesPartition {
  todayDateKey: string;
  arrivals: OperationalQueueItem[];
  departures: OperationalQueueItem[];
  pending: OperationalQueueItem[];
  noShow: OperationalQueueItem[];
}

/**
 * Partition bookings into front-desk operational queues using Asia/Kolkata calendar boundaries:
 * - arrivals: confirmed/pending bookings with check_in_at >= start of today IST, sorted earliest first
 * - departures: checked_in bookings with check_out_at <= end of today IST (or overdue), sorted earliest first
 * - pending: pending bookings requiring confirmation/action, sorted earliest check-in first
 * - noShow: confirmed bookings already past check_in_at (eligible for no-show review) plus recent no_show bookings
 */
function parseTimestampMs(value: string | null | undefined): number {
  if (!value) {
    return Number.NaN;
  }
  return new Date(value).getTime();
}

export function partitionOperationalQueues(
  bookings: readonly StaffBooking[],
  referenceDate: Date = new Date()
): OperationalQueuesPartition {
  const todayDateKey = getPropertyCurrentDateKey(referenceDate);
  const dayStartIso = `${todayDateKey}T00:00:00${PROPERTY_TIME_ZONE_OFFSET}`;
  const dayEndIso = `${todayDateKey}T23:59:59.999${PROPERTY_TIME_ZONE_OFFSET}`;
  const dayStartMs = new Date(dayStartIso).getTime();
  const dayEndMs = new Date(dayEndIso).getTime();
  const nowMs = referenceDate.getTime();

  const arrivals: OperationalQueueItem[] = [];
  const departures: OperationalQueueItem[] = [];
  const pending: OperationalQueueItem[] = [];
  const noShow: OperationalQueueItem[] = [];

  for (const booking of bookings) {
    const checkInMs = parseTimestampMs(booking.check_in_at);
    const checkOutMs = parseTimestampMs(booking.check_out_at);
    const validCheckIn = Number.isFinite(checkInMs);
    const validCheckOut = Number.isFinite(checkOutMs);

    const isTodayArrival = validCheckIn && checkInMs >= dayStartMs && checkInMs <= dayEndMs;
    const isOverdueDeparture = booking.status === "checked_in" && validCheckOut && checkOutMs < nowMs;
    const isEligibleNoShow = booking.status === "confirmed" && validCheckIn && checkInMs < nowMs;

    if (
      (booking.status === "confirmed" || booking.status === "pending") &&
      validCheckIn &&
      checkInMs >= dayStartMs
    ) {
      arrivals.push({ booking, isTodayArrival, isOverdueDeparture: false, isEligibleNoShow: false });
    }

    if (
      booking.status === "checked_in" &&
      validCheckOut &&
      (checkOutMs <= dayEndMs || checkOutMs < nowMs)
    ) {
      departures.push({
        booking,
        isTodayArrival: false,
        isOverdueDeparture,
        isEligibleNoShow: false,
      });
    }

    if (booking.status === "pending") {
      pending.push({ booking, isTodayArrival, isOverdueDeparture: false, isEligibleNoShow: false });
    }

    if (booking.status === "no_show" || isEligibleNoShow) {
      noShow.push({
        booking,
        isTodayArrival: false,
        isOverdueDeparture: false,
        isEligibleNoShow,
      });
    }
  }

  arrivals.sort(
    (a, b) =>
      (parseTimestampMs(a.booking.check_in_at) || 0) -
      (parseTimestampMs(b.booking.check_in_at) || 0)
  );
  departures.sort(
    (a, b) =>
      (parseTimestampMs(a.booking.check_out_at) || 0) -
      (parseTimestampMs(b.booking.check_out_at) || 0)
  );
  pending.sort(
    (a, b) =>
      (parseTimestampMs(a.booking.check_in_at) || 0) -
      (parseTimestampMs(b.booking.check_in_at) || 0)
  );
  noShow.sort((a, b) => {
    if (a.isEligibleNoShow !== b.isEligibleNoShow) {
      return a.isEligibleNoShow ? -1 : 1;
    }
    return (
      (parseTimestampMs(b.booking.check_in_at) || 0) -
      (parseTimestampMs(a.booking.check_in_at) || 0)
    );
  });

  return {
    todayDateKey,
    arrivals,
    departures,
    pending,
    noShow,
  };
}
