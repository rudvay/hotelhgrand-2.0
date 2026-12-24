import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import ts from "typescript";
import type { AuthUser } from "../src/types/api";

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

const { ApiError, clearStoredTokens, getStoredTokens } = await import("../src/services/api.ts");
const { loginWithCredentials } = await import("../src/services/authApi.ts");
const authApiModule = await import("../src/services/authApi.ts");
const { AuthContext } = await import("../src/context/AuthContext.tsx");
const { ThemeProvider } = await import("../src/context/ThemeContext.tsx");
const { ProtectedRoute } = await import("../src/components/auth/ProtectedRoute.tsx");
const { Navbar, NavbarView, getNavItemsForRole } = await import("../src/components/layout/Navbar.tsx");
const { Footer } = await import("../src/components/layout/Footer.tsx");
const { ManagerLoginPage, OwnerLoginPage, resolvePortalPostLoginPath } = await import(
  "../src/pages/LoginPage.tsx"
);
const { NotFoundPage } = await import("../src/pages/NotFoundPage.tsx");
const { evaluateRouteAccess, isStaffRole, STAFF_ROLES } = await import("../src/utils/access.ts");
const {
  validateContactEmail,
  validateContactFullName,
  validateContactPhone,
  validateStaffLoginForm,
} = await import("../src/utils/authValidation.ts");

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

const OWNER_USER: AuthUser = {
  id: 1,
  full_name: "Srikanth",
  email: "owner@hotelhgrand.in",
  phone: null,
  role: "owner",
  branch_id: null,
  is_active: true,
  created_at: null,
};

const MANAGER_USER: AuthUser = {
  id: 2,
  full_name: "HYD Manager",
  email: "hyd.manager@hotelhgrand.in",
  phone: "+91-40-40001001",
  role: "branch_manager",
  branch_id: 1,
  is_active: true,
  created_at: null,
  branch: {
    id: 1,
    code: "HGR-HYD-01",
    name: "HotelHGrand Vanasthalipuram",
    city: "Hyderabad",
  },
};

const UNASSIGNED_MANAGER_USER: AuthUser = {
  ...MANAGER_USER,
  id: 3,
  branch_id: null,
  branch: undefined,
};

const CUSTOMER_USER: AuthUser = {
  id: 301,
  full_name: "Guest User",
  email: "guest@example.com",
  phone: "+91 98765 43210",
  role: "customer",
  branch_id: null,
  is_active: true,
  created_at: null,
};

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

test("Public desktop and mobile navigation contain zero login/register links", () => {
  // Desktop navigation when unauthenticated
  const desktopGuestHtml = renderWithAuthContext(null, React.createElement(Navbar), "/");
  assert.match(desktopGuestHtml, /href="\/"/);
  assert.match(desktopGuestHtml, /href="\/#about"/);
  assert.match(desktopGuestHtml, /href="\/categories"/);
  assert.match(desktopGuestHtml, /href="\/#facilities"/);
  assert.match(desktopGuestHtml, /href="\/#gallery"/);
  assert.match(desktopGuestHtml, /href="\/#contact"/);
  for (const forbidden of [
    /Owner Portal/i,
    /Owner Sign In/i,
    /Manager Sign In/i,
    /Staff Sign In/i,
    /Customer Sign In/i,
    /Customer Register/i,
    /\/owner\/login/,
    /\/manager\/login/,
    /\/customer\/login/,
    /\/register/,
    /\/login/,
    /\/manage\/operations/,
    /\/manage\/rooms/,
  ]) {
    assert.doesNotMatch(desktopGuestHtml, forbidden);
  }

  // Mobile expanded drawer when unauthenticated
  const mobileGuestHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ["/"] },
      React.createElement(NavbarView, {
        theme: "light",
        user: null,
        isStaff: false,
        mobileOpen: true,
        onToggleTheme: () => undefined,
        onToggleMobile: () => undefined,
        onCloseMobile: () => undefined,
        onLogout: () => undefined,
      })
    )
  );
  assert.match(mobileGuestHtml, /id="mobile-navigation"/);
  assert.match(mobileGuestHtml, /Facilities/);
  assert.match(mobileGuestHtml, /Room Categories/);
  for (const forbidden of [
    /Owner/i,
    /Manager/i,
    /Staff/i,
    /Sign In/i,
    /Register/i,
    /\/owner\/login/,
    /\/manager\/login/,
    /\/login/,
    /\/manage\//,
  ]) {
    assert.doesNotMatch(mobileGuestHtml, forbidden);
  }

  // Footer contains only public navigation
  const footerHtml = renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(Footer))
  );
  assert.doesNotMatch(footerHtml, /login|register|owner|manager/i);
});

