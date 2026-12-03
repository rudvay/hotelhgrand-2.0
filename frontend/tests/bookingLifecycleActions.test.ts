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
  LIFECYCLE_PAYMENT_DISCLOSURE,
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

  // Confirmed booking shows enabled Check In, hides Check Out, and never renders a select element
  assert.match(html, />.*Check In<\/button>/);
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

test("BookingLifecycleActions shows Check Out only for checked_in and hides actions for pending/terminal statuses", () => {
  const checkedInHtml = renderToStaticMarkup(
    React.createElement(BookingLifecycleActions, {
      booking: makeBooking("checked_in", "occupied", {
        booking_type: "full_day",
        booking_source: "online",
      }),
      onCheckIn: () => {},
      onCheckOut: () => {},
    })
  );
  assert.match(checkedInHtml, /Full-Day/);
  assert.match(checkedInHtml, /Online/);
  assert.match(checkedInHtml, />.*Check Out<\/button>/);
  assert.doesNotMatch(checkedInHtml, />.*Check In<\/button>/);

  for (const terminalOrPending of ["pending", "checked_out", "cancelled", "no_show"] as const) {
    const html = renderToStaticMarkup(
      React.createElement(BookingLifecycleActions, {
        booking: makeBooking(terminalOrPending, "available"),
        onCheckIn: () => {},
        onCheckOut: () => {},
      })
    );
    assert.match(html, /Lifecycle actions unavailable/);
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
