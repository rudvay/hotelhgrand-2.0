import assert from "node:assert/strict";
import test from "node:test";
import type {
  AuthUser,
  BookingFinancialSummary,
  BookingPaymentsResponse,
  PaymentRecord,
  PaymentSummaryResponse,
  PublicBranch,
  StaffBooking,
  StaffRoom,
} from "../src/types/api.ts";
import { formatInr } from "../src/utils/format.ts";
import {
  MANUAL_ROOM_STATUS_TARGETS,
  MAX_BOOKING_EXTENSION_DAYS,
  MAX_BOOKING_EXTENSION_HOURS,
  MAX_INR_CURRENCY_AMOUNT,
  MAX_TRANSACTION_REFERENCE_LENGTH,
  PROPERTY_TIME_ZONE,
  SUPPORTED_PAYMENT_METHODS,
  SUPPORTED_PAYMENT_STATUSES,
  buildBookingReceiptSummary,
  buildBranchComparisonRows,
  buildBranchManagerOperationsKpis,
  buildOwnerOperationsKpis,
  calculateBookingBalanceFromPayments,
  calculateExtendedBookingPreview,
  calculateOperationalOccupancy,
  calculateRemainingBalanceAfterPayment,
  canCheckInBooking,
  canCheckOutBooking,
  canCollectBookingPayment,
  canCompletePendingPayment,
  canCompleteRoomCleaning,
  canExtendBooking,
  canFailPendingPayment,
  canManuallyUpdateRoomStatus,
  canRefundPayment,
  doesRoomStatusTransitionRequireConfirmation,
  formatBookingDateTime,
  formatBookingDuration,
  formatBookingTimeRange,
  formatLocalIsoTimestamp,
  formatOccupancyPercent,
  formatOptionalInr,
  getAllowedExtensionUnits,
  getAllowedManualRoomStatusTargets,
  getBookingSourceLabel,
  getBookingStatusBadgeClass,
  getBookingStatusLabel,
  getBookingTypeLabel,
  getCheckInBlockReason,
  getCheckOutBlockReason,
  getCollectBookingPaymentBlockReason,
  getCompletePendingPaymentBlockReason,
  getExtendBlockReason,
  getLocalDayBoundaries,
  getPaymentMethodLabel,
  getPaymentMethodMeta,
  getPaymentStatusBadgeClass,
  getPaymentStatusLabel,
  getPaymentStatusMeta,
  getPrimaryRoomStatusAction,
  getPropertyCurrentDateKey,
  getRefundBlockReason,
  getRemainingRefundableAmount,
  getRoomStatusLabel,
  isManualRoomStatusTarget,
  isSupportedPaymentMethod,
  isSupportedPaymentStatus,
  parseInrInputToPaise,
  propertyDateToEndBound,
  propertyDateToIsoRange,
  propertyDateToStartBound,
  resolveOperationsScope,
  summarizeRoomOperationalStatuses,
  validateBookingExtension,
  validatePaymentCreationInput,
  validatePaymentNotes,
  validatePaymentRefundInput,
  validatePropertyDateRange,
  validateRefundReason,
  validateTransactionReference,
} from "../src/utils/operations.ts";

function makeRoom(
  id: number,
  status: StaffRoom["status"],
  isActive = true
): StaffRoom {
  return {
    id,
    branch_id: 1,
    category_id: 1,
    room_number: String(100 + id),
    floor: 1,
    status,
    is_active: isActive,
    is_ac: true,
    amenities: [],
    hourly_rate: null,
    full_day_rate: null,
    min_booking_hours: null,
    max_occupancy: null,
    effective_hourly_rate: 750,
    effective_full_day_rate: 4500,
    effective_min_booking_hours: 1,
    effective_max_occupancy: 2,
    notes: null,
    created_at: null,
    updated_at: null,
  };
}

function expectedOffsetString(date: Date): string {
  const totalMinutes = -date.getTimezoneOffset();
  const sign = totalMinutes >= 0 ? "+" : "-";
  const absMinutes = Math.abs(totalMinutes);
  const hours = String(Math.floor(absMinutes / 60)).padStart(2, "0");
  const minutes = String(absMinutes % 60).padStart(2, "0");
  return `${sign}${hours}:${minutes}`;
}

test("getLocalDayBoundaries produces timezone-aware local midnight boundaries", () => {
  const noon = new Date(2026, 11, 3, 14, 25, 10);
  const bounds = getLocalDayBoundaries(noon);
  const expectedStart = new Date(2026, 11, 3, 0, 0, 0, 0);
  const expectedEnd = new Date(2026, 11, 3, 23, 59, 59, 999);

  assert.equal(bounds.date, "2026-12-03");
  assert.ok(bounds.from.endsWith(expectedOffsetString(expectedStart)));
  assert.ok(bounds.to.endsWith(expectedOffsetString(expectedEnd)));
  assert.match(bounds.from, /^2026-12-03T00:00:00[+-]\d{2}:\d{2}$/);
  assert.match(bounds.to, /^2026-12-03T23:59:59\.999[+-]\d{2}:\d{2}$/);
  assert.equal(new Date(bounds.from).getTime(), expectedStart.getTime());
  assert.equal(new Date(bounds.to).getTime(), expectedEnd.getTime());
});

test("getLocalDayBoundaries handles transitions around midnight and year rollover", () => {
  const beforeMidnight = new Date(2026, 11, 31, 23, 59, 59, 999);
  const afterMidnight = new Date(2027, 0, 1, 0, 0, 0, 0);

  const boundsBefore = getLocalDayBoundaries(beforeMidnight);
  const boundsAfter = getLocalDayBoundaries(afterMidnight);

  assert.equal(boundsBefore.date, "2026-12-31");
  assert.equal(boundsAfter.date, "2027-01-01");
  assert.ok(new Date(boundsBefore.to).getTime() < new Date(boundsAfter.from).getTime());
  assert.equal(
    new Date(boundsAfter.from).getTime() - new Date(boundsBefore.to).getTime(),
    1
  );

  assert.throws(() => getLocalDayBoundaries(new Date("invalid")));
  assert.throws(() => formatLocalIsoTimestamp(new Date("invalid")));
});

test("summarizeRoomOperationalStatuses counts active rooms by status and excludes inactive rooms", () => {
  const rooms: StaffRoom[] = [
    makeRoom(1, "available", true),
    makeRoom(2, "available", true),
    makeRoom(3, "occupied", true),
    makeRoom(4, "cleaning", true),
    makeRoom(5, "maintenance", true),
    makeRoom(6, "out_of_service", true),
    makeRoom(7, "available", false),
    makeRoom(8, "maintenance", false),
    makeRoom(9, "cleaning", false),
  ];

  const summary = summarizeRoomOperationalStatuses(rooms);
  assert.deepEqual(summary, {
    totalRooms: 9,
    activeRooms: 6,
    inactiveRooms: 3,
    available: 2,
    occupied: 1,
    cleaning: 1,
    maintenance: 1,
    out_of_service: 1,
  });

  assert.deepEqual(summarizeRoomOperationalStatuses([]), {
    totalRooms: 0,
    activeRooms: 0,
    inactiveRooms: 0,
    available: 0,
    occupied: 0,
    cleaning: 0,
    maintenance: 0,
    out_of_service: 0,
  });
});

