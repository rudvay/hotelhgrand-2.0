import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type {
  BookingFinancialSummary,
  ExtendBookingPayload,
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

const {
  BookingExtensionPanel,
  BookingExtensionPanelView,
  EXTENSION_PAYMENT_DISCLOSURE,
} = await import("../src/components/operations/BookingExtensionPanel.tsx");
const { BookingLifecycleActions } = await import(
  "../src/components/operations/BookingLifecycleActions.tsx"
);
const { formatInr } = await import("../src/utils/format.ts");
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

function makeCheckedInBooking(
  bookingType: StaffBooking["booking_type"] = "hourly",
  status: StaffBooking["status"] = "checked_in",
  overrides: Partial<StaffBooking> = {}
): StaffBooking {
  const isHourly = bookingType === "hourly";
  return {
    id: isHourly ? 801 : 802,
    booking_reference: isHourly ? "HGR-EXT801" : "HGR-EXT802",
    branch_id: 1,
    room_id: 12,
    user_id: 44,
    booking_type: bookingType,
    booking_source: "walk_in",
    status,
    check_in_at: "2026-12-03T10:00:00Z",
    check_out_at: isHourly ? "2026-12-03T12:00:00Z" : "2026-12-04T10:00:00Z",
    actual_check_in_at: "2026-12-03T10:05:00Z",
    actual_check_out_at: null,
    guest_count: 2,
    duration_units: isHourly ? 2 : 1,
    unit_rate: isHourly ? 800 : 4500,
    total_amount: isHourly ? 1600 : 4500,
    special_requests: null,
    cancellation_reason: null,
    created_at: "2026-12-03T09:55:00Z",
    updated_at: "2026-12-03T10:05:00Z",
    room: {
      id: 12,
      room_number: "304",
      floor: 3,
      status: "occupied",
      is_ac: true,
      category_id: 2,
      category_name: "Executive Suite",
    },
    customer: {
      id: 44,
      full_name: "Vikram Nair",
      email: "vikram@example.com",
      phone: "+91 9820011223",
    },
    ...overrides,
  };
}

test("BookingExtensionPanel renders hourly and full-day controls, preview calculations, and estimate disclosure", () => {
  const hourly = makeCheckedInBooking("hourly");
  const hourlyHtml = renderToStaticMarkup(
    React.createElement(BookingExtensionPanel, {
      booking: hourly,
      onExtend: () => {},
      successMessage: "Extended stay by 1 hour.",
      errorMessage: "Room conflict detected.",
    })
  );

  // Hourly controls, current checkout, projected checkout (+1 hr), and preview amounts
  assert.match(hourlyHtml, /Extend Checked-In Stay/);
  assert.match(hourlyHtml, /Add hours \(1–168 hours, whole units only\)/);
  assert.match(hourlyHtml, /\+1 hour<\/button>/);
  assert.match(hourlyHtml, /\+2 hours<\/button>/);
  assert.ok(hourlyHtml.includes(formatBookingDateTime("2026-12-03T12:00:00Z")));
  assert.ok(hourlyHtml.includes(formatBookingDateTime("2026-12-03T13:00:00Z")));
  assert.ok(hourlyHtml.includes(formatInr(1600)));
  assert.ok(hourlyHtml.includes(formatInr(800)));
  assert.ok(hourlyHtml.includes(formatInr(2400)));
  assert.match(
    hourlyHtml,
    /Preview values are estimates based on the booking(?:&#x27;|')s original agreed rate\. The server response is authoritative\./
  );
  assert.match(hourlyHtml, /Extend Stay<\/button>/);

  // Accessible success & error announcements
  assert.match(hourlyHtml, /role="status"[^>]*>.*Extended stay by 1 hour\./);
  assert.match(hourlyHtml, /role="alert"[^>]*>.*Room conflict detected\./);

  // Preview never displays or fabricates paid/outstanding balance
  assert.doesNotMatch(hourlyHtml, /Outstanding Balance/);
  assert.doesNotMatch(hourlyHtml, /Paid Amount/);

  // Full-day controls use whole days
  const fullDay = makeCheckedInBooking("full_day");
  const fullDayHtml = renderToStaticMarkup(
    React.createElement(BookingExtensionPanel, {
      booking: fullDay,
      onExtend: () => {},
    })
  );
  assert.match(fullDayHtml, /Add days \(1–90 days, whole units only\)/);
  assert.match(fullDayHtml, /\+1 day<\/button>/);
  assert.match(fullDayHtml, /\+2 days<\/button>/);
  assert.ok(fullDayHtml.includes(formatBookingDateTime("2026-12-05T10:00:00Z")));
  assert.ok(fullDayHtml.includes(formatInr(4500)));
  assert.ok(fullDayHtml.includes(formatInr(9000)));
});

test("BookingExtensionPanel enforces checked-in eligibility, empty state, and embeds inside BookingLifecycleActions", () => {
  for (const blockedStatus of [
    "pending",
    "confirmed",
    "checked_out",
    "cancelled",
    "no_show",
  ] as const) {
    const html = renderToStaticMarkup(
      React.createElement(BookingExtensionPanel, {
        booking: makeCheckedInBooking("hourly", blockedStatus),
        onExtend: () => {},
      })
    );
    assert.match(html, /Stay extension unavailable/);
    assert.doesNotMatch(html, /Extend Stay<\/button>/);
  }

  const nullHtml = renderToStaticMarkup(
    React.createElement(BookingExtensionPanel, {
      booking: null,
      onExtend: () => {},
    })
  );
  assert.match(nullHtml, /No reservation selected/);

  // Embedded inside BookingLifecycleActions preserves Check Out and surfaces Extend Stay
  const lifecycleHtml = renderToStaticMarkup(
    React.createElement(BookingLifecycleActions, {
      booking: makeCheckedInBooking("hourly", "checked_in"),
      onCheckIn: () => {},
      onCheckOut: () => {},
      onExtend: () => {},
    })
  );
  assert.match(lifecycleHtml, /Check Out<\/button>/);
  assert.match(lifecycleHtml, /Extend Active Stay/);
  assert.match(lifecycleHtml, /Extend Stay<\/button>/);
});

test("BookingExtensionPanelView shows validation errors, max limits, confirmation disclosure, callbacks, busy disabling, and financial summary", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new Error("Presentation component must not issue network requests");
  };

  try {
    const hourly = makeCheckedInBooking("hourly");
    const fullDay = makeCheckedInBooking("full_day");

    // 1. Invalid inputs (fractional, 0, > maxHours, > maxDays) render validation alert and disable Extend Stay
    for (const [bookingObj, badInput, expectedMsg] of [
      [hourly, "1.5", /whole integer/i],
      [hourly, "0", /at least 1 hour/i],
      [hourly, "-2", /at least 1 hour/i],
      [hourly, "169", /capped at 168 hours/i],
      [fullDay, "91", /capped at 90 days/i],
    ] as const) {
      const invalidHtml = renderToStaticMarkup(
        React.createElement(BookingExtensionPanelView, {
          booking: bookingObj,
          onExtend: () => {},
          extensionInput: badInput,
          onExtensionInputChange: () => {},
          confirmOpen: false,
          onRequestExtend: () => {},
          onConfirmExtend: () => {},
          onCancelExtend: () => {},
        })
      );
      assert.match(invalidHtml, /role="alert"/);
      assert.match(invalidHtml, expectedMsg);
      assert.match(invalidHtml, /aria-disabled="true"[^>]*>.*Extend Stay<\/button>/);
    }

    // 2. Clicking Extend Stay opens confirmation (does NOT call onExtend directly)
    let extendConfirmOpened = 0;
    const extendCalls: Array<{ id: number; payload: ExtendBookingPayload }> = [];

    const validTree = BookingExtensionPanelView({
      booking: hourly,
      busyBookingId: null,
      onExtend: (id, payload) => {
        extendCalls.push({ id, payload });
      },
      extensionInput: "3",
      onExtensionInputChange: () => {},
      confirmOpen: false,
      onRequestExtend: () => {
        extendConfirmOpened += 1;
      },
      onConfirmExtend: () => {},
      onCancelExtend: () => {},
    });

    const extendBtn = collectElements(
      validTree,
      (el) =>
        el.type !== "div" &&
        typeof el.props.onClick === "function" &&
        getTextContent(el) === "Extend Stay"
    )[0];
    (extendBtn.props.onClick as () => void)();
    assert.equal(extendConfirmOpened, 1);
    assert.equal(extendCalls.length, 0);

    // 3. Confirmation modal displays payment disclosure, Cancel vs Confirm invocation with exact payload
    let canceled = 0;
    const dialogTree = BookingExtensionPanelView({
      booking: hourly,
      busyBookingId: null,
      onExtend: (id, payload) => {
        extendCalls.push({ id, payload });
      },
      extensionInput: "3",
      onExtensionInputChange: () => {},
      confirmOpen: true,
      onRequestExtend: () => {},
      onConfirmExtend: () => {
        extendCalls.push({ id: hourly.id, payload: { extend_hours: 3 } });
      },
      onCancelExtend: () => {
        canceled += 1;
      },
    });

    const dialogHtml = renderToStaticMarkup(dialogTree);
    assert.match(dialogHtml, /role="dialog"/);
    assert.match(dialogHtml, /Extend Stay for HGR-EXT801\?/);
    assert.ok(dialogHtml.includes(EXTENSION_PAYMENT_DISCLOSURE));
    assert.match(
      dialogHtml,
      /Preview values are estimates based on the booking(?:&#x27;|')s original agreed rate\. The server response is authoritative\./
    );
    assert.ok(dialogHtml.includes(formatInr(1600)));
    assert.ok(dialogHtml.includes(formatInr(2400)));
    assert.ok(dialogHtml.includes(formatInr(4000)));

    const cancelBtn = collectElements(
      dialogTree,
      (el) =>
        el.type !== "div" &&
        typeof el.props.onClick === "function" &&
        getTextContent(el) === "Cancel"
    )[0];
    const confirmBtn = collectElements(
      dialogTree,
      (el) =>
        el.type !== "div" &&
        typeof el.props.onClick === "function" &&
        getTextContent(el) === "Confirm Extend Stay"
    )[0];
    (cancelBtn.props.onClick as () => void)();
    assert.equal(canceled, 1);
    assert.equal(extendCalls.length, 0);

    (confirmBtn.props.onClick as () => void)();
    assert.deepEqual(extendCalls, [{ id: 801, payload: { extend_hours: 3 } }]);

    // 4. Busy state disables Extend Stay & presets
    const busyHtml = renderToStaticMarkup(
      React.createElement(BookingExtensionPanel, {
        booking: hourly,
        busyBookingId: 801,
        onExtend: () => {},
      })
    );
    assert.match(busyHtml, /disabled=""[^>]*>.*Extending Stay\.\.\.<\/button>/);

    // 5. Backend financial_summary renders authoritative booking_total, paid_amount, refunded_amount, outstanding_balance
    const summary: BookingFinancialSummary = {
      booking_id: 801,
      booking_reference: "HGR-EXT801",
      booking_status: "checked_in",
      currency: "INR",
      booking_total: 4000,
      paid_amount: 1600,
      refunded_amount: 200,
      outstanding_balance: 2400,
    };
    const summaryHtml = renderToStaticMarkup(
      React.createElement(BookingExtensionPanel, {
        booking: hourly,
        onExtend: () => {},
        financialSummary: summary,
      })
    );
    assert.match(summaryHtml, /Authoritative Financial Summary \(HGR-EXT801\)/);
    assert.match(summaryHtml, /Booking Total/);
    assert.match(summaryHtml, /Paid Amount/);
    assert.match(summaryHtml, /Refunded Amount/);
    assert.match(summaryHtml, /Outstanding Balance/);
    assert.ok(summaryHtml.includes(formatInr(4000)));
    assert.ok(summaryHtml.includes(formatInr(1600)));
    assert.ok(summaryHtml.includes(formatInr(200)));
    assert.ok(summaryHtml.includes(formatInr(2400)));
    assert.ok(summaryHtml.includes(EXTENSION_PAYMENT_DISCLOSURE));
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
