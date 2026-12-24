import { Building2, ChevronLeft, ChevronRight, Edit3, Eye, Globe2, Paperclip, Plus, Receipt, Trash2 } from "lucide-react";
import type { ExpenseRecord, ExpenseType, PaginationMeta } from "../../types/api";
import { formatExpenseDate, getExpenseTypeLabel } from "../../utils/expenses.ts";
import { formatInr } from "../../utils/format.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";
import { buildVisiblePageNumbers } from "../operations/BookingOverviewTable.tsx";

export type ExpenseTabView = "all" | ExpenseType;

export interface ExpenseTableProps {
  expenses: readonly ExpenseRecord[];
  pagination?: PaginationMeta | null;
  activeTab: ExpenseTabView;
  loading?: boolean;
  error?: string | null;
  hasActiveFilters?: boolean;
  busyExpenseId?: number | null;
  readOnlyDemo?: boolean;
  onTabChange: (tab: ExpenseTabView) => void;
  onRetry?: () => void;
  onClearFilters?: () => void;
  onCreateClick?: () => void;
  onPageChange?: (page: number) => void;
  onViewDetails: (expense: ExpenseRecord) => void;
  onEdit: (expense: ExpenseRecord) => void;
  onRequestDelete: (expense: ExpenseRecord) => void;
}

