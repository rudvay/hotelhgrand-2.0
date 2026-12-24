import { Award, Building2, CalendarRange, Globe2, IndianRupee, Receipt, TrendingDown, TrendingUp } from "lucide-react";
import type { ExpenseSummaryResponse } from "../../types/api";
import { formatInr } from "../../utils/format.ts";
import { ErrorState, LoadingState } from "../common/StateFeedback.tsx";
import { OperationsKpiGrid, type OperationsKpiItem } from "../operations/OperationsKpiGrid.tsx";
import { ExpenseAnalyticsCharts } from "./ExpenseAnalyticsCharts.tsx";

export interface ExpenseSummarySectionProps {
  summary: ExpenseSummaryResponse | null;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  isDemoMode?: boolean;
  showCharts?: boolean;
}

export function ExpenseSummarySection({
  summary,
  loading = false,
  error = null,
  onRetry,
  isDemoMode = false,
  showCharts = true,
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
  const monthCount = summary?.monthly_trend.length ?? 0;
  const avgMonthly =
    summary?.highlights?.average_monthly_expense ??
    (monthCount > 0 ? totalExpenses / monthCount : 0);
  const highestCategory =
    summary?.highlights?.highest_spending_category ?? summary?.by_category[0] ?? null;
  const highestBranch =
    summary?.highlights?.highest_spending_branch ?? summary?.by_branch[0] ?? null;

  const kpiItems: OperationsKpiItem[] = [
    {
      id: "total-expenses",
      label: isDemoMode ? "Total Expenses (Demo)" : "Total Expenses",
      value: formatInr(totalExpenses),
      description: "Combined branch and company-wide expenses",
      accent: "navy",
      badgeLabel: isDemoMode ? "DEMO DATA" : undefined,
      badgeTone: isDemoMode ? "warning" : undefined,
      icon: <IndianRupee size={18} aria-hidden="true" />,
    },
    {
      id: "branch-expenses",
      label: isDemoMode ? "Branch Expenses (Demo)" : "Branch Expenses",
      value: formatInr(branchTotal),
      description: `${branchCount} branch-level record${branchCount === 1 ? "" : "s"}`,
      accent: "gold",
      badgeLabel: `${summary?.type_comparison.branch_percentage ?? 0}%`,
      badgeTone: "neutral",
      icon: <Building2 size={18} aria-hidden="true" />,
    },
    {
      id: "company-expenses",
      label: isDemoMode ? "Company-Wide Expenses (Demo)" : "Company-Wide Expenses",
      value: formatInr(companyTotal),
      description: `${companyCount} central record${companyCount === 1 ? "" : "s"} (unallocated)`,
      accent: "navy",
      badgeLabel: `${summary?.type_comparison.company_wide_percentage ?? 0}%`,
      badgeTone: "neutral",
      icon: <Globe2 size={18} aria-hidden="true" />,
    },
    {
      id: "expense-count",
      label: isDemoMode ? "Demo Expense Transactions" : "Expense Transactions",
      value: recordCount,
      description: "Matching expense transactions in scope",
      accent: "gold",
      icon: <Receipt size={18} aria-hidden="true" />,
    },
  ];

  return (
    <div className="ops-dashboard-stack">
      <OperationsKpiGrid columns={4} items={kpiItems} ariaLabel="Expense summary KPIs" />

      <div className="exp-highlight-row" role="region" aria-label="Spending highlights">
        <div className="pricing-tile">
          <div className="ops-inline-badges" style={{ marginBottom: "4px" }}>
            <CalendarRange size={15} aria-hidden="true" />
            <span className="field-label">
              Average Monthly Expenses {isDemoMode ? "(Demo)" : ""}
            </span>
          </div>
          <div className="ops-cell-primary" style={{ fontSize: "1.2rem" }}>
            {formatInr(avgMonthly)}
          </div>
          <div className="ops-cell-secondary">
            Across {monthCount || 0} active month{monthCount === 1 ? "" : "s"}
          </div>
        </div>

        <div className="pricing-tile">
          <div className="ops-inline-badges" style={{ marginBottom: "4px" }}>
            <TrendingUp size={15} aria-hidden="true" />
            <span className="field-label">
              Highest Spending Category {isDemoMode ? "(Demo)" : ""}
            </span>
          </div>
          <div className="ops-cell-primary" style={{ fontSize: "1.2rem" }}>
            {highestCategory ? highestCategory.category : "—"}
          </div>
          <div className="ops-cell-secondary">
            {highestCategory
              ? `${formatInr(highestCategory.total_amount)} (${highestCategory.count} entries)`
              : "No category expenses yet"}
          </div>
        </div>

        <div className="pricing-tile">
          <div className="ops-inline-badges" style={{ marginBottom: "4px" }}>
            <Award size={15} aria-hidden="true" />
            <span className="field-label">
              Highest Spending Branch {isDemoMode ? "(Demo)" : ""}
            </span>
          </div>
          <div className="ops-cell-primary" style={{ fontSize: "1.2rem" }}>
            {highestBranch ? highestBranch.branch_name : "—"}
          </div>
          <div className="ops-cell-secondary">
            {highestBranch
              ? `${formatInr(highestBranch.total_amount)} (${highestBranch.count} entries)`
              : companyCount > 0
                ? "Company-wide scope only"
                : "No branch expenses yet"}
          </div>
        </div>
      </div>

      {showCharts ? <ExpenseAnalyticsCharts summary={summary} isDemoMode={isDemoMode} /> : null}
    </div>
  );
}

export function PeriodComparisonBadge({
  currentAmount,
  previousAmount,
}: {
  currentAmount: number;
  previousAmount: number | null;
}) {
  if (previousAmount === null || previousAmount <= 0) {
    return <span className="badge badge-neutral">No prior period baseline</span>;
  }
  const deltaPct = ((currentAmount - previousAmount) / previousAmount) * 100;
  const isUp = deltaPct > 0;
  return (
    <span className={`badge ${isUp ? "badge-warning" : "badge-success"}`}>
      {isUp ? <TrendingUp size={12} aria-hidden="true" /> : <TrendingDown size={12} aria-hidden="true" />}
      {isUp ? "+" : ""}
      {deltaPct.toFixed(1)}% vs prior month
    </span>
  );
}
