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
  CreatePaymentPayload,
  ExtendBookingPayload,
  PaymentMethod,
  PaymentRecord,
  PaymentStatus,
  PaymentSummaryResponse,
  PublicBranch,
  RefundPaymentPayload,
  RoomStatus,
  StaffBooking,
  StaffRoom,
  UserRole,
} from "../types/api";
import { formatInr } from "./format.ts";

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

export const PROPERTY_TIME_ZONE = "Asia/Kolkata";
const PROPERTY_TIME_ZONE_OFFSET = "+05:30";

const propertyDateKeyFormatter = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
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

const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseValidDateKey(dateStr: string): string | null {
  if (typeof dateStr !== "string") {
    return null;
  }
  const trimmed = dateStr.trim();
  const match = DATE_KEY_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return null;
  }

  return trimmed;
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

export type BookingExtensionUnit = "hours" | "days";

export const MAX_BOOKING_EXTENSION_HOURS = 168;
export const MAX_BOOKING_EXTENSION_DAYS = 90;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_CURRENCY_PAISE = 9_999_999_999; // INR 99,999,999.99 backend limit
const TZ_AWARE_ISO_SUFFIX_PATTERN = /(?:Z|[+-]\d{2}:?\d{2})$/i;

export type BookingExtensionValue = number | ExtendBookingPayload;

export interface AllowedExtensionUnitsDescriptor {
  unit: BookingExtensionUnit;
  singularLabel: string;
  pluralLabel: string;
  maxUnits: number;
  payloadKey: "extend_hours" | "extend_days";
}

export interface BookingExtensionValidationResult {
  valid: boolean;
  error: string | null;
  unit: BookingExtensionUnit | null;
  extensionUnits: number | null;
  projectedCheckOutAt: string | null;
}

export interface ExtendedBookingPreview {
  bookingId: number;
  bookingReference: string;
  bookingType: BookingType;
  unit: BookingExtensionUnit;
  extensionUnits: number;
  currentDurationUnits: number;
  projectedDurationUnits: number;
  currentCheckOutAt: string;
  projectedCheckOutAt: string;
  projectedCheckOutLabel: string;
  unitRate: number;
  currentTotalAmount: number;
  additionalChargeEstimate: number;
  projectedTotalAmount: number;
  payload: ExtendBookingPayload;
}

function parseTzAwareIsoDate(isoTimestamp: unknown): Date | null {
  if (typeof isoTimestamp !== "string") {
    return null;
  }
  const trimmed = isoTimestamp.trim();
  if (!trimmed || !TZ_AWARE_ISO_SUFFIX_PATTERN.test(trimmed)) {
    return null;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed;
}

function toPaise(amount: unknown): number | null {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
    return null;
  }
  const paise = Math.round(amount * 100);
  if (!Number.isSafeInteger(paise) || paise > MAX_CURRENCY_PAISE) {
    return null;
  }
  return paise;
}

function fromPaise(paise: number): number {
  return Math.round(paise) / 100;
}

function formatUtcIsoString(date: Date): string {
  return date.toISOString().replace(/\.000Z$/, "Z");
}

function getExtensionUnitMs(bookingType: BookingType): number {
  return bookingType === "hourly" ? HOUR_MS : DAY_MS;
}

function isSupportedBookingType(value: unknown): value is BookingType {
  return value === "hourly" || value === "full_day";
}

/**
 * Describe allowed stay extension increments for hourly (hours) and full_day (24h days) bookings,
 * or return null when booking type is missing or unsupported.
 */
export function getAllowedExtensionUnits(
  booking: Pick<StaffBooking, "booking_type"> | Partial<StaffBooking> | null | undefined
): AllowedExtensionUnitsDescriptor | null {
  if (!booking || typeof booking !== "object" || !isSupportedBookingType(booking.booking_type)) {
    return null;
  }
  if (booking.booking_type === "hourly") {
    return {
      unit: "hours",
      singularLabel: "hour",
      pluralLabel: "hours",
      maxUnits: MAX_BOOKING_EXTENSION_HOURS,
      payloadKey: "extend_hours",
    };
  }
  return {
    unit: "days",
    singularLabel: "day",
    pluralLabel: "days",
    maxUnits: MAX_BOOKING_EXTENSION_DAYS,
    payloadKey: "extend_days",
  };
}

/**
 * Explain why a booking cannot be extended right now, or return null when eligible.
 * Only checked_in bookings with valid hourly/full_day schedules and original rate data can extend.
 */
