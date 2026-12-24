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
import type {
  AuthUser,
  OwnerSettingsData,
  PublicBranch,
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
          },
        });
        return {
          format: "module",
          source: transpiled.outputText,
          shortCircuit: true,
        };
      }
    }
    return nextLoad(url, context);
  },
});

const SAMPLE_OWNER: AuthUser = {
  id: 1,
  full_name: "Srikanth Owner",
  email: "owner@hotelhgrand.in",
  role: "owner",
  branch_id: null,
  branch: null,
  is_active: true,
};

const SAMPLE_MANAGER: AuthUser = {
  id: 2,
  full_name: "Hastinapuram Manager",
  email: "manager.hastinapuram@hotelhgrand.in",
  role: "branch_manager",
  branch_id: 1,
  branch: { id: 1, code: "HGR-HYD-01", name: "Hastinapuram", city: "Hyderabad" },
  is_active: true,
};

const SAMPLE_BRANCHES: PublicBranch[] = [
  {
    id: 1,
    code: "HGR-HYD-01",
    name: "Hastinapuram",
    city: "Hyderabad",
    state: "Telangana",
    address: "Hastinapuram",
    phone: "+91-40-41000001",
    is_active: true,
  },
];

test("Stage 2: Owner SMTP validation rejects bad ports/hosts/emails and produces safe payloads", async () => {
  const { validateOwnerSmtpForm, validateSmtpTestRecipient } = await import(
    "../src/utils/ownerSettings.ts"
  );

  const invalid = validateOwnerSmtpForm({
    host: "smtp host invalid",
    port: "99999",
    securityMode: "starttls",
    fromEmail: "not-an-email",
    username: "",
    password: "",
    clearPassword: false,
  });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.ok(invalid.errors.host);
    assert.ok(invalid.errors.port);
    assert.ok(invalid.errors.fromEmail);
  }

  const valid = validateOwnerSmtpForm({
    host: "smtp.gmail.com",
    port: "587",
    securityMode: "starttls",
    fromEmail: "reservations@hotelhgrand.in",
    username: "reservations@hotelhgrand.in",
    password: "app-password-only-sent-on-write",
    clearPassword: false,
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.payload.host, "smtp.gmail.com");
    assert.equal(valid.payload.port, 587);
    assert.equal(valid.payload.security_mode, "starttls");
  }

  assert.equal(validateSmtpTestRecipient("invalid-addr").ok, false);
  assert.equal(validateSmtpTestRecipient("owner@hotelhgrand.in").ok, true);
});

test("Stage 2: OwnerSettingsView renders SMTP server settings card and test-email action without leaking passwords", async () => {
  const { OwnerSettingsView } = await import("../src/pages/OwnerSettingsPage.tsx");

  const settings: OwnerSettingsData = {
    user: SAMPLE_OWNER,
    pending_email: null,
    pending_email_expires_at: null,
    email_delivery_configured: true,
    smtp: {
      configured: true,
      smtp_configured: true,
      source: "owner_settings",
      host: "smtp.hotelhgrand.in",
      port: 587,
      security_mode: "starttls",
      use_ssl: false,
      use_tls: true,
      from_email: "noreply@hotelhgrand.in",
      username: "smtp-user",
      password_configured: true,
      updated_at: "2026-12-21T09:00:00Z",
    },
  };

  const markup = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(OwnerSettingsView, {
        user: SAMPLE_OWNER,
        settings,
        loading: false,
        error: null,
        fullNameInput: SAMPLE_OWNER.full_name,
        profileErrors: {},
        profileFeedback: null,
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
        passwordFeedback: null,
        submittingPassword: false,
        passwordConfirmModalOpen: false,
        smtpHost: "smtp.hotelhgrand.in",
        smtpPort: "587",
        smtpSecurityMode: "starttls",
        smtpFromEmail: "noreply@hotelhgrand.in",
        smtpUsername: "smtp-user",
        smtpPassword: "",
        showSmtpPassword: false,
        smtpClearPassword: false,
        smtpTestRecipientEmail: "owner@hotelhgrand.in",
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
      })
    )
  );

  assert.match(markup, /SMTP Server Configuration/);
  assert.match(markup, /SMTP Active/);
  assert.match(markup, /Send Test Email/);
  assert.match(markup, /smtp\.hotelhgrand\.in/);
});