test("/owner/login and /manager/login render distinct portals without exposing cross-links", () => {
  const ownerPortalHtml = renderWithAuthContext(
    null,
    React.createElement(OwnerLoginPage),
    "/owner/login"
  );
  assert.match(ownerPortalHtml, /Owner Portal Sign In/);
  assert.match(ownerPortalHtml, /Executive Access/);
  assert.match(ownerPortalHtml, /Sign In as Owner/);
  assert.doesNotMatch(ownerPortalHtml, /Branch Manager Sign In/);
  assert.doesNotMatch(ownerPortalHtml, /\/manager\/login/);
  assert.doesNotMatch(ownerPortalHtml, /\/register/);
  assert.doesNotMatch(ownerPortalHtml, /\/customer\/login/);

  const managerPortalHtml = renderWithAuthContext(
    null,
    React.createElement(ManagerLoginPage),
    "/manager/login"
  );
  assert.match(managerPortalHtml, /Branch Manager Sign In/);
  assert.match(managerPortalHtml, /Branch Operations/);
  assert.match(managerPortalHtml, /Sign In as Branch Manager/);
  assert.doesNotMatch(managerPortalHtml, /Owner Portal Sign In/);
  assert.doesNotMatch(managerPortalHtml, /\/owner\/login/);
  assert.doesNotMatch(managerPortalHtml, /\/register/);
  assert.doesNotMatch(managerPortalHtml, /\/customer\/login/);
});