export function getExtendBlockReason(
  booking: Partial<StaffBooking> | null | undefined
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

  if (booking.status !== "checked_in") {
    switch (booking.status) {
      case "pending":
        return "Booking must be confirmed and checked in before extending stay.";
      case "confirmed":
        return "Check in the guest before extending this reservation.";
      case "checked_out":
        return "Checked-out bookings cannot be extended.";
      case "cancelled":
      case "no_show":
        return `${getBookingStatusLabel(booking.status)} bookings cannot be extended.`;
      default:
        return "Only checked-in stays can be extended.";
    }
  }

  if (!isSupportedBookingType(booking.booking_type)) {
    return "Unsupported booking type cannot be extended.";
  }

  const checkInDate = parseTzAwareIsoDate(booking.check_in_at);
  const checkOutDate = parseTzAwareIsoDate(booking.check_out_at);
  if (!checkInDate || !checkOutDate) {
    return "Booking check-in or check-out timestamp is invalid or missing a timezone offset.";
  }

  const stayDiffMs = checkOutDate.getTime() - checkInDate.getTime();
  if (stayDiffMs <= 0) {
    return "Booking check-out time must be strictly after check-in time.";
  }

  const unitMs = getExtensionUnitMs(booking.booking_type);
  if (stayDiffMs % unitMs !== 0) {
    return booking.booking_type === "hourly"
      ? "Hourly stay schedule must be in whole-hour increments to extend."
      : "Full-day stay schedule must be in whole 24-hour day increments to extend.";
  }

  if (
    typeof booking.duration_units !== "number" ||
    !Number.isSafeInteger(booking.duration_units) ||
    booking.duration_units < 1
  ) {
    return "Booking duration metadata is invalid.";
  }

  if (toPaise(booking.unit_rate) === null) {
    return "Booking unit rate snapshot is missing or invalid.";
  }

  return null;
}

/**
 * Return true when a booking is eligible for stay extension ("checked_in" with valid metadata).
 */
export function canExtendBooking(
  booking: Partial<StaffBooking> | null | undefined
): boolean {
  return getExtendBlockReason(booking) === null;
}

function invalidExtensionResult(
  error: string,
  unit: BookingExtensionUnit | null = null
): BookingExtensionValidationResult {
  return {
    valid: false,
    error,
    unit,
    extensionUnits: null,
    projectedCheckOutAt: null,
  };
}

/**
 * Validate a proposed stay extension increment (positive whole hours/days or ExtendBookingPayload)
 * against eligibility, practical max limits, whole-unit rules, and MAX_CURRENCY_AMOUNT.
 */
