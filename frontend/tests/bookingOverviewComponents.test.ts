import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type { PaginationMeta, StaffBooking } from "../src/types/api";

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
  BookingOverviewFilters,
  EMPTY_BOOKING_FILTERS,
  hasActiveBookingFilters,
} = await import("../src/components/operations/BookingOverviewFilters.tsx");
const {
  BookingOverviewTable,
  buildVisiblePageNumbers,
} = await import("../src/components/operations/BookingOverviewTable.tsx");
const { formatBookingDateTime } = await import("../src/utils/operations.ts");

function collectElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
  acc: Array<React.ReactElement<Record<string, unknown>>> = []
): Array<React.ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElements(child, predicate, acc);
    }
    return acc;
  }
  if (!React.isValidElement(node)) {
    return acc;
  }
  const element = node as React.ReactElement<Record<string, unknown>>;
  if (predicate(element)) {
    acc.push(element);
  }
  for (const propValue of Object.values(element.props)) {
    if (propValue !== undefined && propValue !== null) {
      if (Array.isArray(propValue) || React.isValidElement(propValue)) {
        collectElements(propValue as React.ReactNode, predicate, acc);
      }
    }
  }
  return acc;
}

function isClickableElementWithText(
  element: React.ReactElement<Record<string, unknown>>,
  label: string
): boolean {
  return typeof element.props.onClick === "function" && getTextContent(element).includes(label);
}

function getTextContent(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map((item) => getTextContent(item)).join("");
  }
  if (React.isValidElement(node)) {
    const props = node.props as Record<string, unknown>;
    return getTextContent(props.children as React.ReactNode);
  }
  return "";
}

function makeSampleHourlyBooking(overrides: Partial<StaffBooking> = {}): StaffBooking {
  return {
    id: 101,
    booking_reference: "HGR-HOURLY101",
    branch_id: 1,
    room_id: 12,
    user_id: 44,
    booking_type: "hourly",
    booking_source: "walk_in",
    status: "checked_in",
    check_in_at: "2026-12-03T05:30:00Z",
    check_out_at: "2026-12-03T08:30:00Z",
    actual_check_in_at: "2026-12-03T05:35:00Z",
    actual_check_out_at: null,
    guest_count: 2,
    duration_units: 3,
    unit_rate: 900,
    total_amount: 2700,
    special_requests: null,
    cancellation_reason: null,
    created_at: "2026-12-03T05:20:00Z",
    updated_at: "2026-12-03T05:35:00Z",
    room: {
      id: 12,
      room_number: "204",
      floor: 2,
      status: "occupied",
      is_ac: true,
      category_id: 3,
      category_name: "Executive King",
    },
    customer: {
      id: 44,
      full_name: "Aarav Mehta",
      email: "aarav@example.com",
      phone: "+91 9876543210",
    },
    ...overrides,
  };
}

function makeSampleFullDayBooking(overrides: Partial<StaffBooking> = {}): StaffBooking {
  return {
    id: 102,
    booking_reference: "HGR-FULLDAY102",
    branch_id: 1,
    room_id: 18,
    user_id: 51,
    booking_type: "full_day",
    booking_source: "online",
    status: "confirmed",
    check_in_at: "2026-12-04T08:00:00Z",
    check_out_at: "2026-12-06T06:00:00Z",
    actual_check_in_at: null,
    actual_check_out_at: null,
    guest_count: 1,
    duration_units: 2,
    unit_rate: 4500,
    total_amount: 9000,
    special_requests: null,
    cancellation_reason: null,
    created_at: "2026-12-02T11:00:00Z",
    updated_at: "2026-12-02T11:00:00Z",
    room: {
      id: 18,
      room_number: "305",
      floor: 3,
      status: "available",
      is_ac: true,
      category_id: 4,
      category_name: "Grand Suite",
    },
    customer: {
      id: 51,
      full_name: "Priya Nair",
      email: "priya@example.com",
      phone: null,
    },
    ...overrides,
  };
}

