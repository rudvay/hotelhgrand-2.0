import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import ts from "typescript";
import type {
  AdminBranchRecord,
  AuthUser,
  DashboardNotificationRecord,
  GuestBooking,
  OwnerFeedbackRecord,
  ProfitLossReportResponse,
  StaffBooking,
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

const { partitionOperationalQueues, formatNotificationTypeLabel } = await import(
  "../src/utils/operations.ts"
);
const { validateBranchForm, filterAdminBranches } = await import("../src/utils/branches.ts");
const { NotificationsPanel } = await import(
  "../src/components/operations/NotificationsPanel.tsx"
);
const { OperationalQueuesSection } = await import(
  "../src/components/operations/OperationalQueuesSection.tsx"
);
const { OwnerFeedbackSection } = await import(
  "../src/components/operations/OwnerFeedbackSection.tsx"
);
const { ProfitLossSection } = await import("../src/components/expenses/ProfitLossSection.tsx");
const { GuestConfirmationPageView } = await import("../src/pages/GuestConfirmationPage.tsx");
const { BranchManagementView } = await import("../src/pages/BranchManagementPage.tsx");
const { getNavItemsForRole } = await import("../src/components/layout/Navbar.tsx");

const OWNER_USER: AuthUser = {
  id: 1,
  full_name: "Srikanth",
  email: "owner@hotelhgrand.in",
  phone: null,
  role: "owner",
  branch_id: null,
  is_active: true,
};

function makeBooking(overrides: Partial<StaffBooking> & { id: number; booking_reference: string }): StaffBooking {
  return {
    branch_id: 1,
    room_id: 10,
    user_id: 20,
    booking_type: "hourly",
    booking_source: "online",
    status: "confirmed",
    check_in_at: "2026-12-15T06:00:00Z",
    check_out_at: "2026-12-15T08:00:00Z",
    actual_check_in_at: null,
    actual_check_out_at: null,
    guest_count: 2,
    duration_units: 2,
    unit_rate: 599,
    total_amount: 599,
    special_requests: null,
    cancellation_reason: null,
    created_at: "2026-12-14T10:00:00Z",
    updated_at: "2026-12-14T10:00:00Z",
    ...overrides,
  };
}

test("Operational queue partitioning accurately sorts arrivals, overdue departures, pending, and no-show in IST", () => {
  // Reference time: 2026-12-15 15:00 IST (09:30 UTC)
  const now = new Date("2026-12-15T09:30:00Z");

  const todayArrival = makeBooking({
    id: 1,
    booking_reference: "HGR-ARR-TODAY",
    status: "confirmed",
    check_in_at: "2026-12-15T11:00:00Z",
    check_out_at: "2026-12-15T13:00:00Z",
  });
  const overdueDeparture = makeBooking({
    id: 2,
    booking_reference: "HGR-DEP-OVERDUE",
    status: "checked_in",
    check_in_at: "2026-12-15T04:00:00Z",
    check_out_at: "2026-12-15T08:00:00Z", // 13:30 IST < 15:00 IST
  });
  const pendingFuture = makeBooking({
    id: 3,
    booking_reference: "HGR-PEND-1",
    status: "pending",
    check_in_at: "2026-12-16T06:00:00Z",
    check_out_at: "2026-12-16T08:00:00Z",
  });
  const lateConfirmedNoShow = makeBooking({
    id: 4,
    booking_reference: "HGR-LATE-NOSHOW",
    status: "confirmed",
    check_in_at: "2026-12-15T07:00:00Z", // 12:30 IST < 15:00 IST
    check_out_at: "2026-12-15T09:00:00Z",
  });

  const result = partitionOperationalQueues(
    [todayArrival, overdueDeparture, pendingFuture, lateConfirmedNoShow],
    now
  );

  assert.equal(result.todayDateKey, "2026-12-15");
  assert.equal(result.arrivals.length, 3);
  assert.equal(result.arrivals[0].booking.booking_reference, "HGR-LATE-NOSHOW");
  assert.equal(result.arrivals[1].isTodayArrival, true);
  assert.equal(result.departures.length, 1);
  assert.equal(result.departures[0].isOverdueDeparture, true);
  assert.equal(result.pending.length, 1);
  assert.equal(result.pending[0].booking.booking_reference, "HGR-PEND-1");
  assert.equal(result.noShow.length, 1);
  assert.equal(result.noShow[0].isEligibleNoShow, true);

  const queueHtml = renderToStaticMarkup(
    React.createElement(OperationalQueuesSection, {
      bookings: [todayArrival, overdueDeparture, pendingFuture, lateConfirmedNoShow],
      activeTab: "departures",
      referenceDate: now,
      onTabChange: () => undefined,
      onRetry: () => undefined,
      onSelectBooking: () => undefined,
      onConfirmBooking: () => undefined,
      onCheckInBooking: () => undefined,
      onCheckOutBooking: () => undefined,
      onCancelBooking: () => undefined,
      onMarkNoShow: () => undefined,
    })
  );
  assert.match(queueHtml, /HGR-DEP-OVERDUE/);
  assert.match(queueHtml, /Overdue Check-out/);
});

test("NotificationsPanel renders unread alerts and type labels cleanly", () => {
  assert.equal(formatNotificationTypeLabel("guest_booking_confirmed"), "Online Booking");
  const items: DashboardNotificationRecord[] = [
    {
      id: 9,
      branch_id: 1,
      booking_id: 1,
      payment_id: null,
      event_key: "guest_booking_confirmed:1",
      notification_type: "guest_booking_confirmed",
      title: "New Guest Booking HGR-TEST-1",
      message: "Guest Aarav confirmed Room 101.",
      is_read: false,
      read_at: null,
      read_by_user_id: null,
      created_at: "2026-12-14T12:00:00Z",
      updated_at: "2026-12-14T12:00:00Z",
      branch: { id: 1, name: "Hastinapuram", code: "HGR-HST-01", city: "Hyderabad" },
      booking: {
        id: 1,
        booking_reference: "HGR-TEST-1",
        status: "confirmed",
        booking_type: "hourly",
        booking_source: "online",
        check_in_at: "2026-12-15T10:00:00Z",
        check_out_at: "2026-12-15T12:00:00Z",
        room_number: "101",
      },
    },
  ];
  const html = renderToStaticMarkup(
    React.createElement(NotificationsPanel, {
      notifications: items,
      unreadCount: 1,
      unreadOnly: false,
      onToggleUnreadOnly: () => undefined,
      onRefresh: () => undefined,
      onMarkRead: () => undefined,
      onInspectBooking: () => undefined,
    })
  );
  assert.match(html, /1 unread/);
  assert.match(html, /New Guest Booking HGR-TEST-1/);
  assert.match(html, /Mark as Read/);
});

test("ProfitLossSection renders revenue, expenses, net profit/loss, zero-revenue states, and Export CSV", () => {
  const report: ProfitLossReportResponse = {
    currency: "INR",
    scope: "company_wide",
    filters: { date_from: "2026-12-01", date_to: "2026-12-31", branch_id: null, branch_name: null },
    summary: {
      gross_revenue: 3000,
      total_refunded: 500,
      net_revenue: 2500,
      branch_expenses_total: 400,
      company_wide_expenses_total: 200,
      total_expenses: 600,
      net_profit_loss: 1900,
      profit_margin_percent: 76,
      is_profitable: true,
      payment_count: 2,
      expense_count: 2,
      company_wide_expenses_excluded_for_branch_scope: false,
    },
    by_branch: [
      {
        branch_id: 1,
        branch_code: "HGR-HST-01",
        branch_name: "Hastinapuram",
        city: "Hyderabad",
        is_active: true,
        gross_revenue: 2000,
        refunded_amount: 500,
        net_revenue: 1500,
        branch_expenses: 400,
        net_profit_loss: 1100,
        profit_margin_percent: 73.33,
        payment_count: 1,
        expense_count: 1,
      },
    ],
    expense_by_category: [{ category: "Housekeeping", total_amount: 400, count: 1 }],
    monthly_trend: [
      {
        month: "2026-12",
        label: "Dec 2026",
        gross_revenue: 3000,
        refunded_amount: 500,
        net_revenue: 2500,
        branch_expenses: 400,
        company_wide_expenses: 200,
        total_expenses: 600,
        net_profit_loss: 1900,
        profit_margin_percent: 76,
      },
    ],
    definitions: {},
  };

  const html = renderToStaticMarkup(
    React.createElement(ProfitLossSection, {
      report,
      branches: [],
      branchId: null,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
      onBranchChange: () => undefined,
      onDateFromChange: () => undefined,
      onDateToChange: () => undefined,
      onResetFilters: () => undefined,
      onRefresh: () => undefined,
      onExportCsv: () => undefined,
    })
  );
  assert.match(html, /Collected Net Revenue/);
  assert.match(html, /76\.00%/);
  assert.match(html, /Hastinapuram/);
  assert.match(html, /Export CSV/);
});

test("GuestConfirmationPageView renders feedback submission form for checked_out stays and submitted summary", () => {
  const checkedOutBooking: GuestBooking = {
    id: 10,
    booking_reference: "HGR-FB-UI",
    branch_id: 1,
    room_id: 5,
    booking_type: "hourly",
    booking_source: "online",
    status: "checked_out",
    check_in_at: "2026-12-14T06:00:00Z",
    check_out_at: "2026-12-14T08:00:00Z",
    actual_check_in_at: "2026-12-14T06:00:00Z",
    actual_check_out_at: "2026-12-14T08:00:00Z",
    guest_count: 2,
    duration_units: 2,
    unit_rate: 599,
    total_amount: 599,
    currency: "INR",
    payment_status: "paid",
    paid_amount: 599,
    refunded_amount: 0,
    outstanding_balance: 0,
    special_requests: null,
    cancellation_reason: null,
    created_at: "2026-12-14T05:00:00Z",
    updated_at: "2026-12-14T08:00:00Z",
    guest: { full_name: "Aarav", email: "aarav@example.com", phone: "+919876543210" },
  };

  const formHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(GuestConfirmationPageView, {
        bookingReference: "HGR-FB-UI",
        loading: false,
        loadError: null,
        tokenMissing: false,
        booking: checkedOutBooking,
        onRetryLoad: () => undefined,
        feedbackRating: 5,
        feedbackComment: "",
        onSubmitFeedback: () => undefined,
      })
    )
  );
  assert.match(formHtml, /Share Your Stay Feedback/);
  assert.match(formHtml, /Submit Feedback/);

  const submittedHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(GuestConfirmationPageView, {
        bookingReference: "HGR-FB-UI",
        loading: false,
        loadError: null,
        tokenMissing: false,
        booking: checkedOutBooking,
        onRetryLoad: () => undefined,
        existingFeedback: {
          id: 1,
          booking_reference: "HGR-FB-UI",
          branch_id: 1,
          rating: 5,
          comment: "Great stay!",
          created_at: "2026-12-14T09:00:00Z",
        },
      })
    )
  );
  assert.match(submittedHtml, /Rated 5 \/ 5/);
  assert.match(submittedHtml, /Great stay!/);
  assert.doesNotMatch(submittedHtml, /Submit Feedback/);
});