test("calculateOperationalOccupancy handles zero, 0%, partial, and 100% occupancy safely", () => {
  assert.equal(calculateOperationalOccupancy(0, 0), 0);
  assert.equal(calculateOperationalOccupancy(3, 0), 0);
  assert.equal(calculateOperationalOccupancy(-1, 10), 0);
  assert.equal(calculateOperationalOccupancy(Number.NaN, 10), 0);
  assert.equal(calculateOperationalOccupancy(0, 10), 0);
  assert.equal(calculateOperationalOccupancy(10, 10), 100);
  assert.equal(calculateOperationalOccupancy(12, 10), 100);
  assert.equal(calculateOperationalOccupancy(2, 3), 66.7);

  assert.equal(formatOccupancyPercent(0), "0%");
  assert.equal(formatOccupancyPercent(66.7), "66.7%");
  assert.equal(formatOccupancyPercent(100), "100%");
  assert.equal(formatOccupancyPercent(Number.NaN), "0%");
});

test("booking status, source, type, and room status labels handle valid and fallback values", () => {
  assert.equal(getBookingStatusLabel("pending"), "Pending");
  assert.equal(getBookingStatusLabel("confirmed"), "Confirmed");
  assert.equal(getBookingStatusLabel("checked_in"), "Checked In");
  assert.equal(getBookingStatusLabel("checked_out"), "Checked Out");
  assert.equal(getBookingStatusLabel("cancelled"), "Cancelled");
  assert.equal(getBookingStatusLabel("no_show"), "No-Show");
  assert.equal(getBookingStatusLabel("unexpected"), "Unknown");
  assert.equal(getBookingStatusLabel(null), "Unknown");
  assert.equal(getBookingStatusLabel(undefined), "Unknown");

  assert.equal(getBookingSourceLabel("online"), "Online");
  assert.equal(getBookingSourceLabel("offline"), "Offline");
  assert.equal(getBookingSourceLabel("walk_in"), "Walk-In");
  assert.equal(getBookingSourceLabel("kiosk"), "Unknown");
  assert.equal(getBookingSourceLabel(null), "Unknown");

  assert.equal(getBookingTypeLabel("hourly"), "Hourly");
  assert.equal(getBookingTypeLabel("full_day"), "Full-Day");
  assert.equal(getBookingTypeLabel("weekly"), "Unknown");
  assert.equal(getBookingTypeLabel(undefined), "Unknown");

  assert.equal(getRoomStatusLabel("available"), "Available");
  assert.equal(getRoomStatusLabel("occupied"), "Occupied");
  assert.equal(getRoomStatusLabel("cleaning"), "Cleaning");
  assert.equal(getRoomStatusLabel("maintenance"), "Maintenance");
  assert.equal(getRoomStatusLabel("out_of_service"), "Out of Service");
  assert.equal(getRoomStatusLabel("other"), "Unknown");

  assert.equal(getBookingStatusBadgeClass("checked_in"), "badge-navy");
  assert.equal(getBookingStatusBadgeClass("checked_out"), "badge-success");
  assert.equal(getBookingStatusBadgeClass("unexpected"), "badge-non-ac");
});

test("booking time, duration, and INR financial helpers format consistently in Asia/Kolkata", () => {
  const istStart = "2026-12-03T10:00:00+05:30";
  const istEndSameDay = "2026-12-03T14:00:00+05:30";
  const istEndNextDay = "2026-12-04T12:00:00+05:30";

  // Explicit UTC & non-UTC offsets format in Asia/Kolkata regardless of host timezone
  assert.match(formatBookingDateTime("2026-12-03T09:00:00Z"), /^03 Dec 2026,\s*02:30 pm$/i);
  assert.match(formatBookingDateTime("2026-12-03T01:00:00-05:00"), /^03 Dec 2026,\s*11:30 am$/i);

  // Timestamps near UTC midnight resolve to the correct India calendar date
  assert.match(formatBookingDateTime("2026-12-03T18:29:00Z"), /^03 Dec 2026,\s*11:59 pm$/i);
  assert.match(formatBookingDateTime("2026-12-03T19:15:00Z"), /^04 Dec 2026,\s*12:45 am$/i);

  // Same India calendar day across UTC midnight formats as same-day hourly window
  const sameIndiaDayAcrossUtcMidnight = formatBookingTimeRange(
    "2026-12-03T19:00:00Z",
    "2026-12-04T02:00:00Z",
    "hourly"
  );
  assert.match(sameIndiaDayAcrossUtcMidnight, /^04 Dec 2026,\s*12:30 am – 07:30 am$/i);
  assert.ok(!sameIndiaDayAcrossUtcMidnight.includes("→"));

  // Different India calendar days within same UTC day format with multi-day arrow
  const acrossIndiaMidnightSameUtcDay = formatBookingTimeRange(
    "2026-12-03T17:00:00Z",
    "2026-12-03T19:30:00Z",
    "hourly"
  );
  assert.ok(acrossIndiaMidnightSameUtcDay.includes("→"));
  assert.match(acrossIndiaMidnightSameUtcDay, /03 Dec 2026.*→.*04 Dec 2026/);

  const sameDayHourlyRange = formatBookingTimeRange(istStart, istEndSameDay, "hourly");
  assert.ok(sameDayHourlyRange.includes("–"));
  assert.ok(!sameDayHourlyRange.includes("→"));

  const multiDayRange = formatBookingTimeRange(istStart, istEndNextDay, "full_day");
  assert.ok(multiDayRange.includes("→"));

  // Missing or invalid dates never throw
  assert.equal(formatBookingDateTime(null), "—");
  assert.equal(formatBookingDateTime(""), "—");
  assert.equal(formatBookingDateTime("not-a-date"), "—");
  assert.equal(formatBookingTimeRange(null, undefined, "hourly"), "—");
  assert.equal(
    formatBookingTimeRange("invalid", istEndNextDay),
    `— → ${formatBookingDateTime(istEndNextDay)}`
  );

  assert.equal(formatBookingDuration("hourly", 1), "1 hr");
  assert.equal(formatBookingDuration("hourly", 4), "4 hrs");
  assert.equal(formatBookingDuration("full_day", 1), "1 day");
  assert.equal(formatBookingDuration("full_day", 3), "3 days");
  assert.equal(formatBookingDuration("hourly", 0), "—");
  assert.equal(formatBookingDuration("hourly", null), "—");

  assert.match(formatOptionalInr(3200), /3,200/);
  assert.equal(formatOptionalInr(0), formatInr(0));
  assert.equal(formatOptionalInr(0), "₹0.00");
  assert.equal(formatOptionalInr(null), "—");
  assert.equal(formatOptionalInr(undefined), "—");
  assert.equal(formatOptionalInr(Number.NaN), "—");
});

test("property-timezone date key and ISO boundary helpers enforce Asia/Kolkata and strict calendar validation", () => {
  assert.equal(PROPERTY_TIME_ZONE, "Asia/Kolkata");

  // UTC instant that is still 2026-12-03 in UTC/Americas, but already 2026-12-04 in India (+05:30)
  assert.equal(getPropertyCurrentDateKey(new Date("2026-12-03T18:29:59Z")), "2026-12-03");
  assert.equal(getPropertyCurrentDateKey(new Date("2026-12-03T18:30:00Z")), "2026-12-04");
  assert.equal(getPropertyCurrentDateKey(new Date("2026-12-31T19:00:00Z")), "2027-01-01");
  assert.throws(() => getPropertyCurrentDateKey(new Date("invalid")));

  // Valid start, end, and range conversions including leap-year Feb 29
  assert.equal(propertyDateToStartBound("2026-12-03"), "2026-12-03T00:00:00+05:30");
  assert.equal(propertyDateToEndBound("2026-12-03"), "2026-12-03T23:59:59.999999+05:30");
  assert.deepEqual(propertyDateToIsoRange("2024-02-29"), {
    from: "2024-02-29T00:00:00+05:30",
    to: "2024-02-29T23:59:59.999999+05:30",
  });

  // Invalid dates & calendar rollovers return null (never silently normalized)
  for (const badDate of [
    "",
    "   ",
    "2025-02-29",
    "2026-04-31",
    "2026-13-01",
    "2026-00-10",
    "2026-02-00",
    "0000-01-01",
    "2026-2-3",
    "2026/12/03",
    "not-a-date",
  ]) {
    assert.equal(propertyDateToStartBound(badDate), null, `Expected null start for ${badDate}`);
    assert.equal(propertyDateToEndBound(badDate), null, `Expected null end for ${badDate}`);
    assert.equal(propertyDateToIsoRange(badDate), null, `Expected null range for ${badDate}`);
  }
});

