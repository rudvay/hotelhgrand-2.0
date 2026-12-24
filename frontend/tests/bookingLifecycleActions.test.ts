import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type { RoomStatus, StaffBooking } from "../src/types/api";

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
  BookingLifecycleActions,
  BookingLifecycleActionsView,
  CANCELLATION_PAYMENT_DISCLOSURE,
  CONFIRMATION_SLOT_DISCLOSURE,
  LIFECYCLE_PAYMENT_DISCLOSURE,
  NO_SHOW_PAYMENT_DISCLOSURE,
  normalizeCancellationReason,
} = await import("../src/components/operations/BookingLifecycleActions.tsx");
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

function makeBooking(
  status: StaffBooking["status"],
  roomStatus: RoomStatus = "available",
  overrides: Partial<StaffBooking> = {}
): StaffBooking {
  return {
    id: 301,
    booking_reference: "HGR-LIFE301",
    branch_id: 1,
    room_id: 15,
    user_id: 88,
    booking_type: "hourly",
    booking_source: "walk_in",
    status,
    check_in_at: "2026-12-03T06:00:00Z",
    check_out_at: "2026-12-03T09:00:00Z",
    actual_check_in_at: null,
    actual_check_out_at: null,
    guest_count: 2,
    duration_units: 3,
    unit_rate: 850,
    total_amount: 2550,
    special_requests: null,
    cancellation_reason: null,
    created_at: "2026-12-03T05:30:00Z",
    updated_at: "2026-12-03T05:35:00Z",
    room: {
      id: 15,
      room_number: "205",
      floor: 2,
      status: roomStatus,
      is_ac: true,
      category_id: 3,
      category_name: "Deluxe King",
    },
    customer: {
      id: 88,
      full_name: "Ananya Sharma",
      email: "ananya@example.com",
      phone: "+91 9811112222",
    },
    ...overrides,
  };
}

test("BookingLifecycleActions renders required fields, desktop table, mobile cards, eligible Check In, and no status select", () => {
  const booking = makeBooking("confirmed", "available");
  const html = renderToStaticMarkup(
    React.createElement(BookingLifecycleActions, {
      booking,
      onCheckIn: () => {},
      onCheckOut: () => {},
      successMessage: "Guest checked in.",
      errorMessage: "Branch conflict error.",
    })
  );

  // Required booking fields
  assert.match(html, /HGR-LIFE301/);
  assert.match(html, /Ananya Sharma/);
  assert.match(html, /Room 205/);
  assert.match(html, /Confirmed/);
  assert.match(html, /Available/);
  assert.ok(html.includes(formatBookingDateTime(booking.check_in_at)));
  assert.ok(html.includes(formatBookingDateTime(booking.check_out_at)));
  assert.match(html, /Hourly/);
  assert.match(html, /Walk-In/);

  // Desktop & mobile responsive layout
  assert.match(html, /class="ops-table-card ops-desktop-table-only"/);
  assert.match(html, /class="ops-mobile-list"[^>]*aria-label="Selected reservation card"/);
  assert.match(html, /class="ops-mobile-row-card"/);

  // Accessible success & error messages
  assert.match(html, /role="status"[^>]*>.*Guest checked in\./);
  assert.match(html, /role="alert"[^>]*>.*Branch conflict error\./);

  // Confirmed booking shows Check In, Edit Details, Cancel Booking, Mark No-Show, hides Check Out/Confirm, and never renders a select element
  assert.match(html, />.*Check In<\/button>/);
  assert.match(html, />.*Edit Details<\/button>/);
  assert.match(html, />.*Cancel Booking<\/button>/);
  assert.match(html, />.*Mark No-Show<\/button>/);
  assert.doesNotMatch(html, />.*Confirm Booking<\/button>/);
  assert.doesNotMatch(html, />.*Check Out<\/button>/);
  assert.doesNotMatch(html, /<select/);
});

