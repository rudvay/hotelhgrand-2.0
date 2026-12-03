import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type { RoomStatus, StaffRoom } from "../src/types/api";
import type { ManualRoomStatusTarget } from "../src/utils/operations.ts";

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
  RoomStatusActionsPanel,
  RoomStatusActionsPanelView,
  filterRoomsByOperationalStatus,
} = await import("../src/components/operations/RoomStatusActionsPanel.tsx");
const { doesRoomStatusTransitionRequireConfirmation } = await import(
  "../src/utils/operations.ts"
);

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

function makeRoom(id: number, roomNumber: string, status: RoomStatus, floor: number | null = 1): StaffRoom {
  return {
    id,
    branch_id: 1,
    category_id: 10,
    room_number: roomNumber,
    floor,
    status,
    is_active: status !== "out_of_service",
    is_ac: true,
    amenities: ["Wi-Fi"],
    hourly_rate: null,
    full_day_rate: null,
    min_booking_hours: null,
    max_occupancy: null,
    effective_hourly_rate: 800,
    effective_full_day_rate: 4500,
    effective_min_booking_hours: 2,
    effective_max_occupancy: 2,
    notes: status === "cleaning" ? "Guest checked out" : null,
    created_at: null,
    updated_at: null,
    category: {
      id: 10,
      name: "Deluxe King",
      description: null,
      max_occupancy: 2,
      min_booking_hours: 2,
      base_hourly_rate: 800,
      base_full_day_rate: 4500,
    },
    branch: {
      id: 1,
      code: "HYD-01",
      name: "HotelHGrand Hyderabad",
      city: "Hyderabad",
    },
  };
}

const SAMPLE_ROOMS: StaffRoom[] = [
  makeRoom(1, "101", "available", 1),
  makeRoom(2, "102", "occupied", 1),
  makeRoom(3, "103", "cleaning", 2),
  makeRoom(4, "104", "maintenance", 2),
  makeRoom(5, "105", "out_of_service", 3),
];

test("RoomStatusActionsPanel renders all status filters, room details, desktop table, mobile cards, and no manual occupied option", () => {
  const html = renderToStaticMarkup(
    React.createElement(RoomStatusActionsPanel, {
      rooms: SAMPLE_ROOMS,
      busyRoomId: 3,
      successMessage: "Room 103 marked Available.",
      errorMessage: "Cannot mark Room 101 Out of Service due to upcoming booking.",
      onUpdateStatus: () => {},
    })
  );

  // Accessible status & error banners
  assert.match(html, /role="status"[^>]*>.*Room 103 marked Available\./);
  assert.match(
    html,
    /role="alert"[^>]*>.*Cannot mark Room 101 Out of Service due to upcoming booking\./
  );

  // All 6 status filters rendered with counts
  assert.match(html, /All Rooms.*\(5\)/);
  assert.match(html, /Available.*\(1\)/);
  assert.match(html, /Occupied.*\(1\)/);
  assert.match(html, /Cleaning.*\(1\)/);
  assert.match(html, /Maintenance.*\(1\)/);
  assert.match(html, /Out of Service.*\(1\)/);

  // Room details (number, category, floor, operational status) + desktop & mobile containers
  assert.match(html, /class="ops-table-card ops-desktop-table-only"/);
  assert.match(html, /role="region" aria-label="Room operational status actions table"/);
  assert.match(html, /class="ops-mobile-list"[^>]*aria-label="Room status action cards"/);
  assert.match(html, /Room 101/);
  assert.match(html, /Deluxe King/);
  assert.match(html, /Floor 2/);

  // Occupied room shows check-in/check-out lock copy; no select option sets occupied anywhere
  assert.match(html, /Managed by check-in \/ check-out/);
  assert.doesNotMatch(html, /<option value="occupied">/);

  // Busy room (id=3, cleaning) shows disabled Updating... button and disabled select/apply
  assert.match(html, /disabled=""[^>]*>.*Updating\.\.\./);
  assert.match(html, /aria-label="Select status for Room 103"[^>]*disabled=""/);

  // Non-busy editable rooms do not get disabled
  assert.match(html, /aria-label="Select status for Room 101"/);
  assert.doesNotMatch(html, /aria-label="Select status for Room 101"[^>]*disabled=""/);
});

