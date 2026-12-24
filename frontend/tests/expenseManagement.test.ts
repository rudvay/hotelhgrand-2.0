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
  ExpenseRecord,
  ExpenseSummaryResponse,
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
  createExpense,
  deleteExpense,
  fetchExpenseReceiptBlob,
  fetchExpenses,
  fetchExpenseSummary,
  updateExpense,
} = await import("../src/services/expensesApi.ts");
const { AuthContext } = await import("../src/context/AuthContext.tsx");
const { ThemeProvider } = await import("../src/context/ThemeContext.tsx");
const { ProtectedRoute } = await import("../src/components/auth/ProtectedRoute.tsx");
const { Navbar, getNavItemsForRole, OWNER_FINANCE_NAV_ITEMS } = await import(
  "../src/components/layout/Navbar.tsx"
);
const { ExpenseSummarySection } = await import(
  "../src/components/expenses/ExpenseSummarySection.tsx"
);
const { ExpenseAnalyticsCharts } = await import(
  "../src/components/expenses/ExpenseAnalyticsCharts.tsx"
);
const { BranchExpensesSection, CompanyExpensesSection } = await import(
  "../src/components/expenses/BranchCompanyFinanceViews.tsx"
);
const { FinanceReportsSection } = await import(
  "../src/components/expenses/FinanceReportsSection.tsx"
);
const { ProfitLossSection } = await import("../src/components/expenses/ProfitLossSection.tsx");
const { buildDemoStructuredExpenseReport, buildSampleDemoExpenseOverview } = await import(
  "../src/utils/expenseDemoData.ts"
);
const { ExpenseFormModalView } = await import(
  "../src/components/expenses/ExpenseFormModal.tsx"
);
const { ExpenseTable } = await import("../src/components/expenses/ExpenseTable.tsx");
const { ExpenseDetailModal } = await import(
  "../src/components/expenses/ExpenseDetailModal.tsx"
);
const { ExpenseDeleteConfirmModal } = await import(
  "../src/components/expenses/ExpenseDeleteConfirmModal.tsx"
);
const { ExpenseManagementView } = await import("../src/pages/ExpenseManagementPage.tsx");
const { isStaffRole, OWNER_ROLES } = await import("../src/utils/access.ts");
const {
  computeExpenseSummaryFromRecords,
  createInitialExpenseFormState,
  EMPTY_EXPENSE_FILTERS,
  EXPENSE_CATEGORIES,
  validateExpenseForm,
} = await import("../src/utils/expenses.ts");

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

