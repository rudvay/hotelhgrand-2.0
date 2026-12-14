import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type { PublicBranch, RoomCategory, StaffBooking, StaffRoom } from "../src/types/api";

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

const { CategoryFormModal } = await import("../src/components/inventory/CategoryFormModal.tsx");
const { RoomDetailModal } = await import("../src/components/inventory/RoomDetailModal.tsx");
const { RoomFormModal } = await import("../src/components/inventory/RoomFormModal.tsx");
const { formatInr } = await import("../src/utils/format.ts");

const SAMPLE_BRANCH: PublicBranch = {
  id: 1,
  name: "HotelHGrand Vanasthalipuram",
  code: "HGR-HYD-01",
  address: "Temporary Dev Property, Vanasthalipuram",
  city: "Hyderabad",
  state: "Telangana",
  country: "India",
  postal_code: "500070",
  phone: "+91-40-40001001",
  email: "vanasthalipuram@hotelhgrand.in",
};

const UNPRICED_CATEGORY: RoomCategory = {
  id: 1,
  branch_id: 1,
  name: "Standard",
  description: "Temporary development room category",
  base_hourly_rate: null,
  base_full_day_rate: null,
  max_occupancy: 2,
  min_booking_hours: 1,
  is_active: true,
  created_at: null,
  updated_at: null,
};

const PRICED_CATEGORY: RoomCategory = {
  ...UNPRICED_CATEGORY,
  id: 2,
  name: "Deluxe",
  base_hourly_rate: 750,
  base_full_day_rate: 4500,
};

const UNPRICED_ROOM: StaffRoom = {
  id: 101,
  branch_id: 1,
  category_id: 1,
  room_number: "101",
  floor: 1,
  status: "available",
  is_active: true,
  is_ac: true,
  amenities: [],
  hourly_rate: null,
  full_day_rate: null,
  min_booking_hours: null,
  max_occupancy: null,
  effective_hourly_rate: null,
  effective_full_day_rate: null,
  effective_min_booking_hours: 1,
  effective_max_occupancy: 2,
  notes: null,
  created_at: null,
  updated_at: null,
  category: {
    id: 1,
    name: "Standard",
    description: UNPRICED_CATEGORY.description,
    max_occupancy: 2,
    min_booking_hours: 1,
    base_hourly_rate: null,
    base_full_day_rate: null,
  },
  branch: {
    id: 1,
    name: SAMPLE_BRANCH.name,
    code: SAMPLE_BRANCH.code,
    city: SAMPLE_BRANCH.city,
  },
};

const PRICED_ROOM: StaffRoom = {
  ...UNPRICED_ROOM,
  id: 102,
  category_id: 2,
  room_number: "102",
  effective_hourly_rate: 750,
  effective_full_day_rate: 4500,
  category: {
    id: 2,
    name: "Deluxe",
    description: PRICED_CATEGORY.description,
    max_occupancy: 2,
    min_booking_hours: 1,
    base_hourly_rate: 750,
    base_full_day_rate: 4500,
  },
};

test("RoomDetailModal and RoomFormModal show missing price labels without ₹0 fallback and preserve priced rooms", () => {
  const unpricedDetailHtml = renderToStaticMarkup(
    React.createElement(RoomDetailModal, {
      room: UNPRICED_ROOM,
      onClose: () => {},
      onEdit: () => {},
    })
  );
  assert.match(unpricedDetailHtml, /Price not configured/);
  assert.match(unpricedDetailHtml, /Not set/);
  assert.doesNotMatch(unpricedDetailHtml, /₹0(?:\.00)?(?!\d)/);

  const pricedDetailHtml = renderToStaticMarkup(
    React.createElement(RoomDetailModal, {
      room: PRICED_ROOM,
      onClose: () => {},
      onEdit: () => {},
    })
  );
  assert.ok(pricedDetailHtml.includes(formatInr(750)));
  assert.ok(pricedDetailHtml.includes(formatInr(4500)));

  const roomFormHtml = renderToStaticMarkup(
    React.createElement(RoomFormModal, {
      isOpen: true,
      room: UNPRICED_ROOM,
      branches: [SAMPLE_BRANCH],
      categories: [UNPRICED_CATEGORY, PRICED_CATEGORY],
      isOwner: true,
      fixedBranchId: null,
      defaultBranchId: 1,
      onClose: () => {},
      onSaved: () => {},
      onRequestNewCategory: () => {},
    })
  );
  assert.match(roomFormHtml, /Standard \(Price not configured\)/);
  assert.match(roomFormHtml, /Standard Category hourly rate is not configured/);
  assert.ok(roomFormHtml.includes(`Deluxe (${formatInr(750)}/hr · ${formatInr(4500)}/day)`));
  assert.doesNotMatch(roomFormHtml, /₹0(?:\.00)?(?!\d)/);

  const categoryModalHtml = renderToStaticMarkup(
    React.createElement(CategoryFormModal, {
      isOpen: true,
      category: UNPRICED_CATEGORY,
      branches: [SAMPLE_BRANCH],
      isOwner: true,
      fixedBranchId: null,
      defaultBranchId: 1,
      onClose: () => {},
      onSaved: () => {},
    })
  );
  assert.match(categoryModalHtml, /Base Hourly Rate \(INR, optional\)/);
  assert.match(categoryModalHtml, /Base Full-Day Rate \(INR, optional\)/);
  assert.doesNotMatch(categoryModalHtml, /₹0(?:\.00)?(?!\d)/);
});
