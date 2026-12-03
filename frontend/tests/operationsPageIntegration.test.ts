import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import ts from "typescript";
import type {
  AuthUser,
  BookingFinancialSummary,
  BookingPaymentsResponse,
  BookingsListResponse,
  PaymentRecord,
  PaymentSummaryResponse,
  PublicBranch,
  StaffBooking,
  StaffRoom,
} from "../src/types/api";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(TEST_DIR, "../src");

function resolveTsFilePath(baseFilePath: string): string | null {
  const candidates = [
    baseFilePath,
    `${baseFilePath}.tsx`,
    `${baseFilePath}.ts`,
    path.join(baseFilePath, "index.tsx"),
    path.join(baseFilePath, "index.ts"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentPath = fileURLToPath(context.parentURL);
      if (parentPath.startsWith(SRC_ROOT) || parentPath.startsWith(TEST_DIR)) {
        const targetBase = path.resolve(path.dirname(parentPath), specifier);
        const resolvedFile = resolveTsFilePath(targetBase);
        if (resolvedFile && (resolvedFile.endsWith(".ts") || resolvedFile.endsWith(".tsx"))) {
          return {
            url: pathToFileURL(resolvedFile).href,
            shortCircuit: true,
          };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".tsx") || url.endsWith(".ts"))) {
      const filePath = fileURLToPath(url);
      if (filePath.startsWith(SRC_ROOT)) {
        const source = fs.readFileSync(filePath, "utf8");
        const transpiled = ts.transpileModule(source, {
          fileName: filePath,
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
            esModuleInterop: true,
          },
        });
        return {
          format: "module",
          shortCircuit: true,
          source: transpiled.outputText,
        };
      }
    }
    return nextLoad(url, context);
  },
});

const {
  OperationsDashboardView,
  OperationsPage,
  buildOperationsBookingQueryFilters,
  executeBookingExtension,
  executeBookingLifecycleAction,
  executeRecordPayment,
  executeRefundPayment,
  executeRoomStatusUpdate,
  executeUpdatePaymentStatus,
  fetchOperationsBookingCounts,
  fetchOwnerBranchMetrics,
  loadAuthorizedBookingPayments,
  resolveSelectedBookingWithLiveData,
} = await import("../src/pages/OperationsPage.tsx");
const { clearStoredTokens, setStoredTokens } = await import("../src/services/api.ts");
const { AuthProvider } = await import("../src/context/AuthContext.tsx");
const { formatInr } = await import("../src/utils/format.ts");
const { EMPTY_BOOKING_FILTERS } = await import(
  "../src/components/operations/BookingOverviewFilters.tsx"
);
const {
  buildBranchComparisonRows,
  buildBranchManagerOperationsKpis,
  buildOwnerOperationsKpis,
  propertyDateToIsoRange,
  resolveOperationsScope,
  summarizeRoomOperationalStatuses,
} = await import("../src/utils/operations.ts");

const SAMPLE_BRANCHES: PublicBranch[] = [
  {
    id: 1,
    name: "HotelHGrand Hyderabad",
    code: "HYD-01",
    address: "Banjara Hills",
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: "500034",
    phone: "+91-40-12345678",
    email: "hyd@hotelhgrand.in",
  },
  {
    id: 2,
    name: "HotelHGrand Mumbai",
    code: "MUM-01",
    address: "Nariman Point",
    city: "Mumbai",
    state: "Maharashtra",
    country: "India",
    postal_code: "400021",
    phone: "+91-22-12345678",
    email: "mum@hotelhgrand.in",
  },
];

const SAMPLE_ROOMS: StaffRoom[] = [
  {
    id: 10,
    branch_id: 1,
    category_id: 1,
    room_number: "101",
    floor: 1,
    status: "occupied",
    is_active: true,
    is_ac: true,
    amenities: ["Wi-Fi"],
    hourly_rate: null,
    full_day_rate: null,
    min_booking_hours: null,
    max_occupancy: null,
    effective_hourly_rate: 900,
    effective_full_day_rate: 4500,
    effective_min_booking_hours: 2,
    effective_max_occupancy: 2,
    notes: null,
    created_at: null,
    updated_at: null,
  },
  {
    id: 11,
    branch_id: 1,
    category_id: 1,
    room_number: "102",
    floor: 1,
    status: "available",
    is_active: true,
    is_ac: true,
    amenities: ["Wi-Fi"],
    hourly_rate: null,
    full_day_rate: null,
    min_booking_hours: null,
    max_occupancy: null,
    effective_hourly_rate: 900,
    effective_full_day_rate: 4500,
    effective_min_booking_hours: 2,
    effective_max_occupancy: 2,
    notes: null,
    created_at: null,
    updated_at: null,
  },
  {
    id: 20,
    branch_id: 2,
    category_id: 2,
    room_number: "201",
    floor: 2,
    status: "cleaning",
    is_active: true,
    is_ac: false,
    amenities: [],
    hourly_rate: null,
    full_day_rate: null,
    min_booking_hours: null,
    max_occupancy: null,
    effective_hourly_rate: 700,
    effective_full_day_rate: 3500,
    effective_min_booking_hours: 2,
    effective_max_occupancy: 2,
    notes: null,
    created_at: null,
    updated_at: null,
  },
];

const SAMPLE_BOOKING: StaffBooking = {
  id: 501,
  booking_reference: "HGR-OPS501",
  branch_id: 1,
  room_id: 10,
  user_id: 90,
  booking_type: "hourly",
  booking_source: "walk_in",
  status: "checked_in",
  check_in_at: "2026-12-03T06:00:00Z",
  check_out_at: "2026-12-03T09:00:00Z",
  actual_check_in_at: "2026-12-03T06:05:00Z",
  actual_check_out_at: null,
  guest_count: 2,
  duration_units: 3,
  unit_rate: 900,
  total_amount: 2700,
  special_requests: null,
  cancellation_reason: null,
  created_at: "2026-12-03T05:55:00Z",
  updated_at: "2026-12-03T06:05:00Z",
  room: {
    id: 10,
    room_number: "101",
    floor: 1,
    status: "occupied",
    is_ac: true,
    category_id: 1,
    category_name: "Executive",
  },
  customer: {
    id: 90,
    full_name: "Rohan Kapoor",
    email: "rohan@example.com",
    phone: "+91 9876500001",
  },
};

