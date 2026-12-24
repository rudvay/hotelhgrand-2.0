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
import type { AuthUser, BranchManagerRecord, PublicBranch } from "../src/types/api";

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

const { clearStoredTokens, setStoredTokens } = await import("../src/services/api.ts");
const {
  createBranchManager,
  fetchBranchManager,
  fetchBranchManagers,
  updateBranchManager,
  updateBranchManagerStatus,
} = await import("../src/services/staffApi.ts");
const { AuthContext } = await import("../src/context/AuthContext.tsx");
const { ThemeProvider } = await import("../src/context/ThemeContext.tsx");
const { ProtectedRoute } = await import("../src/components/auth/ProtectedRoute.tsx");
const { Navbar, NavbarView, getNavItemsForRole } = await import("../src/components/layout/Navbar.tsx");
const { Footer } = await import("../src/components/layout/Footer.tsx");
const { StaffManagerTable } = await import("../src/components/staff/StaffManagerTable.tsx");
const { StaffManagerFormModalView } = await import("../src/components/staff/StaffManagerFormModal.tsx");
const { StaffManagerDetailModalView } = await import("../src/components/staff/StaffManagerDetailModal.tsx");
const { StaffStatusConfirmModal } = await import("../src/components/staff/StaffStatusConfirmModal.tsx");
const { StaffManagementView } = await import("../src/pages/StaffManagementPage.tsx");
const { evaluateRouteAccess, isOwnerRole, isStaffRole, OWNER_ROLES } = await import(
  "../src/utils/access.ts"
);
const {
  createInitialStaffManagerFormState,
  filterBranchManagers,
  formatManagerCreatedDate,
  summarizeStaffManagers,
  validateAndBuildStaffManagerPayload,
} = await import("../src/utils/staffManagement.ts");

function installMockStorage() {
  const storage = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    },
  };
  return storage;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const FOUR_BRANCHES: PublicBranch[] = [
  {
    id: 1,
    name: "HotelHGrand Vanasthalipuram",
    code: "HGR-HYD-01",
    address: "Plot 42",
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: "500070",
    phone: "+91-40-40001001",
    email: "hyd1@hotelhgrand.in",
  },
  {
    id: 2,
    name: "HotelHGrand LB Nagar",
    code: "HGR-HYD-02",
    address: "12 Ring Road",
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: "500074",
    phone: "+91-40-40001002",
    email: "hyd2@hotelhgrand.in",
  },
  {
    id: 3,
    name: "HotelHGrand Dilsukhnagar",
    code: "HGR-HYD-03",
    address: "88 Main Road",
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: "500060",
    phone: "+91-40-40001003",
    email: "hyd3@hotelhgrand.in",
  },
  {
    id: 4,
    name: "HotelHGrand Kothapet",
    code: "HGR-HYD-04",
    address: "19 Victoria Road",
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: "500035",
    phone: "+91-40-40001004",
    email: "hyd4@hotelhgrand.in",
  },
];

const OWNER_USER: AuthUser = {
  id: 1,
  full_name: "Srikanth Owner",
  email: "owner@hotelhgrand.in",
  phone: null,
  role: "owner",
  branch_id: null,
  is_active: true,
  created_at: "2026-11-01T10:00:00+00:00",
};

const MANAGER_USER: AuthUser = {
  id: 2,
  full_name: "Ananya Rao",
  email: "ananya.mgr@hotelhgrand.in",
  phone: "+91-9000000001",
  role: "branch_manager",
  branch_id: 1,
  is_active: true,
  created_at: "2026-11-15T09:30:00+00:00",
  branch: {
    id: 1,
    code: "HGR-HYD-01",
    name: "HotelHGrand Vanasthalipuram",
    city: "Hyderabad",
  },
};

const CUSTOMER_USER: AuthUser = {
  id: 99,
  full_name: "Guest User",
  email: "guest@example.com",
  phone: "+91-9876543210",
  role: "customer",
  branch_id: null,
  is_active: true,
  created_at: "2026-12-01T08:00:00+00:00",
};