test("BookingLifecycleActions explains blocked check-in when room status is cleaning, maintenance, or out_of_service", () => {
  for (const [roomStatus, expectedPhrase] of [
    ["cleaning", /Room is currently cleaning/],
    ["maintenance", /Room is under maintenance/],
    ["out_of_service", /Room is out of service/],
    ["occupied", /Room is currently occupied/],
  ] as const) {
    const html = renderToStaticMarkup(
      React.createElement(BookingLifecycleActions, {
        booking: makeBooking("confirmed", roomStatus),
        onCheckIn: () => {},
        onCheckOut: () => {},
      })
    );
    assert.match(html, /Check-In Blocked/);
    assert.match(html, expectedPhrase);
    assert.match(html, /disabled=""[^>]*>.*Check In<\/button>/);
  }
});

test("BookingLifecycleActions shows Check Out only for checked_in, Stage 2A actions for pending, and hides actions for terminal statuses", () => {
  const pendingHtml = renderToStaticMarkup(
    React.createElement(BookingLifecycleActions, {
      booking: makeBooking("pending", "available"),
      onCheckIn: () => {},
      onCheckOut: () => {},
      onConfirm: () => {},
      onEdit: () => {},
      onCancel: () => {},
    })
  );
  assert.match(pendingHtml, />.*Confirm Booking<\/button>/);
  assert.match(pendingHtml, />.*Edit Details<\/button>/);
  assert.match(pendingHtml, />.*Cancel Booking<\/button>/);
  assert.doesNotMatch(pendingHtml, />.*Check In<\/button>/);
  assert.doesNotMatch(pendingHtml, />.*Check Out<\/button>/);
  assert.doesNotMatch(pendingHtml, />.*Mark No-Show<\/button>/);
  assert.doesNotMatch(pendingHtml, /Lifecycle actions unavailable/);

  const checkedInHtml = renderToStaticMarkup(
    React.createElement(BookingLifecycleActions, {
      booking: makeBooking("checked_in", "occupied", {
        booking_type: "full_day",
        booking_source: "online",
        check_in_at: "2026-12-03T06:00:00Z",
        check_out_at: "2026-12-06T06:00:00Z",
      }),
      onCheckIn: () => {},
      onCheckOut: () => {},
    })
  );
  assert.match(checkedInHtml, /Full-Day/);
  assert.match(checkedInHtml, /Online/);
  assert.match(checkedInHtml, />.*Check Out<\/button>/);
  assert.doesNotMatch(checkedInHtml, /Extend Stay|Extend Active Stay|Extend Checked-In Stay/i);
  assert.doesNotMatch(checkedInHtml, />.*Confirm Booking<\/button>/);
  assert.doesNotMatch(checkedInHtml, />.*Edit Details<\/button>/);
  assert.doesNotMatch(checkedInHtml, />.*Cancel Booking<\/button>/);
  assert.doesNotMatch(checkedInHtml, />.*Mark No-Show<\/button>/);
  assert.doesNotMatch(checkedInHtml, />.*Check In<\/button>/);

  for (const terminalStatus of ["checked_out", "cancelled", "no_show"] as const) {
    const html = renderToStaticMarkup(
      React.createElement(BookingLifecycleActions, {
        booking: makeBooking(terminalStatus, "available"),
        onCheckIn: () => {},
        onCheckOut: () => {},
      })
    );
    assert.match(html, /Lifecycle actions unavailable/);
    assert.doesNotMatch(html, />.*Confirm Booking<\/button>/);
    assert.doesNotMatch(html, />.*Edit Details<\/button>/);
    assert.doesNotMatch(html, />.*Cancel Booking<\/button>/);
    assert.doesNotMatch(html, />.*Mark No-Show<\/button>/);
    assert.doesNotMatch(html, />.*Check In<\/button>/);
    assert.doesNotMatch(html, />.*Check Out<\/button>/);
  }

  const nullBookingHtml = renderToStaticMarkup(
    React.createElement(BookingLifecycleActions, {
      booking: null,
      onCheckIn: () => {},
      onCheckOut: () => {},
    })
  );
  assert.match(nullBookingHtml, /No reservation selected/);
});