test("loginWithCredentials sends expected_role per portal and never stores tokens on wrong-role error", async () => {
  installMockStorage();
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    requests.push({ url, body });

    if (body.expected_role === "owner" && body.email === "owner@hotelhgrand.in") {
      return jsonResponse({
        access_token: "owner-access",
        refresh_token: "owner-refresh",
        token_type: "Bearer",
        user: OWNER_USER,
      });
    }
    if (body.expected_role === "branch_manager" && body.email === "hyd.manager@hotelhgrand.in") {
      return jsonResponse({
        access_token: "mgr-access",
        refresh_token: "mgr-refresh",
        token_type: "Bearer",
        user: MANAGER_USER,
      });
    }
    return jsonResponse(
      {
        error: "forbidden_role",
        message: "You do not have permission to sign in through this portal.",
      },
      403
    );
  }) as typeof fetch;

  try {
    // Owner login sends expected_role="owner"
    const ownerResp = await loginWithCredentials("owner@hotelhgrand.in", "OwnerSecret1!", "owner");
    assert.equal(ownerResp.user.role, "owner");
    assert.equal(requests[0].body.expected_role, "owner");
    assert.equal(getStoredTokens()?.access_token, "owner-access");

    clearStoredTokens();

    // Manager login sends expected_role="branch_manager"
    const mgrResp = await loginWithCredentials(
      "hyd.manager@hotelhgrand.in",
      "MgrSecret1!",
      "branch_manager"
    );
    assert.equal(mgrResp.user.role, "branch_manager");
    assert.equal(mgrResp.user.branch_id, 1);
    assert.equal(requests[1].body.expected_role, "branch_manager");
    assert.equal(getStoredTokens()?.access_token, "mgr-access");

    clearStoredTokens();

    // Wrong-role rejection displays safe error and leaves localStorage empty
    await assert.rejects(
      () => loginWithCredentials("owner@hotelhgrand.in", "OwnerSecret1!", "branch_manager"),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 403 &&
        err.code === "forbidden_role" &&
        /do not have permission/i.test(err.message)
    );
    assert.equal(requests[2].body.expected_role, "branch_manager");
    assert.equal(getStoredTokens(), null);

    await assert.rejects(
      () => loginWithCredentials("hyd.manager@hotelhgrand.in", "MgrSecret1!", "owner"),
      (err: unknown) => err instanceof ApiError && err.status === 403
    );
    assert.equal(getStoredTokens(), null);
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("Authenticated wrong-portal visits are denied and valid portal logins route to /manage/operations", () => {
  // Redirect targets after valid login
  assert.equal(resolvePortalPostLoginPath(OWNER_USER, "owner"), "/manage/operations");
  assert.equal(
    resolvePortalPostLoginPath(OWNER_USER, "owner", "/manage/rooms"),
    "/manage/rooms"
  );
  assert.equal(resolvePortalPostLoginPath(MANAGER_USER, "branch_manager"), "/manage/operations");
  assert.equal(resolvePortalPostLoginPath(OWNER_USER, "branch_manager"), null);
  assert.equal(resolvePortalPostLoginPath(MANAGER_USER, "owner"), null);
  assert.equal(resolvePortalPostLoginPath(CUSTOMER_USER, "owner"), null);
  assert.equal(resolvePortalPostLoginPath(CUSTOMER_USER, "branch_manager"), null);
  assert.equal(resolvePortalPostLoginPath(UNASSIGNED_MANAGER_USER, "branch_manager"), null);

  // Manager visiting /owner/login gets Portal Access Denied (no redirect to operations)
  const managerOnOwnerPortal = renderWithAuthContext(
    MANAGER_USER,
    React.createElement(OwnerLoginPage),
    "/owner/login"
  );
  assert.match(managerOnOwnerPortal, /Portal Access Denied/);
  assert.match(managerOnOwnerPortal, /restricted to authorized Owner accounts/);
  assert.doesNotMatch(managerOnOwnerPortal, /\/manager\/login/);

  // Owner visiting /manager/login gets Portal Access Denied
  const ownerOnManagerPortal = renderWithAuthContext(
    OWNER_USER,
    React.createElement(ManagerLoginPage),
    "/manager/login"
  );
  assert.match(ownerOnManagerPortal, /Portal Access Denied/);
  assert.match(ownerOnManagerPortal, /restricted to authorized Branch Manager accounts/);
  assert.doesNotMatch(ownerOnManagerPortal, /\/owner\/login/);

  // Owner visiting /owner/login redirects (suppresses login form on SSR)
  const validOwnerOnPortal = renderWithAuthContext(
    OWNER_USER,
    React.createElement(OwnerLoginPage),
    "/owner/login"
  );
  assert.equal(validOwnerOnPortal, "");
});

test("Customer registration and login routes/UI are removed while staff routes remain protected cleanly", () => {
  const appSource = fs.readFileSync(path.join(SRC_ROOT, "App.tsx"), "utf8");
  assert.doesNotMatch(appSource, /\/register/);
  assert.doesNotMatch(appSource, /\/customer\/login/);
  assert.doesNotMatch(appSource, /path="\/login"/);
  assert.match(appSource, /path="\/owner\/login"/);
  assert.match(appSource, /path="\/manager\/login"/);
  assert.equal(fs.existsSync(path.join(SRC_ROOT, "pages/CustomerRegisterPage.tsx")), false);
  assert.equal("registerCustomer" in authApiModule, false);

  // Visiting retired URLs falls through to NotFoundPage
  const appRoutesMarkup = (routePath: string) =>
    renderWithAuthContext(
      null,
      React.createElement(
        Routes,
        null,
        React.createElement(Route, { path: "/owner/login", element: React.createElement(OwnerLoginPage) }),
        React.createElement(Route, { path: "/manager/login", element: React.createElement(ManagerLoginPage) }),
        React.createElement(Route, { path: "*", element: React.createElement(NotFoundPage) })
      ),
      routePath
    );

  assert.match(appRoutesMarkup("/register"), /Page not found/);
  assert.match(appRoutesMarkup("/customer/login"), /Page not found/);
  assert.match(appRoutesMarkup("/login"), /Page not found/);

  // Unauthenticated access to /manage/operations shows neutral Access Restricted without exposing private portal links
  const unauthOpsHtml = renderWithAuthContext(
    null,
    React.createElement(
      ProtectedRoute,
      { allowedRoles: STAFF_ROLES },
      React.createElement("div", null, "Operations Secret")
    ),
    "/manage/operations"
  );
  assert.match(unauthOpsHtml, /Access Restricted/);
  assert.doesNotMatch(unauthOpsHtml, /Operations Secret/);
  assert.doesNotMatch(unauthOpsHtml, /\/owner\/login/);
  assert.doesNotMatch(unauthOpsHtml, /\/manager\/login/);
  assert.doesNotMatch(unauthOpsHtml, /\/login/);

  // Customer role on /manage/rooms is denied
  assert.equal(evaluateRouteAccess(CUSTOMER_USER, false, STAFF_ROLES), "forbidden");
  const customerOpsHtml = renderWithAuthContext(
    CUSTOMER_USER,
    React.createElement(
      ProtectedRoute,
      { allowedRoles: STAFF_ROLES },
      React.createElement("div", null, "Operations Secret")
    ),
    "/manage/rooms"
  );
  assert.match(customerOpsHtml, /Access Restricted/);
  assert.doesNotMatch(customerOpsHtml, /Operations Secret/);

  // Staff role keeps full desktop/mobile Operations + Manage Rooms + Media nav and branch badge
  assert.deepEqual(
    getNavItemsForRole(true).map((item) => item.to),
    ["/", "/branches", "/categories", "/manage/operations", "/manage/rooms", "/manage/media"]
  );
  const staffNavHtml = renderWithAuthContext(
    MANAGER_USER,
    React.createElement(Navbar),
    "/manage/operations"
  );
  assert.match(staffNavHtml, /Operations/);
  assert.match(staffNavHtml, /Manage Rooms/);
  assert.match(staffNavHtml, /Manager · HGR-HYD-01/);
  assert.match(staffNavHtml, /Sign out/);
});

test("Retained validation utilities support staff login and reusable guest contact rules", () => {
  const badLogin = validateStaffLoginForm("invalid", "");
  assert.equal(badLogin.ok, false);
  if (!badLogin.ok) {
    assert.equal(badLogin.fieldErrors.email, "Please provide a valid email address.");
    assert.equal(badLogin.fieldErrors.password, "Password is required.");
  }

  const goodLogin = validateStaffLoginForm("  Owner@HotelHGrand.in ", "Secret!123");
  assert.deepEqual(goodLogin, {
    ok: true,
    email: "owner@hotelhgrand.in",
    password: "Secret!123",
  });

  // Reusable guest contact rules retained cleanly
  assert.equal(validateContactFullName("  Aarav Sharma ").value, "Aarav Sharma");
  assert.equal(validateContactFullName("").error, "Full name is required.");
  assert.equal(validateContactEmail("  Guest@Example.COM ").value, "guest@example.com");
  assert.equal(validateContactPhone("+91 98765 43210").e164, "+919876543210");
  assert.equal(validateContactPhone("9876543210", "IN").e164, "+919876543210");
  assert.match(validateContactPhone("0919876543210", "IN").error ?? "", /\+91/);
  assert.match(validateContactPhone("091 98765 43210", "IN").error ?? "", /\+91/);
  assert.match(validateContactPhone("091-98765-43210", "IN").error ?? "", /\+91/);
  assert.match(validateContactPhone("091 (98765) 43210", "IN").error ?? "", /\+91/);
  assert.equal(validateContactPhone("+91 (98765) 43210").e164, "+919876543210");
  assert.equal(validateContactPhone("020 7946 0958", "GB").e164, "+442079460958");
  assert.equal(validateContactPhone("4155550100", "US").e164, "+14155550100");
  assert.match(validateContactPhone("9876543210").error ?? "", /country/i);
  assert.equal(validateContactPhone("123").error, "Please provide a valid phone number.");
});

test("Per-session token storage isolates simultaneous Owner and Manager tabs", async () => {
  const { setStoredTokens } = await import("../src/services/api.ts");
  const tab1Session = new Map<string, string>();
  const sharedLocal = new Map<string, string>();
  const mkStorage = (map: Map<string, string>): Storage => ({
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  });

  // Tab 1 (Owner) writes to sessionStorage; shared localStorage across tabs stays clean
  (globalThis as unknown as { window?: unknown }).window = {
    sessionStorage: mkStorage(tab1Session),
    localStorage: mkStorage(sharedLocal),
  };
  setStoredTokens({ access_token: "owner-tab-access", refresh_token: "owner-tab-refresh" });
  assert.equal(sharedLocal.size, 0);
  assert.equal(getStoredTokens()?.access_token, "owner-tab-access");

  // Tab 2 (Manager) has its own sessionStorage and clears on logout without touching Tab 1
  const tab2Session = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    sessionStorage: mkStorage(tab2Session),
    localStorage: mkStorage(sharedLocal),
  };
  setStoredTokens({ access_token: "mgr-tab-access", refresh_token: "mgr-tab-refresh" });
  assert.equal(getStoredTokens()?.access_token, "mgr-tab-access");
  clearStoredTokens();
  assert.equal(getStoredTokens(), null);

  // Switch back to Tab 1 -> Owner token remains completely intact
  (globalThis as unknown as { window?: unknown }).window = {
    sessionStorage: mkStorage(tab1Session),
    localStorage: mkStorage(sharedLocal),
  };
  assert.equal(getStoredTokens()?.access_token, "owner-tab-access");
});