const SAMPLE_MANAGERS: BranchManagerRecord[] = [
  {
    id: 10,
    full_name: "Ananya Rao",
    email: "ananya.mgr@hotelhgrand.in",
    phone: "+91-9000000001",
    role: "branch_manager",
    branch_id: 1,
    is_active: true,
    created_at: "2026-11-15T09:30:00+00:00",
    branch: {
      id: 1,
      code: "HGR-HYD-01",
      name: "HotelHGrand Vanasthalipuram",
      city: "Hyderabad",
      is_active: true,
    },
  },
  {
    id: 11,
    full_name: "Vikram Reddy",
    email: "vikram.mgr@hotelhgrand.in",
    phone: null,
    role: "branch_manager",
    branch_id: 2,
    is_active: false,
    created_at: "2026-11-20T12:15:00+00:00",
    branch: {
      id: 2,
      code: "HGR-HYD-02",
      name: "HotelHGrand LB Nagar",
      city: "Hyderabad",
      is_active: true,
    },
  },
];

function renderWithAuthContext(user: AuthUser | null, element: React.ReactElement, initialPath = "/") {
  const authValue = {
    user,
    loading: false,
    isStaff: isStaffRole(user),
    login: async () => user ?? OWNER_USER,
    logout: async () => undefined,
    refreshProfile: async () => undefined,
  };

  return renderToStaticMarkup(
    React.createElement(
      ThemeProvider,
      null,
      React.createElement(
        AuthContext.Provider,
        { value: authValue },
        React.createElement(MemoryRouter, { initialEntries: [initialPath] }, element)
      )
    )
  );
}

test("Owner-only navigation and /manage/staff route protection enforce role boundaries", () => {
  // App.tsx registers /manage/staff with OWNER_ROLES
  const appSource = fs.readFileSync(path.join(SRC_ROOT, "App.tsx"), "utf8");
  assert.match(appSource, /path="\/manage\/staff"/);
  assert.match(appSource, /allowedRoles=\{OWNER_ROLES\}/);

  // Nav items by role
  assert.deepEqual(
    getNavItemsForRole(false, false).map((item) => item.to),
    ["/", "/branches", "/categories"]
  );
  assert.deepEqual(
    getNavItemsForRole(true, false).map((item) => item.to),
    ["/", "/branches", "/categories", "/manage/operations", "/manage/rooms", "/manage/media"]
  );
  assert.deepEqual(
    getNavItemsForRole(true, true).map((item) => item.to),
    [
      "/",
      "/branches",
      "/categories",
      "/manage/operations",
      "/manage/rooms",
      "/manage/media",
      "/manage/branches",
      "/manage/staff",
      "/manage/expenses",
      "/manage/settings",
    ]
  );

  // Owner sees Staff Management link in Navbar (desktop + mobile)
  const ownerNavHtml = renderWithAuthContext(OWNER_USER, React.createElement(Navbar), "/manage/staff");
  assert.match(ownerNavHtml, /Staff Management/);
  assert.match(ownerNavHtml, /href="\/manage\/staff"/);

  const ownerMobileNavHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ["/manage/staff"] },
      React.createElement(NavbarView, {
        theme: "light",
        user: OWNER_USER,
        isStaff: true,
        isOwner: true,
        mobileOpen: true,
        onToggleTheme: () => undefined,
        onToggleMobile: () => undefined,
        onCloseMobile: () => undefined,
        onLogout: () => undefined,
      })
    )
  );
  assert.match(ownerMobileNavHtml, /id="mobile-navigation"/);
  assert.match(ownerMobileNavHtml, /Staff Management/);

  // Branch Manager does NOT see Staff Management in desktop or mobile nav
  const managerNavHtml = renderWithAuthContext(MANAGER_USER, React.createElement(Navbar), "/manage/operations");
  assert.doesNotMatch(managerNavHtml, /Staff Management/);
  assert.doesNotMatch(managerNavHtml, /\/manage\/staff/);

  // Footer stays strictly public
  const footerHtml = renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(Footer))
  );
  assert.doesNotMatch(footerHtml, /\/manage\/staff|\/owner\/login|\/manager\/login/i);

  // Route access decisions
  assert.equal(isOwnerRole(OWNER_USER), true);
  assert.equal(isOwnerRole(MANAGER_USER), false);
  assert.equal(evaluateRouteAccess(OWNER_USER, false, OWNER_ROLES), "authorized");
  assert.equal(evaluateRouteAccess(MANAGER_USER, false, OWNER_ROLES), "forbidden");
  assert.equal(evaluateRouteAccess(CUSTOMER_USER, false, OWNER_ROLES), "forbidden");
  assert.equal(evaluateRouteAccess(null, false, OWNER_ROLES), "unauthenticated");

  // ProtectedRoute allows Owner and blocks Branch Manager cleanly
  const ownerProtectedHtml = renderWithAuthContext(
    OWNER_USER,
    React.createElement(
      ProtectedRoute,
      { allowedRoles: OWNER_ROLES },
      React.createElement("div", null, "Staff Directory Content")
    ),
    "/manage/staff"
  );
  assert.match(ownerProtectedHtml, /Staff Directory Content/);

  const managerBlockedHtml = renderWithAuthContext(
    MANAGER_USER,
    React.createElement(
      ProtectedRoute,
      { allowedRoles: OWNER_ROLES },
      React.createElement("div", null, "Staff Directory Content")
    ),
    "/manage/staff"
  );
  assert.match(managerBlockedHtml, /Access Restricted/);
  assert.match(managerBlockedHtml, /branch_manager/);
  assert.doesNotMatch(managerBlockedHtml, /Staff Directory Content/);
  assert.doesNotMatch(managerBlockedHtml, /\/owner\/login/);
  assert.doesNotMatch(managerBlockedHtml, /\/manager\/login/);
});

