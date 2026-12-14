import { Plus, RefreshCw, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "../components/common/Button.tsx";
import { ExpenseDeleteConfirmModal } from "../components/expenses/ExpenseDeleteConfirmModal.tsx";
import { ExpenseDetailModal } from "../components/expenses/ExpenseDetailModal.tsx";
import { ExpenseFormModal } from "../components/expenses/ExpenseFormModal.tsx";
import { ExpenseSummarySection } from "../components/expenses/ExpenseSummarySection.tsx";
import { ExpenseTable, type ExpenseTabView } from "../components/expenses/ExpenseTable.tsx";
import { ProfitLossSection } from "../components/expenses/ProfitLossSection.tsx";
import { useAuth } from "../context/AuthContext.tsx";
import { useAsyncData } from "../hooks/useAsyncData.ts";
import {
  deleteExpense,
  fetchExpenses,
  fetchExpenseSummary,
} from "../services/expensesApi.ts";
import { fetchPublicBranches } from "../services/publicApi.ts";
import { exportProfitLossReportCsv, fetchProfitLossReport } from "../services/reportsApi.ts";
import type {
  AuthUser,
  ExpenseRecord,
  ExpenseSummaryResponse,
  PaginationMeta,
  ProfitLossReportResponse,
  PublicBranch,
} from "../types/api";
import {
  EMPTY_EXPENSE_FILTERS,
  EXPENSE_CATEGORIES,
  hasActiveExpenseFilters,
  type ExpenseFilterState,
} from "../utils/expenses.ts";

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
}: ExpenseManagementViewProps) {
  const filtersActive = hasActiveExpenseFilters(filters) || activeTab !== "all";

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
            <Button
              variant="secondary"
              onClick={onRefresh}
              disabled={loadingExpenses || loadingSummary}
            >
              <RefreshCw size={16} aria-hidden="true" />
              Refresh
            </Button>
            <Button variant="primary" onClick={onOpenCreate}>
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
          <span className="badge badge-gold">Owner Exclusive</span>
        </div>

        {onSectionViewChange ? (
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

        {sectionView === "profit_loss" && onPlRefresh && onPlExportCsv ? (
          <ProfitLossSection
            report={profitLossReport}
            branches={branches}
            branchId={plBranchId}
            dateFrom={plDateFrom}
            dateTo={plDateTo}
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
        <div className="ops-dashboard-stack">
          <ExpenseSummarySection
            summary={summary}
            loading={loadingSummary}
            error={summaryError}
            onRetry={onRefresh}
          />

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
                {EXPENSE_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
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
            onTabChange={onTabChange}
            onRetry={onRefresh}
            onClearFilters={onResetFilters}
            onCreateClick={onOpenCreate}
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

  const [sectionView, setSectionView] = useState<"expenses" | "profit_loss">("expenses");
  const [plBranchId, setPlBranchId] = useState<number | null>(null);
  const [plDateFrom, setPlDateFrom] = useState("");
  const [plDateTo, setPlDateTo] = useState("");
  const [plExporting, setPlExporting] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQ(filters.q.trim());
    }, 260);
    return () => window.clearTimeout(timer);
  }, [filters.q]);

  const effectiveType = activeTab !== "all" ? activeTab : filters.expense_type;
  const parsedBranchId =
    effectiveType !== "company_wide" && filters.branch_id
      ? Number(filters.branch_id)
      : null;

  const branchesState = useAsyncData((signal) => fetchPublicBranches(signal), []);
  const expensesState = useAsyncData(
    (signal) =>
      fetchExpenses(
        {
          q: debouncedQ,
          category: filters.category,
          expense_type: effectiveType,
          branch_id: parsedBranchId,
          date_from: filters.date_from,
          date_to: filters.date_to,
          sort_by: filters.sort_by,
          sort_dir: filters.sort_dir,
          page,
          limit: DEFAULT_EXPENSES_PAGE_SIZE,
        },
        signal
      ),
    [
      debouncedQ,
      filters.category,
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
      fetchExpenseSummary(
        {
          q: debouncedQ,
          category: filters.category,
          expense_type: effectiveType,
          branch_id: parsedBranchId,
          date_from: filters.date_from,
          date_to: filters.date_to,
        },
        signal
      ),
    [
      debouncedQ,
      filters.category,
      effectiveType,
      parsedBranchId,
      filters.date_from,
      filters.date_to,
    ]
  );

  const plState = useAsyncData(
    (signal) =>
      sectionView === "profit_loss"
        ? fetchProfitLossReport(
            {
              branch_id: plBranchId,
              date_from: plDateFrom || undefined,
              date_to: plDateTo || undefined,
            },
            signal
          )
        : Promise.resolve(null),
    [sectionView, plBranchId, plDateFrom, plDateTo]
  );

  const handlePlExportCsv = useCallback(async () => {
    setPlExporting(true);
    try {
      const blob = await exportProfitLossReportCsv({
        branch_id: plBranchId,
        date_from: plDateFrom || undefined,
        date_to: plDateTo || undefined,
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "hotelhgrand-profit-loss-report.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setFeedbackBanner({
        type: "error",
        message: err instanceof Error ? err.message : "Unable to export Profit & Loss CSV.",
      });
    } finally {
      setPlExporting(false);
    }
  }, [plBranchId, plDateFrom, plDateTo]);

  const handleRefresh = useCallback(() => {
    branchesState.reload();
    expensesState.reload();
    summaryState.reload();
    if (sectionView === "profit_loss") {
      plState.reload();
    }
  }, [branchesState, expensesState, summaryState, sectionView, plState]);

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

  return (
    <ExpenseManagementView
      user={user}
      expenses={expensesState.data?.expenses ?? []}
      pagination={expensesState.data?.pagination ?? null}
      summary={summaryState.data}
      branches={branchesState.data ?? []}
      loadingExpenses={expensesState.loading}
      loadingSummary={summaryState.loading}
      expensesError={expensesState.error}
      summaryError={summaryState.error}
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
      sectionView={sectionView}
      onSectionViewChange={setSectionView}
      profitLossReport={plState.data}
      profitLossLoading={plState.loading}
      profitLossExporting={plExporting}
      profitLossError={plState.error}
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
      onPlRefresh={() => plState.reload()}
      onPlExportCsv={() => {
        void handlePlExportCsv();
      }}
    />
  );
}