test("BookingLifecycleActionsView enforces confirmation, payment disclosure, cancel/confirm callbacks, and busy disabling", () => {
  const booking = makeBooking("confirmed", "available");
  const requested: string[] = [];
  const checkInCalls: number[] = [];
  const checkOutCalls: number[] = [];
  let cancelCount = 0;

  // 1. Clicking Check In triggers onRequestAction("check_in") instead of bypassing confirmation
  const actionTree = BookingLifecycleActionsView({
    booking,
    busyBookingId: null,
    onCheckIn: (id) => {
      checkInCalls.push(id);
    },
    onCheckOut: (id) => {
      checkOutCalls.push(id);
    },
    pendingAction: null,
    onRequestAction: (action) => requested.push(action),
    onConfirmAction: () => {},
    onCancelAction: () => {},
  });

  const checkInBtn = collectElements(
    actionTree,
    (el) => el.type !== "div" && typeof el.props.onClick === "function" && getTextContent(el) === "Check In"
  )[0];
  (checkInBtn.props.onClick as () => void)();
  assert.deepEqual(requested, ["check_in"]);
  assert.equal(checkInCalls.length, 0);

  // 2. Check-in confirmation dialog displays room -> Occupied warning + exact payment disclosure
  let checkInConfirmed = 0;
  const checkInDialogTree = BookingLifecycleActionsView({
    booking,
    busyBookingId: null,
    onCheckIn: (id) => {
      checkInCalls.push(id);
    },
    onCheckOut: () => {},
    pendingAction: "check_in",
    onRequestAction: () => {},
    onConfirmAction: () => {
      checkInConfirmed += 1;
      checkInCalls.push(booking.id);
    },
    onCancelAction: () => {
      cancelCount += 1;
    },
  });

  const checkInDialogHtml = renderToStaticMarkup(checkInDialogTree);
  assert.match(checkInDialogHtml, /role="dialog"/);
  assert.match(checkInDialogHtml, /Check In HGR-LIFE301\?/);
  assert.match(checkInDialogHtml, /Room 205 will become Occupied/);
  assert.ok(checkInDialogHtml.includes(LIFECYCLE_PAYMENT_DISCLOSURE));

  const cancelBtn = collectElements(
    checkInDialogTree,
    (el) => el.type !== "div" && typeof el.props.onClick === "function" && getTextContent(el) === "Cancel"
  )[0];
  const confirmCheckInBtn = collectElements(
    checkInDialogTree,
    (el) =>
      el.type !== "div" &&
      typeof el.props.onClick === "function" &&
      getTextContent(el) === "Confirm Check In"
  )[0];
  (cancelBtn.props.onClick as () => void)();
  (confirmCheckInBtn.props.onClick as () => void)();
  assert.equal(cancelCount, 1);
  assert.equal(checkInConfirmed, 1);
  assert.deepEqual(checkInCalls, [301]);

  // 3. Check-out confirmation dialog displays room -> Cleaning warning + exact payment disclosure
  const checkedInBooking = makeBooking("checked_in", "occupied");
  let checkOutConfirmed = 0;
  const checkOutDialogTree = BookingLifecycleActionsView({
    booking: checkedInBooking,
    busyBookingId: null,
    onCheckIn: () => {},
    onCheckOut: (id) => {
      checkOutCalls.push(id);
    },
    pendingAction: "check_out",
    onRequestAction: () => {},
    onConfirmAction: () => {
      checkOutConfirmed += 1;
      checkOutCalls.push(checkedInBooking.id);
    },
    onCancelAction: () => {},
  });

  const checkOutDialogHtml = renderToStaticMarkup(checkOutDialogTree);
  assert.match(checkOutDialogHtml, /Check Out HGR-LIFE301\?/);
  assert.match(checkOutDialogHtml, /Room 205 will become Cleaning/);
  assert.ok(checkOutDialogHtml.includes(LIFECYCLE_PAYMENT_DISCLOSURE));

  const confirmCheckOutBtn = collectElements(
    checkOutDialogTree,
    (el) =>
      el.type !== "div" &&
      typeof el.props.onClick === "function" &&
      getTextContent(el) === "Confirm Check Out"
  )[0];
  (confirmCheckOutBtn.props.onClick as () => void)();
  assert.equal(checkOutConfirmed, 1);
  assert.deepEqual(checkOutCalls, [301]);

  // 4. Busy state disables Check In / Check Out controls for busyBookingId
  const busyHtml = renderToStaticMarkup(
    React.createElement(BookingLifecycleActions, {
      booking,
      busyBookingId: 301,
      onCheckIn: () => {},
      onCheckOut: () => {},
    })
  );
  assert.match(busyHtml, /disabled=""[^>]*>.*Processing Check-In\.\.\.<\/button>/);

  const busyOutHtml = renderToStaticMarkup(
    React.createElement(BookingLifecycleActions, {
      booking: checkedInBooking,
      busyBookingId: 301,
      onCheckIn: () => {},
      onCheckOut: () => {},
    })
  );
  assert.match(busyOutHtml, /disabled=""[^>]*>.*Processing Check-Out\.\.\.<\/button>/);
});

