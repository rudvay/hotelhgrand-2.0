import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type {
  BookingPaymentsResponse,
  PublicAvailabilityResponse,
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
  BOOKING_EDIT_LOCKED_FIELDS_DISCLOSURE,
  BookingEditModalView,
  createInitialBookingEditFormState,
} = await import("../src/components/operations/BookingEditModal.tsx");
const { buildUpdateStaffBookingPayload } = await import("../src/utils/operations.ts");

function collectElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
  acc: Array<React.ReactElement<Record<string, unknown>>> = []
): Array<React.ReactElement<Record<string, unknown>>> {
  if (!node || typeof node === "boolean" || typeof node === "string" || typeof node === "number") {
    return acc;
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElements(child, predicate, acc);
    }
    return acc;
  }
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<Record<string, unknown>>;
    if (predicate(el)) {
      acc.push(el);
    }
    collectElements(el.props.children as React.ReactNode, predicate, acc);
  }
  return acc;
}

function makeRoom(): StaffRoom {
  return {
    id: 105,
    branch_id: 1,
    category_id: 2,
    room_number: "105",
    floor: 1,
    is_ac: true,
    amenities: ["Wi-Fi"],
    status: "available",
    is_active: true,
    hourly_rate_override: null,
    full_day_rate_override: null,
    min_booking_hours_override: null,
    max_occupancy_override: null,
    notes: null,
    effective_hourly_rate: 800,
    effective_full_day_rate: 4200,
    effective_min_booking_hours: 2,
    effective_max_occupancy: 4,
    branch: {
      id: 1,
      name: "Hyderabad Central",
      code: "HYD",
      city: "Hyderabad",
    },
    category: {
      id: 2,
      name: "Deluxe Suite",
      base_hourly_rate: 800,
      base_full_day_rate: 4200,
      min_booking_hours: 2,
      max_occupancy: 4,
    },
  };
}

function makeConfirmedBooking(overrides: Partial<StaffBooking> = {}): StaffBooking {
  return {
    id: 77,
    booking_reference: "HGR-EDIT77",
    user_id: 12,
    branch_id: 1,
    room_id: 105,
    booking_type: "hourly",
    booking_source: "offline",
    status: "confirmed",
    check_in_at: "2026-12-05T04:30:00+00:00",
    check_out_at: "2026-12-05T07:30:00+00:00",
    duration_units: 3,
    guest_count: 2,
    unit_rate: 800,
    total_amount: 2400,
    special_requests: "Early arrival note",
    cancellation_reason: null,
    created_at: "2026-12-01T08:00:00Z",
    updated_at: "2026-12-01T08:00:00Z",
    customer: {
      id: 12,
      full_name: "Asha Rao",
      email: "asha@example.com",
      phone: "9876543210",
    },
    branch: {
      id: 1,
      name: "Hyderabad Central",
      code: "HYD",
      city: "Hyderabad",
    },
    room: {
      id: 105,
      room_number: "105",
      floor: 1,
      is_ac: true,
      status: "available",
      category_name: "Deluxe Suite",
    },
    ...overrides,
  };
}

const OWNER_SCOPE = {
  isOwner: true,
  isBranchManager: false,
  assignedBranchId: null,
  selectedBranchId: 1,
  effectiveBranchId: 1,
  canSelectBranch: true,
  missingAssignedBranch: false,
};

test("createInitialBookingEditFormState prepopulates guest count and special requests", () => {
  const booking = makeConfirmedBooking();
  const state = createInitialBookingEditFormState(booking);

  assert.equal(state.guestCount, "2");
  assert.equal(state.specialRequests, "Early arrival note");
  assert.equal("bookingType" in state, false);
  assert.equal("checkInLocal" in state, false);
  assert.equal("checkOutLocal" in state, false);
  assert.equal("confirmScheduleChange" in state, false);
});