test("validatePropertyDateRange checks date validity and ensures check_in_from is not later than check_in_to", () => {
  assert.deepEqual(validatePropertyDateRange("", ""), { valid: true, error: null });
  assert.deepEqual(validatePropertyDateRange(null, undefined), { valid: true, error: null });
  assert.deepEqual(validatePropertyDateRange("2026-12-03", ""), { valid: true, error: null });
  assert.deepEqual(validatePropertyDateRange("", "2026-12-05"), { valid: true, error: null });
  assert.deepEqual(validatePropertyDateRange("2026-12-03", "2026-12-03"), {
    valid: true,
    error: null,
  });
  assert.deepEqual(validatePropertyDateRange("2026-12-03", "2026-12-05"), {
    valid: true,
    error: null,
  });

  const reversed = validatePropertyDateRange("2026-12-06", "2026-12-03");
  assert.equal(reversed.valid, false);
  assert.ok(reversed.error);

  const invalidStart = validatePropertyDateRange("2025-02-29", "2026-12-03");
  assert.equal(invalidStart.valid, false);
  assert.ok(invalidStart.error);

  const invalidEnd = validatePropertyDateRange("2026-12-01", "2026-04-31");
  assert.equal(invalidEnd.valid, false);
  assert.ok(invalidEnd.error);
});

function makeAuthUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 1,
    full_name: "Staff Member",
    email: "staff@hotelhgrand.com",
    phone: null,
    role: "owner",
    branch_id: null,
    is_active: true,
    created_at: null,
    ...overrides,
  };
}

function makePaymentSummary(
  branchId: number | null,
  net: number,
  gross = net,
  refunded = 0,
  totalPayments = 4
): PaymentSummaryResponse {
  return {
    currency: "INR",
    branch_id: branchId,
    filters: {
      start_date: "2026-12-03T00:00:00+05:30",
      end_date: "2026-12-03T23:59:59.999999+05:30",
    },
    total_payments: totalPayments,
    gross_collected_amount: gross,
    total_refunded_amount: refunded,
    net_collected_amount: net,
    counts_by_status: {
      pending: 0,
      completed: totalPayments,
      failed: 0,
      refunded: 0,
      partially_refunded: 0,
    },
    counts_by_method: {
      card: totalPayments,
      upi: 0,
      cash: 0,
      bank_transfer: 0,
      wallet: 0,
    },
    definitions: {
      gross_collected_amount: "Gross",
      total_refunded_amount: "Refunded",
      net_collected_amount: "Net",
    },
  };
}

function makeBranch(id: number, code: string, name: string, city: string): PublicBranch {
  return {
    id,
    code,
    name,
    city,
    address: `${name} Road`,
    state: "State",
    country: "India",
    postal_code: "400001",
    phone: "+91 22 0000 0000",
    email: null,
  };
}

test("resolveOperationsScope enforces owner branch selection vs fixed branch-manager scoping", () => {
  const owner = makeAuthUser({ role: "owner", branch_id: null });
  assert.deepEqual(resolveOperationsScope(owner, null), {
    role: "owner",
    isOwner: true,
    isBranchManager: false,
    canSelectBranch: true,
    effectiveBranchId: null,
    missingAssignedBranch: false,
  });
  assert.deepEqual(resolveOperationsScope(owner, 3), {
    role: "owner",
    isOwner: true,
    isBranchManager: false,
    canSelectBranch: true,
    effectiveBranchId: 3,
    missingAssignedBranch: false,
  });
  assert.equal(resolveOperationsScope(owner, -2).effectiveBranchId, null);

  // Branch manager always stays locked to assigned branch_id even if selectedBranchId differs
  const manager = makeAuthUser({ role: "branch_manager", branch_id: 2 });
  assert.deepEqual(resolveOperationsScope(manager, 4), {
    role: "branch_manager",
    isOwner: false,
    isBranchManager: true,
    canSelectBranch: false,
    effectiveBranchId: 2,
    missingAssignedBranch: false,
  });

  // Missing assigned branch is flagged explicitly for branch manager
  const misconfiguredManager = makeAuthUser({ role: "branch_manager", branch_id: null });
  assert.deepEqual(resolveOperationsScope(misconfiguredManager, 1), {
    role: "branch_manager",
    isOwner: false,
    isBranchManager: true,
    canSelectBranch: false,
    effectiveBranchId: null,
    missingAssignedBranch: true,
  });

  // Null / customer users cannot select branches
  assert.equal(resolveOperationsScope(null).canSelectBranch, false);
  assert.equal(
    resolveOperationsScope(makeAuthUser({ role: "customer", branch_id: null }), 1)
      .effectiveBranchId,
    null
  );
});

test("KPI builders map owner (3) and branch-manager (4) metrics and preserve unknown values without zero substitution", () => {
  const roomSummary = summarizeRoomOperationalStatuses([
    makeRoom(1, "occupied", true),
    makeRoom(2, "occupied", true),
    makeRoom(3, "available", true),
    makeRoom(4, "cleaning", true),
  ]);
  const paymentSummary = makePaymentSummary(2, 18500, 20000, 1500, 6);

  const ownerItems = buildOwnerOperationsKpis({
    roomSummary,
    paymentSummary,
    checkedInStaysCount: 5,
    scopeLabel: "All Active Branches",
  });
  assert.equal(ownerItems.length, 3);
  assert.equal(ownerItems[0].label, "Operational Room Occupancy");
  assert.equal(ownerItems[0].value, "50%");
  assert.equal(ownerItems[1].label, "Today's Net Payment Collections");
  assert.equal(ownerItems[1].value, "₹18,500.00");
  assert.match(ownerItems[1].description ?? "", /payment creation date/i);
  assert.doesNotMatch(ownerItems[1].label, /stay[- ]date revenue/i);
  assert.equal(ownerItems[2].label, "Currently Checked-In Stays");
  assert.equal(ownerItems[2].value, 5);

  const managerItems = buildBranchManagerOperationsKpis({
    roomSummary,
    paymentSummary,
    checkedInStaysCount: 0,
    todayCheckInsCount: 7,
    scopeLabel: "Grand Mumbai",
  });
  assert.equal(managerItems.length, 4);
  assert.equal(managerItems[2].value, 0);
  assert.equal(managerItems[3].label, "Scheduled Check-Ins Today");
  assert.equal(managerItems[3].value, 7);

  // Unknown/null metrics remain "—", never substituted with 0
  const unknownItems = buildBranchManagerOperationsKpis({
    roomSummary: null,
    paymentSummary: null,
    checkedInStaysCount: null,
    todayCheckInsCount: undefined,
  });
  assert.deepEqual(
    unknownItems.map((item) => item.value),
    ["—", "—", "—", "—"]
  );
});

