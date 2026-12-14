import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type { StaffBooking } from "../src/types/api";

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

const { BookingLifecycleActions } = await import(
  "../src/components/operations/BookingLifecycleActions.tsx"
);
const operationsApi = await import("../src/services/operationsApi.ts");
const operationsUtils = await import("../src/utils/operations.ts");

function makeCheckedInBooking(overrides: Partial<StaffBooking> = {}): StaffBooking {
  return {
    id: 801,
    booking_reference: "HGR-EXT801",
    branch_id: 1,
    room_id: 101,
    user_id: 50,
    booking_type: "hourly",
    booking_source: "online",
    status: "checked_in",
    check_in_at: "2026-12-03T10:00:00Z",
    check_out_at: "2026-12-03T12:00:00Z",
    actual_check_in_at: "2026-12-03T10:00:00Z",
    actual_check_out_at: null,
    guest_count: 2,
    duration_units: 2,
    unit_rate: 800,
    total_amount: 1600,
    special_requests: null,
    cancellation_reason: null,
    created_at: "2026-12-03T09:00:00Z",
    updated_at: "2026-12-03T10:00:00Z",
    room: {
      id: 101,
      room_number: "204",
      status: "occupied",
      is_ac: true,
      category_id: 5,
      category_name: "Standard",
    },
    customer: {
      id: 50,
      full_name: "Asha Rao",
      email: "asha@example.com",
      phone: "+919876543210",
    },
    ...overrides,
  };
}

test("Booking extension UI, API helper, and validation utilities are completely removed", () => {
  assert.equal(
    fs.existsSync(path.join(SRC_ROOT, "components/operations/BookingExtensionPanel.tsx")),
    false
  );
  assert.equal("extendBooking" in operationsApi, false);
  assert.equal("getAllowedExtensionUnits" in operationsUtils, false);
  assert.equal("getExtendBlockReason" in operationsUtils, false);
  assert.equal("canExtendBooking" in operationsUtils, false);
  assert.equal("validateBookingExtension" in operationsUtils, false);
  assert.equal("calculateExtendedBookingPreview" in operationsUtils, false);
});

test("BookingLifecycleActions renders Check Out without stay-extension controls for checked-in stays", () => {
  for (const booking of [
    makeCheckedInBooking({ booking_type: "hourly", duration_units: 2 }),
    makeCheckedInBooking({
      id: 802,
      booking_reference: "HGR-EXT802",
      booking_type: "full_day",
      duration_units: 1,
      check_out_at: "2026-12-04T10:00:00Z",
    }),
  ]) {
    const html = renderToStaticMarkup(
      React.createElement(BookingLifecycleActions, {
        booking,
        onCheckIn: () => {},
        onCheckOut: () => {},
      })
    );
    assert.match(html, />.*Check Out<\/button>/);
    assert.doesNotMatch(
      html,
      /Extend Active Stay|Extend Checked-In Stay|Extend Stay|Extending Stay|Confirm Extend Stay|Extension (?:Hours|Days)/i
    );
  }
});