export function validateBookingExtension(
  booking: Partial<StaffBooking> | null | undefined,
  extensionValue: unknown
): BookingExtensionValidationResult {
  const blockReason = getExtendBlockReason(booking);
  if (blockReason || !booking) {
    return invalidExtensionResult(blockReason ?? "Booking details are unavailable.");
  }

  const descriptor = getAllowedExtensionUnits(booking);
  if (!descriptor || !isSupportedBookingType(booking.booking_type)) {
    return invalidExtensionResult("Unsupported booking type cannot be extended.");
  }

  const checkInDate = parseTzAwareIsoDate(booking.check_in_at);
  const checkOutDate = parseTzAwareIsoDate(booking.check_out_at);
  const unitRatePaise = toPaise(booking.unit_rate);
  if (!checkInDate || !checkOutDate || unitRatePaise === null) {
    return invalidExtensionResult("Booking schedule or rate data is invalid.", descriptor.unit);
  }

  const unitMs = getExtensionUnitMs(booking.booking_type);
  let extensionUnits: number | null = null;
  let projectedCheckOutDate: Date | null = null;

  if (typeof extensionValue === "number") {
    if (!Number.isFinite(extensionValue) || !Number.isInteger(extensionValue)) {
      return invalidExtensionResult(
        `Extension ${descriptor.pluralLabel} must be a whole integer.`,
        descriptor.unit
      );
    }
    if (!Number.isSafeInteger(extensionValue) || extensionValue < 1) {
      return invalidExtensionResult(
        `Extension duration must be at least 1 ${descriptor.singularLabel}.`,
        descriptor.unit
      );
    }
    if (extensionValue > descriptor.maxUnits) {
      return invalidExtensionResult(
        `Stay extensions are capped at ${descriptor.maxUnits} ${descriptor.pluralLabel} per request.`,
        descriptor.unit
      );
    }
    extensionUnits = extensionValue;
    projectedCheckOutDate = new Date(checkOutDate.getTime() + extensionUnits * unitMs);
  } else if (extensionValue && typeof extensionValue === "object" && !Array.isArray(extensionValue)) {
    const record = extensionValue as Record<string, unknown>;
    const hasCheckOut = record.check_out_at !== undefined && record.check_out_at !== null;
    const hasNewCheckOut =
      record.new_check_out_at !== undefined && record.new_check_out_at !== null;
    const hasHours = record.extend_hours !== undefined && record.extend_hours !== null;
    const hasDays = record.extend_days !== undefined && record.extend_days !== null;
    const hasDt = hasCheckOut || hasNewCheckOut;
    const hasDuration = hasHours || hasDays;

    if (!hasDt && !hasDuration) {
      return invalidExtensionResult(
        `Provide extension ${descriptor.pluralLabel} or a new check-out timestamp.`,
        descriptor.unit
      );
    }
    if (hasDt && hasDuration) {
      return invalidExtensionResult(
        "Provide either a new checkout timestamp or an extension duration, not both.",
        descriptor.unit
      );
    }
    if (hasHours && hasDays) {
      return invalidExtensionResult(
        "Provide either extend_hours or extend_days, not both.",
        descriptor.unit
      );
    }

    if (hasHours || hasDays) {
      if (hasHours && booking.booking_type !== "hourly") {
        return invalidExtensionResult(
          "extend_hours can only be used for hourly bookings.",
          descriptor.unit
        );
      }
      if (hasDays && booking.booking_type !== "full_day") {
        return invalidExtensionResult(
          "extend_days can only be used for full_day bookings.",
          descriptor.unit
        );
      }
      const rawUnits = hasHours ? record.extend_hours : record.extend_days;
      if (typeof rawUnits !== "number" || !Number.isFinite(rawUnits) || !Number.isInteger(rawUnits)) {
        return invalidExtensionResult(
          `Extension ${descriptor.pluralLabel} must be a whole integer.`,
          descriptor.unit
        );
      }
      if (!Number.isSafeInteger(rawUnits) || rawUnits < 1) {
        return invalidExtensionResult(
          `Extension duration must be at least 1 ${descriptor.singularLabel}.`,
          descriptor.unit
        );
      }
      if (rawUnits > descriptor.maxUnits) {
        return invalidExtensionResult(
          `Stay extensions are capped at ${descriptor.maxUnits} ${descriptor.pluralLabel} per request.`,
          descriptor.unit
        );
      }
      extensionUnits = rawUnits;
      projectedCheckOutDate = new Date(checkOutDate.getTime() + extensionUnits * unitMs);
    } else {
      const parsedCo = hasCheckOut ? parseTzAwareIsoDate(record.check_out_at) : null;
      const parsedNewCo = hasNewCheckOut ? parseTzAwareIsoDate(record.new_check_out_at) : null;
      if ((hasCheckOut && !parsedCo) || (hasNewCheckOut && !parsedNewCo)) {
        return invalidExtensionResult(
          "New checkout timestamp must be a valid ISO-8601 datetime with timezone offset.",
          descriptor.unit
        );
      }
      if (parsedCo && parsedNewCo && parsedCo.getTime() !== parsedNewCo.getTime()) {
        return invalidExtensionResult(
          "Conflicting check_out_at and new_check_out_at values provided.",
          descriptor.unit
        );
      }
      const targetDate = parsedNewCo ?? parsedCo;
      if (!targetDate || targetDate.getTime() <= checkOutDate.getTime()) {
        return invalidExtensionResult(
          "New check-out time must be strictly after the booking's current check-out time.",
          descriptor.unit
        );
      }
      const extensionDiffMs = targetDate.getTime() - checkOutDate.getTime();
      if (extensionDiffMs % unitMs !== 0) {
        return invalidExtensionResult(
          booking.booking_type === "hourly"
            ? "Hourly bookings must extend in whole-hour increments."
            : "Full-day bookings must extend in whole 24-hour day increments.",
          descriptor.unit
        );
      }
      const computedUnits = extensionDiffMs / unitMs;
      if (!Number.isSafeInteger(computedUnits) || computedUnits < 1) {
        return invalidExtensionResult(
          `Extension duration must be at least 1 ${descriptor.singularLabel}.`,
          descriptor.unit
        );
      }
      if (computedUnits > descriptor.maxUnits) {
        return invalidExtensionResult(
          `Stay extensions are capped at ${descriptor.maxUnits} ${descriptor.pluralLabel} per request.`,
          descriptor.unit
        );
      }
      extensionUnits = computedUnits;
      projectedCheckOutDate = targetDate;
    }
  } else {
    return invalidExtensionResult(
      `Extension ${descriptor.pluralLabel} must be a positive whole integer.`,
      descriptor.unit
    );
  }

  if (!projectedCheckOutDate || Number.isNaN(projectedCheckOutDate.getTime())) {
    return invalidExtensionResult("Projected check-out timestamp is out of range.", descriptor.unit);
  }

  const currentDurationUnits = Math.round(
    (checkOutDate.getTime() - checkInDate.getTime()) / unitMs
  );
  const projectedDurationUnits = currentDurationUnits + extensionUnits;
  const projectedTotalPaise = unitRatePaise * projectedDurationUnits;
  if (!Number.isSafeInteger(projectedTotalPaise) || projectedTotalPaise > MAX_CURRENCY_PAISE) {
    return invalidExtensionResult(
      "Projected stay total exceeds the maximum supported booking amount.",
      descriptor.unit
    );
  }

  return {
    valid: true,
    error: null,
    unit: descriptor.unit,
    extensionUnits,
    projectedCheckOutAt: formatUtcIsoString(projectedCheckOutDate),
  };
}

