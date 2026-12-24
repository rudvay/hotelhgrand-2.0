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
import type { AuthUser, BranchManagerRecord } from "../src/types/api";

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

const { AuthContext } = await import("../src/context/AuthContext.tsx");
const { ProtectedRoute } = await import("../src/components/auth/ProtectedRoute.tsx");
const { StaffManagerDetailModalView } = await import(
  "../src/components/staff/StaffManagerDetailModal.tsx"
);
const { NotificationsPanel } = await import(
  "../src/components/operations/NotificationsPanel.tsx"
);
const { BookingInspectModal } = await import(
  "../src/components/operations/BookingInspectModal.tsx"
);
const { RoomStatusStrip } = await import(
  "../src/components/operations/RoomStatusStrip.tsx"
);
const { RoomStatusActionsPanel } = await import(
  "../src/components/operations/RoomStatusActionsPanel.tsx"
);
const { countReservedAvailableRooms, summarizeRoomOperationalStatuses } = await import(
  "../src/utils/operations.ts"
);
const { STAFF_ROLES } = await import("../src/utils/access.ts");

test("ProtectedRoute forces password change panel when must_change_password is true", () => {
  const tempManager: AuthUser = {
    id: 10,
    full_name: "Temp Manager",
    email: "manager.hastinapuram@hotelhgrand.in",
    phone: null,
    role: "branch_manager",
    branch_id: 1,
    is_active: true,
    must_change_password: true,
    created_at: null,
  };

  const html = renderToStaticMarkup(
    React.createElement(
      AuthContext.Provider,
      {
        value: {
          user: tempManager,
          loading: false,
          isStaff: true,
          login: async () => tempManager,
          logout: async () => undefined,
          refreshProfile: async () => undefined,
        },
      },
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          ProtectedRoute,
          { allowedRoles: STAFF_ROLES },
          React.createElement("div", null, "Secret Operations Content")
        )
      )
    )
  );

  assert.match(html, /Set Your New Account Password/);
  assert.doesNotMatch(html, /Secret Operations Content/);
});

test("StaffManagerDetailModalView displays activity status and Owner password reset control", () => {
  const manager: BranchManagerRecord = {
    id: 12,
    full_name: "Panjagutta Manager",
    email: "manager.panjagutta@hotelhgrand.in",
    phone: "+919848000002",
    role: "branch_manager",
    branch_id: 2,
    is_active: true,
    must_change_password: true,
    last_login_at: "2026-12-16T09:00:00Z",
    created_at: "2026-12-01T08:00:00Z",
    branch: { id: 2, code: "HGR-HYD-02", name: "Panjagutta", city: "Hyderabad" },
  };

  const html = renderToStaticMarkup(
    React.createElement(StaffManagerDetailModalView, {
      isOpen: true,
      manager,
      branches: [{ id: 2, code: "HGR-HYD-02", name: "Panjagutta", address: "", city: "Hyderabad", state: "Telangana", country: "India", postal_code: null, phone: "", email: null }],
      onClose: () => undefined,
      onEdit: () => undefined,
      onRequestStatusToggle: () => undefined,
    })
  );

  assert.match(html, /Password Reset Required/);
  assert.match(html, /Owner Password Reset/);
  assert.match(html, /Last login:/);
});

test("NotificationsPanel renders alert type filter and Mark All Read button", () => {
  const html = renderToStaticMarkup(
    React.createElement(NotificationsPanel, {
      notifications: [
        {
          id: 1,
          branch_id: 1,
          booking_id: null,
          room_id: 5,
          payment_id: null,
          event_key: "maintenance_reported:5:1",
          notification_type: "maintenance_reported",
          title: "Maintenance Reported - Room 105",
          message: "Room 105 marked under maintenance.",
          is_read: false,
          read_at: null,
          read_by_user_id: null,
          created_at: "2026-12-16T10:00:00Z",
          updated_at: "2026-12-16T10:00:00Z",
          room: { id: 5, room_number: "105", floor: 1, status: "maintenance", is_active: true },
        },
      ],
      unreadCount: 1,
      unreadOnly: false,
      onToggleUnreadOnly: () => undefined,
      onNotificationTypeChange: () => undefined,
      onRefresh: () => undefined,
      onMarkRead: () => undefined,
      onMarkAllRead: () => undefined,
    })
  );

  assert.match(html, /Maintenance Reported/);
  assert.match(html, /Mark All Read/);
  assert.match(html, /Room 105/);
});

test("Routes for /manage/finance and /manage/team exist in App.tsx and Layout.tsx", () => {
  const appSrc = fs.readFileSync(path.join(SRC_ROOT, "App.tsx"), "utf8");
  const layoutSrc = fs.readFileSync(path.join(SRC_ROOT, "components/layout/Layout.tsx"), "utf8");
  assert.match(appSrc, /path="\/manage\/finance"/);
  assert.match(appSrc, /path="\/manage\/team"/);
  assert.match(layoutSrc, /to:\s*"\/manage\/finance"/);
  assert.match(layoutSrc, /to:\s*"\/manage\/team"/);
});

