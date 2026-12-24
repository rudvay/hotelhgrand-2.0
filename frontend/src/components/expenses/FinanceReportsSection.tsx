import { Download, FileSpreadsheet, FileText, RefreshCw } from "lucide-react";
import type {
  ExpenseReportScope,
  ExpenseReportType,
  PublicBranch,
  StructuredExpenseReportResponse,
} from "../../types/api";
import { EXPENSE_CATEGORIES, EXPENSE_PAYMENT_METHODS } from "../../utils/expenses.ts";
import { formatInr } from "../../utils/format.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";

export interface FinanceReportsSectionProps {
  report: StructuredExpenseReportResponse | null;
  branches: readonly PublicBranch[];
  reportType: ExpenseReportType;
  scope: ExpenseReportScope;
  branchId: number | null;
  category: string;
  paymentMethod: string;
  dateFrom: string;
  dateTo: string;
  loading?: boolean;
  exportingFormat?: "xlsx" | "pdf" | "csv" | null;
  error?: string | null;
  isDemoMode?: boolean;
  onReportTypeChange: (val: ExpenseReportType) => void;
  onScopeChange: (val: ExpenseReportScope) => void;
  onBranchChange: (val: number | null) => void;
  onCategoryChange: (val: string) => void;
  onPaymentMethodChange: (val: string) => void;
  onDateFromChange: (val: string) => void;
  onDateToChange: (val: string) => void;
  onResetFilters: () => void;
  onRefresh: () => void;
  onExport: (format: "xlsx" | "pdf" | "csv") => void;
}

const REPORT_TYPE_OPTIONS: Array<{ value: ExpenseReportType; label: string }> = [
  { value: "daily", label: "Daily Report" },
  { value: "weekly", label: "Weekly Report" },
  { value: "monthly", label: "Monthly Report" },
  { value: "quarterly", label: "Quarterly Report" },
  { value: "annual", label: "Annual Report" },
  { value: "branch_wise", label: "Branch-Wise Report" },
  { value: "category_wise", label: "Category-Wise Report" },
  { value: "company_wide", label: "Company-Wide Report" },
];