test("filterRoomsByOperationalStatus filters rooms accurately across all 6 filter options", () => {
  assert.equal(filterRoomsByOperationalStatus(SAMPLE_ROOMS, "all").length, 5);
  assert.deepEqual(
    filterRoomsByOperationalStatus(SAMPLE_ROOMS, "available").map((r) => r.id),
    [1]
  );
  assert.deepEqual(
    filterRoomsByOperationalStatus(SAMPLE_ROOMS, "occupied").map((r) => r.id),
    [2]
  );
  assert.deepEqual(
    filterRoomsByOperationalStatus(SAMPLE_ROOMS, "cleaning").map((r) => r.id),
    [3]
  );
  assert.deepEqual(
    filterRoomsByOperationalStatus(SAMPLE_ROOMS, "maintenance").map((r) => r.id),
    [4]
  );
  assert.deepEqual(
    filterRoomsByOperationalStatus(SAMPLE_ROOMS, "out_of_service").map((r) => r.id),
    [5]
  );
});

test("RoomStatusActionsPanelView handles Complete Cleaning callback without notes, filter clicks, and confirmation requirements", () => {
  const updateCalls: Array<unknown[]> = [];
  const filterChanges: string[] = [];
  const requestedTransitions: Array<{ roomId: number; targetStatus: ManualRoomStatusTarget }> = [];
  const drafts: Array<{ roomId: number; status: ManualRoomStatusTarget }> = [];

  const tree = RoomStatusActionsPanelView({
    rooms: SAMPLE_ROOMS,
    activeFilter: "all",
    onFilterChange: (next) => filterChanges.push(next),
    draftStatusByRoom: { 1: "maintenance" },
    onDraftStatusChange: (roomId, status) => drafts.push({ roomId, status }),
    onRequestStatusTransition: (room, targetStatus) =>
      requestedTransitions.push({ roomId: room.id, targetStatus }),
    onUpdateStatus: (...args) => {
      updateCalls.push(args);
    },
    pendingConfirmation: null,
    confirmNotes: "",
    onConfirmNotesChange: () => {},
    onConfirmTransition: () => {},
    onCancelConfirmation: () => {},
  });

  // 1. Clicking "Cleaning (1)" filter button invokes onFilterChange("cleaning")
  const cleaningFilterBtn = collectElements(
    tree,
    (el) => typeof el.props.onClick === "function" && getTextContent(el).includes("Cleaning(1)")
  )[0];
  (cleaningFilterBtn.props.onClick as () => void)();
  assert.deepEqual(filterChanges, ["cleaning"]);

  // 2. Clicking "Complete Cleaning" on Room 103 calls onUpdateStatus(3, "available") with NO notes arg
  const completeBtn = collectElements(
    tree,
    (el) => typeof el.props.onClick === "function" && getTextContent(el).includes("Complete Cleaning")
  )[0];
  (completeBtn.props.onClick as () => void)();
  assert.equal(updateCalls.length, 1);
  assert.deepEqual(updateCalls[0], [3, "available"]);
  assert.equal(updateCalls[0].length, 2);

  // 3. Changing select on Room 101 updates draft status; clicking Apply triggers confirmation requirement check
  const select101 = collectElements(
    tree,
    (el) => el.props["aria-label"] === "Select status for Room 101"
  )[0];
  (select101.props.onChange as (e: { target: { value: string } }) => void)({
    target: { value: "out_of_service" },
  });
  assert.deepEqual(drafts, [{ roomId: 1, status: "out_of_service" }]);

  const applyButtons = collectElements(
    tree,
    (el) => typeof el.props.onClick === "function" && getTextContent(el) === "Apply"
  );
  // First Apply corresponds to Room 101 whose drafted status is "maintenance"
  (applyButtons[0].props.onClick as () => void)();
  assert.deepEqual(requestedTransitions, [{ roomId: 1, targetStatus: "maintenance" }]);
  assert.equal(doesRoomStatusTransitionRequireConfirmation("maintenance"), true);
  assert.equal(doesRoomStatusTransitionRequireConfirmation("out_of_service"), true);
});