test("buildBranchComparisonRows groups active-branch rooms, handles partial failures, and reads server pagination totals", () => {
  const activeBranches: PublicBranch[] = [
    makeBranch(1, "MUM-01", "Grand Mumbai", "Mumbai"),
    makeBranch(2, "BLR-01", "Grand Bengaluru", "Bengaluru"),
    makeBranch(3, "GOA-01", "Grand Goa", "Panaji"),
  ];

  const allRooms: StaffRoom[] = [
    { ...makeRoom(1, "occupied", true), branch_id: 1 },
    { ...makeRoom(2, "available", true), branch_id: 1 },
    { ...makeRoom(3, "cleaning", false), branch_id: 1 }, // inactive excluded
    { ...makeRoom(4, "occupied", true), branch_id: 2 },
    { ...makeRoom(5, "maintenance", true), branch_id: 2 },
    { ...makeRoom(6, "available", true), branch_id: 99 }, // inactive/non-listed branch ignored
  ];

  // Even with only 1 paginated row in bookings array, bookingCount must use pagination.total (47)
  const stubBookings = [{} as StaffBooking];
  const rows = buildBranchComparisonRows(activeBranches, allRooms, {
    1: {
      paymentSummary: makePaymentSummary(1, 32400, 32400, 0, 9),
      bookingsResponse: {
        pagination: {
          page: 1,
          limit: 1,
          total: 47,
          total_pages: 47,
          has_next: true,
          has_prev: false,
        },
      },
    },
    // Branch 2: payment summary failed (null), booking response succeeded with 0 total
    2: {
      paymentSummary: null,
      bookingsResponse: {
        pagination: {
          page: 1,
          limit: 1,
          total: 0,
          total_pages: 0,
          has_next: false,
          has_prev: false,
        },
      },
    },
    // Branch 3: both missing (simulates partial failure)
    99: {
      paymentSummary: makePaymentSummary(99, 99999),
      bookingTotal: 99,
    },
  });

  assert.equal(stubBookings.length, 1);
  assert.equal(rows.length, 3);

  assert.deepEqual(rows[0], {
    branchId: 1,
    branchName: "Grand Mumbai",
    branchCode: "MUM-01",
    city: "Mumbai",
    activeRooms: 2,
    occupiedRooms: 1,
    availableRooms: 1,
    cleaningRooms: 0,
    maintenanceRooms: 0,
    occupancyPercent: 50,
    todayRevenue: 32400,
    bookingCount: 47,
  });

  assert.equal(rows[1].activeRooms, 2);
  assert.equal(rows[1].occupiedRooms, 1);
  assert.equal(rows[1].occupancyPercent, 50);
  assert.equal(rows[1].todayRevenue, null);
  assert.equal(rows[1].bookingCount, 0);

  assert.equal(rows[2].activeRooms, 0);
  assert.equal(rows[2].todayRevenue, null);
  assert.equal(rows[2].bookingCount, null);

  // When room list itself fails to load (null), room metrics stay null instead of 0
  const rowsWithoutRooms = buildBranchComparisonRows(activeBranches, null, {});
  assert.equal(rowsWithoutRooms[0].activeRooms, null);
  assert.equal(rowsWithoutRooms[0].occupiedRooms, null);
  assert.equal(rowsWithoutRooms[0].occupancyPercent, null);
});

test("manual room-status transition helpers allow housekeeping/maintenance statuses, block occupied, and prioritize cleaning completion", () => {
  assert.deepEqual(MANUAL_ROOM_STATUS_TARGETS, [
    "available",
    "cleaning",
    "maintenance",
    "out_of_service",
  ]);
  assert.equal(isManualRoomStatusTarget("available"), true);
  assert.equal(isManualRoomStatusTarget("cleaning"), true);
  assert.equal(isManualRoomStatusTarget("maintenance"), true);
  assert.equal(isManualRoomStatusTarget("out_of_service"), true);
  assert.equal(isManualRoomStatusTarget("occupied"), false);
  assert.equal(isManualRoomStatusTarget("renovating"), false);
  assert.equal(isManualRoomStatusTarget(null), false);
  assert.equal(isManualRoomStatusTarget(undefined), false);

  // Occupied rooms are locked from manual status transitions
  const occupiedRoom = makeRoom(1, "occupied", true);
  assert.equal(canManuallyUpdateRoomStatus(occupiedRoom), false);
  assert.equal(canManuallyUpdateRoomStatus("occupied"), false);
  assert.deepEqual(getAllowedManualRoomStatusTargets(occupiedRoom), []);
  assert.equal(canCompleteRoomCleaning(occupiedRoom), false);
  assert.equal(getPrimaryRoomStatusAction(occupiedRoom), null);

  // Cleaning room exposes cleaning -> available as primary action and excludes occupied
  const cleaningRoom = makeRoom(2, "cleaning", true);
  assert.equal(canManuallyUpdateRoomStatus(cleaningRoom), true);
  assert.deepEqual(getAllowedManualRoomStatusTargets(cleaningRoom), [
    "available",
    "maintenance",
    "out_of_service",
  ]);
  assert.equal(canCompleteRoomCleaning(cleaningRoom), true);
  assert.deepEqual(getPrimaryRoomStatusAction(cleaningRoom), {
    targetStatus: "available",
    label: "Complete Cleaning",
    requiresConfirmation: false,
    isCleaningCompletion: true,
  });

  // Available / maintenance / out_of_service rooms allow manual transitions excluding self and occupied
  assert.deepEqual(getAllowedManualRoomStatusTargets(makeRoom(3, "available", true)), [
    "cleaning",
    "maintenance",
    "out_of_service",
  ]);
  assert.deepEqual(getAllowedManualRoomStatusTargets("maintenance"), [
    "available",
    "cleaning",
    "out_of_service",
  ]);
  assert.deepEqual(getAllowedManualRoomStatusTargets("out_of_service"), [
    "available",
    "cleaning",
    "maintenance",
  ]);
  assert.equal(getPrimaryRoomStatusAction("available"), null);

  // Unknown/invalid statuses fail closed
  assert.equal(canManuallyUpdateRoomStatus("unexpected"), false);
  assert.equal(canManuallyUpdateRoomStatus(null), false);
  assert.deepEqual(getAllowedManualRoomStatusTargets("unexpected"), []);
  assert.equal(canCompleteRoomCleaning(undefined), false);

  // Confirmation helper highlights disruptive offline transitions
  assert.equal(doesRoomStatusTransitionRequireConfirmation("available"), false);
  assert.equal(doesRoomStatusTransitionRequireConfirmation("cleaning"), false);
  assert.equal(doesRoomStatusTransitionRequireConfirmation("maintenance"), true);
  assert.equal(doesRoomStatusTransitionRequireConfirmation("out_of_service"), true);
});

function makeLifecycleBooking(
  bookingStatus: StaffBooking["status"],
  roomStatus?: StaffRoom["status"] | null
): Pick<StaffBooking, "status" | "room"> {
  return {
    status: bookingStatus,
    room:
      roomStatus === undefined
        ? undefined
        : roomStatus === null
          ? undefined
          : {
              id: 1,
              room_number: "101",
              floor: 1,
              status: roomStatus,
              is_ac: true,
              category_id: 1,
              category_name: "Deluxe",
            },
  };
}

