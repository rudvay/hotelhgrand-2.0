import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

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

const { OperationsKpiGrid } = await import("../src/components/operations/OperationsKpiGrid.tsx");
const { RoomStatusStrip } = await import("../src/components/operations/RoomStatusStrip.tsx");
const { BranchComparisonTable } = await import("../src/components/operations/BranchComparisonTable.tsx");

test("OperationsKpiGrid renders Branch Manager 4-column KPI cards with accents, badges, and icons", () => {
  const html = renderToStaticMarkup(
    React.createElement(OperationsKpiGrid, {
      columns: 4,
      ariaLabel: "Branch KPIs",
      items: [
        {
          id: "occupancy",
          label: "Operational Occupancy",
          value: "75.0%",
          description: "15 of 20 active rooms occupied",
          accent: "navy",
          badgeLabel: "Live status",
          badgeTone: "positive",
          icon: React.createElement("span", { "data-testid": "kpi-icon" }, "icon"),
        },
        {
          id: "collections",
          label: "Today's Net Collections",
          value: "₹45,000.00",
          accent: "gold",
          badgeLabel: "Pending sync",
          badgeTone: "warning",
        },
        {
          id: "arrivals",
          label: "Expected Arrivals",
          value: 4,
          badgeLabel: "Today",
          badgeTone: "neutral",
        },
        {
          id: "departures",
          label: "Expected Departures",
          value: 2,
        },
      ],
    }),
  );

  assert.match(html, /class="ops-kpi-grid"/);
  assert.doesNotMatch(html, /ops-kpi-grid-3/);
  assert.match(html, /aria-label="Branch KPIs"/);
  assert.match(html, /ops-kpi-card ops-kpi-card-navy/);
  assert.match(html, /ops-kpi-card ops-kpi-card-gold/);
  assert.match(html, /ops-trend ops-trend-positive/);
  assert.match(html, /ops-trend ops-trend-warning/);
  assert.match(html, /ops-trend ops-trend-neutral/);
  assert.match(html, /Operational Occupancy/);
  assert.match(html, /75\.0%/);
  assert.match(html, /15 of 20 active rooms occupied/);
  assert.match(html, /₹45,000\.00/);
  assert.match(html, /data-testid="kpi-icon"/);
});

test("OperationsKpiGrid renders Owner 3-column layout and handles empty items", () => {
  const ownerHtml = renderToStaticMarkup(
    React.createElement(OperationsKpiGrid, {
      columns: 3,
      items: [
        { id: "rev", label: "Portfolio Collections", value: "₹1,20,000.00" },
        { id: "occ", label: "Portfolio Occupancy", value: "68.5%" },
        { id: "stay", label: "Active Stays", value: 19 },
      ],
    }),
  );

  assert.match(ownerHtml, /class="ops-kpi-grid ops-kpi-grid-3"/);
  assert.match(ownerHtml, /Portfolio Collections/);

  const emptyHtml = renderToStaticMarkup(
    React.createElement(OperationsKpiGrid, { items: [] }),
  );
  assert.equal(emptyHtml, "");
});

test("RoomStatusStrip renders all 5 operational statuses, active counts, and slot disclaimer", () => {
  const html = renderToStaticMarkup(
    React.createElement(RoomStatusStrip, {
      summary: {
        totalRooms: 22,
        activeRooms: 20,
        inactiveRooms: 2,
        available: 9,
        occupied: 6,
        cleaning: 3,
        maintenance: 1,
        out_of_service: 1,
      },
      action: React.createElement("button", { type: "button" }, "Open Rooms"),
    }),
  );

  assert.match(html, /Live Room Operational Status/);
  assert.match(html, /separate from hourly or full-day booking slot availability/i);
  assert.match(html, /20 active rooms/);
  assert.match(html, /2 inactive excluded/);
  assert.match(html, /Open Rooms/);

  for (const label of ["Available", "Occupied", "Cleaning", "Maintenance", "Out of Service"]) {
    assert.ok(html.includes(label), `Expected status label ${label}`);
  }
  assert.match(html, /ops-status-tile-available[\s\S]*?>9</);
  assert.match(html, /ops-status-tile-occupied[\s\S]*?>6</);
  assert.match(html, /ops-status-tile-cleaning[\s\S]*?>3</);
  assert.match(html, /ops-status-tile-maintenance[\s\S]*?>1</);
  assert.match(html, /ops-status-tile-out-of-service[\s\S]*?>1</);
});

test("RoomStatusStrip hides inactive-excluded badge when inactiveRooms is zero", () => {
  const html = renderToStaticMarkup(
    React.createElement(RoomStatusStrip, {
      summary: {
        totalRooms: 5,
        activeRooms: 5,
        inactiveRooms: 0,
        available: 5,
        occupied: 0,
        cleaning: 0,
        maintenance: 0,
        out_of_service: 0,
      },
    }),
  );

  assert.match(html, /5 active rooms/);
  assert.doesNotMatch(html, /inactive excluded/);
});

test("BranchComparisonTable renders desktop table, mobile cards, missing-metric dashes, and branch selection", () => {
  const html = renderToStaticMarkup(
    React.createElement(BranchComparisonTable, {
      selectedBranchId: 2,
      onSelectBranch: () => {},
      rows: [
        {
          branchId: 1,
          branchName: "Grand Mumbai",
          branchCode: "MUM-01",
          city: "Mumbai",
          activeRooms: 40,
          occupiedRooms: 30,
          occupancyPercent: 75,
          todayRevenue: 85000,
          bookingCount: 14,
        },
        {
          branchId: 2,
          branchName: "Grand Goa",
          branchCode: null,
          city: "Panaji",
          activeRooms: null,
          occupiedRooms: null,
          occupancyPercent: null,
          todayRevenue: null,
          bookingCount: null,
        },
      ],
    }),
  );

  assert.match(html, /class="ops-table-card ops-desktop-table-only"/);
  assert.match(html, /role="region" aria-label="Branch performance comparison table"/);
  assert.match(html, /<table class="ops-table ops-table-compact">/);
  assert.match(html, /<th scope="col">Branch<\/th>/);
  assert.match(html, /<th scope="row"[^>]*>/);
  assert.match(html, /Grand Mumbai/);
  assert.match(html, /MUM-01 · Mumbai/);
  assert.match(html, /75%/);
  assert.match(html, /₹85,000\.00/);
  assert.match(html, /Grand Goa/);
  assert.match(html, /Panaji/);
  assert.match(html, />—</);
  assert.match(html, /aria-pressed="false"[^>]*>Inspect<\/button>/);
  assert.match(html, /aria-pressed="true"[^>]*>Viewing<\/button>/);
  assert.match(html, /class="ops-mobile-list"/);
});

test("BranchComparisonTable renders loading, error, and empty states cleanly", () => {
  const loadingHtml = renderToStaticMarkup(
    React.createElement(BranchComparisonTable, { rows: [], loading: true }),
  );
  assert.match(loadingHtml, /Loading branch performance/);
  assert.doesNotMatch(loadingHtml, /<table/);

  const errorHtml = renderToStaticMarkup(
    React.createElement(BranchComparisonTable, {
      rows: [],
      error: "Branch summary unavailable",
      onRetry: () => {},
    }),
  );
  assert.match(errorHtml, /Unable to load branch comparison/);
  assert.match(errorHtml, /Branch summary unavailable/);
  assert.match(errorHtml, /Try again/);

  const emptyHtml = renderToStaticMarkup(
    React.createElement(BranchComparisonTable, { rows: [] }),
  );
  assert.match(emptyHtml, /No branches available/);
});