export function ExpenseTable({
  expenses,
  pagination = null,
  activeTab,
  loading = false,
  error = null,
  hasActiveFilters = false,
  busyExpenseId = null,
  readOnlyDemo = false,
  onTabChange,
  onRetry,
  onClearFilters,
  onCreateClick,
  onPageChange,
  onViewDetails,
  onEdit,
  onRequestDelete,
}: ExpenseTableProps) {
  const totalCount = pagination ? pagination.total : expenses.length;
  const pageNumbers = pagination
    ? buildVisiblePageNumbers(pagination.page, pagination.total_pages)
    : [];
  const safePage = pagination ? Math.max(1, pagination.page) : 1;
  const safeTotalPages = pagination ? Math.max(1, pagination.total_pages) : 1;

  return (
    <section className="ops-section-card" aria-labelledby="expense-ledger-heading">
      <div className="ops-section-header">
        <div className="ops-section-title-group">
          <span className="eyebrow">Expense Ledger</span>
          <h2 id="expense-ledger-heading" style={{ fontSize: "1.25rem" }}>
            {activeTab === "branch"
              ? "Branch Expenses"
              : activeTab === "company_wide"
                ? "Company-Wide Expenses"
                : "All Recorded Expenses"}
          </h2>
          <p className="ops-status-note">
            Switch between combined, branch-specific, and company-wide expense lists.
          </p>
        </div>

        <div className="segmented-control" role="tablist" aria-label="Expense type lists">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "all"}
            className={`segment-btn ${activeTab === "all" ? "segment-btn-active" : ""}`}
            onClick={() => onTabChange("all")}
          >
            All ({totalCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "branch"}
            className={`segment-btn ${activeTab === "branch" ? "segment-btn-active" : ""}`}
            onClick={() => onTabChange("branch")}
          >
            Branch
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "company_wide"}
            className={`segment-btn ${activeTab === "company_wide" ? "segment-btn-active" : ""}`}
            onClick={() => onTabChange("company_wide")}
          >
            Company-Wide
          </button>
        </div>
      </div>

      {loading ? (
        <div className="ops-state-slot">
          <LoadingState label="Loading expense records..." />
        </div>
      ) : null}

      {!loading && error ? (
        <div className="ops-state-slot">
          <ErrorState title="Unable to load expenses" message={error} onRetry={onRetry} />
        </div>
      ) : null}

      {!loading && !error && expenses.length === 0 ? (
        <div className="ops-state-slot">
          <EmptyState
            icon={<Receipt size={24} />}
            title={hasActiveFilters ? "No matching expenses found" : "No expenses recorded yet"}
            message={
              hasActiveFilters
                ? "No expense records matched your search, category, branch, type, or date filters."
                : "Record your first branch or company-wide expense to begin tracking operational spending."
            }
            action={
              hasActiveFilters && onClearFilters ? (
                <Button variant="secondary" size="sm" onClick={onClearFilters}>
                  Clear filters
                </Button>
              ) : onCreateClick ? (
                <Button variant="primary" size="sm" onClick={onCreateClick}>
                  <Plus size={15} aria-hidden="true" />
                  Add Expense
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : null}

      {!loading && !error && expenses.length > 0 ? (
        <>
          <div className="ops-table-card ops-desktop-table-only">
            <div
              className="ops-table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Expense ledger table"
            >
              <table className="ops-table">
                <thead>
                  <tr>
                    <th scope="col">Expense</th>
                    <th scope="col">Category</th>
                    <th scope="col">Type &amp; Scope</th>
                    <th scope="col">Date</th>
                    <th scope="col" className="ops-cell-num">
                      Amount
                    </th>
                    <th scope="col">Receipt</th>
                    <th scope="col" className="ops-cell-num">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {expenses.map((expense) => {
                    const isBusy = busyExpenseId === expense.id;
                    return (
                      <tr key={expense.id}>
                        <td>
                          <div className="ops-cell-primary">{expense.expense_name}</div>
                          {expense.vendor_name ? (
                            <div className="ops-cell-secondary">Vendor: {expense.vendor_name}</div>
                          ) : null}
                        </td>
                        <td>
                          <span className="badge badge-neutral">{expense.category}</span>
                        </td>
                        <td>
                          <div className="ops-inline-badges">
                            <span
                              className={`badge ${
                                expense.expense_type === "branch" ? "badge-navy" : "badge-gold"
                              }`}
                            >
                              {expense.expense_type === "branch" ? (
                                <Building2 size={12} aria-hidden="true" />
                              ) : (
                                <Globe2 size={12} aria-hidden="true" />
                              )}
                              {getExpenseTypeLabel(expense.expense_type)}
                            </span>
                          </div>
                          <div className="ops-cell-secondary">
                            {expense.expense_type === "branch"
                              ? expense.branch?.name ?? `Branch #${expense.branch_id}`
                              : "All Properties"}
                          </div>
                        </td>
                        <td>{formatExpenseDate(expense.expense_date)}</td>
                        <td className="ops-cell-num">
                          <span className="ops-cell-primary">{formatInr(expense.amount)}</span>
                        </td>
                        <td>
                          {expense.receipt ? (
                            <span className="badge badge-success">
                              <Paperclip size={12} aria-hidden="true" />
                              Attached
                            </span>
                          ) : (
                            <span className="ops-cell-secondary">None</span>
                          )}
                        </td>
                        <td className="ops-cell-num">
                          <div
                            className="ops-lifecycle-action-bar"
                            style={{ justifyContent: "flex-end" }}
                          >
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={isBusy}
                              onClick={() => onViewDetails(expense)}
                              aria-label={`View ${expense.expense_name}`}
                            >
                              <Eye size={14} aria-hidden="true" />
                              View
                            </Button>
                            {!readOnlyDemo ? (
                              <>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  disabled={isBusy}
                                  onClick={() => onEdit(expense)}
                                  aria-label={`Edit ${expense.expense_name}`}
                                >
                                  <Edit3 size={14} aria-hidden="true" />
                                  Edit
                                </Button>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  className="ops-btn-danger-outline"
                                  disabled={isBusy}
                                  onClick={() => onRequestDelete(expense)}
                                  aria-label={`Delete ${expense.expense_name}`}
                                >
                                  <Trash2 size={14} aria-hidden="true" />
                                  Delete
                                </Button>
                              </>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {pagination && pagination.total_pages > 1 && onPageChange ? (
              <div className="ops-pagination">
                <span className="ops-pagination-meta">
                  Page {safePage} of {safeTotalPages} · {pagination.total} record
                  {pagination.total === 1 ? "" : "s"}
                </span>
                <div className="ops-pagination-controls">
                  <button
                    type="button"
                    className="ops-page-btn"
                    disabled={!pagination.has_prev}
                    onClick={() => onPageChange(safePage - 1)}
                    aria-label="Previous page"
                  >
                    <ChevronLeft size={15} aria-hidden="true" />
                    Prev
                  </button>
                  {pageNumbers.map((pageNum) => (
                    <button
                      key={pageNum}
                      type="button"
                      className={`ops-page-btn ${
                        pageNum === safePage ? "ops-page-btn-active" : ""
                      }`}
                      onClick={() => onPageChange(pageNum)}
                    >
                      {pageNum}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="ops-page-btn"
                    disabled={!pagination.has_next}
                    onClick={() => onPageChange(safePage + 1)}
                    aria-label="Next page"
                  >
                    Next
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          <div className="ops-mobile-list" role="list" aria-label="Expense records list">
            {expenses.map((expense) => {
              const isBusy = busyExpenseId === expense.id;
              return (
                <article key={expense.id} className="ops-mobile-row-card" role="listitem">
                  <div className="ops-mobile-row-header">
                    <div>
                      <div className="ops-cell-primary">{expense.expense_name}</div>
                      <div className="ops-cell-secondary">
                        {expense.category} · {formatExpenseDate(expense.expense_date)}
                      </div>
                    </div>
                    <span className="ops-cell-primary">{formatInr(expense.amount)}</span>
                  </div>

                  <div className="ops-mobile-meta-grid">
                    <div>
                      <div className="ops-cell-secondary">Scope</div>
                      <div style={{ fontWeight: 600 }}>
                        {expense.expense_type === "branch"
                          ? expense.branch?.name ?? `Branch #${expense.branch_id}`
                          : "Company-Wide"}
                      </div>
                    </div>
                    <div>
                      <div className="ops-cell-secondary">Vendor</div>
                      <div style={{ fontWeight: 600 }}>{expense.vendor_name ?? "—"}</div>
                    </div>
                  </div>

                  <div className="ops-lifecycle-action-bar" style={{ paddingTop: "6px" }}>
                    <Button variant="ghost" size="sm" disabled={isBusy} onClick={() => onViewDetails(expense)}>
                      <Eye size={14} aria-hidden="true" />
                      View
                    </Button>
                    {!readOnlyDemo ? (
                      <>
                        <Button variant="secondary" size="sm" disabled={isBusy} onClick={() => onEdit(expense)}>
                          <Edit3 size={14} aria-hidden="true" />
                          Edit
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          className="ops-btn-danger-outline"
                          disabled={isBusy}
                          onClick={() => onRequestDelete(expense)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          Delete
                        </Button>
                      </>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        </>
      ) : null}
    </section>
  );
}