test("booking check-in and check-out lifecycle helpers enforce status and room operational readiness", () => {
  // Confirmed + available room -> check-in allowed (no payment gate enforced)
  const ready = makeLifecycleBooking("confirmed", "available");
  assert.equal(canCheckInBooking(ready), true);
  assert.equal(getCheckInBlockReason(ready), null);

  // Confirmed + unbookable or occupied room statuses -> blocked with clear explanations
  const cleaning = makeLifecycleBooking("confirmed", "cleaning");
  assert.equal(canCheckInBooking(cleaning), false);
  assert.match(getCheckInBlockReason(cleaning) ?? "", /cleaning/i);

  const maintenance = makeLifecycleBooking("confirmed", "maintenance");
  assert.equal(canCheckInBooking(maintenance), false);
  assert.match(getCheckInBlockReason(maintenance) ?? "", /maintenance/i);

  const oos = makeLifecycleBooking("confirmed", "out_of_service");
  assert.equal(canCheckInBooking(oos), false);
  assert.match(getCheckInBlockReason(oos) ?? "", /out of service/i);

  const occupied = makeLifecycleBooking("confirmed", "occupied");
  assert.equal(canCheckInBooking(occupied), false);
  assert.match(getCheckInBlockReason(occupied) ?? "", /occupied/i);

  // Non-confirmed booking statuses -> check-in blocked
  for (const blockedStatus of ["pending", "checked_in", "checked_out", "cancelled", "no_show"] as const) {
    const b = makeLifecycleBooking(blockedStatus, "available");
    assert.equal(canCheckInBooking(b), false, `Expected check-in blocked for ${blockedStatus}`);
    assert.ok(getCheckInBlockReason(b));
  }

  // Checked-in booking -> check-out allowed; all other statuses -> blocked
  const checkedIn = makeLifecycleBooking("checked_in", "occupied");
  assert.equal(canCheckOutBooking(checkedIn), true);
  assert.equal(getCheckOutBlockReason(checkedIn), null);

  for (const blockedOutStatus of ["pending", "confirmed", "checked_out", "cancelled", "no_show"] as const) {
    const b = makeLifecycleBooking(blockedOutStatus, "available");
    assert.equal(
      canCheckOutBooking(b),
      false,
      `Expected check-out blocked for ${blockedOutStatus}`
    );
    assert.ok(getCheckOutBlockReason(b));
  }

  // Missing room or invalid/null booking handled safely
  const missingRoom = makeLifecycleBooking("confirmed", null);
  assert.equal(canCheckInBooking(missingRoom), false);
  assert.match(getCheckInBlockReason(missingRoom) ?? "", /unavailable/i);

  assert.equal(canCheckInBooking(null), false);
  assert.equal(canCheckInBooking(undefined), false);
  assert.ok(getCheckInBlockReason(null));
  assert.equal(canCheckOutBooking(null), false);
  assert.equal(canCheckOutBooking(undefined), false);
  assert.ok(getCheckOutBlockReason(undefined));

  const badStatus = { status: "weird" as StaffBooking["status"], room: undefined };
  assert.equal(canCheckInBooking(badStatus), false);
  assert.ok(getCheckInBlockReason(badStatus));
  assert.equal(canCheckOutBooking(badStatus), false);
  assert.ok(getCheckOutBlockReason(badStatus));
});

function makeExtendableBooking(overrides: Partial<StaffBooking> = {}): StaffBooking {
  return {
    id: 901,
    booking_reference: "HGR-EXT901",
    branch_id: 1,
    room_id: 15,
    user_id: 55,
    booking_type: "hourly",
    booking_source: "walk_in",
    status: "checked_in",
    check_in_at: "2026-12-03T10:00:00Z",
    check_out_at: "2026-12-03T12:00:00Z",
    actual_check_in_at: "2026-12-03T10:05:00Z",
    actual_check_out_at: null,
    guest_count: 2,
    duration_units: 2,
    unit_rate: 899.99,
    total_amount: 1799.98,
    special_requests: null,
    cancellation_reason: null,
    created_at: "2026-12-03T09:50:00Z",
    updated_at: "2026-12-03T10:05:00Z",
    ...overrides,
  };
}

test("booking extension eligibility, unit descriptors, and status/field rejection behave safely", () => {
  // Checked-in hourly & full_day bookings are eligible
  const hourly = makeExtendableBooking({ booking_type: "hourly" });
  const fullDay = makeExtendableBooking({
    booking_type: "full_day",
    check_in_at: "2026-12-03T06:30:00Z",
    check_out_at: "2026-12-04T06:30:00Z",
    duration_units: 1,
    unit_rate: 4500,
    total_amount: 4500,
  });

  assert.equal(canExtendBooking(hourly), true);
  assert.equal(getExtendBlockReason(hourly), null);
  assert.deepEqual(getAllowedExtensionUnits(hourly), {
    unit: "hours",
    singularLabel: "hour",
    pluralLabel: "hours",
    maxUnits: MAX_BOOKING_EXTENSION_HOURS,
    payloadKey: "extend_hours",
  });

  assert.equal(canExtendBooking(fullDay), true);
  assert.equal(getExtendBlockReason(fullDay), null);
  assert.deepEqual(getAllowedExtensionUnits(fullDay), {
    unit: "days",
    singularLabel: "day",
    pluralLabel: "days",
    maxUnits: MAX_BOOKING_EXTENSION_DAYS,
    payloadKey: "extend_days",
  });

  // Non-checked_in statuses must be rejected with clear explanations
  for (const blockedStatus of [
    "pending",
    "confirmed",
    "checked_out",
    "cancelled",
    "no_show",
  ] as const) {
    const blocked = makeExtendableBooking({ status: blockedStatus });
    assert.equal(canExtendBooking(blocked), false, `Expected ${blockedStatus} to be non-extendable`);
    assert.ok(getExtendBlockReason(blocked));
    assert.equal(validateBookingExtension(blocked, 1).valid, false);
    assert.equal(calculateExtendedBookingPreview(blocked, 1), null);
  }

  // Unsupported booking type, missing/invalid timestamps, invalid duration/rate, and null booking fail safely
  const badBookings = [
    null,
    undefined,
    makeExtendableBooking({ booking_type: "weekly" as StaffBooking["booking_type"] }),
    makeExtendableBooking({ check_in_at: null }),
    makeExtendableBooking({ check_out_at: null }),
    makeExtendableBooking({ check_in_at: "2026-12-03T10:00:00" }), // missing timezone offset
    makeExtendableBooking({ check_out_at: "2026-12-03T10:00:00Z" }), // checkout == checkin
    makeExtendableBooking({ check_out_at: "2026-12-03T09:00:00Z" }), // checkout < checkin
    makeExtendableBooking({ check_out_at: "2026-12-03T11:30:00Z" }), // non-whole hour schedule
    makeExtendableBooking({ duration_units: 0 }),
    makeExtendableBooking({ unit_rate: -100 }),
    makeExtendableBooking({ unit_rate: Number.NaN }),
    makeExtendableBooking({ id: 0 }),
  ];
  for (const invalidBooking of badBookings) {
    assert.equal(canExtendBooking(invalidBooking), false);
    assert.ok(getExtendBlockReason(invalidBooking));
    assert.equal(validateBookingExtension(invalidBooking, 1).valid, false);
    assert.equal(calculateExtendedBookingPreview(invalidBooking, 1), null);
  }

  assert.equal(getAllowedExtensionUnits(null), null);
  assert.equal(getAllowedExtensionUnits({ booking_type: "other" as StaffBooking["booking_type"] }), null);
});

