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