function makePaymentSummary(branchId: number | null, net: number): PaymentSummaryResponse {
  return {
    currency: "INR",
    branch_id: branchId,
    filters: {
      start_date: "2026-12-03T00:00:00+05:30",
      end_date: "2026-12-03T23:59:59.999999+05:30",
    },
    total_payments: 3,
    gross_collected_amount: net,
    total_refunded_amount: 0,
    net_collected_amount: net,
    counts_by_status: {
      pending: 0,
      completed: 3,
      failed: 0,
      refunded: 0,
      partially_refunded: 0,
    },
    counts_by_method: {
      card: 2,
      upi: 1,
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("buildOperationsBookingQueryFilters converts check-in dates to Asia/Kolkata ISO bounds and rejects invalid ranges", () => {
  const validQuery = buildOperationsBookingQueryFilters({
    filters: {
      q: "ignored raw typing",
      status: "confirmed",
      booking_type: "hourly",
      booking_source: "walk_in",
      check_in_from: "2026-12-01",
      check_in_to: "2026-12-03",
    },
    debouncedSearch: "  HGR-OPS  ",
    branchId: 2,
    page: 3,
    limit: 20,
  });

  assert.deepEqual(validQuery, {
    branch_id: 2,
    q: "HGR-OPS",
    status: "confirmed",
    booking_type: "hourly",
    booking_source: "walk_in",
    check_in_from: "2026-12-01T00:00:00+05:30",
    check_in_to: "2026-12-03T23:59:59.999999+05:30",
    page: 3,
    limit: 20,
  });

  // Reversed range or invalid calendar date returns null so no API request is dispatched
  assert.equal(
    buildOperationsBookingQueryFilters({
      filters: {
        ...EMPTY_BOOKING_FILTERS,
        check_in_from: "2026-12-05",
        check_in_to: "2026-12-03",
      },
      debouncedSearch: "",
      branchId: null,
      page: 1,
    }),
    null
  );

  assert.equal(
    buildOperationsBookingQueryFilters({
      filters: {
        ...EMPTY_BOOKING_FILTERS,
        check_in_from: "2025-02-29",
      },
      debouncedSearch: "",
      branchId: 1,
      page: 1,
    }),
    null
  );
});

test("fetchOperationsBookingCounts sums pending and confirmed totals with branch_id and IST bounds", async () => {
  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  const todayRange = propertyDateToIsoRange("2026-12-03")!;

  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    requestedUrls.push(url);

    if (url.includes("status=checked_in")) {
      return jsonResponse({
        bookings: [SAMPLE_BOOKING],
        pagination: {
          page: 1,
          limit: 1,
          total: 14,
          total_pages: 14,
          has_next: true,
          has_prev: false,
        },
      });
    }

    if (url.includes("status=pending")) {
      return jsonResponse({
        bookings: [],
        pagination: {
          page: 1,
          limit: 1,
          total: 4,
          total_pages: 4,
          has_next: true,
          has_prev: false,
        },
      });
    }

    if (url.includes("status=confirmed")) {
      return jsonResponse({
        bookings: [],
        pagination: {
          page: 1,
          limit: 1,
          total: 7,
          total_pages: 7,
          has_next: true,
          has_prev: false,
        },
      });
    }

    return jsonResponse({ error: "unexpected", message: `Unexpected URL ${url}` }, 404);
  };

  try {
    const controller = new AbortController();
    const counts = await fetchOperationsBookingCounts({
      branchId: 1,
      todayRange,
      includeTodayCheckIns: true,
      signal: controller.signal,
    });

    assert.equal(requestedUrls.length, 3);
    for (const url of requestedUrls) {
      assert.ok(url.includes("branch_id=1"), `Branch manager query missing branch_id: ${url}`);
      assert.ok(url.includes("limit=1"), `Count query missing limit=1: ${url}`);
    }

    const scheduledUrls = requestedUrls.filter(
      (url) => url.includes("status=pending") || url.includes("status=confirmed")
    );
    assert.equal(scheduledUrls.length, 2);
    for (const url of scheduledUrls) {
      assert.ok(url.includes("check_in_from=2026-12-03T00%3A00%3A00%2B05%3A30"));
      assert.ok(url.includes("check_in_to=2026-12-03T23%3A59%3A59.999999%2B05%3A30"));
      assert.doesNotMatch(url, /cancelled|no_show|checked_out/);
    }

    assert.equal(counts.checkedInStaysCount, 14);
    assert.equal(counts.todayCheckInsCount, 11);
    assert.equal(counts.error, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fetchOperationsBookingCounts returns null scheduled check-in total if pending or confirmed fails", async () => {
  const originalFetch = globalThis.fetch;
  const todayRange = propertyDateToIsoRange("2026-12-03")!;

  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;

    if (url.includes("status=checked_in")) {
      return jsonResponse({
        bookings: [SAMPLE_BOOKING],
        pagination: {
          page: 1,
          limit: 1,
          total: 14,
          total_pages: 14,
          has_next: true,
          has_prev: false,
        },
      });
    }

    if (url.includes("status=pending")) {
      return jsonResponse({
        bookings: [],
        pagination: {
          page: 1,
          limit: 1,
          total: 4,
          total_pages: 4,
          has_next: true,
          has_prev: false,
        },
      });
    }

    return jsonResponse(
      { error: "server_error", message: "Confirmed check-in count failed" },
      500
    );
  };

  try {
    const counts = await fetchOperationsBookingCounts({
      branchId: 2,
      todayRange,
      includeTodayCheckIns: true,
    });

    // Checked-in count still works independently
    assert.equal(counts.checkedInStaysCount, 14);
    // Partial scheduled check-in total is NOT returned when confirmed fails
    assert.equal(counts.todayCheckInsCount, null);
    assert.match(counts.error ?? "", /Confirmed check-in count failed/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fetchOwnerBranchMetrics handles individual branch failures independently", async () => {
  const originalFetch = globalThis.fetch;
  const todayRange = propertyDateToIsoRange("2026-12-03")!;

  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;

    if (url.includes("/payments/summary") && url.includes("branch_id=1")) {
      return jsonResponse(makePaymentSummary(1, 24000));
    }
    if (url.includes("/payments/summary") && url.includes("branch_id=2")) {
      return jsonResponse({ error: "unavailable", message: "Summary failed" }, 503);
    }
    if (url.includes("/bookings") && url.includes("branch_id=1")) {
      return jsonResponse({
        bookings: [],
        pagination: {
          page: 1,
          limit: 1,
          total: 31,
          total_pages: 31,
          has_next: true,
          has_prev: false,
        },
      });
    }
    if (url.includes("/bookings") && url.includes("branch_id=2")) {
      return jsonResponse({
        bookings: [],
        pagination: {
          page: 1,
          limit: 1,
          total: 19,
          total_pages: 19,
          has_next: true,
          has_prev: false,
        },
      });
    }
    return jsonResponse({ error: "unexpected", message: `Unexpected ${url}` }, 404);
  };

  try {
    const metrics = await fetchOwnerBranchMetrics({
      branches: SAMPLE_BRANCHES,
      todayRange,
    });

    const rows = buildBranchComparisonRows(SAMPLE_BRANCHES, SAMPLE_ROOMS, metrics);
    assert.equal(rows[0].todayRevenue, 24000);
    assert.equal(rows[0].bookingCount, 31);
    assert.equal(rows[0].occupancyPercent, 50);

    // Branch 2's failed payment summary leaves todayRevenue null ("—"), keeping bookings/rooms intact
    assert.equal(rows[1].todayRevenue, null);
    assert.equal(rows[1].bookingCount, 19);
    assert.equal(rows[1].activeRooms, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("OperationsDashboardView renders Owner portfolio view, Branch Manager scoped view, and missing-branch guard cleanly", () => {
  const ownerUser: AuthUser = {
    id: 1,
    full_name: "Srikanth",
    email: "owner@hotelhgrand.in",
    phone: null,
    role: "owner",
    branch_id: null,
    is_active: true,
    created_at: null,
  };
  const ownerScope = resolveOperationsScope(ownerUser, null);
  const ownerRoomSummary = summarizeRoomOperationalStatuses(SAMPLE_ROOMS);
  const bookingsData: BookingsListResponse = {
    bookings: [SAMPLE_BOOKING],
    pagination: {
      page: 1,
      limit: 20,
      total: 42,
      total_pages: 3,
      has_next: true,
      has_prev: false,
    },
  };

  const ownerHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(OperationsDashboardView, {
        user: ownerUser,
        scope: ownerScope,
        branches: SAMPLE_BRANCHES,
        branchesLoading: false,
        branchesError: null,
        onRetryBranches: () => {},
        selectedBranchId: null,
        onBranchChange: () => {},
        kpiItems: buildOwnerOperationsKpis({
          roomSummary: ownerRoomSummary,
          paymentSummary: makePaymentSummary(null, 45000),
          checkedInStaysCount: 8,
          scopeLabel: "All Active Branches",
        }),
        kpisLoading: false,
        kpiWarning: null,
        comparisonRows: buildBranchComparisonRows(SAMPLE_BRANCHES, SAMPLE_ROOMS, {
          1: { paymentSummary: makePaymentSummary(1, 45000), bookingTotal: 25 },
          2: { paymentSummary: null, bookingTotal: 17 },
        }),
        comparisonLoading: false,
        comparisonError: null,
        comparisonWarning: null,
        onRetryComparison: () => {},
        rooms: SAMPLE_ROOMS,
        roomSummary: ownerRoomSummary,
        roomsLoading: false,
        roomsError: null,
        onRetryRooms: () => {},
        busyRoomId: null,
        roomStatusSuccess: "Room 201 cleaning completed.",
        roomStatusError: null,
        onUpdateRoomStatus: () => {},
        onDismissRoomStatusSuccess: () => {},
        onDismissRoomStatusError: () => {},
        filters: EMPTY_BOOKING_FILTERS,
        onFiltersChange: () => {},
        onResetFilters: () => {},
        onRefreshBookings: () => {},
        dateRangeError: null,
        bookingsData,
        bookingsLoading: false,
        bookingsError: null,
        onRetryBookings: () => {},
        onPageChange: () => {},
        onRefreshDashboard: () => {},
        refreshingAny: false,
      })
    )
  );

  assert.match(ownerHtml, /id="ops-owner-branch-filter"/);
  assert.match(ownerHtml, /All Active Branches/);
  assert.match(ownerHtml, /HotelHGrand Hyderabad \(HYD-01 · Hyderabad\)/);
  assert.match(ownerHtml, /ops-kpi-grid ops-kpi-grid-3/);
  assert.match(ownerHtml, /Branch Performance Comparison/);
  assert.match(ownerHtml, /Live Room Operational Status/);
  assert.match(ownerHtml, /Housekeeping &amp; Room Status Actions/);
  assert.match(ownerHtml, /Room 201/);
  assert.match(ownerHtml, /Complete Cleaning/);
  assert.match(ownerHtml, /Room 201 cleaning completed\./);
  assert.match(ownerHtml, /HGR-OPS501/);
  assert.match(ownerHtml, /Showing 1–20 of 42 bookings · Page 1 of 3/);
  assert.match(ownerHtml, /href="\/manage\/rooms"/);

  // Branch Manager view: locked to assigned branch, hides selector & comparison table, shows 4-col KPIs
  const managerUser: AuthUser = {
    id: 2,
    full_name: "HYD Manager",
    email: "hyd@hotelhgrand.in",
    phone: null,
    role: "branch_manager",
    branch_id: 1,
    is_active: true,
    created_at: null,
    branch: {
      id: 1,
      code: "HYD-01",
      name: "HotelHGrand Hyderabad",
      city: "Hyderabad",
    },
  };
  const managerScope = resolveOperationsScope(managerUser, 2);
  const managerRooms = SAMPLE_ROOMS.filter((r) => r.branch_id === 1);
  const managerRoomSummary = summarizeRoomOperationalStatuses(managerRooms);

  const managerHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(OperationsDashboardView, {
        user: managerUser,
        scope: managerScope,
        branches: [],
        branchesLoading: false,
        branchesError: null,
        onRetryBranches: () => {},
        selectedBranchId: null,
        onBranchChange: () => {},
        kpiItems: buildBranchManagerOperationsKpis({
          roomSummary: managerRoomSummary,
          paymentSummary: makePaymentSummary(1, 24000),
          checkedInStaysCount: 5,
          todayCheckInsCount: 9,
          scopeLabel: "HotelHGrand Hyderabad",
        }),
        kpisLoading: false,
        kpiWarning: null,
        comparisonRows: [],
        comparisonLoading: false,
        comparisonError: null,
        comparisonWarning: null,
        onRetryComparison: () => {},
        rooms: managerRooms,
        roomSummary: managerRoomSummary,
        roomsLoading: false,
        roomsError: null,
        onRetryRooms: () => {},
        busyRoomId: null,
        roomStatusSuccess: null,
        roomStatusError: null,
        onUpdateRoomStatus: () => {},
        onDismissRoomStatusSuccess: () => {},
        onDismissRoomStatusError: () => {},
        filters: EMPTY_BOOKING_FILTERS,
        onFiltersChange: () => {},
        onResetFilters: () => {},
        onRefreshBookings: () => {},
        dateRangeError: "Check-in start date cannot be later than check-in end date.",
        bookingsData: null,
        bookingsLoading: false,
        bookingsError: null,
        onRetryBookings: () => {},
        onPageChange: () => {},
        onRefreshDashboard: () => {},
        refreshingAny: false,
      })
    )
  );

  assert.doesNotMatch(managerHtml, /id="ops-owner-branch-filter"/);
  assert.doesNotMatch(managerHtml, /Branch Performance Comparison/);
  assert.match(managerHtml, /Assigned property: <strong>HotelHGrand Hyderabad \(HYD-01\)<\/strong>/);
  assert.match(managerHtml, /Branch-Scoped View/);
  assert.doesNotMatch(managerHtml, /ops-kpi-grid-3/);
  assert.match(managerHtml, /Scheduled Check-Ins Today/);
  assert.match(managerHtml, /Housekeeping &amp; Room Status Actions/);
  assert.doesNotMatch(managerHtml, /Room 201/);
  assert.match(managerHtml, /Invalid check-in date filter/);
  assert.match(managerHtml, /Check-in start date cannot be later than check-in end date\./);

  // Branch manager missing branch_id sees clear configuration error and no dashboard widgets
  const misconfiguredManager: AuthUser = { ...managerUser, branch_id: null, branch: undefined };
  const missingBranchHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(OperationsDashboardView, {
        user: misconfiguredManager,
        scope: resolveOperationsScope(misconfiguredManager, 1),
        branches: [],
        branchesLoading: false,
        branchesError: null,
        onRetryBranches: () => {},
        selectedBranchId: null,
        onBranchChange: () => {},
        kpiItems: [],
        kpisLoading: false,
        kpiWarning: null,
        comparisonRows: [],
        comparisonLoading: false,
        comparisonError: null,
        comparisonWarning: null,
        onRetryComparison: () => {},
        rooms: [],
        roomSummary: null,
        roomsLoading: false,
        roomsError: null,
        onRetryRooms: () => {},
        busyRoomId: null,
        roomStatusSuccess: null,
        roomStatusError: null,
        onUpdateRoomStatus: () => {},
        onDismissRoomStatusSuccess: () => {},
        onDismissRoomStatusError: () => {},
        filters: EMPTY_BOOKING_FILTERS,
        onFiltersChange: () => {},
        onResetFilters: () => {},
        onRefreshBookings: () => {},
        dateRangeError: null,
        bookingsData: null,
        bookingsLoading: false,
        bookingsError: null,
        onRetryBookings: () => {},
        onPageChange: () => {},
        onRefreshDashboard: () => {},
        refreshingAny: false,
      })
    )
  );

  assert.match(missingBranchHtml, /Assigned branch is missing/);
  assert.doesNotMatch(missingBranchHtml, /Live Room Operational Status/);

  // Full OperationsPage SSR mount smoke test inside AuthProvider + MemoryRouter
  const pageSmokeHtml = renderToStaticMarkup(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(OperationsPage)
      )
    )
  );
  assert.match(pageSmokeHtml, /Front-Desk &amp; Branch Operations/);
});