test("validateBookingExtension enforces integer bounds, max caps, and payload variants safely", () => {
  const hourly = makeExtendableBooking();
  const fullDay = makeExtendableBooking({
    booking_type: "full_day",
    check_in_at: "2026-12-03T12:00:00+05:30",
    check_out_at: "2026-12-04T12:00:00+05:30",
    duration_units: 1,
    unit_rate: 7000,
    total_amount: 7000,
  });

  // Zero, negative, fractional, non-finite, non-number, and excessive values rejected without throwing
  for (const invalidInput of [
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    MAX_BOOKING_EXTENSION_HOURS + 1,
    "2",
    null,
    undefined,
    true,
    {},
    { extend_days: 1 }, // mismatched for hourly
    { extend_hours: 1, extend_days: 1 },
    { extend_hours: 1, check_out_at: "2026-12-03T13:00:00Z" },
    { check_out_at: "2026-12-03T12:00:00Z" }, // equal to existing check_out_at
    { check_out_at: "2026-12-03T11:00:00Z" }, // earlier than existing check_out_at
    { check_out_at: "2026-12-03T12:30:00Z" }, // fractional half hour
    { check_out_at: "2026-12-03T13:00:00" }, // missing timezone offset
    {
      check_out_at: "2026-12-03T13:00:00Z",
      new_check_out_at: "2026-12-03T14:00:00Z",
    },
  ]) {
    const res = validateBookingExtension(hourly, invalidInput);
    assert.equal(res.valid, false);
    assert.ok(res.error);
    assert.equal(calculateExtendedBookingPreview(hourly, invalidInput), null);
  }

  // Full-day max cap and mismatched extend_hours rejected cleanly
  assert.equal(validateBookingExtension(fullDay, MAX_BOOKING_EXTENSION_DAYS + 1).valid, false);
  assert.equal(validateBookingExtension(fullDay, { extend_hours: 24 }).valid, false);
  assert.equal(
    validateBookingExtension(fullDay, { check_out_at: "2026-12-04T18:00:00+05:30" }).valid,
    false
  ); // 6h is not whole 24-hour day

  // Currency max amount (INR 99,999,999.99) cap enforced
  const highRateDay = makeExtendableBooking({
    booking_type: "full_day",
    check_in_at: "2026-12-03T12:00:00Z",
    check_out_at: "2026-12-04T12:00:00Z",
    duration_units: 1,
    unit_rate: 50000000,
    total_amount: 50000000,
  });
  const capFail = validateBookingExtension(highRateDay, 1);
  assert.equal(capFail.valid, false);
  assert.match(capFail.error ?? "", /maximum supported booking amount/i);
  assert.equal(calculateExtendedBookingPreview(highRateDay, 1), null);
});

test("calculateExtendedBookingPreview preserves original unit_rate, avoids float drift, handles UTC/IST cleanly, and does not mutate booking", () => {
  // 1. Hourly extension preserving original decimal unit_rate (899.99 -> exact paise total) & crossing IST midnight
  const hourlyIst = makeExtendableBooking({
    booking_type: "hourly",
    check_in_at: "2026-12-03T17:00:00+05:30", // 11:30Z
    check_out_at: "2026-12-03T19:00:00+05:30", // 13:30Z
    duration_units: 2,
    unit_rate: 899.99,
    total_amount: 1799.98,
  });
  const originalSnapshot = JSON.stringify(hourlyIst);

  const hourlyPreview = calculateExtendedBookingPreview(hourlyIst, 6);
  assert.ok(hourlyPreview);
  assert.equal(hourlyPreview.bookingId, 901);
  assert.equal(hourlyPreview.unit, "hours");
  assert.equal(hourlyPreview.extensionUnits, 6);
  assert.equal(hourlyPreview.currentDurationUnits, 2);
  assert.equal(hourlyPreview.projectedDurationUnits, 8);
  assert.equal(hourlyPreview.currentCheckOutAt, "2026-12-03T13:30:00Z");
  assert.equal(hourlyPreview.projectedCheckOutAt, "2026-12-03T19:30:00Z"); // 2026-12-04 01:00 IST
  assert.equal(
    hourlyPreview.projectedCheckOutLabel,
    formatBookingDateTime("2026-12-03T19:30:00Z")
  );
  assert.equal(hourlyPreview.unitRate, 899.99);
  assert.equal(hourlyPreview.additionalChargeEstimate, 5399.94); // 6 * 899.99 exact
  assert.equal(hourlyPreview.projectedTotalAmount, 7199.92); // 8 * 899.99 exact
  assert.deepEqual(hourlyPreview.payload, { extend_hours: 6 });
  // Preview does NOT fabricate paid/refunded/outstanding fields and never mutates original booking
  assert.equal("outstandingBalance" in hourlyPreview, false);
  assert.equal("paidAmount" in hourlyPreview, false);
  assert.equal(JSON.stringify(hourlyIst), originalSnapshot);

  // 2. Full-day extension across UTC year rollover using explicit ExtendBookingPayload
  const fullDayRollover = makeExtendableBooking({
    id: 902,
    booking_reference: "HGR-FD902",
    booking_type: "full_day",
    check_in_at: "2026-12-30T18:30:00Z", // 2026-12-31 00:00 IST
    check_out_at: "2026-12-31T18:30:00Z", // 2027-01-01 00:00 IST
    duration_units: 1,
    unit_rate: 7000,
    total_amount: 7000,
  });

  const dayPreview = calculateExtendedBookingPreview(fullDayRollover, { extend_days: 2 });
  assert.ok(dayPreview);
  assert.equal(dayPreview.unit, "days");
  assert.equal(dayPreview.extensionUnits, 2);
  assert.equal(dayPreview.projectedDurationUnits, 3);
  assert.equal(dayPreview.projectedCheckOutAt, "2027-01-02T18:30:00Z"); // 2027-01-03 00:00 IST
  assert.equal(dayPreview.additionalChargeEstimate, 14000);
  assert.equal(dayPreview.projectedTotalAmount, 21000);
  assert.deepEqual(dayPreview.payload, { extend_days: 2 });
  assert.equal(fullDayRollover.duration_units, 1);
  assert.equal(fullDayRollover.total_amount, 7000);
});

function makePaymentRecord(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    id: 401,
    booking_id: 901,
    branch_id: 1,
    user_id: 55,
    amount: 1000,
    currency: "INR",
    payment_method: "upi",
    status: "completed",
    transaction_reference: "UTR-401",
    paid_at: "2026-12-03T10:15:00Z",
    notes: "Front desk UPI",
    refunded_amount: 0,
    net_paid_amount: 1000,
    refundable_amount: 1000,
    refunded_at: null,
    refund_reason: null,
    created_at: "2026-12-03T10:15:00Z",
    updated_at: "2026-12-03T10:15:00Z",
    ...overrides,
  };
}

test("payment metadata labels, status flags, and unknown/missing handling work safely", () => {
  assert.deepEqual(SUPPORTED_PAYMENT_METHODS, [
    "cash",
    "upi",
    "card",
    "bank_transfer",
    "wallet",
  ]);
  assert.deepEqual(SUPPORTED_PAYMENT_STATUSES, [
    "pending",
    "completed",
    "failed",
    "partially_refunded",
    "refunded",
  ]);

  assert.equal(getPaymentMethodLabel("cash"), "Cash");
  assert.equal(getPaymentMethodLabel("upi"), "UPI");
  assert.equal(getPaymentMethodLabel("card"), "Card");
  assert.equal(getPaymentMethodLabel("bank_transfer"), "Bank Transfer");
  assert.equal(getPaymentMethodLabel("wallet"), "Wallet");
  assert.equal(getPaymentMethodLabel("crypto"), "Unknown");
  assert.equal(getPaymentMethodLabel(null), "Unknown");
  assert.equal(getPaymentMethodLabel(undefined), "Unknown");

  assert.equal(getPaymentStatusLabel("pending"), "Pending");
  assert.equal(getPaymentStatusLabel("completed"), "Completed");
  assert.equal(getPaymentStatusLabel("failed"), "Failed");
  assert.equal(getPaymentStatusLabel("partially_refunded"), "Partially Refunded");
  assert.equal(getPaymentStatusLabel("refunded"), "Refunded");
  assert.equal(getPaymentStatusLabel("unknown_status"), "Unknown");
  assert.equal(getPaymentStatusLabel(null), "Unknown");

  assert.equal(getPaymentStatusBadgeClass("pending"), "badge-warning");
  assert.equal(getPaymentStatusBadgeClass("completed"), "badge-success");
  assert.equal(getPaymentStatusBadgeClass("failed"), "badge-danger");
  assert.equal(getPaymentStatusBadgeClass("partially_refunded"), "badge-gold");
  assert.equal(getPaymentStatusBadgeClass("refunded"), "badge-navy");
  assert.equal(getPaymentStatusBadgeClass("other"), "badge-neutral");

  assert.equal(isSupportedPaymentMethod("bank_transfer"), true);
  assert.equal(isSupportedPaymentMethod("cheque"), false);
  assert.equal(isSupportedPaymentStatus("partially_refunded"), true);
  assert.equal(isSupportedPaymentStatus("settled"), false);

  assert.deepEqual(getPaymentMethodMeta("upi"), {
    value: "upi",
    label: "UPI",
    supported: true,
  });
  assert.deepEqual(getPaymentMethodMeta(undefined), {
    value: null,
    label: "Unknown",
    supported: false,
  });

  assert.deepEqual(getPaymentStatusMeta("partially_refunded"), {
    value: "partially_refunded",
    label: "Partially Refunded",
    badgeClass: "badge-gold",
    supported: true,
    countsTowardPaid: true,
    refundable: true,
  });
  assert.deepEqual(getPaymentStatusMeta("pending"), {
    value: "pending",
    label: "Pending",
    badgeClass: "badge-warning",
    supported: true,
    countsTowardPaid: false,
    refundable: false,
  });
});