test("StaffManagerTable renders manager list, branches, statuses, created date, and action buttons", () => {
  const html = renderToStaticMarkup(
    React.createElement(StaffManagerTable, {
      managers: SAMPLE_MANAGERS,
      branches: FOUR_BRANCHES,
      onViewDetails: () => undefined,
      onEdit: () => undefined,
      onRequestStatusToggle: () => undefined,
    })
  );

  assert.match(html, /Branch Managers/);
  assert.match(html, /2 managers/);
  assert.match(html, /Ananya Rao/);
  assert.match(html, /ananya\.mgr@hotelhgrand\.in/);
  assert.match(html, /HotelHGrand Vanasthalipuram/);
  assert.match(html, /HGR-HYD-01/);
  assert.match(html, /Vikram Reddy/);
  assert.match(html, /vikram\.mgr@hotelhgrand\.in/);
  assert.match(html, /HotelHGrand LB Nagar/);
  assert.match(html, /badge-success/);
  assert.match(html, /Active/);
  assert.match(html, /badge-danger/);
  assert.match(html, /Inactive/);
  assert.match(html, new RegExp(formatManagerCreatedDate(SAMPLE_MANAGERS[0].created_at)));
  assert.match(html, /Deactivate/);
  assert.match(html, /Activate/);
  assert.match(html, /Edit/);
  assert.match(html, /View/);
});