test("NotificationsPanel renders inspect error alert and opening button state cleanly", () => {
  const html = renderToStaticMarkup(
    React.createElement(NotificationsPanel, {
      notifications: [
        {
          id: 9,
          branch_id: 1,
          booking_id: 9,
          room_id: 161,
          payment_id: null,
          event_key: "guest_booking_confirmed:9",
          notification_type: "guest_booking_confirmed",
          title: "New Online Booking Confirmed - Room 101",
          message: "Online hourly booking HGR-30BFBA7A05C5 confirmed for Room 101.",
          is_read: false,
          read_at: null,
          read_by_user_id: null,
          created_at: "2026-12-16T10:00:00Z",
          updated_at: "2026-12-16T10:00:00Z",
          booking: {
            id: 9,
            booking_reference: "HGR-30BFBA7A05C5",
            status: "confirmed",
            booking_type: "hourly",
            booking_source: "online",
            check_in_at: "2026-12-21T11:51:00Z",
            check_out_at: "2026-12-21T13:51:00Z",
            room_number: "101",
          },
        },
      ],
      unreadCount: 1,
      unreadOnly: false,
      inspectingBookingId: 9,
      inspectError: "You do not have access to this booking.",
      onDismissInspectError: () => undefined,
      onToggleUnreadOnly: () => undefined,
      onRefresh: () => undefined,
      onMarkRead: () => undefined,
      onInspectBooking: () => undefined,
    })
  );

  assert.match(html, /You do not have access to this booking\./);
  assert.match(html, /Opening\.\.\./);
  assert.match(html, /HGR-30BFBA7A05C5/);
});

test("BookingInspectModal renders guest, branch, room, duration, booking status, and payment status", () => {
  const html = renderToStaticMarkup(
    React.createElement(BookingInspectModal, {
      isOpen: true,
      booking: {
        id: 9,
        booking_reference: "HGR-30BFBA7A05C5",
        branch_id: 1,
        room_id: 161,
        user_id: 14,
        booking_type: "hourly",
        booking_source: "online",
        status: "confirmed",
        check_in_at: "2026-12-21T11:51:00Z",
        check_out_at: "2026-12-21T13:51:00Z",
        actual_check_in_at: null,
        actual_check_out_at: null,
        guest_count: 1,
        duration_units: 2,
        unit_rate: 349.5,
        total_amount: 699,
        payment_status: "unpaid",
        paid_amount: 0,
        refunded_amount: 0,
        outstanding_balance: 699,
        special_requests: null,
        cancellation_reason: null,
        created_at: "2026-12-16T10:00:00Z",
        updated_at: "2026-12-16T10:00:00Z",
        branch: { id: 1, name: "Hastinapuram", code: "HGR-HYD-01", city: "Hyderabad" },
        room: {
          id: 161,
          room_number: "101",
          floor: 1,
          status: "available",
          is_ac: true,
          category_id: 1,
          category_name: "Standard AC",
        },
        guest: {
          full_name: "Keerthana",
          email: "keerthana@example.com",
          phone: "+919876543210",
        },
      },
      onClose: () => undefined,
      onJumpToLifecycle: () => undefined,
    })
  );

  assert.match(html, /HGR-30BFBA7A05C5/);
  assert.match(html, /Keerthana/);
  assert.match(html, /\+919876543210/);
  assert.match(html, /keerthana@example\.com/);
  assert.match(html, /Hastinapuram \(HGR-HYD-01\)/);
  assert.match(html, /Room 101 · Standard AC/);
  assert.match(html, /2 hrs/);
  assert.match(html, /Confirmed/);
  assert.match(html, /Payment: Unpaid/);
  assert.match(html, /Manage in Lifecycle/);
});

test("RoomStatusStrip and RoomStatusActionsPanel show reserved future slots without marking occupied", () => {
  const rooms = [
    {
      id: 161,
      branch_id: 1,
      category_id: 1,
      room_number: "101",
      floor: 1,
      status: "available" as const,
      is_active: true,
      is_ac: true,
      is_reserved: true,
      reserved_bookings_count: 1,
      next_confirmed_booking: {
        id: 9,
        booking_reference: "HGR-30BFBA7A05C5",
        status: "confirmed",
        check_in_at: "2026-12-21T11:51:00Z",
        check_out_at: "2026-12-21T13:51:00Z",
      },
      active_checked_in_booking: null,
      amenities: [],
      hourly_rate: null,
      full_day_rate: null,
      min_booking_hours: null,
      max_occupancy: null,
      effective_hourly_rate: 699,
      effective_full_day_rate: 1799,
      effective_min_booking_hours: 2,
      effective_max_occupancy: 4,
      notes: null,
      created_at: null,
      updated_at: null,
    },
  ];
  const summary = summarizeRoomOperationalStatuses(rooms);
  const reservedCount = countReservedAvailableRooms(rooms);
  assert.equal(reservedCount, 1);

  const stripHtml = renderToStaticMarkup(
    React.createElement(RoomStatusStrip, {
      summary,
      reservedRooms: reservedCount,
    })
  );
  assert.match(stripHtml, /1 reserved future slot/);
  assert.match(stripHtml, /ops-status-tile-available[\s\S]*?>1</);
  assert.match(stripHtml, /ops-status-tile-occupied[\s\S]*?>0</);

  const panelHtml = renderToStaticMarkup(
    React.createElement(RoomStatusActionsPanel, {
      rooms,
      onUpdateStatus: () => undefined,
    })
  );
  assert.match(panelHtml, /Reserved Slot/);
  assert.match(panelHtml, /HGR-30BFBA7A05C5/);
});