test("integer-paise currency parsing rejects invalid decimals without silent rounding and preserves exact math", () => {
  // Valid strict decimals
  assert.deepEqual(parseInrInputToPaise("1250.5"), { paise: 125050, amount: 1250.5, error: null });
  assert.deepEqual(parseInrInputToPaise("0.01"), { paise: 1, amount: 0.01, error: null });
  assert.deepEqual(parseInrInputToPaise(String(MAX_INR_CURRENCY_AMOUNT)), {
    paise: 9_999_999_999,
    amount: 99_999_999.99,
    error: null,
  });

  // Zero, negative, excessive, >2 decimals, non-numeric, and missing values fail without silent rounding
  for (const invalid of [
    "",
    "   ",
    "0",
    "0.00",
    0,
    -50,
    "-10.00",
    "100.123", // must NOT silently round to 100.12
    100.999, // must NOT silently round to 101.00
    "100000000.00",
    "abc",
    "₹100",
    Number.NaN,
    Number.POSITIVE_INFINITY,
    null,
    undefined,
    true,
  ]) {
    const parsed = parseInrInputToPaise(invalid);
    assert.equal(parsed.paise, null);
    assert.equal(parsed.amount, null);
    assert.ok(parsed.error);
  }

  // Integer paise subtraction avoids binary float drift (1799.98 - 899.99 === 899.99)
  const rem = calculateRemainingBalanceAfterPayment(1799.98, "899.99");
  assert.deepEqual(rem, {
    remainingBalance: 899.99,
    remainingPaise: 89999,
    settlesFullBalance: false,
  });

  const fullRem = calculateRemainingBalanceAfterPayment(1799.98, "1799.98");
  assert.deepEqual(fullRem, {
    remainingBalance: 0,
    remainingPaise: 0,
    settlesFullBalance: true,
  });

  // Over-balance returns null without going negative
  assert.equal(calculateRemainingBalanceAfterPayment(500, "500.01").remainingBalance, null);

  // Pending & failed payments do NOT reduce outstanding_balance; completed & partially_refunded do
  const breakdown = calculateBookingBalanceFromPayments(2500, [
    makePaymentRecord({ id: 1, amount: 1000, status: "pending", refunded_amount: 0 }),
    makePaymentRecord({ id: 2, amount: 800, status: "failed", refunded_amount: 0 }),
    makePaymentRecord({ id: 3, amount: 1200.5, status: "completed", refunded_amount: 0 }),
    makePaymentRecord({ id: 4, amount: 600.25, status: "partially_refunded", refunded_amount: 100.25 }),
  ]);
  assert.deepEqual(breakdown, {
    bookingTotal: 2500,
    paidAmount: 1700.5, // 1200.50 + (600.25 - 100.25)
    refundedAmount: 100.25,
    outstandingBalance: 799.5,
  });
});