test("StaffManagerTable and StaffManagementView render loading, empty, and error states cleanly", () => {
  const loadingHtml = renderToStaticMarkup(
    React.createElement(StaffManagementView, {
      user: OWNER_USER,
      managers: [],
      branches: FOUR_BRANCHES,
      loading: true,
      error: null,
      searchQuery: "",
      branchFilter: "",
      statusFilter: "",
      feedbackBanner: null,
      busyManagerId: null,
      formModalOpen: false,
      editingManager: null,
      detailManager: null,
      confirmDeactivateManager: null,
      onSearchQueryChange: () => undefined,
      onBranchFilterChange: () => undefined,
      onStatusFilterChange: () => undefined,
      onResetFilters: () => undefined,
      onRefresh: () => undefined,
      onDismissBanner: () => undefined,
      onOpenCreate: () => undefined,
      onOpenEdit: () => undefined,
      onOpenDetail: () => undefined,
      onCloseFormModal: () => undefined,
      onFormSaved: () => undefined,
      onCloseDetailModal: () => undefined,
      onRequestStatusToggle: () => undefined,
      onConfirmDeactivate: () => undefined,
      onCancelDeactivate: () => undefined,
    })
  );
  assert.match(loadingHtml, /Staff Management/);
  assert.match(loadingHtml, /Loading branch managers\.\.\./);
  assert.match(loadingHtml, /Active Branch Coverage/);

  const errorHtml = renderToStaticMarkup(
    React.createElement(StaffManagerTable, {
      managers: [],
      branches: FOUR_BRANCHES,
      loading: false,
      error: "Failed to load branch managers.",
      onRetry: () => undefined,
      onViewDetails: () => undefined,
      onEdit: () => undefined,
      onRequestStatusToggle: () => undefined,
    })
  );
  assert.match(errorHtml, /Unable to load branch managers/);
  assert.match(errorHtml, /Failed to load branch managers\./);
  assert.match(errorHtml, /Try again/);

  const emptyInitialHtml = renderToStaticMarkup(
    React.createElement(StaffManagerTable, {
      managers: [],
      branches: FOUR_BRANCHES,
      loading: false,
      error: null,
      hasActiveFilters: false,
      onCreateClick: () => undefined,
      onViewDetails: () => undefined,
      onEdit: () => undefined,
      onRequestStatusToggle: () => undefined,
    })
  );
  assert.match(emptyInitialHtml, /No branch managers yet/);
  assert.match(emptyInitialHtml, /Add Branch Manager/);

  const emptyFilteredHtml = renderToStaticMarkup(
    React.createElement(StaffManagerTable, {
      managers: [],
      branches: FOUR_BRANCHES,
      loading: false,
      error: null,
      hasActiveFilters: true,
      onClearFilters: () => undefined,
      onViewDetails: () => undefined,
      onEdit: () => undefined,
      onRequestStatusToggle: () => undefined,
    })
  );
  assert.match(emptyFilteredHtml, /No matching branch managers/);
  assert.match(emptyFilteredHtml, /Clear filters/);
});