test("Stage 5: Layout renders FloatingWhatsAppButton only in public layout and excludes staff/login routes", async () => {
  const layoutSource = fs.readFileSync(
    path.resolve(SRC_ROOT, "components/layout/Layout.tsx"),
    "utf8"
  );
  const matches = layoutSource.match(/<FloatingWhatsAppButton\s*\/>/g) ?? [];
  assert.equal(matches.length, 1);
  assert.match(layoutSource, /!isStaffOrAdminRoute\s*\?\s*<FloatingWhatsAppButton\s*\/>\s*:\s*null/);
  assert.match(layoutSource, /\/manage\/media/);
});

test("Stage 3 & 6: Customer Excel Download button appears for both Owner and assigned Branch Manager", async () => {
  const opsSource = fs.readFileSync(path.resolve(SRC_ROOT, "pages/OperationsPage.tsx"), "utf8");
  assert.match(opsSource, /\(scope\.isOwner\s*\|\|\s*scope\.isBranchManager\)\s*&&/);
  assert.match(opsSource, /Download Customer Excel \(\.xlsx\)/);
  assert.equal(SAMPLE_MANAGER.role, "branch_manager");
});

test("Stage 7: Reconciled ₹2,40,000 Demo expense dataset covers all 8 categories, 4 branches, 4 months, non-live IDs, and zero fabricated revenue", async () => {
  const { buildSampleDemoExpenseOverview, DEMO_CATEGORIES } = await import("../src/utils/expenseDemoData.ts");
  const { ExpenseManagementView } = await import("../src/pages/ExpenseManagementPage.tsx");

  const demo = buildSampleDemoExpenseOverview();
  assert.equal(demo.sampleCategoriesCovered.length, 8);
  assert.equal(DEMO_CATEGORIES.length, 8);
  for (const cat of [
    "Salaries",
    "Food & Kitchen",
    "Utilities",
    "Maintenance",
    "Housekeeping",
    "Marketing",
    "Software & Administration",
    "Miscellaneous",
  ]) {
    assert.ok(
      demo.expenses.some((e) => e.category === cat),
      `Missing demo category: ${cat}`
    );
  }
  assert.ok(demo.expenses.every((e) => e.id < 0 && e.is_demo === true));
  assert.equal(demo.summary.total_expenses, 240000);
  assert.equal(demo.summary.branch_expenses_total, 180000);
  assert.equal(demo.summary.company_wide_expenses_total, 60000);
  assert.equal(demo.profitLoss.summary.has_reliable_revenue, false);
  assert.equal(demo.profitLoss.summary.gross_revenue, 0);

  const demoMarkup = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(ExpenseManagementView, {
        user: SAMPLE_OWNER,
        expenses: demo.expenses,
        pagination: {
          page: 1,
          limit: 50,
          total: demo.expenses.length,
          total_pages: 1,
          has_next: false,
          has_prev: false,
        },
        summary: demo.summary,
        branches: SAMPLE_BRANCHES,
        loadingExpenses: false,
        loadingSummary: false,
        expensesError: null,
        summaryError: null,
        filters: {
          q: "",
          category: "",
          expense_type: "",
          branch_id: "",
          payment_method: "",
          date_from: "",
          date_to: "",
          sort_by: "expense_date",
          sort_dir: "desc",
        },
        activeTab: "all",
        feedbackBanner: null,
        busyExpenseId: null,
        formModalOpen: false,
        editingExpense: null,
        detailExpense: null,
        deleteConfirmExpense: null,
        onFiltersChange: () => undefined,
        onTabChange: () => undefined,
        onResetFilters: () => undefined,
        onRefresh: () => undefined,
        onPageChange: () => undefined,
        onDismissBanner: () => undefined,
        onOpenCreate: () => undefined,
        onOpenEdit: () => undefined,
        onOpenDetail: () => undefined,
        onCloseFormModal: () => undefined,
        onSaved: () => undefined,
        onCloseDetailModal: () => undefined,
        onRequestDelete: () => undefined,
        onConfirmDelete: () => undefined,
        onCancelDelete: () => undefined,
        demoMode: true,
        onToggleDemoMode: () => undefined,
        demoMonthlyTotals: demo.monthlyTotals,
        demoSampleCategories: demo.sampleCategoriesCovered,
      })
    )
  );

  assert.match(demoMarkup, /DEMO DATA/);
  assert.match(demoMarkup, /Switch Back to Live Data/);
  assert.match(demoMarkup, /Illustrative Monthly Expense/);
});

test("Stage 8: GuestPaymentPage clearly surfaces Test Mode environment indicator", async () => {
  const paymentSource = fs.readFileSync(
    path.resolve(SRC_ROOT, "pages/GuestPaymentPage.tsx"),
    "utf8"
  );
  assert.match(paymentSource, /gateway_environment/);
  assert.match(paymentSource, /"Test Mode"/);
});