test("payment creation, completion, failure, and refund eligibility + validation mirror backend contracts", () => {
  const checkedInBooking = makeExtendableBooking({
    id: 901,
    status: "checked_in",
    total_amount: 1799.98,
  });
  const partialSummary: BookingFinancialSummary = {
    booking_id: 901,
    booking_reference: "HGR-EXT901",
    booking_status: "checked_in",
    currency: "INR",
    booking_total: 1799.98,
    paid_amount: 800,
    refunded_amount: 0,
    outstanding_balance: 999.98,
  };

  // Cancelled & no_show block payment creation & completion, whereas confirmed/checked_in/checked_out allow collection
  for (const blockedStatus of ["cancelled", "no_show"] as const) {
    const blockedBooking = makeExtendableBooking({ status: blockedStatus, total_amount: 1000 });
    assert.equal(canCollectBookingPayment(blockedBooking), false);
    assert.ok(getCollectBookingPaymentBlockReason(blockedBooking));

    const pendingPay = makePaymentRecord({ booking_id: 901, status: "pending", amount: 500 });
    assert.equal(canCompletePendingPayment(pendingPay, blockedBooking), false);
    assert.ok(getCompletePendingPaymentBlockReason(pendingPay, blockedBooking));
    assert.equal(canFailPendingPayment(pendingPay), true); // failing pending payment still allowed
  }

  for (const activeStatus of ["pending", "confirmed", "checked_in", "checked_out"] as const) {
    const activeBooking = makeExtendableBooking({ status: activeStatus, total_amount: 1000 });
    assert.equal(canCollectBookingPayment(activeBooking), true);
    assert.equal(getCollectBookingPaymentBlockReason(activeBooking), null);
  }

  // Settled balance blocks new collection
  const settledSummary = { ...partialSummary, paid_amount: 1799.98, outstanding_balance: 0 };
  assert.equal(canCollectBookingPayment(checkedInBooking, settledSummary), false);
  assert.match(getCollectBookingPaymentBlockReason(checkedInBooking, settledSummary) ?? "", /settled/i);

  // Pending completion checks status, booking status, and outstandingBalance cap
  const pendingP = makePaymentRecord({ booking_id: 901, status: "pending", amount: 1000 });
  assert.equal(canCompletePendingPayment(pendingP, checkedInBooking, 999.98), false);
  assert.equal(canCompletePendingPayment(pendingP, checkedInBooking, 1000), true);
  assert.equal(canCompletePendingPayment(makePaymentRecord({ status: "completed" }), checkedInBooking), false);
  assert.equal(canFailPendingPayment(makePaymentRecord({ status: "completed" })), false);

  // Payment creation validation: partial/full, all methods, pending vs completed, optional ref & notes
  const validPartial = validatePaymentCreationInput({
    booking: checkedInBooking,
    financialSummary: partialSummary,
    amountInput: "499.98",
    paymentMethod: "cash",
    status: "completed",
    transactionReference: "   DESK-499   ",
    notes: "   Partial settlement   ",
  });
  assert.equal(validPartial.valid, true);
  assert.equal(validPartial.amountPaise, 49998);
  assert.equal(validPartial.remainingBalanceAfterPayment, 500);
  assert.deepEqual(validPartial.payload, {
    booking_id: 901,
    amount: 499.98,
    payment_method: "cash",
    currency: "INR",
    status: "completed",
    transaction_reference: "DESK-499",
    notes: "Partial settlement",
  });

  // Pending payment leaves remainingBalanceAfterPayment equal to current outstanding balance
  const validPending = validatePaymentCreationInput({
    booking: checkedInBooking,
    financialSummary: partialSummary,
    amountInput: "500",
    paymentMethod: "wallet",
    status: "pending",
  });
  assert.equal(validPending.valid, true);
  assert.equal(validPending.remainingBalanceAfterPayment, 999.98);

  // Over-balance payment blocked cleanly
  const overBalance = validatePaymentCreationInput({
    booking: checkedInBooking,
    financialSummary: partialSummary,
    amountInput: "999.99",
    paymentMethod: "card",
  });
  assert.equal(overBalance.valid, false);
  assert.match(overBalance.error ?? "", /exceeds outstanding/i);

  // Transaction reference max length (100 chars) & notes validation
  assert.equal(
    validateTransactionReference("X".repeat(MAX_TRANSACTION_REFERENCE_LENGTH + 1)).valid,
    false
  );
  assert.deepEqual(validateTransactionReference("   "), {
    valid: true,
    value: null,
    error: null,
  });
  assert.deepEqual(validatePaymentNotes("   Front desk   "), {
    valid: true,
    value: "Front desk",
    error: null,
  });
  assert.equal(validateRefundReason("   ", { allowBlankAsOmitted: false }).valid, false);
  assert.deepEqual(validateRefundReason("   ", { allowBlankAsOmitted: true }), {
    valid: true,
    value: undefined,
    error: null,
  });

  // Refund eligibility and partial/full validation
  const partiallyRefunded = makePaymentRecord({
    id: 405,
    amount: 1200,
    refunded_amount: 400,
    refundable_amount: 800,
    net_paid_amount: 800,
    status: "partially_refunded",
  });
  assert.equal(canRefundPayment(partiallyRefunded), true);
  assert.equal(getRemainingRefundableAmount(partiallyRefunded), 800);

  const partialRefundRes = validatePaymentRefundInput({
    payment: partiallyRefunded,
    refundAmountInput: "300.50",
    refundReason: "  Early departure adjustment  ",
  });
  assert.equal(partialRefundRes.valid, true);
  assert.equal(partialRefundRes.resultingStatus, "partially_refunded");
  assert.equal(partialRefundRes.remainingRefundableAfterRefund, 499.5);
  assert.deepEqual(partialRefundRes.payload, {
    refund_amount: 300.5,
    refund_reason: "Early departure adjustment",
  });

  const fullRemainingRefundRes = validatePaymentRefundInput({
    payment: partiallyRefunded,
    refundAmountInput: "800.00",
    refundReason: "   ", // omitted when blank
  });
  assert.equal(fullRemainingRefundRes.valid, true);
  assert.equal(fullRemainingRefundRes.resultingStatus, "refunded");
  assert.equal(fullRemainingRefundRes.remainingRefundableAfterRefund, 0);
  assert.deepEqual(fullRemainingRefundRes.payload, { refund_amount: 800 });

  const overRefund = validatePaymentRefundInput({
    payment: partiallyRefunded,
    refundAmountInput: "800.01",
  });
  assert.equal(overRefund.valid, false);
  assert.match(overRefund.error ?? "", /exceeds remaining refundable/i);

  for (const nonRefundableStatus of ["pending", "failed", "refunded"] as const) {
    const p = makePaymentRecord({
      status: nonRefundableStatus,
      refunded_amount: nonRefundableStatus === "refunded" ? 1000 : 0,
      refundable_amount: 0,
    });
    assert.equal(canRefundPayment(p), false);
    assert.ok(getRefundBlockReason(p));
    assert.equal(validatePaymentRefundInput({ payment: p, refundAmountInput: "100" }).valid, false);
  }
});

test("buildBookingReceiptSummary uses authoritative backend data cleanly, handles inconsistencies, and never mutates inputs", () => {
  const booking: StaffBooking = {
    ...makeExtendableBooking({
      id: 901,
      booking_reference: "HGR-REC901",
      booking_type: "hourly",
      booking_source: "walk_in",
      status: "checked_in",
      duration_units: 3,
      unit_rate: 800,
      total_amount: 2400,
    }),
    room: {
      id: 15,
      room_number: "305",
      floor: 3,
      status: "occupied",
      is_ac: true,
      category_id: 2,
      category_name: "Executive King",
    },
    customer: {
      id: 55,
      full_name: "Meera Nair",
      email: "meera@example.com",
      phone: "+91 9811122233",
    },
  };

  const p1 = makePaymentRecord({
    id: 501,
    booking_id: 901,
    amount: 1400,
    payment_method: "upi",
    status: "completed",
    transaction_reference: "UPI-REF-501",
    refunded_amount: 0,
    net_paid_amount: 1400,
  });
  const p2 = makePaymentRecord({
    id: 502,
    booking_id: 901,
    amount: 500,
    payment_method: "cash",
    status: "pending",
    transaction_reference: null,
    paid_at: null,
    refunded_amount: 0,
    net_paid_amount: 0,
  });

  const bookingPayments: BookingPaymentsResponse = {
    booking_id: 901,
    booking_reference: "HGR-REC901",
    booking_status: "checked_in",
    currency: "INR",
    booking_total: 2400,
    paid_amount: 1400,
    refunded_amount: 0,
    outstanding_balance: 1000,
    payments: [p1, p2],
  };

  const bookingBefore = JSON.stringify(booking);
  const responseBefore = JSON.stringify(bookingPayments);

  const receipt = buildBookingReceiptSummary({
    booking,
    bookingPayments,
    selectedPayment: p1,
  });
  assert.ok(receipt);
  assert.equal(receipt.bookingReference, "HGR-REC901");
  assert.equal(receipt.customerName, "Meera Nair");
  assert.equal(receipt.roomNumber, "305");
  assert.equal(receipt.roomCategoryName, "Executive King");
  assert.equal(receipt.bookingTotal, 2400);
  assert.equal(receipt.paidAmount, 1400);
  assert.equal(receipt.refundedAmount, 0);
  assert.equal(receipt.outstandingBalance, 1000);
  assert.equal(receipt.selectedPayment?.id, 501);
  assert.equal(receipt.selectedPayment?.transactionReference, "UPI-REF-501");
  assert.equal(receipt.selectedPayment?.paymentMethodLabel, "UPI");
  assert.equal(receipt.selectedPayment?.statusLabel, "Completed");
  assert.equal(receipt.paymentHistory.length, 2);

  // Never invents receipt numbers, tax/GST amounts, or synthetic company registrations
  assert.equal("receiptNumber" in receipt, false);
  assert.equal("gstAmount" in receipt, false);
  assert.equal("taxAmount" in receipt, false);

  // Input objects are untouched
  assert.equal(JSON.stringify(booking), bookingBefore);
  assert.equal(JSON.stringify(bookingPayments), responseBefore);

  // Missing or mismatched receipt inputs return null safely
  assert.equal(buildBookingReceiptSummary({ booking: null, bookingPayments }), null);
  assert.equal(buildBookingReceiptSummary({ booking, bookingPayments: null }), null);
  assert.equal(
    buildBookingReceiptSummary({
      booking,
      bookingPayments: { ...bookingPayments, booking_id: 999 },
    }),
    null
  );
  assert.equal(
    buildBookingReceiptSummary({
      booking,
      bookingPayments: { ...bookingPayments, booking_reference: "HGR-OTHER" },
    }),
    null
  );
  assert.equal(
    buildBookingReceiptSummary({
      booking,
      bookingPayments,
      selectedPayment: makePaymentRecord({ id: 501, booking_id: 999 }),
    }),
    null
  );
  assert.equal(
    buildBookingReceiptSummary({
      booking,
      bookingPayments,
      selectedPaymentId: 9999,
    }),
    null
  );
});