test("BookingOverviewFilters renders accessible search, supported filter options, and actions", () => {
  const html = renderToStaticMarkup(
    React.createElement(BookingOverviewFilters, {
      value: {
        q: "Aarav",
        status: "checked_in",
        booking_type: "hourly",
        booking_source: "walk_in",
        check_in_from: "2026-12-01",
        check_in_to: "2026-12-05",
      },
      onChange: () => {},
      onReset: () => {},
      onRefresh: () => {},
    })
  );

  assert.match(html, /<form class="ops-filter-bar" role="search" aria-label="Filter bookings"/);
  assert.match(html, /for="ops-booking-search"/);
  assert.match(html, /id="ops-booking-search"[^>]*value="Aarav"/);
  assert.match(html, /for="ops-booking-status"/);
  assert.match(html, /for="ops-booking-type"/);
  assert.match(html, /for="ops-booking-source"/);
  assert.match(html, /for="ops-booking-check-in-from"/);
  assert.match(html, /for="ops-booking-check-in-to"/);

  for (const statusLabel of [
    "All statuses",
    "Pending",
    "Confirmed",
    "Checked In",
    "Checked Out",
    "Cancelled",
    "No-Show",
  ]) {
    assert.ok(html.includes(statusLabel), `Missing status option: ${statusLabel}`);
  }

  for (const typeLabel of ["All types", "Hourly", "Full-Day"]) {
    assert.ok(html.includes(typeLabel), `Missing booking type option: ${typeLabel}`);
  }

  for (const sourceLabel of ["All sources", "Online", "Offline", "Walk-In"]) {
    assert.ok(html.includes(sourceLabel), `Missing booking source option: ${sourceLabel}`);
  }

  assert.match(html, />Clear filters<\/button>/);
  assert.match(html, />Refresh<\/button>/);
});

test("BookingOverviewFilters emits controlled changes and handles reset/refresh state", () => {
  const emitted: Array<typeof EMPTY_BOOKING_FILTERS> = [];
  let resetCalls = 0;
  let refreshCalls = 0;

  assert.equal(hasActiveBookingFilters(EMPTY_BOOKING_FILTERS), false);
  assert.equal(
    hasActiveBookingFilters({ ...EMPTY_BOOKING_FILTERS, q: "   " }),
    false
  );
  assert.equal(
    hasActiveBookingFilters({ ...EMPTY_BOOKING_FILTERS, status: "pending" }),
    true
  );

  const emptyTree = BookingOverviewFilters({
    value: EMPTY_BOOKING_FILTERS,
    onChange: (next) => emitted.push(next),
    onReset: () => {
      resetCalls += 1;
    },
    onRefresh: () => {
      refreshCalls += 1;
    },
  });

  const emptyButtons = collectElements(emptyTree, (el) =>
    isClickableElementWithText(el, "Clear filters")
  );
  assert.equal(emptyButtons.length, 1);
  assert.equal(emptyButtons[0].props.disabled, true);

  const searchInput = collectElements(emptyTree, (el) => el.props.id === "ops-booking-search")[0];
  (searchInput.props.onChange as (e: { target: { value: string } }) => void)({
    target: { value: "HGR-101" },
  });

  const statusSelect = collectElements(emptyTree, (el) => el.props.id === "ops-booking-status")[0];
  (statusSelect.props.onChange as (e: { target: { value: string } }) => void)({
    target: { value: "confirmed" },
  });

  const typeSelect = collectElements(emptyTree, (el) => el.props.id === "ops-booking-type")[0];
  (typeSelect.props.onChange as (e: { target: { value: string } }) => void)({
    target: { value: "hourly" },
  });

  const sourceSelect = collectElements(emptyTree, (el) => el.props.id === "ops-booking-source")[0];
  (sourceSelect.props.onChange as (e: { target: { value: string } }) => void)({
    target: { value: "walk_in" },
  });

  const fromInput = collectElements(
    emptyTree,
    (el) => el.props.id === "ops-booking-check-in-from"
  )[0];
  (fromInput.props.onChange as (e: { target: { value: string } }) => void)({
    target: { value: "2026-12-01" },
  });

  const toInput = collectElements(
    emptyTree,
    (el) => el.props.id === "ops-booking-check-in-to"
  )[0];
  (toInput.props.onChange as (e: { target: { value: string } }) => void)({
    target: { value: "2026-12-03" },
  });

  assert.deepEqual(
    emitted.map((item) => [
      item.q,
      item.status,
      item.booking_type,
      item.booking_source,
      item.check_in_from,
      item.check_in_to,
    ]),
    [
      ["HGR-101", "", "", "", "", ""],
      ["", "confirmed", "", "", "", ""],
      ["", "", "hourly", "", "", ""],
      ["", "", "", "walk_in", "", ""],
      ["", "", "", "", "2026-12-01", ""],
      ["", "", "", "", "", "2026-12-03"],
    ]
  );

  const activeTree = BookingOverviewFilters({
    value: { ...EMPTY_BOOKING_FILTERS, booking_source: "offline" },
    onChange: () => {},
    onReset: () => {
      resetCalls += 1;
    },
    onRefresh: () => {
      refreshCalls += 1;
    },
  });

  const clearButton = collectElements(activeTree, (el) =>
    isClickableElementWithText(el, "Clear filters")
  )[0];
  assert.equal(clearButton.props.disabled, false);
  (clearButton.props.onClick as () => void)();

  const refreshButton = collectElements(activeTree, (el) =>
    isClickableElementWithText(el, "Refresh")
  )[0];
  (refreshButton.props.onClick as () => void)();

  let prevented = false;
  (
    activeTree.props.onSubmit as (event: { preventDefault: () => void }) => void
  )({
    preventDefault: () => {
      prevented = true;
    },
  });

  assert.equal(resetCalls, 1);
  assert.equal(refreshCalls, 2);
  assert.equal(prevented, true);
});

