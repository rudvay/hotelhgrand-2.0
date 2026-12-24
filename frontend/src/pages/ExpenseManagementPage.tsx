import {
  BarChart3,
  Building2,
  FileSpreadsheet,
  Globe,
  Layers,
  Plus,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../components/common/Button.tsx";
import {
  BranchExpensesSection,
  CompanyExpensesSection,
} from "../components/expenses/BranchCompanyFinanceViews.tsx";
import { ExpenseDeleteConfirmModal } from "../components/expenses/ExpenseDeleteConfirmModal.tsx";
import { ExpenseDetailModal } from "../components/expenses/ExpenseDetailModal.tsx";
import { ExpenseFormModal } from "../components/expenses/ExpenseFormModal.tsx";
import { ExpenseSummarySection } from "../components/expenses/ExpenseSummarySection.tsx";
import { ExpenseTable, type ExpenseTabView } from "../components/expenses/ExpenseTable.tsx";
import { FinanceReportsSection } from "../components/expenses/FinanceReportsSection.tsx";
import { ProfitLossSection } from "../components/expenses/ProfitLossSection.tsx";
import { useAuth } from "../context/AuthContext.tsx";
import { useAsyncData } from "../hooks/useAsyncData.ts";
import {
  deleteExpense,
  fetchExpenses,
  fetchExpenseSummary,
} from "../services/expensesApi.ts";
import { fetchPublicBranches } from "../services/publicApi.ts";
import {
  exportProfitLossReportCsv,
  exportStructuredExpenseReport,
  fetchProfitLossReport,
  fetchStructuredExpenseReport,
} from "../services/reportsApi.ts";
import type {
  AuthUser,
  ExpenseRecord,
  ExpenseReportScope,
  ExpenseReportType,
  ExpenseSummaryResponse,
  PaginationMeta,
  ProfitLossReportResponse,
  PublicBranch,
  StructuredExpenseReportResponse,
} from "../types/api";
import {
  computeExpenseSummaryFromRecords,
  EMPTY_EXPENSE_FILTERS,
  EXPENSE_CATEGORIES,
  EXPENSE_PAYMENT_METHODS,
  hasActiveExpenseFilters,
  type ExpenseFilterState,
} from "../utils/expenses.ts";
import {
  buildDemoProfitLossReport,
  buildDemoReportExportBlob,
  buildDemoStructuredExpenseReport,
  buildSampleDemoExpenseOverview,
  DEMO_CATEGORIES,
  DEMO_PUBLIC_BRANCHES,
} from "../utils/expenseDemoData.ts";

const DEMO_MODE_STORAGE_KEY = "hotelhgrand_owner_finance_demo_mode";

function readInitialDemoMode(urlDemoParam: string | null): boolean {
  if (urlDemoParam === "1" || urlDemoParam === "true") {
    return true;
  }
  if (typeof window !== "undefined") {
    try {
      return window.sessionStorage.getItem(DEMO_MODE_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }
  return false;
}

export type FinanceSectionView =
  | "overview"
  | "expenses"
  | "branches"
  | "company"
  | "analytics"
  | "reports";

export type FinanceViewScope = ExpenseReportScope;

const VALID_FINANCE_SECTIONS = new Set<FinanceSectionView>([
  "overview",
  "expenses",
  "branches",
  "company",
  "analytics",
  "reports",
]);

function parseFinanceSectionParam(raw: string | null): FinanceSectionView {
  if (raw && VALID_FINANCE_SECTIONS.has(raw as FinanceSectionView)) {
    return raw as FinanceSectionView;
  }
  return "overview";
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}

const DEFAULT_EXPENSES_PAGE_SIZE = 20;

export interface ExpenseManagementViewProps {
  user: AuthUser | null;
  expenses: readonly ExpenseRecord[];
  pagination: PaginationMeta | null;
  summary: ExpenseSummaryResponse | null;
  branches: readonly PublicBranch[];
  loadingExpenses: boolean;
  loadingSummary: boolean;
  expensesError: string | null;
  summaryError: string | null;
  filters: ExpenseFilterState;
  activeTab: ExpenseTabView;
  feedbackBanner: { type: "success" | "error"; message: string } | null;
  busyExpenseId: number | null;
  formModalOpen: boolean;
  editingExpense: ExpenseRecord | null;
  detailExpense: ExpenseRecord | null;
  deleteConfirmExpense: ExpenseRecord | null;
  deleteError?: string | null;
  onFiltersChange: (next: ExpenseFilterState) => void;
  onTabChange: (tab: ExpenseTabView) => void;
  onResetFilters: () => void;
  onRefresh: () => void;
  onPageChange: (page: number) => void;
  onDismissBanner: () => void;
  onOpenCreate: () => void;
  onOpenEdit: (expense: ExpenseRecord) => void;
  onOpenDetail: (expense: ExpenseRecord) => void;
  onCloseFormModal: () => void;
  onSaved: (saved: ExpenseRecord, message: string) => void;
  onCloseDetailModal: () => void;
  onRequestDelete: (expense: ExpenseRecord) => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
  sectionView?: "expenses" | "profit_loss";
  onSectionViewChange?: (view: "expenses" | "profit_loss") => void;
  profitLossReport?: ProfitLossReportResponse | null;
  profitLossLoading?: boolean;
  profitLossExporting?: boolean;
  profitLossError?: string | null;
  plBranchId?: number | null;
  plDateFrom?: string;
  plDateTo?: string;
  onPlBranchChange?: (branchId: number | null) => void;
  onPlDateFromChange?: (value: string) => void;
  onPlDateToChange?: (value: string) => void;
  onPlResetFilters?: () => void;
  onPlRefresh?: () => void;
  onPlExportCsv?: () => void;
  demoMode?: boolean;
  onToggleDemoMode?: (enabled: boolean) => void;
  demoMonthlyTotals?: ReadonlyArray<{ month: string; label: string; totalAmount: number; count: number }>;
  demoSampleCategories?: readonly string[];
  branchViewExpenses?: readonly ExpenseRecord[];
  financeSection?: FinanceSectionView;
  onFinanceSectionChange?: (section: FinanceSectionView) => void;
  financeScope?: FinanceViewScope;
  onFinanceScopeChange?: (scope: FinanceViewScope) => void;
  selectedScopeBranchId?: number | null;
  onSelectedScopeBranchChange?: (branchId: number | null) => void;
  structuredReport?: StructuredExpenseReportResponse | null;
  structuredReportLoading?: boolean;
  structuredReportError?: string | null;
  reportType?: ExpenseReportType;
  reportExportingFormat?: "xlsx" | "pdf" | "csv" | null;
  reportCategory?: string;
  reportPaymentMethod?: string;
  reportDateFrom?: string;
  reportDateTo?: string;
  onReportTypeChange?: (val: ExpenseReportType) => void;
  onReportCategoryChange?: (val: string) => void;
  onReportPaymentMethodChange?: (val: string) => void;
  onReportDateFromChange?: (val: string) => void;
  onReportDateToChange?: (val: string) => void;
  onReportResetFilters?: () => void;
  onReportRefresh?: () => void;
  onReportExport?: (format: "xlsx" | "pdf" | "csv") => void;
  reportsSubView?: "expense_reports" | "profit_loss";
  onReportsSubViewChange?: (sub: "expense_reports" | "profit_loss") => void;
}

export function ExpenseManagementView({
  user,
  expenses,
  pagination,
  summary,
  branches,
  loadingExpenses,
  loadingSummary,
  expensesError,
  summaryError,
  filters,
  activeTab,
  feedbackBanner,
  busyExpenseId,
  formModalOpen,
  editingExpense,
  detailExpense,
  deleteConfirmExpense,
  deleteError = null,
  onFiltersChange,
  onTabChange,
  onResetFilters,
  onRefresh,
  onPageChange,
  onDismissBanner,
  onOpenCreate,
  onOpenEdit,
  onOpenDetail,
  onCloseFormModal,
  onSaved,
  onCloseDetailModal,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
  sectionView = "expenses",
  onSectionViewChange,
  profitLossReport = null,
  profitLossLoading = false,
  profitLossExporting = false,
  profitLossError = null,
  plBranchId = null,
  plDateFrom = "",
  plDateTo = "",
  onPlBranchChange,
  onPlDateFromChange,
  onPlDateToChange,
  onPlResetFilters,
  onPlRefresh,
  onPlExportCsv,
  demoMode = false,
  onToggleDemoMode,
  demoMonthlyTotals = [],
  demoSampleCategories = [],
  branchViewExpenses,
  financeSection,
  onFinanceSectionChange,
  financeScope = "overall",
  onFinanceScopeChange,
  selectedScopeBranchId = null,
  onSelectedScopeBranchChange,
  structuredReport = null,
  structuredReportLoading = false,
  structuredReportError = null,
  reportType = "monthly",
  reportExportingFormat = null,
  reportCategory = "",
  reportPaymentMethod = "",
  reportDateFrom = "",
  reportDateTo = "",
  onReportTypeChange,
  onReportCategoryChange,
  onReportPaymentMethodChange,
  onReportDateFromChange,
  onReportDateToChange,
  onReportResetFilters,
  onReportRefresh,
  onReportExport,
  reportsSubView = "expense_reports",
  onReportsSubViewChange,
}: ExpenseManagementViewProps) {
  const filtersActive = hasActiveExpenseFilters(filters) || activeTab !== "all";
  const resolvedSection: FinanceSectionView =
    financeSection ?? (sectionView === "profit_loss" ? "reports" : "expenses");
  const categoryOptions = demoMode
    ? Array.from(new Set([...DEMO_CATEGORIES, ...EXPENSE_CATEGORIES]))
    : EXPENSE_CATEGORIES;
  const financeTabs: Array<{ id: FinanceSectionView; label: string; icon: ReactNode }> = [
    { id: "overview", label: "Financial Overview", icon: <Layers size={15} aria-hidden="true" /> },
    { id: "expenses", label: "Expense Management", icon: <ReceiptText size={15} aria-hidden="true" /> },
    { id: "branches", label: "Branch Expenses", icon: <Building2 size={15} aria-hidden="true" /> },
    { id: "company", label: "Company Expenses", icon: <Globe size={15} aria-hidden="true" /> },
    { id: "analytics", label: "Expense Analytics", icon: <BarChart3 size={15} aria-hidden="true" /> },
    { id: "reports", label: "Financial Reports", icon: <FileSpreadsheet size={15} aria-hidden="true" /> },
  ];

  return (
    <section className="section">
      <div className="container">
        <div className="section-header-row">
          <div className="section-header" style={{ marginBottom: 0 }}>
            <span className="eyebrow">Owner Financial Tracking</span>
            <h1>Expense Management</h1>
            <p style={{ maxWidth: "66ch" }}>
              Record and track branch-level and company-wide expenses across all HotelHGrand
              properties. Branch and central company expenses remain cleanly separated in reports.
            </p>
          </div>

          <div className="inventory-header-actions">
            {onToggleDemoMode ? (
              <Button
                variant={demoMode ? "gold" : "primary"}
                onClick={() => onToggleDemoMode(!demoMode)}
                aria-pressed={demoMode}
              >
                <Sparkles size={16} aria-hidden="true" />
                {demoMode ? "Switch Back to Live Data" : "Enable Demo Mode (₹2,40,000)"}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              onClick={onRefresh}
              disabled={demoMode || loadingExpenses || loadingSummary}
            >
              <RefreshCw size={16} aria-hidden="true" />
              Refresh
            </Button>
            <Button variant="primary" onClick={onOpenCreate} disabled={demoMode}>
              <Plus size={16} aria-hidden="true" />
              Add Expense
            </Button>
          </div>
        </div>

        <div className="branch-context-banner" role="region" aria-label="Owner expense scope">
          <div className="branch-context-meta">
            <ShieldCheck size={17} aria-hidden="true" />
            <span>
              Signed in as <strong>{user?.full_name ?? "Owner"}</strong> (Owner) &middot; Manual
              expense ledger across <strong>{branches.length || 4}</strong> active HotelHGrand
              branch{branches.length === 1 ? "" : "es"}.
            </span>
          </div>
          <span className={demoMode ? "badge badge-warning" : "badge badge-gold"}>
            {demoMode ? "SAMPLE / DEMO" : "Owner Exclusive"}
          </span>
        </div>

        {!demoMode &&
        onToggleDemoMode &&
        !loadingSummary &&
        !summaryError &&
        (summary?.record_count ?? 0) === 0 ? (
          <div className="avail-banner avail-banner-info" role="status" style={{ marginBottom: "var(--space-4)" }}>
            <div className="override-card-top">
              <div>
                <strong>Live PostgreSQL Finance Ledger Has ₹0.00 Recorded Expenses</strong>
                <div className="ops-status-note">
                  Genuine production expense and revenue tables currently contain no transactions.
                  Enable Demo Mode to explore the reconciled ₹2,40,000 dataset across all 4 branches,
                  company-wide overhead, interactive charts, and reports without altering live records.
                </div>
              </div>
              <Button variant="gold" size="sm" onClick={() => onToggleDemoMode(true)}>
                <Sparkles size={14} aria-hidden="true" />
                Enable Demo Mode (₹2,40,000)
              </Button>
            </div>
          </div>
        ) : null}

        {demoMode ? (
          <div className="avail-banner avail-banner-warning" role="status" style={{ marginBottom: "var(--space-4)" }}>
            <div className="override-card-top">
              <div>
                <strong>DEMO DATA ACTIVE — ILLUSTRATIVE ONLY (NOT REAL FINANCIALS)</strong>
                <div className="ops-status-note">
                  Showing reconciled demo figures totaling ₹2,40,000 across ₹1,80,000 Branch Expenses
                  (Hastinapuram ₹52,000, Panjagutta ₹48,000, Hayathnagar ₹42,000, LB Nagar ₹38,000) and
                  ₹60,000 Company-Wide Expenses over {demoSampleCategories.length || 8} categories (Sep–Dec 2026).
                  Real production financial records and Profit &amp; Loss are strictly excluded.
                </div>
              </div>
              {onToggleDemoMode ? (
                <Button variant="secondary" size="sm" onClick={() => onToggleDemoMode(false)}>
                  Switch Back to Live Data
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {demoMode &&
        (summary?.record_count ?? 0) === 0 &&
        (filtersActive || financeScope !== "overall" || selectedScopeBranchId !== null) ? (
          <div className="avail-banner avail-banner-info" role="status" style={{ marginBottom: "var(--space-4)" }}>
            <div className="override-card-top">
              <span>
                No demo entries match the active filter combination (Demo records span{" "}
                <strong>Sep 2026 – Dec 2026</strong>). Reset filters to restore the full ₹2,40,000 dataset.
              </span>
              <Button variant="secondary" size="sm" onClick={onResetFilters}>
                Reset filters
              </Button>
            </div>
          </div>
        ) : null}

        {onFinanceSectionChange ? (
          <div className="exp-finance-tabs" role="tablist" aria-label="Finance Navigation">
            {financeTabs.map((tab) => (
              <Button
                key={tab.id}
                variant={resolvedSection === tab.id ? "primary" : "secondary"}
                size="sm"
                role="tab"
                aria-selected={resolvedSection === tab.id}
                onClick={() => onFinanceSectionChange(tab.id)}
              >
                {tab.icon}
                {tab.label}
              </Button>
            ))}
          </div>
        ) : onSectionViewChange ? (
          <div className="ops-inline-badges" role="tablist" aria-label="Financial views" style={{ marginBottom: "var(--space-4)" }}>
            <Button
              variant={sectionView === "expenses" ? "primary" : "secondary"}
              size="sm"
              role="tab"
              aria-selected={sectionView === "expenses"}
              onClick={() => onSectionViewChange("expenses")}
            >
              Expense Ledger &amp; Summary
            </Button>
            <Button
              variant={sectionView === "profit_loss" ? "primary" : "secondary"}
              size="sm"
              role="tab"
              aria-selected={sectionView === "profit_loss"}
              onClick={() => onSectionViewChange("profit_loss")}
            >
              Profit &amp; Loss Report
            </Button>
          </div>
        ) : null}

        {onFinanceScopeChange &&
        (resolvedSection === "overview" ||
          resolvedSection === "expenses" ||
          resolvedSection === "analytics" ||
          resolvedSection === "reports") ? (
          <div className="exp-scope-bar" role="region" aria-label="Finance view scope selector">
            <div className="exp-scope-pills" role="group" aria-label="Finance Scope">
              <Button
                variant={financeScope === "overall" ? "primary" : "secondary"}
                size="sm"
                onClick={() => onFinanceScopeChange("overall")}
              >
                Consolidated Overall
              </Button>
              <Button
                variant={financeScope === "branch" ? "primary" : "secondary"}
                size="sm"
                onClick={() => onFinanceScopeChange("branch")}
              >
                Branch-wise Finance
              </Button>
              <Button
                variant={financeScope === "company_wide" ? "primary" : "secondary"}
                size="sm"
                onClick={() => onFinanceScopeChange("company_wide")}
              >
                Company-wide Finance
              </Button>
            </div>
            {financeScope === "branch" && onSelectedScopeBranchChange ? (
              <div className="exp-scope-branch-select">
                <label htmlFor="finance-scope-branch" className="field-label" style={{ marginBottom: 0 }}>
                  Branch Scope:
                </label>
                <select
                  id="finance-scope-branch"
                  className="select"
                  value={selectedScopeBranchId ?? ""}
                  onChange={(e) =>
                    onSelectedScopeBranchChange(e.target.value ? Number(e.target.value) : null)
                  }
                >
                  <option value="">All 4 Branches Combined</option>
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name} ({branch.code})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>
        ) : null}

        {feedbackBanner ? (
          <div
            className={`avail-banner ${
              feedbackBanner.type === "success" ? "avail-banner-success" : "avail-banner-error"
            }`}
            style={{ marginBottom: "var(--space-4)" }}
            role={feedbackBanner.type === "error" ? "alert" : "status"}
          >
            <div className="override-card-top">
              <span>{feedbackBanner.message}</span>
              <button
                type="button"
                className="inline-link-btn"
                onClick={onDismissBanner}
                aria-label="Dismiss notification"
              >
                Dismiss
              </button>
            </div>
          </div>
        ) : null}

        {resolvedSection === "reports" ? (
          <div className="ops-dashboard-stack">
            {onReportsSubViewChange ? (
              <div className="ops-inline-badges" role="tablist" aria-label="Report modes">
                <Button
                  variant={reportsSubView === "expense_reports" ? "primary" : "secondary"}
                  size="sm"
                  role="tab"
                  aria-selected={reportsSubView === "expense_reports"}
                  onClick={() => onReportsSubViewChange("expense_reports")}
                >
                  Structured Expense Reports (Excel / PDF / CSV)
                </Button>
                <Button
                  variant={reportsSubView === "profit_loss" ? "primary" : "secondary"}
                  size="sm"
                  role="tab"
                  aria-selected={reportsSubView === "profit_loss"}
                  onClick={() => onReportsSubViewChange("profit_loss")}
                >
                  Profit &amp; Loss Statement
                </Button>
              </div>
            ) : null}

            {(reportsSubView === "profit_loss" || sectionView === "profit_loss") &&
            onPlRefresh &&
            onPlExportCsv ? (
              <ProfitLossSection
                report={profitLossReport ?? null}
                branches={branches}
                branchId={plBranchId ?? null}
                dateFrom={plDateFrom ?? ""}
                dateTo={plDateTo ?? ""}
                loading={profitLossLoading}
                exporting={profitLossExporting}
                error={profitLossError}
                onBranchChange={onPlBranchChange ?? (() => undefined)}
                onDateFromChange={onPlDateFromChange ?? (() => undefined)}
                onDateToChange={onPlDateToChange ?? (() => undefined)}
                onResetFilters={onPlResetFilters ?? (() => undefined)}
                onRefresh={onPlRefresh}
                onExportCsv={onPlExportCsv}
              />
            ) : (
              <FinanceReportsSection
                report={structuredReport}
                branches={branches}
                reportType={reportType}
                scope={financeScope}
                branchId={selectedScopeBranchId}
                category={reportCategory}
                paymentMethod={reportPaymentMethod}
                dateFrom={reportDateFrom}
                dateTo={reportDateTo}
                loading={structuredReportLoading}
                exportingFormat={reportExportingFormat}
                error={structuredReportError}
                isDemoMode={demoMode}
                onReportTypeChange={onReportTypeChange ?? (() => undefined)}
                onScopeChange={onFinanceScopeChange ?? (() => undefined)}
                onBranchChange={onSelectedScopeBranchChange ?? (() => undefined)}
                onCategoryChange={onReportCategoryChange ?? (() => undefined)}
                onPaymentMethodChange={onReportPaymentMethodChange ?? (() => undefined)}
                onDateFromChange={onReportDateFromChange ?? (() => undefined)}
                onDateToChange={onReportDateToChange ?? (() => undefined)}
                onResetFilters={onReportResetFilters ?? (() => undefined)}
                onRefresh={onReportRefresh ?? onRefresh}
                onExport={onReportExport ?? (() => undefined)}
              />
            )}
          </div>
        ) : resolvedSection === "branches" ? (
          <BranchExpensesSection
            branches={branches}
            expenses={branchViewExpenses ?? expenses}
            selectedBranchId={selectedScopeBranchId}
            isDemoMode={demoMode}
            loading={loadingExpenses}
            error={expensesError}
            onSelectBranch={onSelectedScopeBranchChange ?? (() => undefined)}
            onViewDetails={onOpenDetail}
            onEdit={onOpenEdit}
            onRequestDelete={onRequestDelete}
          />
        ) : resolvedSection === "company" ? (
          <CompanyExpensesSection
            expenses={expenses}
            isDemoMode={demoMode}
            loading={loadingExpenses}
            error={expensesError}
            onViewDetails={onOpenDetail}
            onEdit={onOpenEdit}
            onRequestDelete={onRequestDelete}
          />
        ) : resolvedSection === "analytics" ? (
          <div className="ops-dashboard-stack">
            <ExpenseSummarySection
              summary={summary}
              loading={loadingSummary}
              error={summaryError}
              isDemoMode={demoMode}
              showCharts={true}
              onRetry={onRefresh}
            />
          </div>
        ) : resolvedSection === "overview" ? (
          <div className="ops-dashboard-stack">
            <ExpenseSummarySection
              summary={summary}
              loading={loadingSummary}
              error={summaryError}
              isDemoMode={demoMode}
              showCharts={true}
              onRetry={onRefresh}
            />
          </div>
        ) : (
        <div className="ops-dashboard-stack">
          <ExpenseSummarySection
            summary={summary}
            loading={loadingSummary}
            error={summaryError}
            isDemoMode={demoMode}
            showCharts={true}
            onRetry={onRefresh}
          />

          {demoMode && demoMonthlyTotals.length > 0 ? (
            <section className="ops-section-card" aria-label="Sample monthly expense overview">
              <div className="ops-section-header">
                <div className="ops-section-title-group">
                  <span className="badge badge-warning">DEMO DATA · Monthly Overview</span>
                  <h2 style={{ fontSize: "1.15rem", marginTop: "6px" }}>
                    Illustrative Monthly Expense &amp; Category Summary
                  </h2>
                </div>
              </div>
              <div className="ops-summary-grid">
                {demoMonthlyTotals.map((m) => (
                  <div key={m.month} className="ops-summary-tile">
                    <span className="ops-summary-tile-label">{m.label}</span>
                    <strong>₹{m.totalAmount.toLocaleString("en-IN")}</strong>
                    <span className="ops-cell-secondary">
                      {m.count} demo entr{m.count === 1 ? "y" : "ies"}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <div className="ops-filter-bar" role="search" aria-label="Filter expenses">
            <div className="field-group">
              <label htmlFor="exp-filter-search" className="field-label">
                Search Name or Vendor
              </label>
              <div className="search-input-wrap">
                <input
                  id="exp-filter-search"
                  type="search"
                  className="input"
                  placeholder="Expense name or vendor..."
                  value={filters.q}
                  onChange={(e) => onFiltersChange({ ...filters, q: e.target.value })}
                />
                {filters.q ? (
                  <button
                    type="button"
                    className="search-clear-btn"
                    onClick={() => onFiltersChange({ ...filters, q: "" })}
                    aria-label="Clear search"
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="exp-filter-category" className="field-label">
                Category
              </label>
              <select
                id="exp-filter-category"
                className="select"
                value={filters.category}
                onChange={(e) => onFiltersChange({ ...filters, category: e.target.value })}
              >
                <option value="">All categories</option>
                {categoryOptions.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="exp-filter-payment-method" className="field-label">
                Payment Method
              </label>
              <select
                id="exp-filter-payment-method"
                className="select"
                value={filters.payment_method ?? ""}
                onChange={(e) => onFiltersChange({ ...filters, payment_method: e.target.value })}
              >
                <option value="">All methods</option>
                {EXPENSE_PAYMENT_METHODS.map((method) => (
                  <option key={method} value={method}>
                    {method}
                  </option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="exp-filter-type" className="field-label">
                Expense Type
              </label>
              <select
                id="exp-filter-type"
                className="select"
                value={filters.expense_type}
                onChange={(e) =>
                  onFiltersChange({
                    ...filters,
                    expense_type: e.target.value as ExpenseFilterState["expense_type"],
                    branch_id: e.target.value === "company_wide" ? "" : filters.branch_id,
                  })
                }
              >
                <option value="">All types</option>
                <option value="branch">Branch Expense</option>
                <option value="company_wide">Company-Wide</option>
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="exp-filter-branch" className="field-label">
                Branch
              </label>
              <select
                id="exp-filter-branch"
                className="select"
                value={filters.branch_id}
                disabled={filters.expense_type === "company_wide"}
                onChange={(e) => onFiltersChange({ ...filters, branch_id: e.target.value })}
              >
                <option value="">All branches</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name} ({branch.code})
                  </option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="exp-filter-from" className="field-label">
                From Date
              </label>
              <input
                id="exp-filter-from"
                type="date"
                className="input"
                value={filters.date_from}
                onChange={(e) => onFiltersChange({ ...filters, date_from: e.target.value })}
              />
            </div>

            <div className="field-group">
              <label htmlFor="exp-filter-to" className="field-label">
                To Date
              </label>
              <input
                id="exp-filter-to"
                type="date"
                className="input"
                value={filters.date_to}
                onChange={(e) => onFiltersChange({ ...filters, date_to: e.target.value })}
              />
            </div>

            <div className="field-group">
              <label htmlFor="exp-filter-sort" className="field-label">
                Sort By
              </label>
              <select
                id="exp-filter-sort"
                className="select"
                value={`${filters.sort_by}:${filters.sort_dir}`}
                onChange={(e) => {
                  const [sortBy, sortDir] = e.target.value.split(":") as [
                    ExpenseFilterState["sort_by"],
                    ExpenseFilterState["sort_dir"],
                  ];
                  onFiltersChange({ ...filters, sort_by: sortBy, sort_dir: sortDir });
                }}
              >
                <option value="expense_date:desc">Date (Newest first)</option>
                <option value="expense_date:asc">Date (Oldest first)</option>
                <option value="amount:desc">Amount (Highest first)</option>
                <option value="amount:asc">Amount (Lowest first)</option>
              </select>
            </div>

            <div className="ops-filter-actions">
              {filtersActive ? (
                <Button variant="secondary" size="sm" onClick={onResetFilters}>
                  Reset filters
                </Button>
              ) : null}
            </div>
          </div>

          <ExpenseTable
            expenses={expenses}
            pagination={pagination}
            activeTab={activeTab}
            loading={loadingExpenses}
            error={expensesError}
            hasActiveFilters={filtersActive}
            busyExpenseId={busyExpenseId}
            readOnlyDemo={demoMode}
            onTabChange={onTabChange}
            onRetry={onRefresh}
            onClearFilters={onResetFilters}
            onCreateClick={demoMode ? undefined : onOpenCreate}
            onPageChange={onPageChange}
            onViewDetails={onOpenDetail}
            onEdit={onOpenEdit}
            onRequestDelete={onRequestDelete}
          />
        </div>
        )}
      </div>

      <ExpenseFormModal
        isOpen={formModalOpen}
        expense={editingExpense}
        branches={branches}
        defaultType={activeTab === "company_wide" ? "company_wide" : "branch"}
        onClose={onCloseFormModal}
        onSaved={onSaved}
      />

      <ExpenseDetailModal
        expense={detailExpense}
        onClose={onCloseDetailModal}
        onEdit={onOpenEdit}
        onRequestDelete={onRequestDelete}
      />

      <ExpenseDeleteConfirmModal
        expense={deleteConfirmExpense}
        submitting={deleteConfirmExpense !== null && busyExpenseId === deleteConfirmExpense.id}
        error={deleteError}
        onConfirm={onConfirmDelete}
        onCancel={onCancelDelete}
      />
    </section>
  );
}

export function ExpenseManagementPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const viewFromUrl = parseFinanceSectionParam(searchParams.get("view"));

  const [financeSection, setFinanceSection] = useState<FinanceSectionView>(viewFromUrl);
  const [financeScope, setFinanceScope] = useState<FinanceViewScope>("overall");
  const [selectedScopeBranchId, setSelectedScopeBranchId] = useState<number | null>(null);
  const [reportsSubView, setReportsSubView] = useState<"expense_reports" | "profit_loss">("expense_reports");

  useEffect(() => {
    setFinanceSection(parseFinanceSectionParam(searchParams.get("view")));
  }, [searchParams]);

  const [filters, setFilters] = useState<ExpenseFilterState>(EMPTY_EXPENSE_FILTERS);
  const [debouncedQ, setDebouncedQ] = useState("");
  const [activeTab, setActiveTab] = useState<ExpenseTabView>("all");
  const [page, setPage] = useState(1);

  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [busyExpenseId, setBusyExpenseId] = useState<number | null>(null);
  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<ExpenseRecord | null>(null);
  const [detailExpense, setDetailExpense] = useState<ExpenseRecord | null>(null);
  const [deleteConfirmExpense, setDeleteConfirmExpense] = useState<ExpenseRecord | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [plBranchId, setPlBranchId] = useState<number | null>(null);
  const [plDateFrom, setPlDateFrom] = useState("");
  const [plDateTo, setPlDateTo] = useState("");
  const [plExporting, setPlExporting] = useState(false);

  const [reportType, setReportType] = useState<ExpenseReportType>("monthly");
  const [reportCategory, setReportCategory] = useState("");
  const [reportPaymentMethod, setReportPaymentMethod] = useState("");
  const [reportDateFrom, setReportDateFrom] = useState("");
  const [reportDateTo, setReportDateTo] = useState("");
  const [reportExportingFormat, setReportExportingFormat] = useState<"xlsx" | "pdf" | "csv" | null>(null);

  const [demoMode, setDemoMode] = useState<boolean>(() =>
    readInitialDemoMode(searchParams.get("demo"))
  );

  useEffect(() => {
    const param = searchParams.get("demo");
    if (param === "1" || param === "true") {
      setDemoMode(true);
    } else if (param === "0" || param === "false") {
      setDemoMode(false);
    }
  }, [searchParams]);

  const demoOverview = useMemo(() => buildSampleDemoExpenseOverview(), []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQ(filters.q.trim());
    }, 260);
    return () => window.clearTimeout(timer);
  }, [filters.q]);

  const effectiveType = useMemo(() => {
    if (financeSection === "branches") return "branch" as const;
    if (financeSection === "company") return "company_wide" as const;
    if (financeScope === "branch") return "branch" as const;
    if (financeScope === "company_wide") return "company_wide" as const;
    if (activeTab !== "all") return activeTab;
    return filters.expense_type;
  }, [financeSection, financeScope, activeTab, filters.expense_type]);

  const parsedBranchId = useMemo(() => {
    if (effectiveType === "company_wide") return null;
    if (financeSection === "branches") {
      // Keep full branch pool loaded so all 4 comparison cards remain accurate while inspecting one branch
      return null;
    }
    if (financeScope === "branch") {
      return selectedScopeBranchId ?? (filters.branch_id ? Number(filters.branch_id) : null);
    }
    return filters.branch_id ? Number(filters.branch_id) : null;
  }, [effectiveType, financeSection, financeScope, selectedScopeBranchId, filters.branch_id]);

  const branchesState = useAsyncData((signal) => fetchPublicBranches(signal), []);
  const expensesState = useAsyncData(
    (signal) =>
      demoMode
        ? Promise.resolve(null)
        : fetchExpenses(
            {
              q: debouncedQ,
              category: filters.category,
              expense_type: effectiveType,
              branch_id: parsedBranchId,
              payment_method: filters.payment_method,
              date_from: filters.date_from,
              date_to: filters.date_to,
              sort_by: filters.sort_by,
              sort_dir: filters.sort_dir,
              page,
              limit: financeSection === "branches" || financeSection === "company" ? 50 : DEFAULT_EXPENSES_PAGE_SIZE,
            },
            signal
          ),
    [
      demoMode,
      financeSection,
      debouncedQ,
      filters.category,
      filters.payment_method,
      effectiveType,
      parsedBranchId,
      filters.date_from,
      filters.date_to,
      filters.sort_by,
      filters.sort_dir,
      page,
    ]
  );

  const summaryState = useAsyncData(
    (signal) =>
      demoMode
        ? Promise.resolve(null)
        : fetchExpenseSummary(
            {
              q: debouncedQ,
              category: filters.category,
              expense_type: effectiveType,
              branch_id: parsedBranchId,
              payment_method: filters.payment_method,
              date_from: filters.date_from,
              date_to: filters.date_to,
            },
            signal
          ),
    [
      demoMode,
      debouncedQ,
      filters.category,
      filters.payment_method,
      effectiveType,
      parsedBranchId,
      filters.date_from,
      filters.date_to,
    ]
  );

  const plState = useAsyncData(
    (signal) =>
      !demoMode && financeSection === "reports" && reportsSubView === "profit_loss"
        ? fetchProfitLossReport(
            {
              branch_id: plBranchId,
              date_from: plDateFrom || undefined,
              date_to: plDateTo || undefined,
            },
            signal
          )
        : Promise.resolve(null),
    [demoMode, financeSection, reportsSubView, plBranchId, plDateFrom, plDateTo]
  );

  const structuredReportState = useAsyncData(
    (signal) =>
      !demoMode && financeSection === "reports" && reportsSubView === "expense_reports"
        ? fetchStructuredExpenseReport(
            {
              report_type: reportType,
              scope: financeScope,
              branch_id: selectedScopeBranchId,
              category: reportCategory || undefined,
              payment_method: reportPaymentMethod || undefined,
              date_from: reportDateFrom || undefined,
              date_to: reportDateTo || undefined,
            },
            signal
          )
        : Promise.resolve(null),
    [
      demoMode,
      financeSection,
      reportsSubView,
      reportType,
      financeScope,
      selectedScopeBranchId,
      reportCategory,
      reportPaymentMethod,
      reportDateFrom,
      reportDateTo,
    ]
  );

  const handleFinanceSectionChange = useCallback(
    (next: FinanceSectionView) => {
      setFinanceSection(next);
      setPage(1);
      setSearchParams(next === "overview" ? {} : { view: next }, { replace: true });
    },
    [setSearchParams]
  );

  const handleFinanceScopeChange = useCallback((nextScope: FinanceViewScope) => {
    setFinanceScope(nextScope);
    if (nextScope !== "branch") {
      setSelectedScopeBranchId(null);
    }
    setPage(1);
  }, []);

  const handlePlExportCsv = useCallback(async () => {
    setPlExporting(true);
    try {
      const blob = await exportProfitLossReportCsv({
        branch_id: plBranchId,
        date_from: plDateFrom || undefined,
        date_to: plDateTo || undefined,
      });
      triggerBlobDownload(blob, "hotelhgrand-profit-loss-report.csv");
    } catch (err) {
      setFeedbackBanner({
        type: "error",
        message: err instanceof Error ? err.message : "Unable to export Profit & Loss CSV.",
      });
    } finally {
      setPlExporting(false);
    }
  }, [plBranchId, plDateFrom, plDateTo]);

  const demoScopedData = useMemo(() => {
    const qLower = debouncedQ.toLowerCase();
    const filtered = demoOverview.expenses.filter((exp) => {
      if (effectiveType && exp.expense_type !== effectiveType) return false;
      if (parsedBranchId && exp.branch_id !== parsedBranchId) return false;
      if (filters.category && exp.category !== filters.category) return false;
      if (filters.payment_method && (exp.payment_method ?? "") !== filters.payment_method) {
        return false;
      }
      if (filters.date_from && exp.expense_date < filters.date_from) return false;
      if (filters.date_to && exp.expense_date > filters.date_to) return false;
      if (
        qLower &&
        !exp.expense_name.toLowerCase().includes(qLower) &&
        !(exp.vendor_name ?? "").toLowerCase().includes(qLower)
      ) {
        return false;
      }
      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      const dir = filters.sort_dir === "asc" ? 1 : -1;
      if (filters.sort_by === "amount") {
        return (a.amount - b.amount) * dir;
      }
      return a.expense_date.localeCompare(b.expense_date) * dir;
    });

    return {
      expenses: sorted,
      summary: {
        ...computeExpenseSummaryFromRecords(sorted),
        filters: {
          q: debouncedQ || null,
          category: filters.category || null,
          expense_type: effectiveType || null,
          branch_id: parsedBranchId,
          date_from: filters.date_from || null,
          date_to: filters.date_to || null,
        },
      },
    };
  }, [
    demoOverview.expenses,
    effectiveType,
    parsedBranchId,
    filters.category,
    filters.payment_method,
    filters.date_from,
    filters.date_to,
    filters.sort_by,
    filters.sort_dir,
    debouncedQ,
  ]);

  const demoStructuredReport = useMemo(
    () =>
      buildDemoStructuredExpenseReport(demoOverview.expenses, {
        report_type: reportType,
        scope: financeScope,
        branch_id: selectedScopeBranchId,
        category: reportCategory,
        payment_method: reportPaymentMethod,
        date_from: reportDateFrom,
        date_to: reportDateTo,
      }),
    [
      demoOverview.expenses,
      reportType,
      financeScope,
      selectedScopeBranchId,
      reportCategory,
      reportPaymentMethod,
      reportDateFrom,
      reportDateTo,
    ]
  );

  const handleReportExport = useCallback(
    async (format: "xlsx" | "pdf" | "csv") => {
      setReportExportingFormat(format);
      try {
        if (demoMode) {
          const { blob, filename } = buildDemoReportExportBlob(demoStructuredReport, format);
          triggerBlobDownload(blob, filename);
        } else {
          const blob = await exportStructuredExpenseReport(format, {
            report_type: reportType,
            scope: financeScope,
            branch_id: selectedScopeBranchId,
            category: reportCategory || undefined,
            payment_method: reportPaymentMethod || undefined,
            date_from: reportDateFrom || undefined,
            date_to: reportDateTo || undefined,
          });
          triggerBlobDownload(blob, `hotelhgrand-report-${reportType}-${financeScope}.${format}`);
        }
      } catch (err) {
        setFeedbackBanner({
          type: "error",
          message: err instanceof Error ? err.message : `Unable to export ${format.toUpperCase()} report.`,
        });
      } finally {
        setReportExportingFormat(null);
      }
    },
    [
      demoMode,
      demoStructuredReport,
      reportType,
      financeScope,
      selectedScopeBranchId,
      reportCategory,
      reportPaymentMethod,
      reportDateFrom,
      reportDateTo,
    ]
  );

  const handleRefresh = useCallback(() => {
    branchesState.reload();
    if (!demoMode) {
      expensesState.reload();
      summaryState.reload();
      if (financeSection === "reports") {
        if (reportsSubView === "profit_loss") {
          plState.reload();
        } else {
          structuredReportState.reload();
        }
      }
    }
  }, [
    branchesState,
    demoMode,
    expensesState,
    summaryState,
    financeSection,
    reportsSubView,
    plState,
    structuredReportState,
  ]);

  const handleFiltersChange = useCallback((next: ExpenseFilterState) => {
    setFilters(next);
    setPage(1);
  }, []);

  const handleTabChange = useCallback((tab: ExpenseTabView) => {
    setActiveTab(tab);
    setPage(1);
  }, []);

  const handleResetFilters = useCallback(() => {
    setFilters(EMPTY_EXPENSE_FILTERS);
    setDebouncedQ("");
    setActiveTab("all");
    setFinanceScope("overall");
    setSelectedScopeBranchId(null);
    setPage(1);
  }, []);

  const handleSaved = useCallback(
    (saved: ExpenseRecord, message: string) => {
      setFormModalOpen(false);
      setEditingExpense(null);
      setFeedbackBanner({
        type: "success",
        message: message || `Saved expense ${saved.expense_name}.`,
      });
      expensesState.reload();
      summaryState.reload();
    },
    [expensesState, summaryState]
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteConfirmExpense) {
      return;
    }
    setDeleteError(null);
    setBusyExpenseId(deleteConfirmExpense.id);
    try {
      const res = await deleteExpense(deleteConfirmExpense.id);
      setDeleteConfirmExpense(null);
      setDetailExpense((prev) =>
        prev && prev.id === deleteConfirmExpense.id ? null : prev
      );
      setFeedbackBanner({
        type: "success",
        message: res.message || "Expense deleted successfully.",
      });
      expensesState.reload();
      summaryState.reload();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Unable to delete expense.");
    } finally {
      setBusyExpenseId(null);
    }
  }, [deleteConfirmExpense, expensesState, summaryState]);

  const demoProfitLossReport = useMemo(
    () =>
      buildDemoProfitLossReport(demoOverview.expenses, {
        branch_id: plBranchId,
        date_from: plDateFrom,
        date_to: plDateTo,
      }),
    [demoOverview.expenses, plBranchId, plDateFrom, plDateTo]
  );

  const handleToggleDemoMode = useCallback((enabled: boolean) => {
    setDemoMode(enabled);
    if (typeof window !== "undefined") {
      try {
        if (enabled) {
          window.sessionStorage.setItem(DEMO_MODE_STORAGE_KEY, "1");
        } else {
          window.sessionStorage.removeItem(DEMO_MODE_STORAGE_KEY);
        }
      } catch {
        // ignore storage errors
      }
    }
    setDetailExpense(null);
    setEditingExpense(null);
    setDeleteConfirmExpense(null);
    setFormModalOpen(false);
    setPage(1);
  }, []);

  const resolvedBranches = useMemo(
    () => (branchesState.data && branchesState.data.length > 0 ? branchesState.data : DEMO_PUBLIC_BRANCHES),
    [branchesState.data]
  );

  return (
    <ExpenseManagementView
      user={user}
      expenses={demoMode ? demoScopedData.expenses : expensesState.data?.expenses ?? []}
      branchViewExpenses={demoMode ? demoOverview.expenses : expensesState.data?.expenses ?? []}
      pagination={
        demoMode
          ? {
              page: 1,
              limit: 50,
              total: demoScopedData.expenses.length,
              total_pages: 1,
              has_next: false,
              has_prev: false,
            }
          : expensesState.data?.pagination ?? null
      }
      summary={demoMode ? demoScopedData.summary : summaryState.data}
      branches={demoMode ? [...DEMO_PUBLIC_BRANCHES] : resolvedBranches}
      loadingExpenses={demoMode ? false : expensesState.loading}
      loadingSummary={demoMode ? false : summaryState.loading}
      expensesError={demoMode ? null : expensesState.error}
      summaryError={demoMode ? null : summaryState.error}
      filters={filters}
      activeTab={activeTab}
      feedbackBanner={feedbackBanner}
      busyExpenseId={busyExpenseId}
      formModalOpen={formModalOpen}
      editingExpense={editingExpense}
      detailExpense={detailExpense}
      deleteConfirmExpense={deleteConfirmExpense}
      deleteError={deleteError}
      onFiltersChange={handleFiltersChange}
      onTabChange={handleTabChange}
      onResetFilters={handleResetFilters}
      onRefresh={handleRefresh}
      onPageChange={setPage}
      onDismissBanner={() => setFeedbackBanner(null)}
      onOpenCreate={() => {
        setFeedbackBanner(null);
        setEditingExpense(null);
        setFormModalOpen(true);
      }}
      onOpenEdit={(exp) => {
        setFeedbackBanner(null);
        setDetailExpense(null);
        setEditingExpense(exp);
        setFormModalOpen(true);
      }}
      onOpenDetail={(exp) => {
        setFeedbackBanner(null);
        setDetailExpense(exp);
      }}
      onCloseFormModal={() => {
        setFormModalOpen(false);
        setEditingExpense(null);
      }}
      onSaved={handleSaved}
      onCloseDetailModal={() => setDetailExpense(null)}
      onRequestDelete={(exp) => {
        setDetailExpense(null);
        setDeleteError(null);
        setDeleteConfirmExpense(exp);
      }}
      onConfirmDelete={handleConfirmDelete}
      onCancelDelete={() => {
        setDeleteConfirmExpense(null);
        setDeleteError(null);
      }}
      financeSection={financeSection}
      onFinanceSectionChange={handleFinanceSectionChange}
      financeScope={financeScope}
      onFinanceScopeChange={handleFinanceScopeChange}
      selectedScopeBranchId={selectedScopeBranchId}
      onSelectedScopeBranchChange={(bid) => {
        setSelectedScopeBranchId(bid);
        setPage(1);
      }}
      reportsSubView={reportsSubView}
      onReportsSubViewChange={setReportsSubView}
      structuredReport={demoMode ? demoStructuredReport : structuredReportState.data}
      structuredReportLoading={demoMode ? false : structuredReportState.loading}
      structuredReportError={demoMode ? null : structuredReportState.error}
      reportType={reportType}
      reportExportingFormat={reportExportingFormat}
      reportCategory={reportCategory}
      reportPaymentMethod={reportPaymentMethod}
      reportDateFrom={reportDateFrom}
      reportDateTo={reportDateTo}
      onReportTypeChange={setReportType}
      onReportCategoryChange={setReportCategory}
      onReportPaymentMethodChange={setReportPaymentMethod}
      onReportDateFromChange={setReportDateFrom}
      onReportDateToChange={setReportDateTo}
      onReportResetFilters={() => {
        setReportCategory("");
        setReportPaymentMethod("");
        setReportDateFrom("");
        setReportDateTo("");
        setFinanceScope("overall");
        setSelectedScopeBranchId(null);
      }}
      onReportRefresh={() => {
        if (!demoMode) structuredReportState.reload();
      }}
      onReportExport={(fmt) => {
        void handleReportExport(fmt);
      }}
      sectionView={reportsSubView === "profit_loss" && financeSection === "reports" ? "profit_loss" : "expenses"}
      profitLossReport={demoMode ? demoProfitLossReport : plState.data}
      profitLossLoading={demoMode ? false : plState.loading}
      profitLossExporting={plExporting}
      profitLossError={demoMode ? null : plState.error}
      plBranchId={plBranchId}
      plDateFrom={plDateFrom}
      plDateTo={plDateTo}
      onPlBranchChange={setPlBranchId}
      onPlDateFromChange={setPlDateFrom}
      onPlDateToChange={setPlDateTo}
      onPlResetFilters={() => {
        setPlBranchId(null);
        setPlDateFrom("");
        setPlDateTo("");
      }}
      onPlRefresh={() => {
        if (!demoMode) plState.reload();
      }}
      onPlExportCsv={() => {
        if (!demoMode) {
          void handlePlExportCsv();
        }
      }}
      demoMode={demoMode}
      onToggleDemoMode={handleToggleDemoMode}
      demoMonthlyTotals={demoOverview.monthlyTotals}
      demoSampleCategories={demoOverview.sampleCategoriesCovered}
    />
  );
}
