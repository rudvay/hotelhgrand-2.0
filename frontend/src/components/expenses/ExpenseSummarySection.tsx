import { BarChart3, Building2, Globe2, IndianRupee, Layers, Receipt } from "lucide-react";
import type { ExpenseSummaryResponse } from "../../types/api";
import { formatInr } from "../../utils/format.ts";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";
import { OperationsKpiGrid, type OperationsKpiItem } from "../operations/OperationsKpiGrid.tsx";

export interface ExpenseSummarySectionProps {
  summary: ExpenseSummaryResponse | null;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}

export function ExpenseSummarySection({
  summary,
  loading = false,
  error = null,
  onRetry,
}: ExpenseSummarySectionProps) {
  if (loading && !summary) {
    return (
      <section className="ops-section-card" aria-label="Expense summary loading">
        <LoadingState label="Loading expense summary..." />
      </section>
    );
  }

  if (error && !summary) {
    return (
      <section className="ops-section-card" aria-label="Expense summary error">
        <ErrorState title="Unable to load expense summary" message={error} onRetry={onRetry} />
      </section>
    );
  }

  const totalExpenses = summary?.total_expenses ?? 0;
  const branchTotal = summary?.branch_expenses_total ?? 0;
  const companyTotal = summary?.company_wide_expenses_total ?? 0;
  const recordCount = summary?.record_count ?? 0;
  const branchCount = summary?.branch_record_count ?? 0;
  const companyCount = summary?.company_wide_record_count ?? 0;

  const kpiItems: OperationsKpiItem[] = [
    {
      id: "total-expenses",
      label: "Total Expenses",
      value: formatInr(totalExpenses),
      description: "Combined branch and company-wide expenses",
      accent: "navy",
      icon: <IndianRupee size={18} aria-hidden="true" />,
    },
    {
      id: "branch-expenses",
      label: "Branch Expenses",
      value: formatInr(branchTotal),
      description: `${branchCount} branch-level record${branchCount === 1 ? "" : "s"}`,
      accent: "gold",
      badgeLabel: `${summary?.type_comparison.branch_percentage ?? 0}%`,
      badgeTone: "neutral",
      icon: <Building2 size={18} aria-hidden="true" />,
    },
    {
      id: "company-expenses",
      label: "Company-Wide Expenses",
      value: formatInr(companyTotal),
      description: `${companyCount} central record${companyCount === 1 ? "" : "s"} (unallocated)`,
      accent: "navy",
      badgeLabel: `${summary?.type_comparison.company_wide_percentage ?? 0}%`,
      badgeTone: "neutral",
      icon: <Globe2 size={18} aria-hidden="true" />,
    },
    {
      id: "expense-count",
      label: "Number of Expense Records",
      value: recordCount,
      description: "Matching saved expense entries",
      accent: "gold",
      icon: <Receipt size={18} aria-hidden="true" />,
    },
  ];

  const byCategory = summary?.by_category ?? [];
  const byBranch = summary?.by_branch ?? [];
  const monthlyTrend = summary?.monthly_trend ?? [];
  const maxCategoryAmt = byCategory.reduce((max, item) => Math.max(max, item.total_amount), 0);
  const maxBranchAmt = byBranch.reduce((max, item) => Math.max(max, item.total_amount), 0);
  const maxMonthAmt = monthlyTrend.reduce((max, item) => Math.max(max, item.total_amount), 0);

  return (
    <div className="ops-dashboard-stack">
      <OperationsKpiGrid columns={4} items={kpiItems} ariaLabel="Expense summary KPIs" />

      {recordCount === 0 ? (
        <section className="ops-section-card" aria-label="Expense visual summary empty state">
          <EmptyState
            icon={<BarChart3 size={24} />}
            title="No expense analytics yet"
            message="Record branch or company-wide expenses to view category, branch, monthly trend, and type comparison breakdowns."
          />
        </section>
      ) : (
        <div className="exp-charts-grid" aria-label="Expense analytics charts">
          {/* 1. Expenses by Category */}
          <section className="exp-chart-card" aria-labelledby="exp-chart-category">
            <div className="exp-chart-header">
              <div>
                <span className="eyebrow">Category Breakdown</span>
                <h2 id="exp-chart-category" style={{ fontSize: "1.125rem", marginTop: "4px" }}>
                  Expenses by Category
                </h2>
              </div>
              <span className="badge badge-navy">{byCategory.length} categories</span>
            </div>

            <div className="exp-bar-list">
              {byCategory.map((item) => {
                const widthPct =
                  maxCategoryAmt > 0 ? Math.max(4, (item.total_amount / maxCategoryAmt) * 100) : 0;
                return (
                  <div key={item.category} className="exp-bar-row">
                    <div className="exp-bar-meta">
                      <span className="exp-bar-label">
                        {item.category}{" "}
                        <span className="ops-cell-secondary">({item.count})</span>
                      </span>
                      <span className="exp-bar-value">{formatInr(item.total_amount)}</span>
                    </div>
                    <div className="exp-bar-track" aria-hidden="true">
                      <div className="exp-bar-fill-navy" style={{ width: `${widthPct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 2. Expenses by Branch */}
          <section className="exp-chart-card" aria-labelledby="exp-chart-branch">
            <div className="exp-chart-header">
              <div>
                <span className="eyebrow">Property Spend</span>
                <h2 id="exp-chart-branch" style={{ fontSize: "1.125rem", marginTop: "4px" }}>
                  Expenses by Branch
                </h2>
              </div>
              <span className="badge badge-gold">Branch-only totals</span>
            </div>

            {byBranch.length === 0 ? (
              <p className="ops-status-note">
                No branch-specific expenses in the current selection. Company-wide expenses are
                reported separately and never auto-allocated to branches.
              </p>
            ) : (
              <div className="exp-bar-list">
                {byBranch.map((item) => {
                  const widthPct =
                    maxBranchAmt > 0 ? Math.max(4, (item.total_amount / maxBranchAmt) * 100) : 0;
                  return (
                    <div key={item.branch_id} className="exp-bar-row">
                      <div className="exp-bar-meta">
                        <span className="exp-bar-label">
                          {item.branch_name}{" "}
                          <span className="ops-cell-secondary">({item.count})</span>
                        </span>
                        <span className="exp-bar-value">{formatInr(item.total_amount)}</span>
                      </div>
                      <div className="exp-bar-track" aria-hidden="true">
                        <div className="exp-bar-fill-gold" style={{ width: `${widthPct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 3. Monthly Expense Trend */}
          <section className="exp-chart-card" aria-labelledby="exp-chart-trend">
            <div className="exp-chart-header">
              <div>
                <span className="eyebrow">Chronological Trend</span>
                <h2 id="exp-chart-trend" style={{ fontSize: "1.125rem", marginTop: "4px" }}>
                  Monthly Expense Trend
                </h2>
              </div>
              <div className="exp-legend-row">
                <span className="exp-legend-item">
                  <span className="exp-legend-swatch exp-legend-swatch-navy" aria-hidden="true" />
                  Branch
                </span>
                <span className="exp-legend-item">
                  <span className="exp-legend-swatch exp-legend-swatch-gold" aria-hidden="true" />
                  Company-Wide
                </span>
              </div>
            </div>

            <div className="exp-bar-list">
              {monthlyTrend.map((item) => {
                const branchPct =
                  maxMonthAmt > 0 ? (item.branch_total / maxMonthAmt) * 100 : 0;
                const companyPct =
                  maxMonthAmt > 0 ? (item.company_wide_total / maxMonthAmt) * 100 : 0;
                return (
                  <div key={item.month} className="exp-bar-row">
                    <div className="exp-bar-meta">
                      <span className="exp-bar-label">
                        {item.label} <span className="ops-cell-secondary">({item.count})</span>
                      </span>
                      <span className="exp-bar-value">{formatInr(item.total_amount)}</span>
                    </div>
                    <div className="exp-bar-track" aria-hidden="true">
                      <div
                        className="exp-comparison-seg-branch"
                        style={{ width: `${branchPct}%` }}
                      />
                      <div
                        className="exp-comparison-seg-company"
                        style={{ width: `${companyPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 4. Branch vs. Company-Wide Comparison */}
          <section className="exp-chart-card" aria-labelledby="exp-chart-comparison">
            <div className="exp-chart-header">
              <div>
                <span className="eyebrow">Expense Allocation</span>
                <h2 id="exp-chart-comparison" style={{ fontSize: "1.125rem", marginTop: "4px" }}>
                  Branch vs. Company-Wide Comparison
                </h2>
              </div>
              <Layers size={18} aria-hidden="true" />
            </div>

            <div
              className="exp-comparison-track"
              role="img"
              aria-label={`Branch expenses ${summary?.type_comparison.branch_percentage ?? 0} percent, Company-wide expenses ${summary?.type_comparison.company_wide_percentage ?? 0} percent`}
            >
              <div
                className="exp-comparison-seg-branch"
                style={{ width: `${summary?.type_comparison.branch_percentage ?? 0}%` }}
              />
              <div
                className="exp-comparison-seg-company"
                style={{ width: `${summary?.type_comparison.company_wide_percentage ?? 0}%` }}
              />
            </div>

            <div className="booking-review-grid">
              <div className="booking-review-item">
                <span className="field-label">Branch Expenses</span>
                <span className="ops-cell-primary">{formatInr(branchTotal)}</span>
                <span className="ops-cell-secondary">
                  {summary?.type_comparison.branch_percentage ?? 0}% of total ({branchCount} records)
                </span>
              </div>

              <div className="booking-review-item">
                <span className="field-label">Company-Wide Expenses</span>
                <span className="ops-cell-primary">{formatInr(companyTotal)}</span>
                <span className="ops-cell-secondary">
                  {summary?.type_comparison.company_wide_percentage ?? 0}% of total ({companyCount}{" "}
                  records)
                </span>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