test("Create and Edit manager forms render branch options, validation errors, and build valid payloads", () => {
  const createFormState = createInitialStaffManagerFormState({
    manager: null,
    branches: FOUR_BRANCHES,
  });
  assert.equal(createFormState.branchId, "1");

  const createHtml = renderToStaticMarkup(
    React.createElement(StaffManagerFormModalView, {
      isOpen: true,
      mode: "create",
      manager: null,
      branches: FOUR_BRANCHES,
      form: createFormState,
      errors: { email: "Please provide a valid email address." },
      serverError: "An account with this email already exists.",
      submitting: false,
      showPassword: false,
      onChangeField: () => undefined,
      onToggleShowPassword: () => undefined,
      onSubmit: () => undefined,
      onClose: () => undefined,
    })
  );
  assert.match(createHtml, /Create Branch Manager/);
  assert.match(createHtml, /Initial Password/);
  assert.match(createHtml, /HotelHGrand Vanasthalipuram \(HGR-HYD-01\)/);
  assert.match(createHtml, /HotelHGrand LB Nagar \(HGR-HYD-02\)/);
  assert.match(createHtml, /HotelHGrand Dilsukhnagar \(HGR-HYD-03\)/);
  assert.match(createHtml, /HotelHGrand Kothapet \(HGR-HYD-04\)/);
  assert.match(createHtml, /Please provide a valid email address\./);
  assert.match(createHtml, /An account with this email already exists\./);

  const editFormState = createInitialStaffManagerFormState({
    manager: SAMPLE_MANAGERS[0],
    branches: FOUR_BRANCHES,
  });
  const editHtml = renderToStaticMarkup(
    React.createElement(StaffManagerFormModalView, {
      isOpen: true,
      mode: "edit",
      manager: SAMPLE_MANAGERS[0],
      branches: FOUR_BRANCHES,
      form: editFormState,
      errors: {},
      serverError: null,
      submitting: false,
      showPassword: false,
      onChangeField: () => undefined,
      onToggleShowPassword: () => undefined,
      onSubmit: () => undefined,
      onClose: () => undefined,
    })
  );
  assert.match(editHtml, /Update Ananya Rao/);
  assert.match(editHtml, /Save Changes/);
  assert.doesNotMatch(editHtml, /Initial Password/);

  // Validation logic checks
  const invalidCreate = validateAndBuildStaffManagerPayload(
    {
      fullName: " ",
      email: "bad-email",
      phone: "12",
      password: "short",
      branchId: "",
    },
    {
      mode: "create",
      availableBranchIds: FOUR_BRANCHES.map((b) => b.id),
    }
  );
  assert.equal(invalidCreate.ok, false);
  if (!invalidCreate.ok) {
    assert.ok(invalidCreate.errors.fullName);
    assert.ok(invalidCreate.errors.email);
    assert.ok(invalidCreate.errors.phone);
    assert.ok(invalidCreate.errors.password);
    assert.ok(invalidCreate.errors.branchId);
  }

  const validCreate = validateAndBuildStaffManagerPayload(
    {
      fullName: "  Karthik Varma  ",
      email: "  KARTHIK@HotelHGrand.in ",
      phone: "+91-9000000003",
      password: "StrongPassword!1",
      branchId: "3",
    },
    {
      mode: "create",
      availableBranchIds: FOUR_BRANCHES.map((b) => b.id),
    }
  );
  assert.equal(validCreate.ok, true);
  if (validCreate.ok) {
    assert.deepEqual(validCreate.createPayload, {
      full_name: "Karthik Varma",
      email: "karthik@hotelhgrand.in",
      phone: "+919000000003",
      password: "StrongPassword!1",
      branch_id: 3,
    });
  }

  // Country selector defaults to IN and accepts local Indian numbers + international numbers
  assert.equal(createFormState.phoneCountry, "IN");
  const validLocalCreate = validateAndBuildStaffManagerPayload(
    {
      fullName: "Meera Nair",
      email: "meera@hotelhgrand.in",
      phone: "90000 00004",
      phoneCountry: "IN",
      password: "StrongPassword!1",
      branchId: "3",
    },
    {
      mode: "create",
      availableBranchIds: FOUR_BRANCHES.map((b) => b.id),
    }
  );
  assert.equal(validLocalCreate.ok, true);
  if (validLocalCreate.ok) {
    assert.equal(validLocalCreate.createPayload?.phone, "+919000000004");
    assert.equal(validLocalCreate.createPayload?.phone_country, "IN");
  }

  // Edit mode rejects unchanged submission and emits minimal diff when reassigned
  const unchangedEdit = validateAndBuildStaffManagerPayload(editFormState, {
    mode: "edit",
    existingManager: SAMPLE_MANAGERS[0],
    availableBranchIds: FOUR_BRANCHES.map((b) => b.id),
  });
  assert.equal(unchangedEdit.ok, false);
  if (!unchangedEdit.ok) {
    assert.match(unchangedEdit.formError ?? "", /No changes detected/);
  }

  const reassignedEdit = validateAndBuildStaffManagerPayload(
    {
      ...editFormState,
      fullName: "Ananya Sharma",
      branchId: "4",
    },
    {
      mode: "edit",
      existingManager: SAMPLE_MANAGERS[0],
      availableBranchIds: FOUR_BRANCHES.map((b) => b.id),
    }
  );
  assert.equal(reassignedEdit.ok, true);
  if (reassignedEdit.ok) {
    assert.deepEqual(reassignedEdit.updatePayload, {
      full_name: "Ananya Sharma",
      branch_id: 4,
    });
  }
});

test("Deactivation confirmation modal and manager detail modal render accurately", () => {
  const confirmHtml = renderToStaticMarkup(
    React.createElement(StaffStatusConfirmModal, {
      manager: SAMPLE_MANAGERS[0],
      branches: FOUR_BRANCHES,
      submitting: false,
      error: null,
      onConfirm: () => undefined,
      onCancel: () => undefined,
    })
  );
  assert.match(confirmHtml, /role="alertdialog"/);
  assert.match(confirmHtml, /Deactivate Ananya Rao\?/);
  assert.match(confirmHtml, /ananya\.mgr@hotelhgrand\.in/);
  assert.match(confirmHtml, /HotelHGrand Vanasthalipuram/);
  assert.match(confirmHtml, /prevents refresh tokens from restoring their session/);
  assert.match(confirmHtml, /Confirm Deactivation/);
  assert.match(confirmHtml, /Cancel/);

  const detailHtml = renderToStaticMarkup(
    React.createElement(StaffManagerDetailModalView, {
      isOpen: true,
      manager: SAMPLE_MANAGERS[0],
      branches: FOUR_BRANCHES,
      loading: false,
      error: null,
      onClose: () => undefined,
      onEdit: () => undefined,
      onRequestStatusToggle: () => undefined,
    })
  );
  assert.match(detailHtml, /Branch Manager Profile/);
  assert.match(detailHtml, /Active Account/);
  assert.match(detailHtml, /Scoped strictly to HotelHGrand Vanasthalipuram/);
});