/**
 * Compute an authoritative non-mutating preview of a booking extension using the booking's
 * original unit_rate snapshot without estimating or fabricating payment/balance state.
 * Returns null if the booking or extension input is invalid.
 */
export function calculateExtendedBookingPreview(
  booking: Partial<StaffBooking> | null | undefined,
  extensionValue: unknown
): ExtendedBookingPreview | null {
  const validation = validateBookingExtension(booking, extensionValue);
  if (
    !validation.valid ||
    validation.extensionUnits === null ||
    validation.projectedCheckOutAt === null ||
    validation.unit === null ||
    !booking ||
    !isSupportedBookingType(booking.booking_type) ||
    typeof booking.id !== "number" ||
    !Number.isSafeInteger(booking.id) ||
    booking.id < 1
  ) {
    return null;
  }

  const descriptor = getAllowedExtensionUnits(booking);
  const checkInDate = parseTzAwareIsoDate(booking.check_in_at);
  const checkOutDate = parseTzAwareIsoDate(booking.check_out_at);
  const unitRatePaise = toPaise(booking.unit_rate);
  if (!descriptor || !checkInDate || !checkOutDate || unitRatePaise === null) {
    return null;
  }

  const unitMs = getExtensionUnitMs(booking.booking_type);
  const currentDurationUnits = Math.round(
    (checkOutDate.getTime() - checkInDate.getTime()) / unitMs
  );
  const projectedDurationUnits = currentDurationUnits + validation.extensionUnits;
  const currentTotalPaise =
    toPaise(booking.total_amount) ?? unitRatePaise * currentDurationUnits;
  const additionalChargePaise = unitRatePaise * validation.extensionUnits;
  const projectedTotalPaise = unitRatePaise * projectedDurationUnits;

  if (
    !Number.isSafeInteger(additionalChargePaise) ||
    !Number.isSafeInteger(projectedTotalPaise) ||
    projectedTotalPaise > MAX_CURRENCY_PAISE
  ) {
    return null;
  }

  const payload: ExtendBookingPayload =
    descriptor.payloadKey === "extend_hours"
      ? { extend_hours: validation.extensionUnits }
      : { extend_days: validation.extensionUnits };

  return {
    bookingId: booking.id,
    bookingReference:
      typeof booking.booking_reference === "string" && booking.booking_reference.trim()
        ? booking.booking_reference
        : `#${booking.id}`,
    bookingType: booking.booking_type,
    unit: descriptor.unit,
    extensionUnits: validation.extensionUnits,
    currentDurationUnits,
    projectedDurationUnits,
    currentCheckOutAt: formatUtcIsoString(checkOutDate),
    projectedCheckOutAt: validation.projectedCheckOutAt,
    projectedCheckOutLabel: formatBookingDateTime(validation.projectedCheckOutAt),
    unitRate: fromPaise(unitRatePaise),
    currentTotalAmount: fromPaise(currentTotalPaise),
    additionalChargeEstimate: fromPaise(additionalChargePaise),
    projectedTotalAmount: fromPaise(projectedTotalPaise),
    payload,
  };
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
