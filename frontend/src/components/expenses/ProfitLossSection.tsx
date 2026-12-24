import { AlertTriangle, BarChart3, Download, IndianRupee, Percent, RefreshCw, TrendingDown, TrendingUp } from "lucide-react";
import type { ProfitLossReportResponse, PublicBranch } from "../../types/api";
import { formatInr } from "../../utils/format.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";
import { OperationsKpiGrid, type OperationsKpiItem } from "../operations/OperationsKpiGrid.tsx";

export interface ProfitLossSectionProps {
  report: ProfitLossReportResponse | null;
  branches: readonly PublicBranch[];
  branchId: number | null;
  dateFrom: string;
  dateTo: string;
  loading?: boolean;
  exporting?: boolean;
  error?: string | null;
  onBranchChange: (branchId: number | null) => void;
  onDateFromChange: (value: string) => void;
  onDateToChange: (value: string) => void;
  onResetFilters: () => void;
  onRefresh: () => void;
  onExportCsv: () => void;
}

function formatMargin(val: number | null | undefined): string {
  if (typeof val !== "number" || !Number.isFinite(val)) {
    return "—";
  }
  return `${val.toFixed(2)}%`;
}

export function ProfitLossSection({
  report,
  branches,
  branchId,
  dateFrom,
  dateTo,
  loading = false,
  exporting = false,
  error = null,
  onBranchChange,
  onDateFromChange,
  onDateToChange,
  onResetFilters,
  onRefresh,
  onExportCsv,
}: ProfitLossSectionProps) {
  const summary = report?.summary;
  const hasReliableRevenue = Boolean(
    summary &&
      (summary.has_reliable_revenue ?? (summary.payment_count > 0 || summary.gross_revenue > 0))
  );
  const kpiItems: OperationsKpiItem[] = [
    {
      id: "pl-net-revenue",
      label: "Collected Net Revenue",
      value: summary ? (hasReliableRevenue ? formatInr(summary.net_revenue) : "Revenue data required") : "—",
      description: summary
        ? hasReliableRevenue
          ? `Gross ${formatInr(summary.gross_revenue)} · Refunds ${formatInr(summary.total_refunded)}`
          : "No collected payment revenue found for this period"
        : "Successfully collected payments minus refunds",
      accent: "navy",
      icon: <IndianRupee size={18} aria-hidden="true" />,
    },
    {
      id: "pl-total-expenses",
      label: "Total Expenses",
      value: summary ? formatInr(summary.total_expenses) : "—",
      description: summary
        ? `Branch ${formatInr(summary.branch_expenses_total)} · Company ${formatInr(
            summary.company_wide_expenses_total
          )}`
        : "Recorded branch and central expenses",
      accent: "gold",
      icon: <BarChart3 size={18} aria-hidden="true" />,
    },
    {
      id: "pl-net-profit",
      label: "Net Profit / Loss",
      value: summary ? (hasReliableRevenue ? formatInr(summary.net_profit_loss) : "N/A (Revenue required)") : "—",
      description: summary
        ? !hasReliableRevenue
          ? "Cannot compute genuine profit/loss without collected revenue"
          : summary.is_profitable
            ? "Net surplus after expenses"
            : "Net deficit for selected period"
        : "Net revenue minus total expenses",
      accent: "navy",
      badgeLabel: summary
        ? !hasReliableRevenue
          ? "Revenue Required"
          : summary.is_profitable
            ? "Profit"
            : "Loss"
        : undefined,
      badgeTone: summary
        ? !hasReliableRevenue
          ? "neutral"
          : summary.is_profitable
            ? "positive"
            : "warning"
        : "neutral",
      icon:
        summary && hasReliableRevenue && !summary.is_profitable ? (
          <TrendingDown size={18} aria-hidden="true" />
        ) : (
          <TrendingUp size={18} aria-hidden="true" />
        ),
    },
    {
      id: "pl-margin",
      label: "Profit Margin",
      value: hasReliableRevenue ? formatMargin(summary?.profit_margin_percent) : "—",
      description:
        !summary
          ? "Net Profit / Net Revenue"
          : !hasReliableRevenue
            ? "Requires reliable collected revenue data"
            : summary.net_revenue <= 0
              ? "Zero net revenue in period"
              : "Net Profit / Net Revenue",
      accent: "gold",
      icon: <Percent size={18} aria-hidden="true" />,
    },
  ];

  const hasFilters = Boolean(branchId || dateFrom || dateTo);
  const byBranch = report?.by_branch ?? [];
  const byCategory = report?.expense_by_category ?? [];
  const monthlyTrend = report?.monthly_trend ?? [];
  const hasActivity = Boolean(summary && (summary.payment_count > 0 || summary.expense_count > 0));

  return (
    <div className="ops-dashboard-stack">
      <section className="ops-section-card" aria-labelledby="pl-report-heading">
        <div className="ops-section-header">
          <div className="ops-section-title-group">
            <span className="eyebrow">Owner Financial Analytics</span>
            <h2 id="pl-report-heading" style={{ fontSize: "1.25rem" }}>
              Company &amp; Branch Profit &amp; Loss Report
            </h2>
            <p className="ops-status-note">
              Calculated from successfully collected retained payments minus recorded expenses.
              Unpaid bookings and post-cancellation holds are excluded.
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
              onClick={onExportCsv}
              disabled={exporting || loading || !report}
            >
              <Download size={14} aria-hidden="true" />
              {exporting ? "Exporting..." : "Export CSV"}
            </Button>
          </div>
        </div>

        <div className="ops-filter-grid">
          <div className="field-group">
            <label htmlFor="pl-filter-branch" className="field-label">
              Scope / Branch
            </label>
            <select
              id="pl-filter-branch"
              className="select"
              value={branchId ?? ""}
              onChange={(e) => onBranchChange(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">All Branches (Company-Wide)</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.code})
                </option>
              ))}
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="pl-filter-from" className="field-label">
              From Date
            </label>
            <input
              id="pl-filter-from"
              type="date"
              className="input"
              value={dateFrom}
              onChange={(e) => onDateFromChange(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label htmlFor="pl-filter-to" className="field-label">
              To Date
            </label>
            <input
              id="pl-filter-to"
              type="date"
              className="input"
              value={dateTo}
              onChange={(e) => onDateToChange(e.target.value)}
            />
          </div>

          {hasFilters ? (
            <div className="ops-filter-actions">
              <Button variant="secondary" size="sm" onClick={onResetFilters}>
                Reset filters
              </Button>
            </div>
          ) : null}
        </div>
      </section>

      {loading && !report ? (
        <section className="ops-section-card">
          <LoadingState label="Calculating Profit & Loss report..." />
        </section>
      ) : error && !report ? (
        <section className="ops-section-card">
          <ErrorState title="Unable to load Profit & Loss report" message={error} onRetry={onRefresh} />
        </section>
      ) : (
        <>
          {summary && !hasReliableRevenue ? (
            <div className="alert-banner alert-info" role="status">
              <AlertTriangle size={18} aria-hidden="true" />
              <div>
                <strong>Reliable collected revenue data is required for Profit &amp; Loss calculation.</strong>{" "}
                {summary.revenue_status_note ||
                  "No verified collected payment revenue exists for the selected scope and dates. Revenue and net profit/loss are never fabricated from demo or estimated figures."}
              </div>
            </div>
          ) : null}

          <OperationsKpiGrid columns={4} items={kpiItems} ariaLabel="Profit & Loss summary KPIs" />

          {!hasActivity ? (
            <section className="ops-section-card">
              <EmptyState
                icon={<BarChart3 size={24} />}
                title="No financial activity in this period"
                message="No collected payments or recorded expenses matched the selected date range and branch filter."
              />
            </section>
          ) : (
            <>
              <section className="ops-section-card" aria-labelledby="pl-branch-table-heading">
                <div className="ops-section-header">
                  <div className="ops-section-title-group">
                    <span className="eyebrow">Branch Comparison</span>
                    <h3 id="pl-branch-table-heading">Branch Revenue, Expenses &amp; Net Profit/Loss</h3>
                  </div>
                </div>
                <div className="ops-table-card">
                  <div className="ops-table-wrap" tabIndex={0}>
                    <table className="ops-table ops-table-compact">
                      <thead>
                        <tr>
                          <th scope="col">Branch</th>
                          <th scope="col" className="ops-cell-num">Gross Revenue</th>
                          <th scope="col" className="ops-cell-num">Refunds</th>
                          <th scope="col" className="ops-cell-num">Net Revenue</th>
                          <th scope="col" className="ops-cell-num">Branch Expenses</th>
                          <th scope="col" className="ops-cell-num">Net Profit / Loss</th>
                          <th scope="col" className="ops-cell-num">Margin</th>
                        </tr>
                      </thead>
                      <tbody>
                        {byBranch.map((row) => (
                          <tr key={row.branch_id}>
                            <th scope="row" style={{ fontWeight: 500 }}>
                              <div className="ops-cell-primary">{row.branch_name}</div>
                              <div className="ops-cell-secondary">
                                {row.branch_code} · {row.is_active ? "Active" : "Inactive"}
                              </div>
                            </th>
                            <td className="ops-cell-num">{formatInr(row.gross_revenue)}</td>
                            <td className="ops-cell-num">{formatInr(row.refunded_amount)}</td>
                            <td className="ops-cell-num">{formatInr(row.net_revenue)}</td>
                            <td className="ops-cell-num">{formatInr(row.branch_expenses)}</td>
                            <td className="ops-cell-num">
                              <strong>{formatInr(row.net_profit_loss)}</strong>
                            </td>
                            <td className="ops-cell-num">{formatMargin(row.profit_margin_percent)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>

              <div className="exp-charts-grid">
                <section className="exp-chart-card" aria-labelledby="pl-cat-heading">
                  <div className="exp-chart-header">
                    <div>
                      <span className="eyebrow">Cost Drivers</span>
                      <h3 id="pl-cat-heading">Expense Category Breakdown</h3>
                    </div>
                  </div>
                  {byCategory.length === 0 ? (
                    <p className="ops-status-note">No expenses recorded in this period.</p>
                  ) : (
                    <div className="exp-bar-list">
                      {byCategory.map((item) => (
                        <div key={item.category} className="exp-bar-row">
                          <div className="exp-bar-meta">
                            <span className="exp-bar-label">
                              {item.category} ({item.count})
                            </span>
                            <span className="exp-bar-value">{formatInr(item.total_amount)}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="exp-chart-card" aria-labelledby="pl-monthly-heading">
                  <div className="exp-chart-header">
                    <div>
                      <span className="eyebrow">Monthly Trend</span>
                      <h3 id="pl-monthly-heading">Revenue, Expenses &amp; Net Profit/Loss</h3>
                    </div>
                  </div>
                  {monthlyTrend.length === 0 ? (
                    <p className="ops-status-note">No monthly trend records available.</p>
                  ) : (
                    <div className="ops-table-wrap" tabIndex={0}>
                      <table className="ops-table ops-table-compact">
                        <thead>
                          <tr>
                            <th scope="col">Month</th>
                            <th scope="col" className="ops-cell-num">Net Revenue</th>
                            <th scope="col" className="ops-cell-num">Total Expenses</th>
                            <th scope="col" className="ops-cell-num">Net P&amp;L</th>
                            <th scope="col" className="ops-cell-num">Margin</th>
                          </tr>
                        </thead>
                        <tbody>
                          {monthlyTrend.map((m) => (
                            <tr key={m.month}>
                              <th scope="row" style={{ fontWeight: 500 }}>{m.label}</th>
                              <td className="ops-cell-num">{formatInr(m.net_revenue)}</td>
                              <td className="ops-cell-num">{formatInr(m.total_expenses)}</td>
                              <td className="ops-cell-num">
                                <strong>{formatInr(m.net_profit_loss)}</strong>
                              </td>
                              <td className="ops-cell-num">{formatMargin(m.profit_margin_percent)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