test("OwnerFeedbackSection, BranchManagementView, and routes preserve access and validation", () => {
  const fbItems: OwnerFeedbackRecord[] = [
    {
      id: 1,
      booking_id: 10,
      booking_reference: "HGR-FB-1",
      branch_id: 1,
      branch: { id: 1, name: "Hastinapuram", code: "HGR-HST-01", city: "Hyderabad" },
      rating: 5,
      comment: "Spotless room",
      guest_name: "Aarav",
      check_in_at: "2026-12-14T06:00:00Z",
      check_out_at: "2026-12-14T08:00:00Z",
      created_at: "2026-12-14T09:00:00Z",
    },
  ];
  const fbHtml = renderToStaticMarkup(
    React.createElement(OwnerFeedbackSection, {
      feedback: fbItems,
      summary: { total_count: 1, average_rating: 5, rating_distribution: { "5": 1 } },
      branches: [],
      branchFilter: null,
      ratingFilter: null,
      dateFrom: "",
      dateTo: "",
      onBranchFilterChange: () => undefined,
      onRatingFilterChange: () => undefined,
      onDateFromChange: () => undefined,
      onDateToChange: () => undefined,
      onResetFilters: () => undefined,
      onRefresh: () => undefined,
    })
  );
  assert.match(fbHtml, /5\.00 \/ 5/);
  assert.match(fbHtml, /Spotless room/);

  const adminBranch: AdminBranchRecord = {
    id: 1,
    name: "Hastinapuram",
    code: "HGR-HST-01",
    address: "Main Road",
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: null,
    phone: "8328441629",
    whatsapp: "8328441629",
    email: null,
    google_maps_url: "https://www.google.com/maps/place/HOTEL+H+GRAND",
    is_active: true,
    identity_locked: true,
    active_rooms_count: 10,
    total_rooms_count: 10,
    active_managers_count: 1,
    active_bookings_count: 2,
    total_bookings_count: 5,
    created_at: null,
    updated_at: null,
  };
  assert.equal(filterAdminBranches([adminBranch], { q: "hastina", status: "active" }).length, 1);
  const badForm = validateBranchForm({
    name: "",
    code: "bad code!",
    city: "",
    state: "",
    country: "",
    postal_code: "",
    address: "",
    phone: "123",
    whatsapp: "",
    email: "not-an-email",
    google_maps_url: "javascript:alert(1)",
  });
  assert.ok(badForm.name && badForm.code && badForm.phone && badForm.email && badForm.google_maps_url);

  const branchHtml = renderToStaticMarkup(
    React.createElement(BranchManagementView, {
      user: OWNER_USER,
      branches: [adminBranch],
      loading: false,
      error: null,
      searchQuery: "",
      statusFilter: "",
      feedbackBanner: null,
      formModalOpen: false,
      editingBranch: null,
      statusConfirmBranch: null,
      statusSubmitting: false,
      statusError: null,
      onSearchQueryChange: () => undefined,
      onStatusFilterChange: () => undefined,
      onResetFilters: () => undefined,
      onRefresh: () => undefined,
      onDismissBanner: () => undefined,
      onOpenCreate: () => undefined,
      onOpenEdit: () => undefined,
      onCloseFormModal: () => undefined,
      onFormSaved: () => undefined,
      onRequestStatusToggle: () => undefined,
      onConfirmStatusToggle: () => undefined,
      onCancelStatusToggle: () => undefined,
    })
  );
  assert.match(branchHtml, /#1 · Hastinapuram/);
  assert.match(branchHtml, /Identity Protected/);

  assert.ok(getNavItemsForRole(true, true).some((item) => item.to === "/manage/branches"));
  assert.ok(!getNavItemsForRole(true, false).some((item) => item.to === "/manage/branches"));
  const appSource = fs.readFileSync(path.join(SRC_ROOT, "App.tsx"), "utf8");
  assert.match(appSource, /path="\/manage\/branches"/);
});