test("RoomStatusActionsPanelView renders confirmation modal for maintenance/out_of_service and respects Cancel vs Confirm", () => {
  let confirmCalls = 0;
  let cancelCalls = 0;
  const noteChanges: string[] = [];

  const confirmTree = RoomStatusActionsPanelView({
    rooms: SAMPLE_ROOMS,
    activeFilter: "all",
    onFilterChange: () => {},
    draftStatusByRoom: {},
    onDraftStatusChange: () => {},
    onRequestStatusTransition: () => {},
    onUpdateStatus: () => {},
    pendingConfirmation: {
      room: SAMPLE_ROOMS[0],
      targetStatus: "out_of_service",
    },
    confirmNotes: "Plumbing repair",
    onConfirmNotesChange: (notes) => noteChanges.push(notes),
    onConfirmTransition: () => {
      confirmCalls += 1;
    },
    onCancelConfirmation: () => {
      cancelCalls += 1;
    },
  });

  const modalHtml = renderToStaticMarkup(confirmTree);
  assert.match(modalHtml, /role="dialog"/);
  assert.match(modalHtml, /Mark Room 101 as Out of Service\?/);
  assert.match(modalHtml, /This removes the room from sellable inventory/);
  assert.match(modalHtml, /Plumbing repair/);

  const confirmBtn = collectElements(
    confirmTree,
    (el) =>
      el.type !== "div" &&
      typeof el.props.onClick === "function" &&
      getTextContent(el).includes("Confirm Out of Service")
  )[0];
  const cancelBtn = collectElements(
    confirmTree,
    (el) =>
      el.type !== "div" &&
      typeof el.props.onClick === "function" &&
      getTextContent(el) === "Cancel"
  )[0];
  const notesBox = collectElements(confirmTree, (el) => el.type === "textarea")[0];

  (notesBox.props.onChange as (e: { target: { value: string } }) => void)({
    target: { value: "Electrical inspection" },
  });
  (cancelBtn.props.onClick as () => void)();
  (confirmBtn.props.onClick as () => void)();

  assert.deepEqual(noteChanges, ["Electrical inspection"]);
  assert.equal(cancelCalls, 1);
  assert.equal(confirmCalls, 1);
});

test("RoomStatusActionsPanel renders loading, error, and empty states cleanly", () => {
  const loadingHtml = renderToStaticMarkup(
    React.createElement(RoomStatusActionsPanel, {
      rooms: [],
      loading: true,
      onUpdateStatus: () => {},
    })
  );
  assert.match(loadingHtml, /Loading rooms for status actions\.\.\./);
  assert.doesNotMatch(loadingHtml, /<table/);

  let retryCount = 0;
  const errorTree = RoomStatusActionsPanelView({
    rooms: [],
    loading: false,
    error: "Rooms endpoint unreachable",
    onRetry: () => {
      retryCount += 1;
    },
    onUpdateStatus: () => {},
    activeFilter: "all",
    onFilterChange: () => {},
    draftStatusByRoom: {},
    onDraftStatusChange: () => {},
    onRequestStatusTransition: () => {},
    pendingConfirmation: null,
    confirmNotes: "",
    onConfirmNotesChange: () => {},
    onConfirmTransition: () => {},
    onCancelConfirmation: () => {},
  });
  const errorHtml = renderToStaticMarkup(errorTree);
  assert.match(errorHtml, /Unable to load rooms/);
  assert.match(errorHtml, /Rooms endpoint unreachable/);
  assert.match(errorHtml, /Try again/);

  const errorStateEl = collectElements(errorTree, (el) => typeof el.props.onRetry === "function")[0];
  (errorStateEl.props.onRetry as () => void)();
  assert.equal(retryCount, 1);

  const emptyHtml = renderToStaticMarkup(
    React.createElement(RoomStatusActionsPanel, {
      rooms: [],
      onUpdateStatus: () => {},
    })
  );
  assert.match(emptyHtml, /No rooms available/);

  const filteredEmptyHtml = renderToStaticMarkup(
    React.createElement(RoomStatusActionsPanel, {
      rooms: [makeRoom(1, "101", "available", 1)],
      initialFilter: "cleaning",
      onUpdateStatus: () => {},
    })
  );
  assert.match(filteredEmptyHtml, /No cleaning rooms/);
  assert.match(filteredEmptyHtml, /Show all rooms/);
});