test("BookingEditModalView locks stay option/schedule/immutable context and disables save until valid guest/request changes exist", () => {
  const booking = makeConfirmedBooking();
  const room = makeRoom();
  const initialForm = createInitialBookingEditFormState(booking);
  const unchangedValidation = buildUpdateStaffBookingPayload({
    booking,
    scope: OWNER_SCOPE,
    guestCount: initialForm.guestCount,
    specialRequests: initialForm.specialRequests,
    maxOccupancy: room.effective_max_occupancy,
  });

  const tree = BookingEditModalView({
    isOpen: true,
    booking,
    room,
    scope: OWNER_SCOPE,
    form: initialForm,
    validation: unchangedValidation,
    maxOccupancy: room.effective_max_occupancy,
    showValidationErrors: false,
    onClose: () => {},
    onSubmit: () => {},
    onFieldChange: () => {},
    onFormSubmit: () => {},
  });

  const html = renderToStaticMarkup(tree);
  assert.match(html, /Edit Booking — .*HGR-EDIT77/);
  assert.match(html, /Asha Rao/);
  assert.match(html, /Room 105/);
  assert.match(html, /Hyderabad Central/);
  assert.match(html, /Offline/);
  assert.match(html, /Hourly/);
  assert.match(html, /Confirmed/);
  assert.match(html, new RegExp(BOOKING_EDIT_LOCKED_FIELDS_DISCLOSURE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(html, /Schedule, duration, and stay option are locked in software/);

  // Must NOT render editable selects or check-in/check-out inputs
  const selects = collectElements(tree, (el) => el.type === "select");
  assert.equal(selects.length, 0);

  const inputs = collectElements(tree, (el) => el.type === "input");
  const inputIds = inputs.map((el) => el.props.id).sort();
  assert.deepEqual(inputIds, ["ops-booking-edit-guest-count"]);

  const submitButtons = collectElements(
    tree,
    (el) => typeof el.type === "function" && el.props.type === "submit"
  );
  assert.equal(submitButtons[0]?.props.disabled, true);
});

test("BookingEditModalView enables save when guest count or special requests change validly", () => {
  const booking = makeConfirmedBooking();
  const room = makeRoom();
  const updatedForm = {
    guestCount: "3",
    specialRequests: "Extra towels",
  };
  const validation = buildUpdateStaffBookingPayload({
    booking,
    scope: OWNER_SCOPE,
    guestCount: updatedForm.guestCount,
    specialRequests: updatedForm.specialRequests,
    maxOccupancy: room.effective_max_occupancy,
  });

  assert.equal(validation.valid, true);
  assert.equal(validation.hasChanges, true);
  assert.deepEqual(validation.payload, {
    guest_count: 3,
    special_requests: "Extra towels",
  });

  const tree = BookingEditModalView({
    isOpen: true,
    booking,
    room,
    scope: OWNER_SCOPE,
    form: updatedForm,
    validation,
    maxOccupancy: room.effective_max_occupancy,
    showValidationErrors: false,
    onClose: () => {},
    onSubmit: () => {},
    onFieldChange: () => {},
    onFormSubmit: () => {},
  });
  const html = renderToStaticMarkup(tree);
  assert.match(html, /extra-person fees are recalculated authoritatively/i);
  const submitBtn = collectElements(
    tree,
    (el) => typeof el.type === "function" && el.props.type === "submit"
  )[0];
  assert.equal(submitBtn?.props.disabled, false);
});

test("BookingEditModalView surfaces field validation errors, server errors, and busy locks without clearing form inputs", () => {
  const booking = makeConfirmedBooking();
  const room = makeRoom();

  const badForm = {
    guestCount: "9",
    specialRequests: "Preserve me on error",
  };
  const badValidation = buildUpdateStaffBookingPayload({
    booking,
    scope: OWNER_SCOPE,
    guestCount: badForm.guestCount,
    specialRequests: badForm.specialRequests,
    maxOccupancy: room.effective_max_occupancy,
  });

  const errorHtml = renderToStaticMarkup(
    BookingEditModalView({
      isOpen: true,
      booking,
      room,
      scope: OWNER_SCOPE,
      busyBookingId: booking.id,
      serverError: "Guest count exceeds allowed occupancy.",
      form: badForm,
      validation: badValidation,
      maxOccupancy: room.effective_max_occupancy,
      showValidationErrors: true,
      onClose: () => {},
      onSubmit: () => {},
      onFieldChange: () => {},
      onFormSubmit: () => {},
    })
  );

  assert.match(errorHtml, /Guest count exceeds allowed occupancy/);
  assert.match(errorHtml, /Preserve me on error/);
  assert.match(errorHtml, /Guest count cannot exceed room capacity/);
  assert.match(errorHtml, /Saving Changes\.\.\./);
});