export function FinanceReportsSection({
  report,
  branches,
  reportType,
  scope,
  branchId,
  category,
  paymentMethod,
  dateFrom,
  dateTo,
  loading = false,
  exportingFormat = null,
  error = null,
  isDemoMode = false,
  onReportTypeChange,
  onScopeChange,
  onBranchChange,
  onCategoryChange,
  onPaymentMethodChange,
  onDateFromChange,
  onDateToChange,
  onResetFilters,
  onRefresh,
  onExport,
}: FinanceReportsSectionProps) {
  return (
    <div className="ops-dashboard-stack">
      <section className="ops-section-card" aria-labelledby="finance-reports-heading">
        <div className="ops-section-header">
          <div className="ops-section-title-group">
            <span className="eyebrow">
              Owner Financial Reporting {isDemoMode ? "· DEMO DATA" : ""}
            </span>
            <h2 id="finance-reports-heading" style={{ fontSize: "1.25rem" }}>
              Financial &amp; Expense Reports
            </h2>
            <p className="ops-status-note">
              Generate Daily, Weekly, Monthly, Quarterly, Annual, Branch-Wise, Category-Wise, and
              Company-Wide reports with Excel (.xlsx), PDF, and CSV exports.
            </p>
          </div>

          <div className="ops-inline-badges">
            <Button variant="secondary" size="sm" onClick={onRefresh} disabled={loading}>
              <RefreshCw size={14} aria-hidden="true" />
              Refresh
            </Button>
            <Button
              variant="gold"
              size="sm"
              onClick={() => onExport("xlsx")}
              disabled={Boolean(exportingFormat) || loading || !report}
            >
              <FileSpreadsheet size={14} aria-hidden="true" />
              {exportingFormat === "xlsx" ? "Exporting..." : "Export Excel"}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => onExport("pdf")}
              disabled={Boolean(exportingFormat) || loading || !report}
            >
              <FileText size={14} aria-hidden="true" />
              {exportingFormat === "pdf" ? "Exporting..." : "Export PDF"}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onExport("csv")}
              disabled={Boolean(exportingFormat) || loading || !report}
            >
              <Download size={14} aria-hidden="true" />
              {exportingFormat === "csv" ? "Exporting..." : "Export CSV"}
            </Button>
          </div>
        </div>

        <div className="ops-filter-grid">
          <div className="field-group">
            <label htmlFor="rep-type" className="field-label">Report Type</label>
            <select
              id="rep-type"
              className="select"
              value={reportType}
              onChange={(e) => onReportTypeChange(e.target.value as ExpenseReportType)}
            >
              {REPORT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="rep-scope" className="field-label">Finance View</label>
            <select
              id="rep-scope"
              className="select"
              value={scope}
              disabled={reportType === "company_wide"}
              onChange={(e) => onScopeChange(e.target.value as ExpenseReportScope)}
            >
              <option value="overall">Consolidated Overall</option>
              <option value="branch">Branch-Wise Only</option>
              <option value="company_wide">Company-Wide Only</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="rep-branch" className="field-label">Branch Filter</label>
            <select
              id="rep-branch"
              className="select"
              value={branchId ?? ""}
              disabled={scope === "company_wide" || reportType === "company_wide"}
              onChange={(e) => onBranchChange(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">All Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.code})
                </option>
              ))}
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="rep-cat" className="field-label">Category</label>
            <select
              id="rep-cat"
              className="select"
              value={category}
              onChange={(e) => onCategoryChange(e.target.value)}
            >
              <option value="">All Categories</option>
              {(isDemoMode
                ? Array.from(
                    new Set([
                      "Salaries",
                      "Food & Kitchen",
                      "Utilities",
                      "Maintenance",
                      "Housekeeping",
                      "Marketing",
                      "Software & Administration",
                      "Miscellaneous",
                      ...EXPENSE_CATEGORIES,
                    ])
                  )
                : EXPENSE_CATEGORIES
              ).map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="rep-pm" className="field-label">Payment Method</label>
            <select
              id="rep-pm"
              className="select"
              value={paymentMethod}
              onChange={(e) => onPaymentMethodChange(e.target.value)}
            >
              <option value="">All Methods</option>
              {EXPENSE_PAYMENT_METHODS.map((pm) => (
                <option key={pm} value={pm}>
                  {pm}
                </option>
              ))}
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="rep-from" className="field-label">From Date</label>
            <input
              id="rep-from"
              type="date"
              className="input"
              value={dateFrom}
              onChange={(e) => onDateFromChange(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label htmlFor="rep-to" className="field-label">To Date</label>
            <input
              id="rep-to"
              type="date"
              className="input"
              value={dateTo}
              onChange={(e) => onDateToChange(e.target.value)}
            />
          </div>

          <div className="ops-filter-actions">
            <Button variant="secondary" size="sm" onClick={onResetFilters}>
              Reset filters
            </Button>
          </div>
        </div>
      </section>

      {loading && !report ? (
        <section className="ops-section-card">
          <LoadingState label="Generating structured financial report..." />
        </section>
      ) : error && !report ? (
        <section className="ops-section-card">
          <ErrorState title="Unable to load financial report" message={error} onRetry={onRefresh} />
        </section>
      ) : report ? (
        <section className="ops-section-card" aria-label="Generated report preview">
          <div className="ops-section-header">
            <div>
              <div className="ops-inline-badges">
                <h3 style={{ margin: 0, fontSize: "1.125rem" }}>{report.title}</h3>
                {report.is_demo || isDemoMode ? (
                  <span className="badge badge-warning">DEMO DATA</span>
                ) : null}
              </div>
              <p className="ops-status-note" style={{ marginTop: "4px" }}>
                <strong>Scope:</strong> {report.scope_label} · <strong>Period:</strong>{" "}
                {report.period_label} · <strong>Transactions:</strong> {report.summary.record_count}
              </p>
            </div>
            <div className="ops-cell-primary" style={{ fontSize: "1.25rem" }}>
              Total: {formatInr(report.summary.total_expenses)}
            </div>
          </div>

          {report.transactions.length === 0 ? (
            <EmptyState
              icon={<FileText size={24} />}
              title="No expenses in selected report window"
              message="No financial expense transactions matched the chosen report type, scope, and date filters."
            />
          ) : (
            <div className="ops-table-card">
              <div className="ops-table-wrap">
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Title</th>
                      <th scope="col">Category</th>
                      <th scope="col">Scope / Branch</th>
                      <th scope="col">Payment Method</th>
                      <th scope="col" className="ops-cell-num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.transactions.map((tx) => (
                      <tr key={tx.id}>
                        <td>{tx.expense_date}</td>
                        <td className="ops-cell-primary">{tx.expense_name}</td>
                        <td><span className="badge badge-neutral">{tx.category}</span></td>
                        <td>{tx.branch_name}</td>
                        <td>{tx.payment_method}</td>
                        <td className="ops-cell-num">{formatInr(tx.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