test("BookingOverviewTable renders hourly and full-day bookings with exact times, source/type badges, desktop table, and mobile cards", () => {
  const hourly = makeSampleHourlyBooking();
  const fullDay = makeSampleFullDayBooking();
  const offlineBooking = makeSampleFullDayBooking({
    id: 103,
    booking_reference: "HGR-OFFLINE103",
    booking_source: "offline",
    status: "pending",
  });

  const html = renderToStaticMarkup(
    React.createElement(BookingOverviewTable, {
      bookings: [hourly, fullDay, offlineBooking],
      selectedBookingId: hourly.id,
      onSelectBooking: () => {},
    })
  );

  assert.match(html, /class="ops-table-card ops-desktop-table-only"/);
  assert.match(html, /role="region" aria-label="Bookings overview table"/);
  assert.match(html, /<table class="ops-table">/);
  assert.match(html, /<th scope="col">Reference<\/th>/);
  assert.match(html, /<th scope="row">/);
  assert.match(html, /class="ops-mobile-list"[^>]*aria-label="Booking overview cards"/);
  assert.match(html, /class="ops-mobile-row-card"/);

  // Source & type readable labels and badges
  assert.match(html, /badge badge-source-walk-in">Walk-In</);
  assert.match(html, /badge badge-source-online">Online</);
  assert.match(html, /badge badge-source-offline">Offline</);
  assert.match(html, /badge badge-type-hourly">Hourly</);
  assert.match(html, /badge badge-type-full-day">Full-Day</);
  assert.match(html, /3 hrs/);
  assert.match(html, /2 days/);

  // Hourly check-in and check-out preserve both date and time
  const expectedHourlyCheckIn = formatBookingDateTime(hourly.check_in_at);
  const expectedHourlyCheckOut = formatBookingDateTime(hourly.check_out_at);
  const expectedActualCheckIn = formatBookingDateTime(hourly.actual_check_in_at);
  assert.ok(html.includes(expectedHourlyCheckIn), "Hourly check-in date+time missing");
  assert.ok(html.includes(expectedHourlyCheckOut), "Hourly check-out date+time missing");
  assert.ok(html.includes(`Actual: ${expectedActualCheckIn}`), "Actual check-in missing");
  assert.match(expectedHourlyCheckIn, /:/);
  assert.match(expectedHourlyCheckOut, /:/);

  // Totals rendered without inventing payment breakdown columns
  assert.match(html, /₹2,700\.00/);
  assert.match(html, /₹9,000\.00/);
  assert.doesNotMatch(html, /Outstanding/i);
  assert.doesNotMatch(html, /Refunded Amount/i);

  // Selected vs unselected row buttons
  assert.match(html, /aria-pressed="true"[^>]*>Viewing<\/button>/);
  assert.match(html, /aria-pressed="false"[^>]*>Details<\/button>/);
});

test("BookingOverviewTable uses badge-neutral for unknown booking source and type values", () => {
  const unknownBooking = makeSampleHourlyBooking({
    id: 206,
    booking_reference: "HGR-UNKNOWN206",
    booking_source: "partner_api" as unknown as StaffBooking["booking_source"],
    booking_type: "weekly" as unknown as StaffBooking["booking_type"],
  });

  const html = renderToStaticMarkup(
    React.createElement(BookingOverviewTable, {
      bookings: [unknownBooking],
    })
  );

  assert.match(html, /badge badge-neutral">Unknown<\/span>/);
  assert.doesNotMatch(html, /badge-non-ac/);
});

test("BookingOverviewTable handles missing optional nested objects and timestamps safely", () => {
  const sparseBooking = makeSampleHourlyBooking({
    id: 205,
    booking_reference: "HGR-SPARSE205",
    room_id: 77,
    user_id: 88,
    room: undefined,
    customer: undefined,
    check_in_at: null,
    check_out_at: null,
    actual_check_in_at: null,
    actual_check_out_at: null,
    guest_count: 0,
    duration_units: 0,
  });

  const html = renderToStaticMarkup(
    React.createElement(BookingOverviewTable, {
      bookings: [sparseBooking],
    })
  );

  assert.match(html, /HGR-SPARSE205/);
  assert.match(html, /Customer #88/);
  assert.match(html, /Room #77/);
  assert.match(html, />—</);
  assert.doesNotMatch(html, /Details<\/button>/);
});

test("BookingOverviewTable drives pagination strictly from server metadata and invokes callbacks", () => {
  const pageChanges: number[] = [];
  const selectedBookings: StaffBooking[] = [];
  const singleRow = makeSampleHourlyBooking();

  assert.deepEqual(buildVisiblePageNumbers(1, 3), [1, 2, 3]);
  assert.deepEqual(buildVisiblePageNumbers(6, 6), [2, 3, 4, 5, 6]);
  assert.deepEqual(buildVisiblePageNumbers(3, 8), [1, 2, 3, 4, 5]);

  const middlePagination: PaginationMeta = {
    page: 2,
    limit: 10,
    total: 55,
    total_pages: 6,
    has_next: true,
    has_prev: true,
  };

  // Only 1 row in bookings array, yet pagination summary comes from server metadata (11–20 of 55)
  const midHtml = renderToStaticMarkup(
    React.createElement(BookingOverviewTable, {
      bookings: [singleRow],
      pagination: middlePagination,
      onPageChange: (page) => pageChanges.push(page),
      onSelectBooking: (booking) => selectedBookings.push(booking),
    })
  );

  assert.match(midHtml, />55 bookings<\/span>/);
  assert.match(midHtml, /Showing 11–20 of 55 bookings · Page 2 of 6/);
  assert.match(midHtml, /aria-label="Booking pagination"/);
  assert.match(midHtml, /aria-label="Page 2" aria-current="page"/);

  const midTree = BookingOverviewTable({
    bookings: [singleRow],
    pagination: middlePagination,
    onPageChange: (page) => pageChanges.push(page),
    onSelectBooking: (booking) => selectedBookings.push(booking),
  });

  const prevBtn = collectElements(
    midTree,
    (el) => el.props["aria-label"] === "Previous page"
  )[0];
  const nextBtn = collectElements(midTree, (el) => el.props["aria-label"] === "Next page")[0];
  const page2Btn = collectElements(midTree, (el) => el.props["aria-label"] === "Page 2")[0];
  const page4Btn = collectElements(midTree, (el) => el.props["aria-label"] === "Page 4")[0];
  const detailsBtn = collectElements(midTree, (el) =>
    isClickableElementWithText(el, "Details")
  )[0];

  (prevBtn.props.onClick as () => void)();
  (nextBtn.props.onClick as () => void)();
  (page2Btn.props.onClick as () => void)(); // Current page should not re-trigger
  (page4Btn.props.onClick as () => void)();
  (detailsBtn.props.onClick as () => void)();

  assert.deepEqual(pageChanges, [1, 3, 4]);
  assert.deepEqual(selectedBookings.map((b) => b.id), [singleRow.id]);

  // First page and last page boundary states
  const firstPageTree = BookingOverviewTable({
    bookings: [singleRow],
    pagination: {
      page: 1,
      limit: 10,
      total: 25,
      total_pages: 3,
      has_next: true,
      has_prev: false,
    },
    onPageChange: () => {},
  });
  const firstPrev = collectElements(
    firstPageTree,
    (el) => el.props["aria-label"] === "Previous page"
  )[0];
  const firstNext = collectElements(
    firstPageTree,
    (el) => el.props["aria-label"] === "Next page"
  )[0];
  assert.equal(firstPrev.props.disabled, true);
  assert.equal(firstNext.props.disabled, false);

  const lastPageTree = BookingOverviewTable({
    bookings: [singleRow],
    pagination: {
      page: 3,
      limit: 10,
      total: 25,
      total_pages: 3,
      has_next: false,
      has_prev: true,
    },
    onPageChange: () => {},
  });
  const lastPrev = collectElements(
    lastPageTree,
    (el) => el.props["aria-label"] === "Previous page"
  )[0];
  const lastNext = collectElements(
    lastPageTree,
    (el) => el.props["aria-label"] === "Next page"
  )[0];
  assert.equal(lastPrev.props.disabled, false);
  assert.equal(lastNext.props.disabled, true);
});

test("BookingOverviewTable renders loading, error, and empty states cleanly", () => {
  const loadingHtml = renderToStaticMarkup(
    React.createElement(BookingOverviewTable, {
      bookings: [],
      loading: true,
    })
  );
  assert.match(loadingHtml, /Loading bookings\.\.\./);
  assert.doesNotMatch(loadingHtml, /<table/);
  assert.doesNotMatch(loadingHtml, /aria-label="Booking pagination"/);

  let retryCount = 0;
  const errorTree = BookingOverviewTable({
    bookings: [],
    error: "Bookings service timed out",
    onRetry: () => {
      retryCount += 1;
    },
  });
  const errorHtml = renderToStaticMarkup(errorTree);
  assert.match(errorHtml, /Unable to load bookings/);
  assert.match(errorHtml, /Bookings service timed out/);
  assert.match(errorHtml, /Try again/);

  const emptyDefaultHtml = renderToStaticMarkup(
    React.createElement(BookingOverviewTable, {
      bookings: [],
      hasActiveFilters: false,
    })
  );
  assert.match(emptyDefaultHtml, /No bookings recorded/);

  let clearCount = 0;
  const emptyFilteredTree = BookingOverviewTable({
    bookings: [],
    hasActiveFilters: true,
    onClearFilters: () => {
      clearCount += 1;
    },
  });
  const emptyFilteredHtml = renderToStaticMarkup(emptyFilteredTree);
  assert.match(emptyFilteredHtml, /No matching bookings found/);
  assert.match(emptyFilteredHtml, /Clear filters/);

  const clearBtn = collectElements(emptyFilteredTree, (el) =>
    isClickableElementWithText(el, "Clear filters")
  )[0];
  (clearBtn.props.onClick as () => void)();
  assert.equal(clearCount, 1);

  const errorStateEl = collectElements(errorTree, (el) => el.props.onRetry !== undefined)[0];
  (errorStateEl.props.onRetry as () => void)();
  assert.equal(retryCount, 1);
});

test("BookingOverviewFilters, BookingOverviewTable, and BookingInspectModal render cancellation audit history consistently", async () => {
  const { BookingInspectModal } = await import(
    "../src/components/operations/BookingInspectModal.tsx"
  );

  const filterHtml = renderToStaticMarkup(
    React.createElement(BookingOverviewFilters, {
      value: { ...EMPTY_BOOKING_FILTERS, status: "cancelled", cancellation_initiator: "system" },
      onChange: () => {},
      onReset: () => {},
    })
  );
  assert.match(filterHtml, /Showing Cancelled History/);
  assert.match(filterHtml, /Cancelled by/);
  assert.match(filterHtml, /Automated System/);

  const cancelledSample: StaffBooking = {
    id: 812,
    booking_reference: "HGR-CANAUDIT01",
    branch_id: 1,
    room_id: 101,
    user_id: 55,
    booking_type: "hourly",
    booking_source: "online",
    status: "cancelled",
    check_in_at: "2026-12-23T06:00:00Z",
    check_out_at: "2026-12-23T09:00:00Z",
    actual_check_in_at: null,
    actual_check_out_at: null,
    guest_count: 2,
    duration_units: 3,
    unit_rate: 750,
    total_amount: 2250,
    special_requests: null,
    cancellation_reason: "Guest flight rescheduled by airline",
    cancelled_by: 55,
    cancelled_at: "2026-12-23T05:15:00Z",
    cancelled_at_ist: "2026-12-23T10:45:00+05:30",
    cancellation_initiator: "customer",
    cancellation_source: "guest_self_service",
    cancelled_by_user: { id: 55, full_name: "Priya Guest", role: "customer" },
    created_at: "2026-12-22T12:00:00Z",
    updated_at: "2026-12-23T05:15:00Z",
  };

  const tableHtml = renderToStaticMarkup(
    React.createElement(BookingOverviewTable, { bookings: [cancelledSample] })
  );
  assert.match(tableHtml, /Guest flight rescheduled by airline/);
  assert.match(tableHtml, /Customer \(Priya Guest\)/);

  const inspectHtml = renderToStaticMarkup(
    React.createElement(BookingInspectModal, {
      isOpen: true,
      booking: cancelledSample,
      onClose: () => {},
    })
  );
  assert.match(inspectHtml, /Cancellation Reason &amp; Audit Details/);
  assert.match(inspectHtml, /Guest flight rescheduled by airline/);
  assert.match(inspectHtml, /Guest Self-Service/);
  assert.match(inspectHtml, /#812 \(HGR-CANAUDIT01\)/);
  assert.match(inspectHtml, /User #55/);
});

test("BookingInspectModal handles loading, error+retry, and complete details across all booking profiles", async () => {
  const { BookingInspectModal } = await import(
    "../src/components/operations/BookingInspectModal.tsx"
  );

  // Closed modal renders nothing
  const closedHtml = renderToStaticMarkup(
    React.createElement(BookingInspectModal, {
      isOpen: false,
      booking: null,
      loading: true,
      onClose: () => {},
    })
  );
  assert.equal(closedHtml, "");

  // Loading state renders inside modal without blank screen
  const loadingHtml = renderToStaticMarkup(
    React.createElement(BookingInspectModal, {
      isOpen: true,
      booking: null,
      loading: true,
      onClose: () => {},
    })
  );
  assert.match(loadingHtml, /Loading reservation details/);
  assert.match(loadingHtml, /Close booking inspection/);

  // Error state renders meaningful error + Retry + Close inside modal
  const errorHtml = renderToStaticMarkup(
    React.createElement(BookingInspectModal, {
      isOpen: true,
      booking: null,
      loading: false,
      error: "You do not have access to this booking.",
      onRetry: () => {},
      onClose: () => {},
    })
  );
  assert.match(errorHtml, /Unable to load reservation details/);
  assert.match(errorHtml, /You do not have access to this booking\./);
  assert.match(errorHtml, /Try again/);
  assert.match(errorHtml, />Close<\/button>/);

  // Offline / completed / auto-cancelled details check (package rate, floor, category, source, txn ref, cancellation audit)
  const autoCancelledHtml = renderToStaticMarkup(
    React.createElement(BookingInspectModal, {
      isOpen: true,
      booking: {
        ...makeSampleHourlyBooking({
          id: 901,
          booking_reference: "HGR-AUTO-901",
          status: "cancelled",
          unit_rate: 699,
          base_package_price: 699,
          total_amount: 699,
          booking_source: "online",
          payment_status: "unpaid",
          cancellation_reason: "Automatically cancelled: unpaid after 30 minutes past check-in.",
          cancellation_initiator: "system",
          cancellation_source: "auto_unpaid_grace",
          cancelled_at: "2026-12-23T06:00:00Z",
          cancelled_at_ist: "2026-12-23T11:30:00+05:30",
        }),
        room: {
          id: 101,
          room_number: "104",
          floor: 2,
          status: "available",
          is_ac: true,
          category_id: 1,
          category_name: "Standard AC",
        },
      },
      bookingPayments: {
        booking_id: 901,
        booking_reference: "HGR-AUTO-901",
        booking_status: "cancelled",
        currency: "INR",
        booking_total: 699,
        paid_amount: 0,
        refunded_amount: 0,
        outstanding_balance: 699,
        payments: [
          {
            id: 501,
            booking_id: 901,
            branch_id: 1,
            user_id: 55,
            amount: 699,
            currency: "INR",
            payment_method: "upi",
            status: "failed",
            transaction_reference: "TXN-OFFLINE-991",
            paid_at: null,
            notes: null,
            refunded_amount: 0,
            net_paid_amount: 0,
            refundable_amount: 0,
            refunded_at: null,
            refund_reason: null,
            created_at: "2026-12-23T05:25:00Z",
            updated_at: "2026-12-23T05:25:00Z",
          },
        ],
      },
      onClose: () => {},
    })
  );
  assert.match(autoCancelledHtml, /HGR-AUTO-901/);
  assert.match(autoCancelledHtml, /Category: Standard AC · Floor 2/);
  assert.match(autoCancelledHtml, /Package Rate:<\/strong> ₹699/);
  assert.match(autoCancelledHtml, /Transaction Ref:<\/strong> TXN-OFFLINE-991/);
  assert.match(autoCancelledHtml, /Ref: TXN-OFFLINE-991/);
  assert.match(autoCancelledHtml, /Automated System/);
  assert.match(autoCancelledHtml, /Automatically cancelled: unpaid after 30 minutes past check-in\./);
});