test("executeRoomStatusUpdate handles cleaning, maintenance, out_of_service, busy guards, and owner/manager sync", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  setStoredTokens({ access_token: "ops-token", refresh_token: "ops-refresh" });

  const apiCalls: Array<{ url: string; method?: string; body: Record<string, unknown> }> = [];

  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    apiCalls.push({ url, method: init?.method, body });

    const matchedId = Number(/\/rooms\/(\d+)\/status$/.exec(url)?.[1] ?? "20");
    const baseRoom = SAMPLE_ROOMS.find((r) => r.id === matchedId) ?? SAMPLE_ROOMS[2];
    return jsonResponse({
      message: "Room status updated successfully.",
      room: {
        ...baseRoom,
        status: body.status,
        notes: "notes" in body ? body.notes ?? null : baseRoom.notes,
      },
    });
  };

  try {
    const ownerUser: AuthUser = {
      id: 1,
      full_name: "Srikanth",
      email: "owner@hotelhgrand.in",
      phone: null,
      role: "owner",
      branch_id: null,
      is_active: true,
      created_at: null,
    };
    const ownerScope = resolveOperationsScope(ownerUser, 2);

    // 1. Cleaning -> available omits notes and triggers synced room/comparison reload
    const busyStates1: Array<number | null> = [];
    let successMsg: string | null = null;
    let errorMsg: string | null = null;
    let reloadCount = 0;

    await executeRoomStatusUpdate({
      roomId: 20,
      targetStatus: "available",
      scope: ownerScope,
      rooms: SAMPLE_ROOMS,
      busyRoomId: null,
      setBusyRoomId: (id) => busyStates1.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadRooms: () => {
        reloadCount += 1;
      },
    });

    assert.equal(apiCalls[0].method, "PATCH");
    assert.ok(apiCalls[0].url.endsWith("/rooms/20/status"));
    assert.deepEqual(apiCalls[0].body, { status: "available" });
    assert.equal(Object.prototype.hasOwnProperty.call(apiCalls[0].body, "notes"), false);
    assert.deepEqual(busyStates1, [20, null]);
    assert.equal(reloadCount, 1);
    assert.match(successMsg ?? "", /Room 201 cleaning completed and marked Available/);
    assert.equal(errorMsg, null);

    // 2. Duplicate update prevented while busyRoomId is non-null
    await executeRoomStatusUpdate({
      roomId: 20,
      targetStatus: "maintenance",
      scope: ownerScope,
      rooms: SAMPLE_ROOMS,
      busyRoomId: 20,
      setBusyRoomId: () => {
        throw new Error("Should not mutate busyRoomId when busy");
      },
      setSuccessMessage: () => {},
      setErrorMessage: () => {},
      reloadRooms: () => {
        reloadCount += 1;
      },
    });
    assert.equal(apiCalls.length, 1);
    assert.equal(reloadCount, 1);

    // 3. Maintenance and Out of Service updates send optional notes and trigger refresh
    await executeRoomStatusUpdate({
      roomId: 11,
      targetStatus: "maintenance",
      notes: "AC filter cleaning",
      scope: ownerScope,
      rooms: SAMPLE_ROOMS,
      busyRoomId: null,
      setBusyRoomId: () => {},
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadRooms: () => {
        reloadCount += 1;
      },
    });
    assert.deepEqual(apiCalls[1].body, {
      status: "maintenance",
      notes: "AC filter cleaning",
    });
    assert.equal(reloadCount, 2);
    assert.match(successMsg ?? "", /Room 102 status updated to Maintenance/);

    await executeRoomStatusUpdate({
      roomId: 11,
      targetStatus: "out_of_service",
      notes: "Pipe repair",
      scope: ownerScope,
      rooms: SAMPLE_ROOMS,
      busyRoomId: null,
      setBusyRoomId: () => {},
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadRooms: () => {
        reloadCount += 1;
      },
    });
    assert.deepEqual(apiCalls[2].body, {
      status: "out_of_service",
      notes: "Pipe repair",
    });
    assert.equal(reloadCount, 3);
    assert.match(successMsg ?? "", /Room 102 status updated to Out of Service/);

    // 4. Branch manager updates own branch room, but cross-branch room is blocked before API call
    const managerUser: AuthUser = {
      id: 2,
      full_name: "HYD Manager",
      email: "hyd@hotelhgrand.in",
      phone: null,
      role: "branch_manager",
      branch_id: 1,
      is_active: true,
      created_at: null,
    };
    const managerScope = resolveOperationsScope(managerUser, 2);
    const managerRooms = SAMPLE_ROOMS.filter((r) => r.branch_id === 1);

    await executeRoomStatusUpdate({
      roomId: 11,
      targetStatus: "cleaning",
      scope: managerScope,
      rooms: managerRooms,
      busyRoomId: null,
      setBusyRoomId: () => {},
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadRooms: () => {
        reloadCount += 1;
      },
    });
    assert.equal(apiCalls.length, 4);
    assert.equal(reloadCount, 4);

    await executeRoomStatusUpdate({
      roomId: 20, // belongs to branch 2
      targetStatus: "available",
      scope: managerScope,
      rooms: SAMPLE_ROOMS,
      busyRoomId: null,
      setBusyRoomId: () => {
        throw new Error("Should not start busy state for cross-branch manager request");
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadRooms: () => {
        reloadCount += 1;
      },
    });
    assert.equal(apiCalls.length, 4);
    assert.equal(successMsg, null);
    assert.match(errorMsg ?? "", /assigned branch/i);
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("executeRoomStatusUpdate refreshes on 409 conflicts, surfaces 403/network errors, and never optimistically mutates", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  setStoredTokens({ access_token: "ops-token", refresh_token: "ops-refresh" });

  const roomsSnapshot = SAMPLE_ROOMS.map((r) => ({ ...r }));
  const ownerScope = resolveOperationsScope(
    {
      id: 1,
      full_name: "Owner",
      email: "owner@hotelhgrand.in",
      phone: null,
      role: "owner",
      branch_id: null,
      is_active: true,
      created_at: null,
    },
    null
  );

  let mode: "409" | "403" | "network" = "409";
  globalThis.fetch = async () => {
    if (mode === "409") {
      return jsonResponse(
        {
          error: "booking_conflict",
          message: "Cannot set room to 'maintenance' while upcoming confirmed bookings exist.",
        },
        409
      );
    }
    if (mode === "403") {
      return jsonResponse(
        {
          error: "forbidden",
          message: "You do not have access to this branch.",
        },
        403
      );
    }
    throw new TypeError("Failed to fetch");
  };

  try {
    // 1. 409 conflict refreshes authoritative room data, reports conflict, clears busy, no optimistic mutation
    const busy409: Array<number | null> = [];
    let successMsg: string | null = null;
    let errorMsg: string | null = null;
    let reloads = 0;

    await executeRoomStatusUpdate({
      roomId: 11,
      targetStatus: "maintenance",
      scope: ownerScope,
      rooms: roomsSnapshot,
      busyRoomId: null,
      setBusyRoomId: (id) => busy409.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadRooms: () => {
        reloads += 1;
      },
    });
    assert.deepEqual(busy409, [11, null]);
    assert.equal(reloads, 1);
    assert.equal(successMsg, null);
    assert.match(errorMsg ?? "", /upcoming confirmed bookings exist/);
    assert.equal(roomsSnapshot[1].status, "available");

    // 2. 403 error surfaces message cleanly and clears busy without optimistic update
    mode = "403";
    const busy403: Array<number | null> = [];
    await executeRoomStatusUpdate({
      roomId: 11,
      targetStatus: "cleaning",
      scope: ownerScope,
      rooms: roomsSnapshot,
      busyRoomId: null,
      setBusyRoomId: (id) => busy403.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadRooms: () => {
        reloads += 1;
      },
    });
    assert.deepEqual(busy403, [11, null]);
    assert.equal(reloads, 1);
    assert.equal(successMsg, null);
    assert.match(errorMsg ?? "", /do not have access to this branch/);
    assert.equal(roomsSnapshot[1].status, "available");

    // 3. Network error surfaces safe ApiError message cleanly and clears busy
    mode = "network";
    const busyNet: Array<number | null> = [];
    await executeRoomStatusUpdate({
      roomId: 11,
      targetStatus: "cleaning",
      scope: ownerScope,
      rooms: roomsSnapshot,
      busyRoomId: null,
      setBusyRoomId: (id) => busyNet.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadRooms: () => {
        reloads += 1;
      },
    });
    assert.deepEqual(busyNet, [11, null]);
    assert.equal(successMsg, null);
    assert.match(errorMsg ?? "", /Unable to reach the HotelHGrand server/);
    assert.equal(roomsSnapshot[1].status, "available");
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("executeRoomStatusUpdate blocks same-tick duplicate PATCH via inFlightRef and suppresses false success on refresh failure", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  setStoredTokens({ access_token: "ops-token", refresh_token: "ops-refresh" });

  let patchCalls = 0;
  let releasePatch!: () => void;
  const patchGate = new Promise<void>((resolve) => {
    releasePatch = resolve;
  });

  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    patchCalls += 1;
    if (patchCalls === 1) {
      await patchGate;
    }
    const matchedId = Number(/\/rooms\/(\d+)\/status$/.exec(url)?.[1] ?? "20");
    const baseRoom = SAMPLE_ROOMS.find((r) => r.id === matchedId) ?? SAMPLE_ROOMS[2];
    return jsonResponse({
      message: "Room status updated successfully.",
      room: { ...baseRoom, status: "available" },
    });
  };

  try {
    const ownerScope = resolveOperationsScope(
      {
        id: 1,
        full_name: "Owner",
        email: "owner@hotelhgrand.in",
        phone: null,
        role: "owner",
        branch_id: null,
        is_active: true,
        created_at: null,
      },
      null
    );
    const inFlightRef: { current: number | null } = { current: null };
    let busyState: number | null = null;
    let successMsg: string | null = null;
    let errorMsg: string | null = null;

    // Simulate two rapid same-tick clicks before React re-renders (both observe busyRoomId: null)
    const firstCall = executeRoomStatusUpdate({
      roomId: 20,
      targetStatus: "available",
      scope: ownerScope,
      rooms: SAMPLE_ROOMS,
      busyRoomId: busyState,
      inFlightRef,
      setBusyRoomId: (id) => {
        busyState = id;
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadRooms: () => {},
    });

    const secondCall = executeRoomStatusUpdate({
      roomId: 20,
      targetStatus: "available",
      scope: ownerScope,
      rooms: SAMPLE_ROOMS,
      busyRoomId: null, // intentionally stale closure value before React re-render
      inFlightRef,
      setBusyRoomId: (id) => {
        busyState = id;
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadRooms: () => {},
    });

    assert.equal(inFlightRef.current, 20);
    assert.equal(await secondCall, null);
    assert.equal(patchCalls, 1);

    releasePatch();
    await firstCall;
    assert.equal(patchCalls, 1);
    assert.equal(inFlightRef.current, null);
    assert.equal(busyState, null);
    assert.match(successMsg ?? "", /Room 201 cleaning completed/);
    assert.equal(errorMsg, null);

    // Refresh failure after 200 PATCH must NOT emit successMessage
    await executeRoomStatusUpdate({
      roomId: 20,
      targetStatus: "available",
      scope: ownerScope,
      rooms: SAMPLE_ROOMS,
      busyRoomId: null,
      inFlightRef,
      setBusyRoomId: (id) => {
        busyState = id;
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadRooms: async () => {
        throw new Error("Rooms refresh timed out");
      },
    });
    assert.equal(inFlightRef.current, null);
    assert.equal(busyState, null);
    assert.equal(successMsg, null);
    assert.match(errorMsg ?? "", /refreshing live room data failed: Rooms refresh timed out/);

    // View suppresses stale successMessage and shows error alert if roomsError occurs during refresh
    const viewWithRefreshError = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(OperationsDashboardView, {
          user: {
            id: 1,
            full_name: "Owner",
            email: "owner@hotelhgrand.in",
            phone: null,
            role: "owner",
            branch_id: null,
            is_active: true,
            created_at: null,
          },
          scope: ownerScope,
          branches: SAMPLE_BRANCHES,
          branchesLoading: false,
          branchesError: null,
          onRetryBranches: () => {},
          selectedBranchId: null,
          onBranchChange: () => {},
          kpiItems: [],
          kpisLoading: false,
          kpiWarning: null,
          comparisonRows: [],
          comparisonLoading: false,
          comparisonError: null,
          comparisonWarning: null,
          onRetryComparison: () => {},
          rooms: SAMPLE_ROOMS,
          roomSummary: summarizeRoomOperationalStatuses(SAMPLE_ROOMS),
          roomsLoading: false,
          roomsError: "Refresh failed with 503",
          onRetryRooms: () => {},
          busyRoomId: null,
          roomStatusSuccess: "Stale success message",
          roomStatusError: null,
          onUpdateRoomStatus: () => {},
          onDismissRoomStatusSuccess: () => {},
          onDismissRoomStatusError: () => {},
          filters: EMPTY_BOOKING_FILTERS,
          onFiltersChange: () => {},
          onResetFilters: () => {},
          onRefreshBookings: () => {},
          dateRangeError: null,
          bookingsData: null,
          bookingsLoading: false,
          bookingsError: null,
          onRetryBookings: () => {},
          onPageChange: () => {},
          onRefreshDashboard: () => {},
          refreshingAny: false,
        })
      )
    );
    assert.doesNotMatch(viewWithRefreshError, /Stale success message/);
    assert.match(viewWithRefreshError, /Unable to refresh live room data: Refresh failed with 503/);
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("executeBookingLifecycleAction performs check-in and check-out with exact booking IDs, synced refreshes, and zero payment calls", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  setStoredTokens({ access_token: "ops-token", refresh_token: "ops-refresh" });

  const apiCalls: Array<{ url: string; method?: string }> = [];

  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    apiCalls.push({ url, method: init?.method });

    if (url.endsWith("/bookings/701/check-in")) {
      return jsonResponse({
        message: "Checked in successfully.",
        booking: {
          ...SAMPLE_BOOKING,
          id: 701,
          booking_reference: "HGR-CHK701",
          branch_id: 1,
          room_id: 11,
          status: "checked_in",
          actual_check_in_at: "2026-12-03T12:00:00Z",
          room: {
            id: 11,
            room_number: "102",
            floor: 1,
            status: "occupied",
            is_ac: true,
            category_id: 1,
            category_name: "Executive",
          },
        },
      });
    }

    if (url.endsWith("/bookings/702/check-out")) {
      return jsonResponse({
        message: "Checked out successfully.",
        booking: {
          ...SAMPLE_BOOKING,
          id: 702,
          booking_reference: "HGR-OUT702",
          branch_id: 2,
          room_id: 20,
          status: "checked_out",
          actual_check_out_at: "2026-12-03T15:00:00Z",
          room: {
            id: 20,
            room_number: "201",
            floor: 2,
            status: "cleaning",
            is_ac: false,
            category_id: 2,
            category_name: "Standard",
          },
        },
      });
    }

    return jsonResponse({ error: "unexpected", message: `Unexpected ${url}` }, 404);
  };

  try {
    const ownerScope = resolveOperationsScope(
      {
        id: 1,
        full_name: "Owner",
        email: "owner@hotelhgrand.in",
        phone: null,
        role: "owner",
        branch_id: null,
        is_active: true,
        created_at: null,
      },
      null
    );

    const confirmedBooking: StaffBooking = {
      ...SAMPLE_BOOKING,
      id: 701,
      booking_reference: "HGR-CHK701",
      branch_id: 1,
      room_id: 11,
      status: "confirmed",
      actual_check_in_at: null,
      room: {
        id: 11,
        room_number: "102",
        floor: 1,
        status: "available",
        is_ac: true,
        category_id: 1,
        category_name: "Executive",
      },
    };

    const checkedInBooking: StaffBooking = {
      ...SAMPLE_BOOKING,
      id: 702,
      booking_reference: "HGR-OUT702",
      branch_id: 2,
      room_id: 20,
      status: "checked_in",
      room: {
        id: 20,
        room_number: "201",
        floor: 2,
        status: "occupied",
        is_ac: false,
        category_id: 2,
        category_name: "Standard",
      },
    };

    const refreshCounters = {
      bookings: 0,
      kpiCounts: 0,
      rooms: 0,
      ownerComparison: 0,
    };
    const busyStates: Array<number | null> = [];
    const updatedSnapshots: StaffBooking[] = [];
    let successMsg: string | null = null;
    let errorMsg: string | null = null;

    // Simulate OperationsPage synced refresh across all 4 scopes (bookings, KPIs, rooms, owner comparison)
    const reloadSyncedOwnerDashboard = () => {
      refreshCounters.bookings += 1;
      refreshCounters.kpiCounts += 1;
      refreshCounters.rooms += 1;
      refreshCounters.ownerComparison += 1;
    };

    const checkInResult = await executeBookingLifecycleAction({
      bookingId: 701,
      action: "check_in",
      scope: ownerScope,
      booking: confirmedBooking,
      busyBookingId: null,
      setBusyBookingId: (id) => busyStates.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: reloadSyncedOwnerDashboard,
      onBookingUpdated: (updated) => updatedSnapshots.push(updated),
    });

    assert.equal(apiCalls.length, 1);
    assert.equal(apiCalls[0].method, "PATCH");
    assert.ok(apiCalls[0].url.endsWith("/bookings/701/check-in"));
    assert.equal(checkInResult?.status, "checked_in");
    // Input booking object was NOT optimistically mutated
    assert.equal(confirmedBooking.status, "confirmed");
    assert.equal(confirmedBooking.room?.status, "available");
    assert.deepEqual(busyStates, [701, null]);
    assert.deepEqual(refreshCounters, {
      bookings: 1,
      kpiCounts: 1,
      rooms: 1,
      ownerComparison: 1,
    });
    assert.equal(updatedSnapshots[0]?.status, "checked_in");
    assert.match(successMsg ?? "", /HGR-CHK701 checked in.*Room 102 is now Occupied/);
    assert.equal(errorMsg, null);

    const checkOutResult = await executeBookingLifecycleAction({
      bookingId: 702,
      action: "check_out",
      scope: ownerScope,
      booking: checkedInBooking,
      busyBookingId: null,
      setBusyBookingId: (id) => busyStates.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: reloadSyncedOwnerDashboard,
      onBookingUpdated: (updated) => updatedSnapshots.push(updated),
    });

    assert.equal(apiCalls.length, 2);
    assert.equal(apiCalls[1].method, "PATCH");
    assert.ok(apiCalls[1].url.endsWith("/bookings/702/check-out"));
    assert.equal(checkOutResult?.status, "checked_out");
    assert.equal(checkedInBooking.status, "checked_in");
    assert.deepEqual(refreshCounters, {
      bookings: 2,
      kpiCounts: 2,
      rooms: 2,
      ownerComparison: 2,
    });
    assert.match(successMsg ?? "", /HGR-OUT702 checked out.*Room 201 is now Cleaning/);
    assert.equal(errorMsg, null);
    assert.ok(apiCalls.every((call) => !call.url.includes("/payments")));
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("executeBookingLifecycleAction enforces same-tick useRef lock, branch-manager isolation, and no optimistic mutation on failures", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  setStoredTokens({ access_token: "ops-token", refresh_token: "ops-refresh" });

  let patchCalls = 0;
  let releaseCheckIn!: () => void;
  const checkInGate = new Promise<void>((resolve) => {
    releaseCheckIn = resolve;
  });
  let mode: "slow-200" | "409" | "401" | "403" | "404" | "network" = "slow-200";

  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    patchCalls += 1;
    if (mode === "slow-200") {
      await checkInGate;
      return jsonResponse({
        message: "Checked in",
        booking: {
          ...SAMPLE_BOOKING,
          id: 705,
          booking_reference: "HGR-LOCK705",
          branch_id: 1,
          status: "checked_in",
          room: {
            id: 11,
            room_number: "102",
            floor: 1,
            status: "occupied",
            is_ac: true,
            category_id: 1,
            category_name: "Executive",
          },
        },
      });
    }
    if (mode === "409") {
      return jsonResponse(
        { error: "room_conflict", message: `Room conflict on ${url.split("/").slice(-2).join("/")}.` },
        409
      );
    }
    if (mode === "401") {
      return jsonResponse({ error: "unauthorized", message: "Session expired." }, 401);
    }
    if (mode === "403") {
      return jsonResponse({ error: "forbidden", message: "Branch access denied." }, 403);
    }
    if (mode === "404") {
      return jsonResponse({ error: "not_found", message: "Booking missing." }, 404);
    }
    throw new TypeError("Failed to fetch");
  };

  try {
    const managerUser: AuthUser = {
      id: 2,
      full_name: "HYD Manager",
      email: "hyd@hotelhgrand.in",
      phone: null,
      role: "branch_manager",
      branch_id: 1,
      is_active: true,
      created_at: null,
    };
    const managerScope = resolveOperationsScope(managerUser, 2);

    const hydConfirmed: StaffBooking = {
      ...SAMPLE_BOOKING,
      id: 705,
      booking_reference: "HGR-LOCK705",
      branch_id: 1,
      room_id: 11,
      status: "confirmed",
      room: {
        id: 11,
        room_number: "102",
        floor: 1,
        status: "available",
        is_ac: true,
        category_id: 1,
        category_name: "Executive",
      },
    };
    const mumConfirmed: StaffBooking = {
      ...hydConfirmed,
      id: 706,
      booking_reference: "HGR-MUM706",
      branch_id: 2,
    };

    const inFlightRef: { current: number | null } = { current: null };
    let busyState: number | null = null;
    let successMsg: string | null = null;
    let errorMsg: string | null = null;
    let reloads = 0;

    // 1. Branch manager cannot check in/out booking in another branch (no API request dispatched)
    const crossBranchResult = await executeBookingLifecycleAction({
      bookingId: 706,
      action: "check_in",
      scope: managerScope,
      booking: mumConfirmed,
      busyBookingId: busyState,
      inFlightRef,
      setBusyBookingId: (id) => {
        busyState = id;
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: () => {
        reloads += 1;
      },
    });
    assert.equal(crossBranchResult, null);
    assert.equal(patchCalls, 0);
    assert.equal(successMsg, null);
    assert.match(errorMsg ?? "", /assigned branch/i);

    // 2. Duplicate same-tick clicks before React state updates are blocked by inFlightRef
    const first = executeBookingLifecycleAction({
      bookingId: 705,
      action: "check_in",
      scope: managerScope,
      booking: hydConfirmed,
      busyBookingId: null,
      inFlightRef,
      setBusyBookingId: (id) => {
        busyState = id;
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: () => {
        reloads += 1;
      },
    });
    const duplicate = executeBookingLifecycleAction({
      bookingId: 705,
      action: "check_in",
      scope: managerScope,
      booking: hydConfirmed,
      busyBookingId: null, // stale React closure value before re-render
      inFlightRef,
      setBusyBookingId: (id) => {
        busyState = id;
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: () => {
        reloads += 1;
      },
    });

    assert.equal(inFlightRef.current, 705);
    assert.equal(await duplicate, null);
    assert.equal(patchCalls, 1);

    releaseCheckIn();
    await first;
    assert.equal(inFlightRef.current, null);
    assert.equal(busyState, null);
    assert.equal(reloads, 1);
    assert.match(successMsg ?? "", /HGR-LOCK705 checked in/);

    // 3. 409 Conflict triggers authoritative booking/room refresh, sets error, and keeps snapshot untouched
    mode = "409";
    await executeBookingLifecycleAction({
      bookingId: 705,
      action: "check_in",
      scope: managerScope,
      booking: hydConfirmed,
      busyBookingId: null,
      inFlightRef,
      setBusyBookingId: (id) => {
        busyState = id;
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: () => {
        reloads += 1;
      },
    });
    assert.equal(reloads, 2);
    assert.equal(successMsg, null);
    assert.match(errorMsg ?? "", /Room conflict/);
    assert.equal(hydConfirmed.status, "confirmed");
    assert.equal(inFlightRef.current, null);

    // 4. 401, 403, 404, and network errors clear successMsg, report errors, and preserve snapshot
    for (const [nextMode, expectedPattern] of [
      ["401", /Session expired/],
      ["403", /Branch access denied/],
      ["404", /Booking missing/],
      ["network", /Unable to reach the HotelHGrand server/],
    ] as const) {
      mode = nextMode;
      let onUpdatedCalled = false;
      const result = await executeBookingLifecycleAction({
        bookingId: 705,
        action: "check_in",
        scope: managerScope,
        booking: hydConfirmed,
        busyBookingId: null,
        inFlightRef,
        setBusyBookingId: (id) => {
          busyState = id;
        },
        setSuccessMessage: (msg) => {
          successMsg = msg;
        },
        setErrorMessage: (msg) => {
          errorMsg = msg;
        },
        reloadData: () => {
          reloads += 1;
        },
        onBookingUpdated: () => {
          onUpdatedCalled = true;
        },
      });
      assert.equal(result, null);
      assert.equal(onUpdatedCalled, false);
      assert.equal(successMsg, null);
      assert.equal(busyState, null);
      assert.equal(inFlightRef.current, null);
      assert.match(errorMsg ?? "", expectedPattern);
      assert.equal(hydConfirmed.status, "confirmed");
    }
    // 401/403/404/network did not trigger spurious 409 reloads
    assert.equal(reloads, 2);
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("executeBookingLifecycleAction and OperationsDashboardView suppress false success banners when refresh fails and wire BookingLifecycleActions", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  setStoredTokens({ access_token: "ops-token", refresh_token: "ops-refresh" });

  globalThis.fetch = async () =>
    jsonResponse({
      message: "Checked out successfully.",
      booking: {
        ...SAMPLE_BOOKING,
        id: 501,
        status: "checked_out",
        room: {
          id: 10,
          room_number: "101",
          floor: 1,
          status: "cleaning",
          is_ac: true,
          category_id: 1,
          category_name: "Executive",
        },
      },
    });

  try {
    const ownerUser: AuthUser = {
      id: 1,
      full_name: "Owner",
      email: "owner@hotelhgrand.in",
      phone: null,
      role: "owner",
      branch_id: null,
      is_active: true,
      created_at: null,
    };
    const ownerScope = resolveOperationsScope(ownerUser, null);
    let successMsg: string | null = null;
    let errorMsg: string | null = null;

    await executeBookingLifecycleAction({
      bookingId: 501,
      action: "check_out",
      scope: ownerScope,
      booking: SAMPLE_BOOKING,
      busyBookingId: null,
      setBusyBookingId: () => {},
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: async () => {
        throw new Error("Booking list reload returned 502");
      },
    });

    assert.equal(successMsg, null);
    assert.match(errorMsg ?? "", /refreshing live dashboard data failed: Booking list reload returned 502/);

    // OperationsDashboardView wires BookingOverviewTable selection to BookingLifecycleActions and hides stale success on refresh error
    const viewWithSelectedAndRefreshError = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(OperationsDashboardView, {
          user: ownerUser,
          scope: ownerScope,
          branches: SAMPLE_BRANCHES,
          branchesLoading: false,
          branchesError: null,
          onRetryBranches: () => {},
          selectedBranchId: null,
          onBranchChange: () => {},
          kpiItems: [],
          kpisLoading: false,
          kpiWarning: null,
          comparisonRows: [],
          comparisonLoading: false,
          comparisonError: null,
          comparisonWarning: null,
          onRetryComparison: () => {},
          rooms: SAMPLE_ROOMS,
          roomSummary: summarizeRoomOperationalStatuses(SAMPLE_ROOMS),
          roomsLoading: false,
          roomsError: null,
          onRetryRooms: () => {},
          busyRoomId: null,
          roomStatusSuccess: null,
          roomStatusError: null,
          onUpdateRoomStatus: () => {},
          onDismissRoomStatusSuccess: () => {},
          onDismissRoomStatusError: () => {},
          filters: EMPTY_BOOKING_FILTERS,
          onFiltersChange: () => {},
          onResetFilters: () => {},
          onRefreshBookings: () => {},
          dateRangeError: null,
          bookingsData: {
            bookings: [SAMPLE_BOOKING],
            pagination: {
              page: 1,
              limit: 20,
              total: 1,
              total_pages: 1,
              has_next: false,
              has_prev: false,
            },
          },
          bookingsLoading: false,
          bookingsError: "Refresh timed out",
          onRetryBookings: () => {},
          onPageChange: () => {},
          selectedBooking: SAMPLE_BOOKING,
          onSelectBooking: () => {},
          onClearSelectedBooking: () => {},
          busyBookingId: null,
          lifecycleSuccess: "Stale check-out success",
          lifecycleError: null,
          onCheckInBooking: () => {},
          onCheckOutBooking: () => {},
          onDismissLifecycleSuccess: () => {},
          onDismissLifecycleError: () => {},
          onRefreshDashboard: () => {},
          refreshingAny: false,
        })
      )
    );

    assert.match(viewWithSelectedAndRefreshError, /Reservation Check-In &amp; Check-Out/);
    assert.match(viewWithSelectedAndRefreshError, /HGR-OPS501/);
    assert.match(viewWithSelectedAndRefreshError, /Check Out<\/button>/);
    assert.doesNotMatch(viewWithSelectedAndRefreshError, /Stale check-out success/);
    assert.match(
      viewWithSelectedAndRefreshError,
      /Booking updated, but refreshing bookings failed: Refresh timed out/
    );
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("executeBookingExtension performs hourly and full-day extensions with exact payloads, backend financial summary, synced refreshes, and zero payment API calls", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  setStoredTokens({ access_token: "ops-token", refresh_token: "ops-refresh" });

  const apiCalls: Array<{ url: string; method?: string; body: Record<string, unknown> }> = [];

  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    apiCalls.push({ url, method: init?.method, body });

    if (url.endsWith("/bookings/811/extend")) {
      return jsonResponse({
        message: "Booking stay extended successfully.",
        booking: {
          ...SAMPLE_BOOKING,
          id: 811,
          booking_reference: "HGR-EXT811",
          branch_id: 1,
          room_id: 10,
          booking_type: "hourly",
          status: "checked_in",
          check_in_at: "2026-12-03T06:00:00Z",
          check_out_at: "2026-12-03T11:00:00Z",
          duration_units: 5,
          unit_rate: 900,
          total_amount: 4500,
        },
        financial_summary: {
          booking_id: 811,
          booking_reference: "HGR-EXT811",
          booking_status: "checked_in",
          currency: "INR",
          booking_total: 4500,
          paid_amount: 2700,
          refunded_amount: 0,
          outstanding_balance: 1800,
        },
      });
    }

    if (url.endsWith("/bookings/812/extend")) {
      return jsonResponse({
        message: "Booking stay extended successfully.",
        booking: {
          ...SAMPLE_BOOKING,
          id: 812,
          booking_reference: "HGR-EXT812",
          branch_id: 2,
          room_id: 20,
          booking_type: "full_day",
          status: "checked_in",
          check_in_at: "2026-12-03T10:00:00Z",
          check_out_at: "2026-12-06T10:00:00Z",
          duration_units: 3,
          unit_rate: 4500,
          total_amount: 13500,
        },
        financial_summary: {
          booking_id: 812,
          booking_reference: "HGR-EXT812",
          booking_status: "checked_in",
          currency: "INR",
          booking_total: 13500,
          paid_amount: 4500,
          refunded_amount: 500,
          outstanding_balance: 9000,
        },
      });
    }

    return jsonResponse({ error: "unexpected", message: `Unexpected ${url}` }, 404);
  };

  try {
    const ownerUser: AuthUser = {
      id: 1,
      full_name: "Owner",
      email: "owner@hotelhgrand.in",
      phone: null,
      role: "owner",
      branch_id: null,
      is_active: true,
      created_at: null,
    };
    const ownerScope = resolveOperationsScope(ownerUser, null);

    const hourlyCheckedIn: StaffBooking = {
      ...SAMPLE_BOOKING,
      id: 811,
      booking_reference: "HGR-EXT811",
      branch_id: 1,
      room_id: 10,
      booking_type: "hourly",
      status: "checked_in",
      check_in_at: "2026-12-03T06:00:00Z",
      check_out_at: "2026-12-03T09:00:00Z",
      duration_units: 3,
      unit_rate: 900,
      total_amount: 2700,
    };

    const fullDayCheckedIn: StaffBooking = {
      ...SAMPLE_BOOKING,
      id: 812,
      booking_reference: "HGR-EXT812",
      branch_id: 2,
      room_id: 20,
      booking_type: "full_day",
      status: "checked_in",
      check_in_at: "2026-12-03T10:00:00Z",
      check_out_at: "2026-12-04T10:00:00Z",
      duration_units: 1,
      unit_rate: 4500,
      total_amount: 4500,
    };

    const refreshCounts = { bookings: 0, kpiCounts: 0, rooms: 0, ownerComparison: 0 };
    const reloadSynced = () => {
      refreshCounts.bookings += 1;
      refreshCounts.kpiCounts += 1;
      refreshCounts.rooms += 1;
      refreshCounts.ownerComparison += 1;
    };

    let selectedSnapshot: StaffBooking | null = hourlyCheckedIn;
    let storedSummary: BookingFinancialSummary | null = null;
    let successMsg: string | null = null;
    let errorMsg: string | null = null;
    const busyStates: Array<number | null> = [];

    const hourlyRes = await executeBookingExtension({
      bookingId: 811,
      payload: { extend_hours: 2 },
      scope: ownerScope,
      booking: selectedSnapshot,
      busyBookingId: null,
      setBusyBookingId: (id) => busyStates.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: reloadSynced,
      onBookingUpdated: (updated) => {
        selectedSnapshot = updated;
      },
      onFinancialSummary: (summary) => {
        storedSummary = summary;
      },
    });

    assert.equal(apiCalls.length, 1);
    assert.equal(apiCalls[0].method, "PATCH");
    assert.ok(apiCalls[0].url.endsWith("/bookings/811/extend"));
    assert.deepEqual(apiCalls[0].body, { extend_hours: 2 });
    assert.equal(hourlyRes?.booking.duration_units, 5);
    assert.equal(hourlyCheckedIn.duration_units, 3); // original snapshot not mutated optimistically
    assert.deepEqual(busyStates, [811, null]);
    assert.deepEqual(refreshCounts, { bookings: 1, kpiCounts: 1, rooms: 1, ownerComparison: 1 });
    assert.equal(storedSummary?.outstanding_balance, 1800);
    assert.match(successMsg ?? "", /HGR-EXT811 stay extended/);
    assert.equal(errorMsg, null);

    // Full-day extension
    const fullDayRes = await executeBookingExtension({
      bookingId: 812,
      payload: { extend_days: 2 },
      scope: ownerScope,
      booking: fullDayCheckedIn,
      busyBookingId: null,
      setBusyBookingId: () => {},
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: reloadSynced,
      onBookingUpdated: (updated) => {
        selectedSnapshot = updated;
      },
      onFinancialSummary: (summary) => {
        storedSummary = summary;
      },
    });

    assert.equal(apiCalls.length, 2);
    assert.equal(apiCalls[1].method, "PATCH");
    assert.ok(apiCalls[1].url.endsWith("/bookings/812/extend"));
    assert.deepEqual(apiCalls[1].body, { extend_days: 2 });
    assert.equal(fullDayRes?.financial_summary.outstanding_balance, 9000);
    assert.deepEqual(refreshCounts, { bookings: 2, kpiCounts: 2, rooms: 2, ownerComparison: 2 });
    assert.ok(apiCalls.every((call) => !call.url.includes("/payments")));

    // Financial summary renders in OperationsDashboardView and preserves across refresh of same booking,
    // while clearing when switching booking or changing branch
    const syncedSameBooking = resolveSelectedBookingWithLiveData(
      selectedSnapshot,
      [fullDayRes!.booking],
      SAMPLE_ROOMS
    );
    assert.equal(syncedSameBooking?.id, 812);
    assert.equal(storedSummary?.booking_id, 812);

    const viewWithSummary = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(OperationsDashboardView, {
          user: ownerUser,
          scope: ownerScope,
          branches: SAMPLE_BRANCHES,
          branchesLoading: false,
          branchesError: null,
          onRetryBranches: () => {},
          selectedBranchId: null,
          onBranchChange: () => {},
          kpiItems: [],
          kpisLoading: false,
          kpiWarning: null,
          comparisonRows: [],
          comparisonLoading: false,
          comparisonError: null,
          comparisonWarning: null,
          onRetryComparison: () => {},
          rooms: SAMPLE_ROOMS,
          roomSummary: summarizeRoomOperationalStatuses(SAMPLE_ROOMS),
          roomsLoading: false,
          roomsError: null,
          onRetryRooms: () => {},
          busyRoomId: null,
          roomStatusSuccess: null,
          roomStatusError: null,
          onUpdateRoomStatus: () => {},
          onDismissRoomStatusSuccess: () => {},
          onDismissRoomStatusError: () => {},
          filters: EMPTY_BOOKING_FILTERS,
          onFiltersChange: () => {},
          onResetFilters: () => {},
          onRefreshBookings: () => {},
          dateRangeError: null,
          bookingsData: null,
          bookingsLoading: false,
          bookingsError: null,
          onRetryBookings: () => {},
          onPageChange: () => {},
          selectedBooking: syncedSameBooking,
          onSelectBooking: () => {},
          onClearSelectedBooking: () => {},
          busyBookingId: null,
          lifecycleSuccess: successMsg,
          lifecycleError: null,
          onCheckInBooking: () => {},
          onCheckOutBooking: () => {},
          onExtendBooking: () => {},
          extensionFinancialSummary: storedSummary,
          onDismissExtensionFinancialSummary: () => {},
          onDismissLifecycleSuccess: () => {},
          onDismissLifecycleError: () => {},
          onRefreshDashboard: () => {},
          refreshingAny: false,
        })
      )
    );
    assert.match(viewWithSummary, /Authoritative Financial Summary \(HGR-EXT812\)/);
    assert.ok(viewWithSummary.includes(formatInr(13500)));
    assert.ok(viewWithSummary.includes(formatInr(9000)));

    // Switching to another booking ID or clearing on branch change (booking = null) hides/clears stale summary
    const viewAfterSwitch = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(OperationsDashboardView, {
          user: ownerUser,
          scope: ownerScope,
          branches: SAMPLE_BRANCHES,
          branchesLoading: false,
          branchesError: null,
          onRetryBranches: () => {},
          selectedBranchId: 1,
          onBranchChange: () => {},
          kpiItems: [],
          kpisLoading: false,
          kpiWarning: null,
          comparisonRows: [],
          comparisonLoading: false,
          comparisonError: null,
          comparisonWarning: null,
          onRetryComparison: () => {},
          rooms: SAMPLE_ROOMS,
          roomSummary: summarizeRoomOperationalStatuses(SAMPLE_ROOMS),
          roomsLoading: false,
          roomsError: null,
          onRetryRooms: () => {},
          busyRoomId: null,
          roomStatusSuccess: null,
          roomStatusError: null,
          onUpdateRoomStatus: () => {},
          onDismissRoomStatusSuccess: () => {},
          onDismissRoomStatusError: () => {},
          filters: EMPTY_BOOKING_FILTERS,
          onFiltersChange: () => {},
          onResetFilters: () => {},
          onRefreshBookings: () => {},
          dateRangeError: null,
          bookingsData: null,
          bookingsLoading: false,
          bookingsError: null,
          onRetryBookings: () => {},
          onPageChange: () => {},
          selectedBooking: hourlyCheckedIn,
          onSelectBooking: () => {},
          onClearSelectedBooking: () => {},
          busyBookingId: null,
          lifecycleSuccess: null,
          lifecycleError: null,
          onCheckInBooking: () => {},
          onCheckOutBooking: () => {},
          onExtendBooking: () => {},
          extensionFinancialSummary: null,
          onDismissExtensionFinancialSummary: () => {},
          onDismissLifecycleSuccess: () => {},
          onDismissLifecycleError: () => {},
          onRefreshDashboard: () => {},
          refreshingAny: false,
        })
      )
    );
    assert.doesNotMatch(viewAfterSwitch, /Authoritative Financial Summary/);
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("executeBookingExtension shares synchronous lock with lifecycle actions, isolates branch managers, handles 400/409/401/403/404/network and refresh failures cleanly", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  setStoredTokens({ access_token: "ops-token", refresh_token: "ops-refresh" });

  let patchCalls = 0;
  let releaseExtend!: () => void;
  const extendGate = new Promise<void>((resolve) => {
    releaseExtend = resolve;
  });
  let mode: "slow-200" | "400" | "409" | "401" | "403" | "404" | "network" = "slow-200";

  globalThis.fetch = async () => {
    patchCalls += 1;
    if (mode === "slow-200") {
      await extendGate;
      return jsonResponse({
        message: "Booking stay extended successfully.",
        booking: {
          ...SAMPLE_BOOKING,
          id: 820,
          booking_reference: "HGR-EXT820",
          branch_id: 1,
          booking_type: "hourly",
          status: "checked_in",
          check_in_at: "2026-12-03T06:00:00Z",
          check_out_at: "2026-12-03T10:00:00Z",
          duration_units: 4,
          unit_rate: 900,
          total_amount: 3600,
        },
        financial_summary: {
          booking_id: 820,
          booking_reference: "HGR-EXT820",
          booking_status: "checked_in",
          currency: "INR",
          booking_total: 3600,
          paid_amount: 1800,
          refunded_amount: 0,
          outstanding_balance: 1800,
        },
      });
    }
    if (mode === "400") {
      return jsonResponse({ error: "validation_error", message: "Maximum extension reached." }, 400);
    }
    if (mode === "409") {
      return jsonResponse(
        { error: "booking_conflict", message: "Room is reserved for another guest at that time." },
        409
      );
    }
    if (mode === "401") {
      return jsonResponse({ error: "unauthorized", message: "Session expired." }, 401);
    }
    if (mode === "403") {
      return jsonResponse({ error: "forbidden", message: "Not authorized for this branch." }, 403);
    }
    if (mode === "404") {
      return jsonResponse({ error: "not_found", message: "Booking not found." }, 404);
    }
    throw new TypeError("Failed to fetch");
  };

  try {
    const managerUser: AuthUser = {
      id: 2,
      full_name: "HYD Manager",
      email: "hyd@hotelhgrand.in",
      phone: null,
      role: "branch_manager",
      branch_id: 1,
      is_active: true,
      created_at: null,
    };
    const managerScope = resolveOperationsScope(managerUser, 2);

    const hydCheckedIn: StaffBooking = {
      ...SAMPLE_BOOKING,
      id: 820,
      booking_reference: "HGR-EXT820",
      branch_id: 1,
      booking_type: "hourly",
      status: "checked_in",
      check_in_at: "2026-12-03T06:00:00Z",
      check_out_at: "2026-12-03T09:00:00Z",
      duration_units: 3,
      unit_rate: 900,
      total_amount: 2700,
    };
    const mumCheckedIn: StaffBooking = {
      ...hydCheckedIn,
      id: 821,
      booking_reference: "HGR-EXT821",
      branch_id: 2,
    };
    const notCheckedIn: StaffBooking = {
      ...hydCheckedIn,
      id: 822,
      status: "confirmed",
    };

    const sharedLockRef: { current: number | null } = { current: null };
    let busyState: number | null = null;
    let successMsg: string | null = null;
    let errorMsg: string | null = null;
    let summaryState: BookingFinancialSummary | null = null;
    let reloads = 0;

    // 1. Cross-branch manager blocked before PATCH
    assert.equal(
      await executeBookingExtension({
        bookingId: 821,
        payload: { extend_hours: 1 },
        scope: managerScope,
        booking: mumCheckedIn,
        busyBookingId: null,
        inFlightRef: sharedLockRef,
        setBusyBookingId: (id) => {
          busyState = id;
        },
        setSuccessMessage: (msg) => {
          successMsg = msg;
        },
        setErrorMessage: (msg) => {
          errorMsg = msg;
        },
        reloadData: () => {
          reloads += 1;
        },
      }),
      null
    );
    assert.equal(patchCalls, 0);
    assert.match(errorMsg ?? "", /assigned branch/i);

    // 2. Non-checked_in booking & invalid payload blocked client-side before PATCH
    assert.equal(
      await executeBookingExtension({
        bookingId: 822,
        payload: { extend_hours: 1 },
        scope: managerScope,
        booking: notCheckedIn,
        busyBookingId: null,
        inFlightRef: sharedLockRef,
        setBusyBookingId: (id) => {
          busyState = id;
        },
        setSuccessMessage: (msg) => {
          successMsg = msg;
        },
        setErrorMessage: (msg) => {
          errorMsg = msg;
        },
        reloadData: () => {
          reloads += 1;
        },
      }),
      null
    );
    assert.equal(
      await executeBookingExtension({
        bookingId: 820,
        payload: { extend_days: 1 }, // mismatched for hourly
        scope: managerScope,
        booking: hydCheckedIn,
        busyBookingId: null,
        inFlightRef: sharedLockRef,
        setBusyBookingId: (id) => {
          busyState = id;
        },
        setSuccessMessage: (msg) => {
          successMsg = msg;
        },
        setErrorMessage: (msg) => {
          errorMsg = msg;
        },
        reloadData: () => {
          reloads += 1;
        },
      }),
      null
    );
    assert.equal(patchCalls, 0);

    // 3. Same-tick synchronous lock blocks both duplicate extend AND concurrent check-out on same booking
    const firstExtend = executeBookingExtension({
      bookingId: 820,
      payload: { extend_hours: 1 },
      scope: managerScope,
      booking: hydCheckedIn,
      busyBookingId: null,
      inFlightRef: sharedLockRef,
      setBusyBookingId: (id) => {
        busyState = id;
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: () => {
        reloads += 1;
      },
      onFinancialSummary: (s) => {
        summaryState = s;
      },
    });
    const concurrentCheckOut = executeBookingLifecycleAction({
      bookingId: 820,
      action: "check_out",
      scope: managerScope,
      booking: hydCheckedIn,
      busyBookingId: null, // stale closure before re-render
      inFlightRef: sharedLockRef,
      setBusyBookingId: (id) => {
        busyState = id;
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: () => {
        reloads += 1;
      },
    });

    assert.equal(sharedLockRef.current, 820);
    assert.equal(await concurrentCheckOut, null);
    assert.equal(patchCalls, 1);

    releaseExtend();
    await firstExtend;
    assert.equal(sharedLockRef.current, null);
    assert.equal(busyState, null);
    assert.equal(reloads, 1);
    assert.equal(summaryState?.booking_total, 3600);
    assert.match(successMsg ?? "", /HGR-EXT820 stay extended/);

    // 4. Refresh failure suppresses success banner and omits unverified summary update
    mode = "slow-200";
    summaryState = null;
    await executeBookingExtension({
      bookingId: 820,
      payload: { extend_hours: 1 },
      scope: managerScope,
      booking: hydCheckedIn,
      busyBookingId: null,
      inFlightRef: sharedLockRef,
      setBusyBookingId: (id) => {
        busyState = id;
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: async () => {
        throw new Error("KPI summary reload failed");
      },
      onFinancialSummary: (s) => {
        summaryState = s;
      },
    });
    assert.equal(successMsg, null);
    assert.equal(summaryState, null);
    assert.match(errorMsg ?? "", /refreshing live dashboard data failed: KPI summary reload failed/);
    assert.equal(hydCheckedIn.duration_units, 3);

    // 5. 409 conflict refreshes authoritative data and does not optimistically mutate
    mode = "409";
    await executeBookingExtension({
      bookingId: 820,
      payload: { extend_hours: 1 },
      scope: managerScope,
      booking: hydCheckedIn,
      busyBookingId: null,
      inFlightRef: sharedLockRef,
      setBusyBookingId: (id) => {
        busyState = id;
      },
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: () => {
        reloads += 1;
      },
    });
    assert.equal(reloads, 2);
    assert.equal(successMsg, null);
    assert.match(errorMsg ?? "", /reserved for another guest/);
    assert.equal(hydCheckedIn.duration_units, 3);

    // 6. 400, 401, 403, 404, and network errors handled safely without optimistic mutation or reload
    for (const [errMode, expectedPattern] of [
      ["400", /Maximum extension reached/],
      ["401", /Session expired/],
      ["403", /Not authorized for this branch/],
      ["404", /Booking not found/],
      ["network", /Unable to reach the HotelHGrand server/],
    ] as const) {
      mode = errMode;
      const result = await executeBookingExtension({
        bookingId: 820,
        payload: { extend_hours: 1 },
        scope: managerScope,
        booking: hydCheckedIn,
        busyBookingId: null,
        inFlightRef: sharedLockRef,
        setBusyBookingId: (id) => {
          busyState = id;
        },
        setSuccessMessage: (msg) => {
          successMsg = msg;
        },
        setErrorMessage: (msg) => {
          errorMsg = msg;
        },
        reloadData: () => {
          reloads += 1;
        },
      });
      assert.equal(result, null);
      assert.equal(successMsg, null);
      assert.equal(busyState, null);
      assert.equal(sharedLockRef.current, null);
      assert.match(errorMsg ?? "", expectedPattern);
      assert.equal(hydCheckedIn.duration_units, 3);
    }
    assert.equal(reloads, 2);
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("loadAuthorizedBookingPayments enforces branch scoping, aborts stale selection fetches, and rejects mismatched payloads", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  setStoredTokens({ access_token: "ops-token", refresh_token: "ops-refresh" });

  const calledUrls: string[] = [];
  let releaseOldFetch!: () => void;
  const slowFetchGate = new Promise<void>((resolve) => {
    releaseOldFetch = resolve;
  });

  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    calledUrls.push(url);

    if (url.endsWith("/bookings/910/payments")) {
      await slowFetchGate;
      if (init?.signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      return jsonResponse({
        booking_id: 910,
        booking_reference: "HGR-PAY910",
        booking_status: "checked_in",
        currency: "INR",
        booking_total: 2700,
        paid_amount: 1000,
        refunded_amount: 0,
        outstanding_balance: 1700,
        payments: [],
      });
    }

    if (url.endsWith("/bookings/911/payments")) {
      return jsonResponse({
        booking_id: 911,
        booking_reference: "HGR-PAY911",
        booking_status: "confirmed",
        currency: "INR",
        booking_total: 3500,
        paid_amount: 0,
        refunded_amount: 0,
        outstanding_balance: 3500,
        payments: [],
      });
    }

    if (url.endsWith("/bookings/912/payments")) {
      return jsonResponse({
        booking_id: 999, // mismatch should be rejected
        booking_reference: "HGR-WRONG",
        booking_status: "confirmed",
        currency: "INR",
        booking_total: 1000,
        paid_amount: 0,
        refunded_amount: 0,
        outstanding_balance: 1000,
        payments: [],
      });
    }

    return jsonResponse({ error: "not_found", message: "Not found" }, 404);
  };

  try {
    const managerUser: AuthUser = {
      id: 2,
      full_name: "HYD Manager",
      email: "hyd@hotelhgrand.in",
      phone: null,
      role: "branch_manager",
      branch_id: 1,
      is_active: true,
      created_at: null,
    };
    const managerScope = resolveOperationsScope(managerUser, 1);

    const hydBooking: StaffBooking = {
      ...SAMPLE_BOOKING,
      id: 911,
      booking_reference: "HGR-PAY911",
      branch_id: 1,
    };
    const mumBooking: StaffBooking = {
      ...SAMPLE_BOOKING,
      id: 920,
      booking_reference: "HGR-MUM920",
      branch_id: 2,
    };

    // Null or invalid selection issues zero API calls
    assert.equal(await loadAuthorizedBookingPayments({ booking: null, scope: managerScope }), null);
    assert.equal(calledUrls.length, 0);

    // Cross-branch manager read rejected before calling /payments API
    await assert.rejects(
      () => loadAuthorizedBookingPayments({ booking: mumBooking, scope: managerScope }),
      /assigned branch/i
    );
    assert.equal(calledUrls.length, 0);

    // Valid manager read hits exact /bookings/911/payments endpoint
    const loaded = await loadAuthorizedBookingPayments({ booking: hydBooking, scope: managerScope });
    assert.equal(calledUrls[0].endsWith("/bookings/911/payments"), true);
    assert.equal(loaded?.booking_id, 911);
    assert.equal(loaded?.outstanding_balance, 3500);

    // Aborted slow selection fetch (older booking) rejects cleanly when superseded
    const controller = new AbortController();
    const slowPromise = loadAuthorizedBookingPayments({
      booking: { ...hydBooking, id: 910, booking_reference: "HGR-PAY910" },
      scope: managerScope,
      signal: controller.signal,
    });
    controller.abort();
    releaseOldFetch();
    await assert.rejects(() => slowPromise, (err: unknown) => err instanceof DOMException && err.name === "AbortError");

    // Mismatched response booking_id rejected
    await assert.rejects(
      () =>
        loadAuthorizedBookingPayments({
          booking: { ...hydBooking, id: 912 },
          scope: managerScope,
        }),
      /did not match the selected reservation/i
    );
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("executeRecordPayment, executeUpdatePaymentStatus, and executeRefundPayment record partial/full payments, update pending statuses, refund partially/fully, and refresh dashboard summaries", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  setStoredTokens({ access_token: "ops-token", refresh_token: "ops-refresh" });

  const calls: Array<{ url: string; method?: string; body: Record<string, unknown> }> = [];

  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ url, method: init?.method, body });

    if (url.endsWith("/payments") && init?.method === "POST") {
      return jsonResponse(
        {
          message: "Payment created successfully.",
          payment: {
            id: 710,
            booking_id: body.booking_id,
            branch_id: 1,
            user_id: 90,
            amount: body.amount,
            currency: "INR",
            payment_method: body.payment_method,
            status: body.status ?? "completed",
            transaction_reference: body.transaction_reference ?? null,
            paid_at: body.status === "completed" ? "2026-12-03T12:00:00Z" : null,
            notes: body.notes ?? null,
            refunded_amount: 0,
            net_paid_amount: body.status === "completed" ? body.amount : 0,
            refundable_amount: body.status === "completed" ? body.amount : 0,
            refunded_at: null,
            refund_reason: null,
            created_at: "2026-12-03T12:00:00Z",
            updated_at: "2026-12-03T12:00:00Z",
          },
        },
        201
      );
    }

    if (url.endsWith("/payments/711/status") && init?.method === "PATCH") {
      return jsonResponse({
        message: "Payment status updated successfully.",
        payment: {
          id: 711,
          booking_id: 501,
          branch_id: 1,
          user_id: 90,
          amount: 1200,
          currency: "INR",
          payment_method: "upi",
          status: body.status,
          transaction_reference: "UPI-711",
          paid_at: body.status === "completed" ? "2026-12-03T12:05:00Z" : null,
          notes: null,
          refunded_amount: 0,
          net_paid_amount: body.status === "completed" ? 1200 : 0,
          refundable_amount: body.status === "completed" ? 1200 : 0,
          refunded_at: null,
          refund_reason: null,
          created_at: "2026-12-03T11:50:00Z",
          updated_at: "2026-12-03T12:05:00Z",
        },
      });
    }

    if (url.endsWith("/payments/712/refund") && init?.method === "POST") {
      const refundedAmt = Number(body.refund_amount ?? 0);
      return jsonResponse({
        message: "Payment refunded successfully.",
        payment: {
          id: 712,
          booking_id: 501,
          branch_id: 1,
          user_id: 90,
          amount: 1500,
          currency: "INR",
          payment_method: "card",
          status: refundedAmt === 1500 ? "refunded" : "partially_refunded",
          transaction_reference: "CARD-712",
          paid_at: "2026-12-03T11:00:00Z",
          notes: null,
          refunded_amount: refundedAmt,
          net_paid_amount: 1500 - refundedAmt,
          refundable_amount: 1500 - refundedAmt,
          refunded_at: "2026-12-03T12:10:00Z",
          refund_reason: body.refund_reason ?? null,
          created_at: "2026-12-03T11:00:00Z",
          updated_at: "2026-12-03T12:10:00Z",
        },
      });
    }

    return jsonResponse({ error: "unexpected", message: `Unexpected ${url}` }, 404);
  };

  try {
    const ownerUser: AuthUser = {
      id: 1,
      full_name: "Owner",
      email: "owner@hotelhgrand.in",
      phone: null,
      role: "owner",
      branch_id: null,
      is_active: true,
      created_at: null,
    };
    const ownerScope = resolveOperationsScope(ownerUser, null);

    const pendingPayment: PaymentRecord = {
      id: 711,
      booking_id: 501,
      branch_id: 1,
      user_id: 90,
      amount: 1200,
      currency: "INR",
      payment_method: "upi",
      status: "pending",
      transaction_reference: "UPI-711",
      paid_at: null,
      notes: null,
      refunded_amount: 0,
      net_paid_amount: 0,
      refundable_amount: 0,
      refunded_at: null,
      refund_reason: null,
      created_at: "2026-12-03T11:50:00Z",
      updated_at: "2026-12-03T11:50:00Z",
    };

    const refundablePayment: PaymentRecord = {
      id: 712,
      booking_id: 501,
      branch_id: 1,
      user_id: 90,
      amount: 1500,
      currency: "INR",
      payment_method: "card",
      status: "completed",
      transaction_reference: "CARD-712",
      paid_at: "2026-12-03T11:00:00Z",
      notes: null,
      refunded_amount: 0,
      net_paid_amount: 1500,
      refundable_amount: 1500,
      refunded_at: null,
      refund_reason: null,
      created_at: "2026-12-03T11:00:00Z",
      updated_at: "2026-12-03T11:00:00Z",
    };

    const ledgerSnapshot: BookingPaymentsResponse = {
      booking_id: 501,
      booking_reference: "HGR-OPS501",
      booking_status: "checked_in",
      currency: "INR",
      booking_total: 2700,
      paid_amount: 1500,
      refunded_amount: 0,
      outstanding_balance: 1200,
      payments: [pendingPayment, refundablePayment],
    };

    const refreshes = {
      bookingPayments: 0,
      paymentSummary: 0,
      ownerComparison: 0,
      bookings: 0,
    };
    const reloadSyncedPayments = () => {
      refreshes.bookingPayments += 1;
      refreshes.paymentSummary += 1;
      refreshes.ownerComparison += 1;
      refreshes.bookings += 1;
    };

    let successMsg: string | null = null;
    let errorMsg: string | null = null;
    const busyBookingStates: Array<number | null> = [];
    const busyPaymentStates: Array<number | null> = [];

    // 1. Partial & full payment creation with exact payloads & zero optimistic ledger mutation
    const partialRes = await executeRecordPayment({
      bookingId: 501,
      payload: {
        booking_id: 501,
        amount: 700,
        payment_method: "cash",
        status: "completed",
        notes: "Partial cash",
      },
      scope: ownerScope,
      booking: SAMPLE_BOOKING,
      financialSummary: ledgerSnapshot,
      busyBookingId: null,
      setBusyBookingId: (id) => busyBookingStates.push(id),
      setBusyPaymentId: (id) => busyPaymentStates.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: reloadSyncedPayments,
    });
    assert.equal(calls[0].method, "POST");
    assert.ok(calls[0].url.endsWith("/payments"));
    assert.deepEqual(calls[0].body, {
      booking_id: 501,
      amount: 700,
      payment_method: "cash",
      currency: "INR",
      status: "completed",
      notes: "Partial cash",
    });
    assert.equal(partialRes?.amount, 700);
    assert.equal(ledgerSnapshot.outstanding_balance, 1200); // untouched (no optimistic update)
    assert.deepEqual(refreshes, {
      bookingPayments: 1,
      paymentSummary: 1,
      ownerComparison: 1,
      bookings: 1,
    });
    assert.match(successMsg ?? "", /Payment #710.*Cash.*recorded as Completed/);

    // 2. Pending payment completion and failure
    await executeUpdatePaymentStatus({
      paymentId: 711,
      payload: { status: "completed" },
      scope: ownerScope,
      booking: SAMPLE_BOOKING,
      bookingPayments: ledgerSnapshot,
      busyBookingId: null,
      setBusyBookingId: (id) => busyBookingStates.push(id),
      setBusyPaymentId: (id) => busyPaymentStates.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: reloadSyncedPayments,
    });
    assert.equal(calls[1].method, "PATCH");
    assert.ok(calls[1].url.endsWith("/payments/711/status"));
    assert.deepEqual(calls[1].body, { status: "completed" });
    assert.equal(pendingPayment.status, "pending"); // no optimistic mutation
    assert.match(successMsg ?? "", /Payment #711 marked Completed/);

    await executeUpdatePaymentStatus({
      paymentId: 711,
      payload: { status: "failed" },
      scope: ownerScope,
      booking: SAMPLE_BOOKING,
      bookingPayments: ledgerSnapshot,
      busyBookingId: null,
      setBusyBookingId: (id) => busyBookingStates.push(id),
      setBusyPaymentId: (id) => busyPaymentStates.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: reloadSyncedPayments,
    });
    assert.deepEqual(calls[2].body, { status: "failed" });
    assert.match(successMsg ?? "", /Payment #711 marked Failed/);

    // 3. Partial & full refunds
    const partialRefund = await executeRefundPayment({
      paymentId: 712,
      payload: { refund_amount: 500, refund_reason: "Partial room credit" },
      scope: ownerScope,
      booking: SAMPLE_BOOKING,
      bookingPayments: ledgerSnapshot,
      busyBookingId: null,
      setBusyBookingId: (id) => busyBookingStates.push(id),
      setBusyPaymentId: (id) => busyPaymentStates.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: reloadSyncedPayments,
    });
    assert.equal(calls[3].method, "POST");
    assert.ok(calls[3].url.endsWith("/payments/712/refund"));
    assert.deepEqual(calls[3].body, {
      refund_amount: 500,
      refund_reason: "Partial room credit",
    });
    assert.equal(partialRefund?.status, "partially_refunded");
    assert.equal(refundablePayment.refunded_amount, 0); // no optimistic mutation
    assert.match(successMsg ?? "", /Refund of ₹500\.00 processed on Payment #712/);

    const fullRefund = await executeRefundPayment({
      paymentId: 712,
      payload: { refund_amount: 1500 },
      scope: ownerScope,
      booking: SAMPLE_BOOKING,
      bookingPayments: ledgerSnapshot,
      busyBookingId: null,
      setBusyBookingId: (id) => busyBookingStates.push(id),
      setBusyPaymentId: (id) => busyPaymentStates.push(id),
      setSuccessMessage: (msg) => {
        successMsg = msg;
      },
      setErrorMessage: (msg) => {
        errorMsg = msg;
      },
      reloadData: reloadSyncedPayments,
    });
    assert.equal(fullRefund?.status, "refunded");
    assert.equal(refreshes.bookingPayments, 5);
    assert.equal(errorMsg, null);
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("payment mutations share same-tick useRef lock with lifecycle actions, enforce branch isolation, handle 400/401/403/404/409/network/refresh errors, and integrate BookingPaymentsPanel", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  setStoredTokens({ access_token: "ops-token", refresh_token: "ops-refresh" });

  let apiCalls = 0;
  let releasePayment!: () => void;
  const paymentGate = new Promise<void>((resolve) => {
    releasePayment = resolve;
  });
  let mode: "slow-201" | "400" | "401" | "403" | "404" | "409" | "network" = "slow-201";

  globalThis.fetch = async () => {
    apiCalls += 1;
    if (mode === "slow-201") {
      await paymentGate;
      return jsonResponse(
        {
          message: "Payment created successfully.",
          payment: {
            id: 750,
            booking_id: 501,
            branch_id: 1,
            user_id: 90,
            amount: 500,
            currency: "INR",
            payment_method: "cash",
            status: "completed",
            transaction_reference: null,
            paid_at: "2026-12-03T12:15:00Z",
            notes: null,
            refunded_amount: 0,
            net_paid_amount: 500,
            refundable_amount: 500,
            refunded_at: null,
            refund_reason: null,
            created_at: "2026-12-03T12:15:00Z",
            updated_at: "2026-12-03T12:15:00Z",
          },
        },
        201
      );
    }
    if (mode === "400") {
      return jsonResponse({ error: "validation_error", message: "Bad payment payload." }, 400);
    }
    if (mode === "401") {
      return jsonResponse({ error: "unauthorized", message: "Session expired." }, 401);
    }
    if (mode === "403") {
      return jsonResponse({ error: "forbidden", message: "Branch access forbidden." }, 403);
    }
    if (mode === "404") {
      return jsonResponse({ error: "not_found", message: "Payment record missing." }, 404);
    }
    if (mode === "409") {
      return jsonResponse(
        { error: "overpayment", message: "Balance already updated by another desk." },
        409
      );
    }
    throw new TypeError("Failed to fetch");
  };

  try {
    const managerUser: AuthUser = {
      id: 2,
      full_name: "HYD Manager",
      email: "hyd@hotelhgrand.in",
      phone: null,
      role: "branch_manager",
      branch_id: 1,
      is_active: true,
      created_at: null,
    };
    const managerScope = resolveOperationsScope(managerUser, 1);

    const hydBooking = { ...SAMPLE_BOOKING, id: 501, branch_id: 1 };
    const mumBooking = { ...SAMPLE_BOOKING, id: 502, branch_id: 2 };

    const refundableHyd: PaymentRecord = {
      id: 712,
      booking_id: 501,
      branch_id: 1,
      user_id: 90,
      amount: 1500,
      currency: "INR",
      payment_method: "card",
      status: "completed",
      transaction_reference: "CARD-712",
      paid_at: "2026-12-03T11:00:00Z",
      notes: null,
      refunded_amount: 0,
      net_paid_amount: 1500,
      refundable_amount: 1500,
      refunded_at: null,
      refund_reason: null,
      created_at: "2026-12-03T11:00:00Z",
      updated_at: "2026-12-03T11:00:00Z",
    };

    const hydLedger: BookingPaymentsResponse = {
      booking_id: 501,
      booking_reference: "HGR-OPS501",
      booking_status: "checked_in",
      currency: "INR",
      booking_total: 2700,
      paid_amount: 1500,
      refunded_amount: 0,
      outstanding_balance: 1200,
      payments: [refundableHyd],
    };
    const mumLedger: BookingPaymentsResponse = {
      ...hydLedger,
      booking_id: 502,
      payments: [{ ...refundableHyd, id: 799, booking_id: 502, branch_id: 2 }],
    };

    const sharedLockRef: { current: number | null } = { current: null };
    let busyBookingState: number | null = null;
    let busyPaymentState: number | null = null;
    let successMsg: string | null = null;
    let errorMsg: string | null = null;
    let reloads = 0;

    // 1. Branch-manager cross-branch isolation & invalid selection checks issue ZERO API calls
    assert.equal(
      await executeRecordPayment({
        bookingId: 502,
        payload: { booking_id: 502, amount: 500, payment_method: "cash", status: "completed" },
        scope: managerScope,
        booking: mumBooking,
        financialSummary: mumLedger,
        busyBookingId: null,
        inFlightRef: sharedLockRef,
        setBusyBookingId: () => {},
        setSuccessMessage: (m) => {
          successMsg = m;
        },
        setErrorMessage: (m) => {
          errorMsg = m;
        },
        reloadData: () => {},
      }),
      null
    );
    assert.match(errorMsg ?? "", /assigned branch/i);

    assert.equal(
      await executeUpdatePaymentStatus({
        paymentId: 799,
        payload: { status: "completed" },
        scope: managerScope,
        booking: mumBooking,
        bookingPayments: mumLedger,
        busyBookingId: null,
        inFlightRef: sharedLockRef,
        setBusyBookingId: () => {},
        setSuccessMessage: () => {},
        setErrorMessage: (m) => {
          errorMsg = m;
        },
        reloadData: () => {},
      }),
      null
    );
    assert.equal(
      await executeRefundPayment({
        paymentId: 799,
        payload: { refund_amount: 200 },
        scope: managerScope,
        booking: mumBooking,
        bookingPayments: mumLedger,
        busyBookingId: null,
        inFlightRef: sharedLockRef,
        setBusyBookingId: () => {},
        setSuccessMessage: () => {},
        setErrorMessage: (m) => {
          errorMsg = m;
        },
        reloadData: () => {},
      }),
      null
    );
    assert.equal(
      await executeRecordPayment({
        bookingId: 999,
        payload: { booking_id: 999, amount: 500, payment_method: "cash", status: "completed" },
        scope: managerScope,
        booking: null,
        busyBookingId: null,
        inFlightRef: sharedLockRef,
        setBusyBookingId: () => {},
        setSuccessMessage: () => {},
        setErrorMessage: () => {},
        reloadData: () => {},
      }),
      null
    );
    assert.equal(apiCalls, 0);

    // 2. Shared synchronous inFlightRef blocks duplicate payment, refund, AND extend/check-out on same tick
    const pCall = executeRecordPayment({
      bookingId: 501,
      payload: { booking_id: 501, amount: 500, payment_method: "cash", status: "completed" },
      scope: managerScope,
      booking: hydBooking,
      financialSummary: hydLedger,
      busyBookingId: null,
      inFlightRef: sharedLockRef,
      setBusyBookingId: (id) => {
        busyBookingState = id;
      },
      setBusyPaymentId: (id) => {
        busyPaymentState = id;
      },
      setSuccessMessage: (m) => {
        successMsg = m;
      },
      setErrorMessage: (m) => {
        errorMsg = m;
      },
      reloadData: () => {
        reloads += 1;
      },
    });
    const concurrentDuplicatePayment = executeRecordPayment({
      bookingId: 501,
      payload: { booking_id: 501, amount: 500, payment_method: "cash", status: "completed" },
      scope: managerScope,
      booking: hydBooking,
      financialSummary: hydLedger,
      busyBookingId: null, // stale React closure
      inFlightRef: sharedLockRef,
      setBusyBookingId: () => {},
      setSuccessMessage: () => {},
      setErrorMessage: () => {},
      reloadData: () => {},
    });
    const concurrentExtend = executeBookingExtension({
      bookingId: 501,
      payload: { extend_hours: 1 },
      scope: managerScope,
      booking: hydBooking,
      busyBookingId: null,
      inFlightRef: sharedLockRef,
      setBusyBookingId: () => {},
      setSuccessMessage: () => {},
      setErrorMessage: () => {},
      reloadData: () => {},
    });
    const concurrentRefund = executeRefundPayment({
      paymentId: 712,
      payload: { refund_amount: 100 },
      scope: managerScope,
      booking: hydBooking,
      bookingPayments: hydLedger,
      busyBookingId: null,
      inFlightRef: sharedLockRef,
      setBusyBookingId: () => {},
      setSuccessMessage: () => {},
      setErrorMessage: () => {},
      reloadData: () => {},
    });

    assert.equal(sharedLockRef.current, 501);
    assert.equal(await concurrentDuplicatePayment, null);
    assert.equal(await concurrentExtend, null);
    assert.equal(await concurrentRefund, null);
    assert.equal(apiCalls, 1);

    releasePayment();
    await pCall;
    assert.equal(sharedLockRef.current, null);
    assert.equal(busyBookingState, null);
    assert.equal(busyPaymentState, null);
    assert.equal(reloads, 1);
    assert.match(successMsg ?? "", /Payment #750/);

    // 3. Refresh failure suppresses false success message
    mode = "slow-201";
    await executeRecordPayment({
      bookingId: 501,
      payload: { booking_id: 501, amount: 500, payment_method: "cash", status: "completed" },
      scope: managerScope,
      booking: hydBooking,
      financialSummary: hydLedger,
      busyBookingId: null,
      inFlightRef: sharedLockRef,
      setBusyBookingId: (id) => {
        busyBookingState = id;
      },
      setBusyPaymentId: (id) => {
        busyPaymentState = id;
      },
      setSuccessMessage: (m) => {
        successMsg = m;
      },
      setErrorMessage: (m) => {
        errorMsg = m;
      },
      reloadData: async () => {
        throw new Error("Summary refresh timed out");
      },
    });
    assert.equal(successMsg, null);
    assert.match(errorMsg ?? "", /refreshing live payment data failed: Summary refresh timed out/);

    // 4. 409 triggers authoritative reload before showing conflict; 400/401/403/404/network preserve snapshot
    mode = "409";
    await executeRecordPayment({
      bookingId: 501,
      payload: { booking_id: 501, amount: 500, payment_method: "cash", status: "completed" },
      scope: managerScope,
      booking: hydBooking,
      financialSummary: hydLedger,
      busyBookingId: null,
      inFlightRef: sharedLockRef,
      setBusyBookingId: (id) => {
        busyBookingState = id;
      },
      setSuccessMessage: (m) => {
        successMsg = m;
      },
      setErrorMessage: (m) => {
        errorMsg = m;
      },
      reloadData: () => {
        reloads += 1;
      },
    });
    assert.equal(reloads, 2);
    assert.equal(successMsg, null);
    assert.match(errorMsg ?? "", /Balance already updated/);
    assert.equal(hydLedger.outstanding_balance, 1200);

    for (const [errMode, pattern] of [
      ["400", /Bad payment payload/],
      ["401", /Session expired/],
      ["403", /Branch access forbidden/],
      ["404", /Payment record missing/],
      ["network", /Unable to reach the HotelHGrand server/],
    ] as const) {
      mode = errMode;
      const res = await executeRefundPayment({
        paymentId: 712,
        payload: { refund_amount: 100 },
        scope: managerScope,
        booking: hydBooking,
        bookingPayments: hydLedger,
        busyBookingId: null,
        inFlightRef: sharedLockRef,
        setBusyBookingId: (id) => {
          busyBookingState = id;
        },
        setBusyPaymentId: (id) => {
          busyPaymentState = id;
        },
        setSuccessMessage: (m) => {
          successMsg = m;
        },
        setErrorMessage: (m) => {
          errorMsg = m;
        },
        reloadData: () => {
          reloads += 1;
        },
      });
      assert.equal(res, null);
      assert.equal(successMsg, null);
      assert.equal(busyBookingState, null);
      assert.equal(busyPaymentState, null);
      assert.equal(sharedLockRef.current, null);
      assert.match(errorMsg ?? "", pattern);
    }
    assert.equal(reloads, 2);

    // 5. OperationsDashboardView integrates BookingPaymentsPanel & suppresses false paymentSuccess when refresh fails
    const dashboardWithPaymentRefreshFailure = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(OperationsDashboardView, {
          user: managerUser,
          scope: managerScope,
          branches: [],
          branchesLoading: false,
          branchesError: null,
          onRetryBranches: () => {},
          selectedBranchId: 1,
          onBranchChange: () => {},
          kpiItems: [],
          kpisLoading: false,
          kpiWarning: null,
          comparisonRows: [],
          comparisonLoading: false,
          comparisonError: null,
          comparisonWarning: null,
          onRetryComparison: () => {},
          rooms: SAMPLE_ROOMS.filter((r) => r.branch_id === 1),
          roomSummary: summarizeRoomOperationalStatuses(
            SAMPLE_ROOMS.filter((r) => r.branch_id === 1)
          ),
          roomsLoading: false,
          roomsError: null,
          onRetryRooms: () => {},
          busyRoomId: null,
          roomStatusSuccess: null,
          roomStatusError: null,
          onUpdateRoomStatus: () => {},
          onDismissRoomStatusSuccess: () => {},
          onDismissRoomStatusError: () => {},
          filters: EMPTY_BOOKING_FILTERS,
          onFiltersChange: () => {},
          onResetFilters: () => {},
          onRefreshBookings: () => {},
          dateRangeError: null,
          bookingsData: null,
          bookingsLoading: false,
          bookingsError: null,
          onRetryBookings: () => {},
          onPageChange: () => {},
          selectedBooking: hydBooking,
          onSelectBooking: () => {},
          onClearSelectedBooking: () => {},
          busyBookingId: null,
          lifecycleSuccess: null,
          lifecycleError: null,
          onCheckInBooking: () => {},
          onCheckOutBooking: () => {},
          onExtendBooking: () => {},
          extensionFinancialSummary: null,
          onDismissExtensionFinancialSummary: () => {},
          onDismissLifecycleSuccess: () => {},
          onDismissLifecycleError: () => {},
          bookingPayments: hydLedger,
          bookingPaymentsLoading: false,
          bookingPaymentsError: "Payment reload returned 502",
          onRetryBookingPayments: () => {},
          busyPaymentId: null,
          paymentSuccess: "Stale payment recorded banner",
          paymentError: null,
          onCreatePayment: () => {},
          onUpdatePaymentStatus: () => {},
          onRefundPayment: () => {},
          onDismissPaymentSuccess: () => {},
          onDismissPaymentError: () => {},
          onRefreshDashboard: () => {},
          refreshingAny: false,
        })
      )
    );
    assert.match(dashboardWithPaymentRefreshFailure, /Payments, Refunds &amp; Summary Receipt/);
    assert.doesNotMatch(dashboardWithPaymentRefreshFailure, /Stale payment recorded banner/);
    assert.match(
      dashboardWithPaymentRefreshFailure,
      /Payment action succeeded on the server, but refreshing booking payments failed: Payment reload returned 502/
    );
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});