const BRANCHES: PublicBranch[] = [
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

const SAMPLE_EXPENSES: ExpenseRecord[] = [
  {
    id: 101,
    expense_name: "AC Compressor Repair",
    category: "Room Maintenance",
    expense_type: "branch",
    branch_id: 1,
    branch: {
      id: 1,
      code: "HGR-HYD-01",
      name: "HotelHGrand Vanasthalipuram",
      city: "Hyderabad",
    },
    amount: 3500.5,
    currency: "INR",
    expense_date: "2026-12-05",
    description: "Split AC unit repair in Room 104",
    vendor_name: "CoolAir Services",
    payment_method: "UPI",
    receipt: {
      has_attachment: true,
      filename: "coolair-bill.pdf",
      mime_type: "application/pdf",
      size_bytes: 24576,
      download_url: "/api/expenses/101/receipt",
    },
    notes: "1 year warranty",
    created_by: 1,
    creator: { id: 1, full_name: "Srikanth Owner" },
    created_at: "2026-12-05T11:00:00+00:00",
    updated_at: "2026-12-05T11:00:00+00:00",
  },
  {
    id: 102,
    expense_name: "Central PMS Software",
    category: "Other",
    expense_type: "company_wide",
    branch_id: null,
    branch: null,
    amount: 12000,
    currency: "INR",
    expense_date: "2026-12-08",
    description: "Annual central software renewal",
    vendor_name: "CloudStay Systems",
    payment_method: "Bank Transfer",
    receipt: null,
    notes: null,
    created_by: 1,
    creator: { id: 1, full_name: "Srikanth Owner" },
    created_at: "2026-12-08T09:00:00+00:00",
    updated_at: "2026-12-08T09:00:00+00:00",
  },
];

const SAMPLE_SUMMARY: ExpenseSummaryResponse = {
  currency: "INR",
  filters: {
    q: null,
    category: null,
    expense_type: null,
    branch_id: null,
    date_from: null,
    date_to: null,
  },
  total_expenses: 15500.5,
  branch_expenses_total: 3500.5,
  company_wide_expenses_total: 12000,
  record_count: 2,
  branch_record_count: 1,
  company_wide_record_count: 1,
  by_category: [
    { category: "Other", total_amount: 12000, count: 1 },
    { category: "Room Maintenance", total_amount: 3500.5, count: 1 },
  ],
  by_branch: [
    {
      branch_id: 1,
      branch_code: "HGR-HYD-01",
      branch_name: "HotelHGrand Vanasthalipuram",
      city: "Hyderabad",
      total_amount: 3500.5,
      count: 1,
    },
  ],
  monthly_trend: [
    {
      month: "2026-12",
      label: "Dec 2026",
      branch_total: 3500.5,
      company_wide_total: 12000,
      total_amount: 15500.5,
      count: 2,
    },
  ],
  type_comparison: {
    branch_total: 3500.5,
    company_wide_total: 12000,
    branch_percentage: 22.58,
    company_wide_percentage: 77.42,
  },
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

test("Owner navigation visibility and /manage/expenses route protection enforce Owner-only access", () => {
  const appSource = fs.readFileSync(path.join(SRC_ROOT, "App.tsx"), "utf8");
  assert.match(appSource, /path="\/manage\/expenses"/);
  assert.match(appSource, /allowedRoles=\{OWNER_ROLES\}/);

  assert.deepEqual(
    getNavItemsForRole(false, false).map((item) => item.to),
    ["/", "/branches", "/categories"]
  );
  assert.deepEqual(
    getNavItemsForRole(true, false).map((item) => item.to),
    ["/", "/branches", "/categories", "/manage/operations", "/manage/rooms", "/manage/media"]
  );
  assert.ok(
    getNavItemsForRole(true, true).some(
      (item) => item.to === "/manage/expenses" && item.label === "Expense Management"
    )
  );

  // Owner sees all 6 FINANCE links in Navbar; Branch Manager and guests do not
  assert.equal(OWNER_FINANCE_NAV_ITEMS.length, 6);
  const ownerNavHtml = renderWithAuthContext(OWNER_USER, React.createElement(Navbar), "/manage/expenses");
  assert.match(ownerNavHtml, /Financial Overview/);
  assert.match(ownerNavHtml, /Expense Management/);
  assert.match(ownerNavHtml, /Branch Expenses/);
  assert.match(ownerNavHtml, /Company Expenses/);
  assert.match(ownerNavHtml, /Expense Analytics/);
  assert.match(ownerNavHtml, /Financial Reports/);
  assert.match(ownerNavHtml, /href="\/manage\/expenses"/);

  const managerNavHtml = renderWithAuthContext(MANAGER_USER, React.createElement(Navbar), "/manage/operations");
  assert.doesNotMatch(managerNavHtml, /Expense Management/);
  assert.doesNotMatch(managerNavHtml, /Financial Overview/);
  assert.doesNotMatch(managerNavHtml, /Financial Reports/);
  assert.doesNotMatch(managerNavHtml, /\/manage\/expenses/);

  const guestNavHtml = renderWithAuthContext(null, React.createElement(Navbar), "/");
  assert.doesNotMatch(guestNavHtml, /Expense Management/);
  assert.doesNotMatch(guestNavHtml, /Financial Overview/);

  // Branch Manager visiting /manage/expenses gets Access Restricted
  const blockedHtml = renderWithAuthContext(
    MANAGER_USER,
    React.createElement(
      ProtectedRoute,
      { allowedRoles: OWNER_ROLES },
      React.createElement("div", null, "Expense Secret")
    ),
    "/manage/expenses"
  );
  assert.match(blockedHtml, /Access Restricted/);
  assert.doesNotMatch(blockedHtml, /Expense Secret/);
});

test("Expense form validation and branch selection behavior handle branch vs company-wide correctly", () => {
  assert.equal(EXPENSE_CATEGORIES.length, 8);

  const branchInit = createInitialExpenseFormState({
    expense: null,
    branches: BRANCHES,
    defaultType: "branch",
  });
  assert.equal(branchInit.expenseType, "branch");
  assert.equal(branchInit.branchId, "1");

  const branchModalHtml = renderToStaticMarkup(
    React.createElement(ExpenseFormModalView, {
      isOpen: true,
      mode: "create",
      expense: null,
      branches: BRANCHES,
      form: branchInit,
      selectedReceiptFile: null,
      errors: {},
      serverError: null,
      submitting: false,
      onChangeField: () => undefined,
      onSelectType: () => undefined,
      onSelectReceiptFile: () => undefined,
      onSubmit: () => undefined,
      onClose: () => undefined,
    })
  );
  assert.match(branchModalHtml, /HotelHGrand Vanasthalipuram \(HGR-HYD-01\)/);
  assert.match(branchModalHtml, /HotelHGrand LB Nagar \(HGR-HYD-02\)/);
  assert.doesNotMatch(branchModalHtml, /Company-Wide \(All Properties\)/);

  const companyModalHtml = renderToStaticMarkup(
    React.createElement(ExpenseFormModalView, {
      isOpen: true,
      mode: "create",
      expense: null,
      branches: BRANCHES,
      form: { ...branchInit, expenseType: "company_wide", branchId: "" },
      selectedReceiptFile: null,
      errors: {},
      serverError: null,
      submitting: false,
      onChangeField: () => undefined,
      onSelectType: () => undefined,
      onSelectReceiptFile: () => undefined,
      onSubmit: () => undefined,
      onClose: () => undefined,
    })
  );
  assert.match(companyModalHtml, /Company-Wide \(All Properties\)/);
  assert.doesNotMatch(companyModalHtml, /id="expense-branch"/);

  // Validation rejects missing name, invalid amount, invalid date, missing branch for branch type, and bad receipt
  const badPdf = new File([new Uint8Array([1, 2, 3])], "malware.exe");
  const invalidResult = validateExpenseForm(
    {
      ...branchInit,
      expenseName: "   ",
      branchId: "",
      amount: "-50",
      expenseDate: "2026-02-30",
    },
    {
      availableBranchIds: BRANCHES.map((b) => b.id),
      receiptFile: badPdf,
    }
  );
  assert.equal(invalidResult.ok, false);
  if (!invalidResult.ok) {
    assert.ok(invalidResult.errors.expenseName);
    assert.ok(invalidResult.errors.branchId);
    assert.ok(invalidResult.errors.amount);
    assert.ok(invalidResult.errors.expenseDate);
    assert.ok(invalidResult.errors.receipt);
  }

  // Company-wide expense succeeds without branchId
  const validCompany = validateExpenseForm(
    {
      ...branchInit,
      expenseName: "Brand Marketing",
      category: "Marketing",
      expenseType: "company_wide",
      branchId: "",
      amount: "14500.50",
      expenseDate: "2026-12-10",
      vendorName: "Media Agency",
    },
    { availableBranchIds: BRANCHES.map((b) => b.id) }
  );
  assert.equal(validCompany.ok, true);
  if (validCompany.ok) {
    assert.equal(validCompany.createPayload.branch_id, null);
    assert.equal(validCompany.createPayload.amount, 14500.5);
  }
});

test("ExpenseTable, ExpenseSummarySection, and ExpenseManagementView render list, filters, charts, and states", () => {
  const pageHtml = renderToStaticMarkup(
    React.createElement(ExpenseManagementView, {
      user: OWNER_USER,
      expenses: SAMPLE_EXPENSES,
      pagination: {
        page: 1,
        limit: 20,
        total: 2,
        total_pages: 1,
        has_next: false,
        has_prev: false,
      },
      summary: SAMPLE_SUMMARY,
      branches: BRANCHES,
      loadingExpenses: false,
      loadingSummary: false,
      expensesError: null,
      summaryError: null,
      filters: EMPTY_EXPENSE_FILTERS,
      activeTab: "all",
      feedbackBanner: { type: "success", message: "Expense recorded successfully." },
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
    })
  );

  assert.match(pageHtml, /Expense Management/);
  assert.match(pageHtml, /Total Expenses/);
  assert.match(pageHtml, /Branch Expenses/);
  assert.match(pageHtml, /Company-Wide Expenses/);
  assert.match(pageHtml, /Expense Transactions/);
  assert.match(pageHtml, /Category-Wise Expenses/);
  assert.match(pageHtml, /Branch-Wise Expense Comparison/);
  assert.match(pageHtml, /Monthly Expense Trend/);
  assert.match(pageHtml, /Branch vs\. Company-Wide Distribution/);
  assert.match(pageHtml, /AC Compressor Repair/);
  assert.match(pageHtml, /Central PMS Software/);
  assert.match(pageHtml, /CoolAir Services/);
  assert.match(pageHtml, /Expense recorded successfully\./);
  // Must not render profit/loss figures
  assert.doesNotMatch(pageHtml, /Profit|Net Profit|Loss/i);

  // Loading, Error, and Empty states
  const loadingHtml = renderToStaticMarkup(
    React.createElement(ExpenseTable, {
      expenses: [],
      activeTab: "all",
      loading: true,
      onTabChange: () => undefined,
      onViewDetails: () => undefined,
      onEdit: () => undefined,
      onRequestDelete: () => undefined,
    })
  );
  assert.match(loadingHtml, /Loading expense records\.\.\./);

  const errorHtml = renderToStaticMarkup(
    React.createElement(ExpenseTable, {
      expenses: [],
      activeTab: "all",
      loading: false,
      error: "Failed to load expenses.",
      onRetry: () => undefined,
      onTabChange: () => undefined,
      onViewDetails: () => undefined,
      onEdit: () => undefined,
      onRequestDelete: () => undefined,
    })
  );
  assert.match(errorHtml, /Unable to load expenses/);
  assert.match(errorHtml, /Try again/);

  const emptySummaryHtml = renderToStaticMarkup(
    React.createElement(ExpenseSummarySection, {
      summary: {
        ...SAMPLE_SUMMARY,
        total_expenses: 0,
        branch_expenses_total: 0,
        company_wide_expenses_total: 0,
        record_count: 0,
        branch_record_count: 0,
        company_wide_record_count: 0,
        by_category: [],
        by_branch: [],
        monthly_trend: [],
        type_comparison: {
          branch_total: 0,
          company_wide_total: 0,
          branch_percentage: 0,
          company_wide_percentage: 0,
        },
      },
    })
  );
  assert.match(emptySummaryHtml, /No expense analytics in current selection/);

  // Detail & Delete Confirmation Modals
  const detailHtml = renderToStaticMarkup(
    React.createElement(ExpenseDetailModal, {
      expense: SAMPLE_EXPENSES[0],
      onClose: () => undefined,
      onEdit: () => undefined,
      onRequestDelete: () => undefined,
    })
  );
  assert.match(detailHtml, /coolair-bill\.pdf/);
  assert.match(detailHtml, /Download Receipt/);

  const deleteHtml = renderToStaticMarkup(
    React.createElement(ExpenseDeleteConfirmModal, {
      expense: SAMPLE_EXPENSES[0],
      submitting: false,
      onConfirm: () => undefined,
      onCancel: () => undefined,
    })
  );
  assert.match(deleteHtml, /role="alertdialog"/);
  assert.match(deleteHtml, /Delete AC Compressor Repair\?/);
  assert.match(deleteHtml, /Confirm Delete/);
});

test("computeExpenseSummaryFromRecords and expensesApi handle CRUD, FormData receipts, and auth headers", async () => {
  const computed = computeExpenseSummaryFromRecords(SAMPLE_EXPENSES);
  assert.equal(computed.total_expenses, 15500.5);
  assert.equal(computed.branch_expenses_total, 3500.5);
  assert.equal(computed.company_wide_expenses_total, 12000);
  assert.equal(computed.record_count, 2);
  assert.equal(computed.by_branch.length, 1);
  assert.equal(computed.by_branch[0].total_amount, 3500.5);

  installMockStorage();
  setStoredTokens({ access_token: "owner-jwt", refresh_token: "owner-refresh" });
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; method: string; auth: string | null; isFormData: boolean }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = new Headers(init?.headers);
    requests.push({
      url,
      method: init?.method ?? "GET",
      auth: headers.get("Authorization"),
      isFormData: typeof FormData !== "undefined" && init?.body instanceof FormData,
    });

    if (url.includes("/expenses/summary")) {
      return jsonResponse(SAMPLE_SUMMARY);
    }
    if (url.includes("/expenses/101/receipt")) {
      return new Response(new Uint8Array([37, 80, 68, 70]), {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      });
    }
    if (url.endsWith("/expenses") && (init?.method ?? "GET") === "GET") {
      return jsonResponse({
        expenses: SAMPLE_EXPENSES,
        pagination: {
          page: 1,
          limit: 20,
          total: 2,
          total_pages: 1,
          has_next: false,
          has_prev: false,
        },
      });
    }
    if (url.endsWith("/expenses") && init?.method === "POST") {
      return jsonResponse({ message: "Created", expense: SAMPLE_EXPENSES[0] }, 201);
    }
    if (url.endsWith("/expenses/101") && init?.method === "PATCH") {
      return jsonResponse({ message: "Updated", expense: SAMPLE_EXPENSES[0] });
    }
    if (url.endsWith("/expenses/101") && init?.method === "DELETE") {
      return jsonResponse({ message: "Deleted" });
    }
    return jsonResponse({ error: "not_found", message: "Not found" }, 404);
  }) as typeof fetch;

  try {
    const list = await fetchExpenses();
    assert.equal(list.expenses.length, 2);

    const summary = await fetchExpenseSummary();
    assert.equal(summary.total_expenses, 15500.5);

    const pdfFile = new File([new Uint8Array([37, 80, 68, 70, 45])], "bill.pdf", {
      type: "application/pdf",
    });
    await createExpense(
      {
        expense_name: "AC Repair",
        category: "Room Maintenance",
        expense_type: "branch",
        branch_id: 1,
        amount: 3500.5,
        expense_date: "2026-12-05",
      },
      pdfFile
    );

    await updateExpense(101, { amount: 3600 });
    await deleteExpense(101);
    const blob = await fetchExpenseReceiptBlob(101, true);
    assert.equal(blob.size, 4);

    assert.equal(requests.length, 6);
    for (const req of requests) {
      assert.equal(req.auth, "Bearer owner-jwt");
    }
    assert.equal(requests[2].isFormData, true);
    assert.equal(requests[3].isFormData, false);
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("Reconciled demo dataset, all 6 interactive charts, branch/company views, structured reports, and P&L revenue safeguard", () => {
  const demo = buildSampleDemoExpenseOverview();

  // Exact reconciled figures
  assert.equal(demo.summary.total_expenses, 240000);
  assert.equal(demo.summary.branch_expenses_total, 180000);
  assert.equal(demo.summary.company_wide_expenses_total, 60000);

  const branchTotals = new Map(demo.summary.by_branch.map((b) => [b.branch_name, b.total_amount]));
  assert.equal(branchTotals.get("Hastinapuram"), 52000);
  assert.equal(branchTotals.get("Panjagutta"), 48000);
  assert.equal(branchTotals.get("Hayathnagar"), 42000);
  assert.equal(branchTotals.get("LB Nagar"), 38000);

  const categoryTotals = new Map(demo.summary.by_category.map((c) => [c.category, c.total_amount]));
  assert.equal(categoryTotals.get("Salaries"), 70000);
  assert.equal(categoryTotals.get("Food & Kitchen"), 45000);
  assert.equal(categoryTotals.get("Utilities"), 32000);
  assert.equal(categoryTotals.get("Maintenance"), 28000);
  assert.equal(categoryTotals.get("Housekeeping"), 20000);
  assert.equal(categoryTotals.get("Marketing"), 18000);
  assert.equal(categoryTotals.get("Software & Administration"), 15000);
  assert.equal(categoryTotals.get("Miscellaneous"), 12000);

  const monthlyTotals = new Map(demo.summary.monthly_trend.map((m) => [m.month, m.total_amount]));
  assert.equal(monthlyTotals.get("2026-09"), 48000);
  assert.equal(monthlyTotals.get("2026-10"), 55000);
  assert.equal(monthlyTotals.get("2026-11"), 62000);
  assert.equal(monthlyTotals.get("2026-12"), 75000);

  // All 6 charts render with SVG elements + demo marker
  const chartsHtml = renderToStaticMarkup(
    React.createElement(ExpenseAnalyticsCharts, {
      summary: demo.summary,
      isDemoMode: true,
    })
  );
  assert.match(chartsHtml, /Category-Wise Expenses/);
  assert.match(chartsHtml, /Branch-Wise Expense Comparison/);
  assert.match(chartsHtml, /Monthly Expense Trend/);
  assert.match(chartsHtml, /Branch vs\. Company-Wide Distribution/);
  assert.match(chartsHtml, /Payment-Method Distribution/);
  assert.match(chartsHtml, /Monthly Category Comparison/);
  assert.match(chartsHtml, /<svg/);

  // Branch & Company views remain isolated
  const branchHtml = renderToStaticMarkup(
    React.createElement(BranchExpensesSection, {
      branches: BRANCHES,
      expenses: demo.expenses,
      selectedBranchId: null,
      isDemoMode: true,
      onSelectBranch: () => undefined,
      onViewDetails: () => undefined,
      onEdit: () => undefined,
      onRequestDelete: () => undefined,
    })
  );
  assert.match(branchHtml, /Property Expense Performance \(4 Branches\)/);
  assert.match(branchHtml, /Branch-Wise Finance/);
  assert.match(branchHtml, /DEMO DATA/);

  const companyHtml = renderToStaticMarkup(
    React.createElement(CompanyExpensesSection, {
      expenses: demo.expenses,
      isDemoMode: true,
      onViewDetails: () => undefined,
      onEdit: () => undefined,
      onRequestDelete: () => undefined,
    })
  );
  assert.match(companyHtml, /Central Corporate &amp; Head-Office Expenses/);
  assert.doesNotMatch(companyHtml, /\[DEMO\] Hastinapuram/);

  // Structured reports support scopes & Excel/PDF/CSV exports
  const companyReport = buildDemoStructuredExpenseReport(demo.expenses, {
    report_type: "company_wide",
    scope: "company_wide",
    branch_id: null,
    category: "",
    payment_method: "",
    date_from: "",
    date_to: "",
  });
  assert.equal(companyReport.summary.total_expenses, 60000);
  assert.equal(companyReport.summary.branch_expenses_total, 0);

  const reportsHtml = renderToStaticMarkup(
    React.createElement(FinanceReportsSection, {
      report: companyReport,
      branches: BRANCHES,
      reportType: "company_wide",
      scope: "company_wide",
      branchId: null,
      category: "",
      paymentMethod: "",
      dateFrom: "",
      dateTo: "",
      isDemoMode: true,
      onReportTypeChange: () => undefined,
      onScopeChange: () => undefined,
      onBranchChange: () => undefined,
      onCategoryChange: () => undefined,
      onPaymentMethodChange: () => undefined,
      onDateFromChange: () => undefined,
      onDateToChange: () => undefined,
      onResetFilters: () => undefined,
      onRefresh: () => undefined,
      onExport: () => undefined,
    })
  );
  assert.match(reportsHtml, /Export Excel/);
  assert.match(reportsHtml, /Export PDF/);
  assert.match(reportsHtml, /Export CSV/);
  assert.match(reportsHtml, /DEMO DATA/);

  // Profit & Loss strictly refuses fabricated revenue/profit when none collected
  const plHtml = renderToStaticMarkup(
    React.createElement(ProfitLossSection, {
      report: demo.profitLoss,
      branches: BRANCHES,
      branchId: null,
      dateFrom: "",
      dateTo: "",
      onBranchChange: () => undefined,
      onDateFromChange: () => undefined,
      onDateToChange: () => undefined,
      onResetFilters: () => undefined,
      onRefresh: () => undefined,
      onExportCsv: () => undefined,
    })
  );
  assert.match(plHtml, /Reliable collected revenue data is required/);
  assert.match(plHtml, /Revenue data required/);
  assert.match(plHtml, /N\/A \(Revenue required\)/);
});