test("filterBranchManagers, summarizeStaffManagers, and staffApi send authorized requests", async () => {
  assert.equal(filterBranchManagers(SAMPLE_MANAGERS, { branchId: "2" }).length, 1);
  assert.equal(filterBranchManagers(SAMPLE_MANAGERS, { status: "active" }).length, 1);
  assert.equal(filterBranchManagers(SAMPLE_MANAGERS, { q: "vikram" })[0].id, 11);

  const summary = summarizeStaffManagers(SAMPLE_MANAGERS, FOUR_BRANCHES);
  assert.deepEqual(summary, {
    total: 2,
    active: 1,
    inactive: 1,
    coveredBranchesCount: 1,
    totalBranchesCount: 4,
  });

  installMockStorage();
  setStoredTokens({ access_token: "owner-jwt", refresh_token: "owner-refresh" });
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; authHeader: string | null; body?: unknown }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? "GET",
      authHeader: headers.get("Authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });

    if (url.endsWith("/auth/branch-managers") && (init?.method ?? "GET") === "GET") {
      return jsonResponse({ branch_managers: SAMPLE_MANAGERS });
    }
    if (url.endsWith("/auth/branch-managers/10") && (init?.method ?? "GET") === "GET") {
      return jsonResponse({ branch_manager: SAMPLE_MANAGERS[0] });
    }
    if (url.endsWith("/auth/branch-managers") && init?.method === "POST") {
      return jsonResponse({ message: "Created", user: SAMPLE_MANAGERS[0] }, 201);
    }
    if (url.endsWith("/auth/branch-managers/10") && init?.method === "PATCH") {
      return jsonResponse({ message: "Updated", branch_manager: SAMPLE_MANAGERS[0] });
    }
    if (url.endsWith("/auth/branch-managers/10/status") && init?.method === "PATCH") {
      return jsonResponse({
        message: "Deactivated",
        branch_manager: { ...SAMPLE_MANAGERS[0], is_active: false },
      });
    }
    return jsonResponse({ error: "not_found", message: "Not found" }, 404);
  }) as typeof fetch;

  try {
    const list = await fetchBranchManagers();
    assert.equal(list.length, 2);

    const single = await fetchBranchManager(10);
    assert.equal(single.id, 10);

    await createBranchManager({
      full_name: "Ananya Rao",
      email: "ananya.mgr@hotelhgrand.in",
      password: "StrongPassword!1",
      branch_id: 1,
    });

    await updateBranchManager(10, { branch_id: 3, full_name: "Ananya Updated" });
    const statusRes = await updateBranchManagerStatus(10, false);
    assert.equal(statusRes.branch_manager.is_active, false);

    assert.equal(calls.length, 5);
    for (const call of calls) {
      assert.equal(call.authHeader, "Bearer owner-jwt");
    }
    assert.equal(calls[2].method, "POST");
    assert.equal(calls[3].method, "PATCH");
    assert.deepEqual(calls[3].body, { branch_id: 3, full_name: "Ananya Updated" });
    assert.deepEqual(calls[4].body, { is_active: false });
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("StaffManagerTable and StaffManagerDetailModalView expose Reset Password action", async () => {
  const { StaffManagerDetailModalView } = await import("../src/components/staff/StaffManagerDetailModal.tsx");
  const tableHtml = renderToStaticMarkup(
    React.createElement(StaffManagerTable, {
      managers: SAMPLE_MANAGERS,
      branches: FOUR_BRANCHES,
      onViewDetails: () => undefined,
      onEdit: () => undefined,
      onRequestStatusToggle: () => undefined,
    })
  );
  assert.match(tableHtml, /Reset Password/);

  const detailHtml = renderToStaticMarkup(
    React.createElement(StaffManagerDetailModalView, {
      isOpen: true,
      manager: SAMPLE_MANAGERS[0],
      branches: FOUR_BRANCHES,
      onClose: () => undefined,
      onEdit: () => undefined,
      onRequestStatusToggle: () => undefined,
    })
  );
  assert.match(detailHtml, /Owner Password Reset/);
  assert.match(detailHtml, /Reset Password/);
});
