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
import type { AuthUser, OwnerSettingsData } from "../src/types/api";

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

const { clearStoredTokens, getStoredTokens, setStoredTokens } = await import("../src/services/api.ts");
const {
  cancelOwnerEmailChange,
  changeOwnerPassword,
  fetchOwnerSettings,
  requestOwnerEmailChange,
  updateOwnerProfile,
  verifyOwnerEmailChange,
} = await import("../src/services/ownerSettingsApi.ts");
const { AuthContext } = await import("../src/context/AuthContext.tsx");
const { ThemeProvider } = await import("../src/context/ThemeContext.tsx");
const { ProtectedRoute } = await import("../src/components/auth/ProtectedRoute.tsx");
const { Navbar, getNavItemsForRole } = await import("../src/components/layout/Navbar.tsx");
const { OwnerSettingsView } = await import("../src/pages/OwnerSettingsPage.tsx");
const { isStaffRole, OWNER_ROLES } = await import("../src/utils/access.ts");
const {
  validateOwnerEmailChangeForm,
  validateOwnerPasswordChangeForm,
  validateOwnerProfileForm,
} = await import("../src/utils/ownerSettings.ts");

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

const SAMPLE_SETTINGS: OwnerSettingsData = {
  user: OWNER_USER,
  pending_email: null,
  pending_email_expires_at: null,
  email_delivery_configured: false,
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

test("Owner navigation visibility and /manage/settings route protection enforce Owner-only access", () => {
  const appSource = fs.readFileSync(path.join(SRC_ROOT, "App.tsx"), "utf8");
  assert.match(appSource, /path="\/manage\/settings"/);
  assert.match(appSource, /allowedRoles=\{OWNER_ROLES\}/);

  assert.ok(
    getNavItemsForRole(true, true).some(
      (item) => item.to === "/manage/settings" && item.label === "Account Settings"
    )
  );
  assert.equal(
    getNavItemsForRole(true, false).some((item) => item.to === "/manage/settings"),
    false
  );

  // Navbar displays Owner's name (Srikanth) and Account Settings link only for Owner
  const ownerNavHtml = renderWithAuthContext(OWNER_USER, React.createElement(Navbar), "/manage/settings");
  assert.match(ownerNavHtml, /Account Settings/);
  assert.match(ownerNavHtml, /href="\/manage\/settings"/);
  assert.match(ownerNavHtml, /Owner · Srikanth/);

  const managerNavHtml = renderWithAuthContext(MANAGER_USER, React.createElement(Navbar), "/manage/operations");
  assert.doesNotMatch(managerNavHtml, /Account Settings/);
  assert.doesNotMatch(managerNavHtml, /\/manage\/settings/);

  const guestNavHtml = renderWithAuthContext(null, React.createElement(Navbar), "/");
  assert.doesNotMatch(guestNavHtml, /Account Settings/);

  // Branch Manager visiting /manage/settings gets Access Restricted
  const blockedHtml = renderWithAuthContext(
    MANAGER_USER,
    React.createElement(
      ProtectedRoute,
      { allowedRoles: OWNER_ROLES },
      React.createElement("div", null, "Owner Settings Content")
    ),
    "/manage/settings"
  );
  assert.match(blockedHtml, /Access Restricted/);
  assert.doesNotMatch(blockedHtml, /Owner Settings Content/);
});

test("Owner settings validation enforces name, email, current password, and password policy", () => {
  // Profile validation
  const emptyName = validateOwnerProfileForm("   ", "Srikanth");
  assert.equal(emptyName.ok, false);
  const unchangedName = validateOwnerProfileForm("Srikanth", "Srikanth");
  assert.equal(unchangedName.ok, false);
  const validName = validateOwnerProfileForm("  Srikanth Reddy ", "Srikanth");
  assert.deepEqual(validName, { ok: true, fullName: "Srikanth Reddy" });

  // Email change validation
  const sameEmail = validateOwnerEmailChangeForm("owner@hotelhgrand.in", "OwnerPassword!123", "owner@hotelhgrand.in");
  assert.equal(sameEmail.ok, false);
  const missingPwEmail = validateOwnerEmailChangeForm("new@hotelhgrand.in", "", "owner@hotelhgrand.in");
  assert.equal(missingPwEmail.ok, false);
  const validEmail = validateOwnerEmailChangeForm("  NEW@HotelHGrand.in ", "OwnerPassword!123", "owner@hotelhgrand.in");
  assert.deepEqual(validEmail, {
    ok: true,
    newEmail: "new@hotelhgrand.in",
    currentPassword: "OwnerPassword!123",
  });

  // Password validation
  const mismatchPw = validateOwnerPasswordChangeForm("OldPass!123", "NewPass!1234", "Different!1234");
  assert.equal(mismatchPw.ok, false);
  if (!mismatchPw.ok) {
    assert.match(mismatchPw.errors.confirmPassword ?? "", /do not match/);
  }
  const shortPw = validateOwnerPasswordChangeForm("OldPass!123", "short", "short");
  assert.equal(shortPw.ok, false);
  const validPw = validateOwnerPasswordChangeForm("OldPass!123", "NewStrong!1234", "NewStrong!1234");
  assert.equal(validPw.ok, true);
});

test("OwnerSettingsView renders profile, email provider dependency warning, pending verification, and confirmation modal", () => {
  const baseProps = {
    user: OWNER_USER,
    settings: SAMPLE_SETTINGS,
    loading: false,
    error: null,
    fullNameInput: "Srikanth",
    profileErrors: {},
    profileFeedback: { type: "success" as const, message: "Owner profile updated successfully." },
    savingProfile: false,
    newEmailInput: "",
    emailCurrentPasswordInput: "",
    showEmailPassword: false,
    emailErrors: {},
    emailFeedback: null,
    submittingEmail: false,
    verificationTokenInput: "",
    verifyingEmail: false,
    currentPasswordInput: "",
    newPasswordInput: "",
    confirmPasswordInput: "",
    showCurrentPassword: false,
    showNewPassword: false,
    showConfirmPassword: false,
    passwordErrors: {},
    passwordFeedback: { type: "error" as const, message: "Current password is incorrect." },
    submittingPassword: false,
    passwordConfirmModalOpen: false,
    onRetry: () => undefined,
    onFullNameChange: () => undefined,
    onSubmitProfile: () => undefined,
    onNewEmailChange: () => undefined,
    onEmailCurrentPasswordChange: () => undefined,
    onToggleEmailPassword: () => undefined,
    onSubmitEmailChange: () => undefined,
    onVerificationTokenChange: () => undefined,
    onSubmitVerifyEmail: () => undefined,
    onCancelPendingEmail: () => undefined,
    onCurrentPasswordChange: () => undefined,
    onNewPasswordChange: () => undefined,
    onConfirmPasswordChange: () => undefined,
    onToggleCurrentPassword: () => undefined,
    onToggleNewPassword: () => undefined,
    onToggleConfirmPassword: () => undefined,
    onSubmitPasswordRequest: () => undefined,
    onConfirmPasswordChangeSubmit: () => undefined,
    onCancelPasswordConfirm: () => undefined,
  };

  const html = renderToStaticMarkup(React.createElement(OwnerSettingsView, baseProps));
  assert.match(html, /Owner Account Settings/);
  assert.match(html, /Owner Full Name/);
  assert.match(html, /value="Srikanth"/);
  assert.match(html, /Owner profile updated successfully\./);
  assert.match(html, /Email delivery provider is not configured/);
  assert.match(html, /Current password is incorrect\./);
  assert.match(html, /New Password/);
  assert.match(html, /Confirm New Password/);

  // Pending email + confirmation modal rendering
  const pendingAndModalHtml = renderToStaticMarkup(
    React.createElement(OwnerSettingsView, {
      ...baseProps,
      settings: {
        ...SAMPLE_SETTINGS,
        email_delivery_configured: true,
        pending_email: "sri.new@hotelhgrand.in",
      },
      passwordConfirmModalOpen: true,
    })
  );
  assert.match(pendingAndModalHtml, /Pending verification for/);
  assert.match(pendingAndModalHtml, /sri\.new@hotelhgrand\.in/);
  assert.match(pendingAndModalHtml, /Verify &amp; Activate Email/);
  assert.match(pendingAndModalHtml, /role="alertdialog"/);
  assert.match(pendingAndModalHtml, /Update Owner Password\?/);
  assert.match(pendingAndModalHtml, /All active sessions will be signed out/);

  // Loading & Error states
  const loadingHtml = renderToStaticMarkup(
    React.createElement(OwnerSettingsView, {
      ...baseProps,
      settings: null,
      loading: true,
    })
  );
  assert.match(loadingHtml, /Loading Owner account settings\.\.\./);

  const errorHtml = renderToStaticMarkup(
    React.createElement(OwnerSettingsView, {
      ...baseProps,
      settings: null,
      loading: false,
      error: "Request failed.",
    })
  );
  assert.match(errorHtml, /Unable to load Owner account settings/);
  assert.match(errorHtml, /Try again/);
});

test("ownerSettingsApi sends authorized requests and clears tokens on password change", async () => {
  installMockStorage();
  setStoredTokens({ access_token: "owner-jwt", refresh_token: "owner-refresh" });
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; auth: string | null; body?: unknown }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? "GET",
      auth: headers.get("Authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });

    if (url.endsWith("/auth/owner/settings") && (init?.method ?? "GET") === "GET") {
      return jsonResponse({ settings: SAMPLE_SETTINGS });
    }
    if (url.endsWith("/auth/owner/settings/profile")) {
      return jsonResponse({
        message: "Updated",
        settings: { ...SAMPLE_SETTINGS, user: { ...OWNER_USER, full_name: "Srikanth Updated" } },
      });
    }
    if (url.endsWith("/auth/owner/settings/email") && init?.method === "POST") {
      return jsonResponse({
        message: "Verification sent",
        settings: { ...SAMPLE_SETTINGS, pending_email: "new@hotelhgrand.in" },
      }, 202);
    }
    if (url.endsWith("/auth/owner/settings/email/verify")) {
      return jsonResponse({
        message: "Verified",
        settings: { ...SAMPLE_SETTINGS, user: { ...OWNER_USER, email: "new@hotelhgrand.in" } },
      });
    }
    if (url.endsWith("/auth/owner/settings/email") && init?.method === "DELETE") {
      return jsonResponse({ message: "Cancelled", settings: SAMPLE_SETTINGS });
    }
    if (url.endsWith("/auth/owner/settings/password")) {
      return jsonResponse({ message: "Password updated", requires_relogin: true });
    }
    return jsonResponse({ error: "not_found", message: "Not found" }, 404);
  }) as typeof fetch;

  try {
    const loaded = await fetchOwnerSettings();
    assert.equal(loaded.user.full_name, "Srikanth");

    const profRes = await updateOwnerProfile({ full_name: "Srikanth Updated" });
    assert.equal(profRes.settings.user.full_name, "Srikanth Updated");

    await requestOwnerEmailChange({
      new_email: "new@hotelhgrand.in",
      current_password: "OwnerPassword!123",
    });
    await verifyOwnerEmailChange({ token: "tok-123" });
    await cancelOwnerEmailChange();

    const pwRes = await changeOwnerPassword({
      current_password: "OldPassword!123",
      new_password: "NewPassword!123",
      confirm_password: "NewPassword!123",
    });
    assert.equal(pwRes.requires_relogin, true);
    assert.equal(getStoredTokens(), null);

    assert.equal(calls.length, 6);
    for (const call of calls) {
      assert.equal(call.auth, "Bearer owner-jwt");
    }
    assert.deepEqual(calls[5].body, {
      current_password: "OldPassword!123",
      new_password: "NewPassword!123",
      confirm_password: "NewPassword!123",
      refresh_token: "owner-refresh",
    });
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});