test("BookingLifecycleActionsView supports Confirm, Edit, Cancel with reason + disclosure, No-Show, and busy lock", () => {
  const pendingBooking = makeBooking("pending", "available");
  const confirmedBooking = makeBooking("confirmed", "available");

  // 1. Pending action triggers: Confirm requests modal, Edit invokes onEdit directly, Cancel requests modal
  const requested: string[] = [];
  const editedIds: number[] = [];
  const pendingTree = BookingLifecycleActionsView({
    booking: pendingBooking,
    busyBookingId: null,
    onCheckIn: () => {},
    onCheckOut: () => {},
    onConfirm: () => {},
    onEdit: (b) => editedIds.push(b.id),
    onCancel: () => {},
    pendingAction: null,
    onRequestAction: (action) => requested.push(action),
    onConfirmAction: () => {},
    onCancelAction: () => {},
  });

  const confirmTrigger = collectElements(
    pendingTree,
    (el) =>
      el.type !== "div" && typeof el.props.onClick === "function" && getTextContent(el) === "Confirm Booking"
  )[0];
  const editTrigger = collectElements(
    pendingTree,
    (el) =>
      el.type !== "div" && typeof el.props.onClick === "function" && getTextContent(el) === "Edit Details"
  )[0];
  const cancelTrigger = collectElements(
    pendingTree,
    (el) =>
      el.type !== "div" && typeof el.props.onClick === "function" && getTextContent(el) === "Cancel Booking"
  )[0];

  (confirmTrigger.props.onClick as () => void)();
  (editTrigger.props.onClick as () => void)();
  (cancelTrigger.props.onClick as () => void)();
  assert.deepEqual(requested, ["confirm", "cancel"]);
  assert.deepEqual(editedIds, [301]);

  // 2. Confirm dialog copy + slot-reservation message + handler execution
  const confirmCalls: number[] = [];
  const confirmDialogTree = BookingLifecycleActionsView({
    booking: pendingBooking,
    busyBookingId: null,
    onCheckIn: () => {},
    onCheckOut: () => {},
    onConfirm: (id) => confirmCalls.push(id),
    pendingAction: "confirm",
    onRequestAction: () => {},
    onConfirmAction: () => confirmCalls.push(pendingBooking.id),
    onCancelAction: () => {},
  });
  const confirmDialogHtml = renderToStaticMarkup(confirmDialogTree);
  assert.match(confirmDialogHtml, /Confirm HGR-LIFE301\?/);
  assert.match(confirmDialogHtml, /Reserves time slot on Room 205/);
  assert.ok(confirmDialogHtml.includes(CONFIRMATION_SLOT_DISCLOSURE));

  const confirmModalBtn = collectElements(
    confirmDialogTree,
    (el) =>
      el.type !== "div" &&
      typeof el.props.onClick === "function" &&
      getTextContent(el) === "Confirm Reservation"
  )[0];
  (confirmModalBtn.props.onClick as () => void)();
  assert.deepEqual(confirmCalls, [301]);

  // 3. Cancellation dialog shows optional reason textarea, trims input cleanly, and shows refund disclosure
  let draftReason = "";
  const cancelHandlerCalls: Array<{ id: number; reason: string | undefined }> = [];
  const cancelDialogTree = BookingLifecycleActionsView({
    booking: confirmedBooking,
    busyBookingId: null,
    onCheckIn: () => {},
    onCheckOut: () => {},
    onCancel: (id, reason) => cancelHandlerCalls.push({ id, reason: reason ?? undefined }),
    pendingAction: "cancel",
    onRequestAction: () => {},
    cancellationReason: "  Flight rescheduled  ",
    onCancellationReasonChange: (next) => {
      draftReason = next;
    },
    onConfirmAction: () => {
      const normalized = normalizeCancellationReason("  Flight rescheduled  ");
      cancelHandlerCalls.push({ id: confirmedBooking.id, reason: normalized });
    },
    onCancelAction: () => {},
  });
  const cancelDialogHtml = renderToStaticMarkup(cancelDialogTree);
  assert.match(cancelDialogHtml, /Cancel HGR-LIFE301\?/);
  assert.ok(cancelDialogHtml.includes(CANCELLATION_PAYMENT_DISCLOSURE));
  assert.match(cancelDialogHtml, /<textarea/);

  const reasonTextarea = collectElements(
    cancelDialogTree,
    (el) => el.type === "textarea" && typeof el.props.onChange === "function"
  )[0];
  (reasonTextarea.props.onChange as (event: { target: { value: string } }) => void)({
    target: { value: "  Guest called ahead  " },
  });
  assert.equal(draftReason, "  Guest called ahead  ");
  assert.equal(normalizeCancellationReason("   "), undefined);
  assert.equal(normalizeCancellationReason("  Guest called ahead  "), "Guest called ahead");

  const confirmCancelBtn = collectElements(
    cancelDialogTree,
    (el) =>
      el.type !== "div" &&
      typeof el.props.onClick === "function" &&
      getTextContent(el) === "Confirm Cancellation"
  )[0];
  (confirmCancelBtn.props.onClick as () => void)();
  assert.deepEqual(cancelHandlerCalls, [{ id: 301, reason: "Flight rescheduled" }]);

  // 4. Mark No-Show request & confirmation dialog
  const noShowRequests: string[] = [];
  const noShowConfirmed: number[] = [];
  const confirmedTree = BookingLifecycleActionsView({
    booking: confirmedBooking,
    busyBookingId: null,
    onCheckIn: () => {},
    onCheckOut: () => {},
    onMarkNoShow: () => {},
    pendingAction: null,
    onRequestAction: (action) => noShowRequests.push(action),
    onConfirmAction: () => {},
    onCancelAction: () => {},
  });
  const noShowBtn = collectElements(
    confirmedTree,
    (el) =>
      el.type !== "div" && typeof el.props.onClick === "function" && getTextContent(el) === "Mark No-Show"
  )[0];
  (noShowBtn.props.onClick as () => void)();
  assert.deepEqual(noShowRequests, ["no_show"]);

  const noShowDialogTree = BookingLifecycleActionsView({
    booking: confirmedBooking,
    busyBookingId: null,
    onCheckIn: () => {},
    onCheckOut: () => {},
    onMarkNoShow: (id) => noShowConfirmed.push(id),
    pendingAction: "no_show",
    onRequestAction: () => {},
    onConfirmAction: () => noShowConfirmed.push(confirmedBooking.id),
    onCancelAction: () => {},
  });
  const noShowDialogHtml = renderToStaticMarkup(noShowDialogTree);
  assert.match(noShowDialogHtml, /Mark HGR-LIFE301 as No-Show\?/);
  assert.match(noShowDialogHtml, /no longer be blocking/);
  assert.ok(noShowDialogHtml.includes(NO_SHOW_PAYMENT_DISCLOSURE));

  const confirmNoShowBtn = collectElements(
    noShowDialogTree,
    (el) =>
      el.type !== "div" &&
      typeof el.props.onClick === "function" &&
      getTextContent(el) === "Confirm No-Show"
  )[0];
  (confirmNoShowBtn.props.onClick as () => void)();
  assert.deepEqual(noShowConfirmed, [301]);

  // 5. Busy state disables all pending/confirmed actions and confirmation buttons
  const busyPendingHtml = renderToStaticMarkup(
    React.createElement(BookingLifecycleActions, {
      booking: pendingBooking,
      busyBookingId: 301,
      onCheckIn: () => {},
      onCheckOut: () => {},
      onConfirm: () => {},
      onEdit: () => {},
      onCancel: () => {},
    })
  );
  assert.match(busyPendingHtml, /disabled=""[^>]*>.*Processing\.\.\.<\/button>/);
  assert.match(busyPendingHtml, /disabled=""[^>]*>.*Edit Details<\/button>/);
  assert.match(busyPendingHtml, /disabled=""[^>]*>.*Cancel Booking<\/button>/);

  const busyConfirmedHtml = renderToStaticMarkup(
    React.createElement(BookingLifecycleActions, {
      booking: confirmedBooking,
      busyBookingId: 301,
      onCheckIn: () => {},
      onCheckOut: () => {},
      onEdit: () => {},
      onCancel: () => {},
      onMarkNoShow: () => {},
    })
  );
  assert.match(busyConfirmedHtml, /disabled=""[^>]*>.*Mark No-Show<\/button>/);

  // 6. Stage 2: Cancellation dialog shows booking summary & cancelled banner shows actor + timestamp
  const cancelledBooking: StaffBooking = {
    ...confirmedBooking,
    id: 302,
    status: "cancelled",
    cancellation_reason: "Guest flight delayed",
    cancelled_at: "2026-12-23T11:30:00Z",
    cancelled_by_user: { id: 9, full_name: "Hastinapuram Manager", role: "branch_manager" },
  };
  const cancelledHtml = renderToStaticMarkup(
    React.createElement(BookingLifecycleActions, {
      booking: cancelledBooking,
      busyBookingId: null,
      onCheckIn: () => {},
      onCheckOut: () => {},
    })
  );
  assert.match(cancelledHtml, /Guest flight delayed/);
  assert.match(cancelledHtml, /Hastinapuram Manager/);
  assert.doesNotMatch(cancelledHtml, /Cancel Booking/);
  assert.doesNotMatch(cancelledHtml, />Check In</);

  // Auto-cancelled booking displays grace-period reason and never opens Cancel dialog even if requested
  const autoCancelledTree = BookingLifecycleActionsView({
    booking: {
      ...cancelledBooking,
      cancellation_reason: "Automatically cancelled: unpaid booking exceeded 30-minute check-in grace period.",
      cancelled_by_user: null,
    },
    busyBookingId: null,
    onCheckIn: () => {},
    onCheckOut: () => {},
    pendingAction: "cancel",
    onRequestAction: () => {},
    onConfirmAction: () => {},
    onCancelAction: () => {},
  });
  const autoCancelledHtml = renderToStaticMarkup(autoCancelledTree);
  assert.match(autoCancelledHtml, /Automatically cancelled: unpaid booking exceeded 30-minute/);
  assert.doesNotMatch(autoCancelledHtml, /Confirm Cancellation/);
  assert.doesNotMatch(autoCancelledHtml, /Cancel Booking/);
});
