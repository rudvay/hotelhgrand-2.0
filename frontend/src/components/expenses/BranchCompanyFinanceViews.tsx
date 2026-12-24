import { Building2, Globe2, IndianRupee, ShieldAlert } from "lucide-react";
import type { ExpenseRecord, PublicBranch } from "../../types/api";
import { computeExpenseSummaryFromRecords } from "../../utils/expenses.ts";
import { formatInr } from "../../utils/format.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState } from "../common/StateFeedback.tsx";
import { PeriodComparisonBadge } from "./ExpenseSummarySection.tsx";
import { ExpenseTable } from "./ExpenseTable.tsx";

export interface BranchExpensesSectionProps {
  branches: readonly PublicBranch[];
  expenses: readonly ExpenseRecord[];
  selectedBranchId: number | null;
  isDemoMode?: boolean;
  loading?: boolean;
  error?: string | null;
  onSelectBranch: (branchId: number | null) => void;
  onViewDetails: (expense: ExpenseRecord) => void;
  onEdit: (expense: ExpenseRecord) => void;
  onRequestDelete: (expense: ExpenseRecord) => void;
}

export function BranchExpensesSection({
  branches,
  expenses,
  selectedBranchId,
  isDemoMode = false,
  loading = false,
  error = null,
  onSelectBranch,
  onViewDetails,
  onEdit,
  onRequestDelete,
}: BranchExpensesSectionProps) {
  const branchOnlyExpenses = expenses.filter((e) => e.expense_type === "branch");
  const activeBranchRecords = selectedBranchId
    ? branchOnlyExpenses.filter((e) => e.branch_id === selectedBranchId)
    : branchOnlyExpenses;

  const selectedBranchSummary = computeExpenseSummaryFromRecords(activeBranchRecords);
  const latestMonth = selectedBranchSummary.monthly_trend.at(-1) ?? null;
  const previousMonth =
    selectedBranchSummary.monthly_trend.length >= 2
      ? selectedBranchSummary.monthly_trend.at(-2) ?? null
      : null;

  return (
    <div className="ops-dashboard-stack">
      <section className="ops-section-card" aria-labelledby="branch-finance-heading">
        <div className="ops-section-header">
          <div className="ops-section-title-group">
            <span className="eyebrow">
              Branch-Wise Finance {isDemoMode ? "· DEMO DATA" : ""}
            </span>
            <h2 id="branch-finance-heading" style={{ fontSize: "1.25rem" }}>
              Property Expense Performance (4 Branches)
            </h2>
            <p className="ops-status-note">
              Independent branch expense tracking across Hastinapuram, Panjagutta, Hayathnagar,
              and LB Nagar. Select a property below for detailed category, payment method, and
              month-over-month breakdowns.
            </p>
          </div>
          {selectedBranchId !== null ? (
            <Button variant="secondary" size="sm" onClick={() => onSelectBranch(null)}>
              Show All 4 Branches
            </Button>
          ) : null}
        </div>

        <div className="exp-branch-cards-grid" role="list" aria-label="HotelHGrand branch finance cards">
          {branches.map((branch) => {
            const rows = branchOnlyExpenses.filter((e) => e.branch_id === branch.id);
            const sum = rows.reduce((acc, r) => acc + r.amount, 0);
            const bSummary = computeExpenseSummaryFromRecords(rows);
            const bLatest = bSummary.monthly_trend.at(-1) ?? null;
            const bPrev = bSummary.monthly_trend.length >= 2 ? bSummary.monthly_trend.at(-2) ?? null : null;
            const isSelected = selectedBranchId === branch.id;

            return (
              <article
                key={branch.id}
                role="listitem"
                className={`pricing-tile ${isSelected ? "exp-branch-card-active" : ""}`}
              >
                <div className="ops-section-header" style={{ marginBottom: "8px" }}>
                  <div>
                    <div className="ops-inline-badges">
                      <Building2 size={15} aria-hidden="true" />
                      <strong>{branch.name}</strong>
                    </div>
                    <div className="ops-cell-secondary">{branch.code}</div>
                  </div>
                  {isDemoMode ? <span className="badge badge-warning">DEMO</span> : null}
                </div>

                <div className="ops-cell-primary" style={{ fontSize: "1.35rem", margin: "4px 0" }}>
                  {formatInr(sum)}
                </div>
                <div className="ops-cell-secondary" style={{ marginBottom: "8px" }}>
                  {rows.length} transaction{rows.length === 1 ? "" : "s"}
                  {bLatest ? ` · Latest (${bLatest.label}): ${formatInr(bLatest.total_amount)}` : ""}
                </div>

                <div style={{ marginBottom: "10px" }}>
                  <PeriodComparisonBadge
                    currentAmount={bLatest?.total_amount ?? 0}
                    previousAmount={bPrev?.total_amount ?? null}
                  />
                </div>

                <Button
                  variant={isSelected ? "gold" : "secondary"}
                  size="sm"
                  onClick={() => onSelectBranch(isSelected ? null : branch.id)}
                >
                  {isSelected ? "Viewing Branch" : `Inspect ${branch.name}`}
                </Button>
              </article>
            );
          })}
        </div>
      </section>

      <div className="exp-highlight-row">
        <div className="pricing-tile">
          <span className="field-label">Selected Branch Total</span>
          <div className="ops-cell-primary" style={{ fontSize: "1.25rem", marginTop: "4px" }}>
            {formatInr(selectedBranchSummary.total_expenses)}
          </div>
          <div className="ops-cell-secondary">
            {selectedBranchId
              ? branches.find((b) => b.id === selectedBranchId)?.name ?? `Branch #${selectedBranchId}`
              : "All 4 Branches Combined (Branch-only)"}
          </div>
        </div>

        <div className="pricing-tile">
          <span className="field-label">Latest Monthly Spend</span>
          <div className="ops-cell-primary" style={{ fontSize: "1.25rem", marginTop: "4px" }}>
            {latestMonth ? formatInr(latestMonth.total_amount) : "—"}
          </div>
          <div className="ops-cell-secondary" style={{ marginTop: "4px" }}>
            {latestMonth ? latestMonth.label : "No monthly data"}{" "}
            {previousMonth ? `(Prior: ${formatInr(previousMonth.total_amount)})` : ""}
          </div>
        </div>

        <div className="pricing-tile">
          <span className="field-label">Top Category &amp; Method</span>
          <div className="ops-cell-primary" style={{ fontSize: "1.05rem", marginTop: "4px" }}>
            {selectedBranchSummary.by_category[0]?.category ?? "—"}
          </div>
          <div className="ops-cell-secondary">
            Top Method:{" "}
            {selectedBranchSummary.by_payment_method?.[0]
              ? `${selectedBranchSummary.by_payment_method[0].payment_method} (${formatInr(
                  selectedBranchSummary.by_payment_method[0].total_amount
                )})`
              : "—"}
          </div>
        </div>
      </div>

      <ExpenseTable
        expenses={activeBranchRecords}
        activeTab="branch"
        loading={loading}
        error={error}
        readOnlyDemo={isDemoMode}
        onTabChange={() => undefined}
        onViewDetails={onViewDetails}
        onEdit={onEdit}
        onRequestDelete={onRequestDelete}
      />
    </div>
  );
}

export interface CompanyExpensesSectionProps {
  expenses: readonly ExpenseRecord[];
  isDemoMode?: boolean;
  loading?: boolean;
  error?: string | null;
  onViewDetails: (expense: ExpenseRecord) => void;
  onEdit: (expense: ExpenseRecord) => void;
  onRequestDelete: (expense: ExpenseRecord) => void;
}

export function CompanyExpensesSection({
  expenses,
  isDemoMode = false,
  loading = false,
  error = null,
  onViewDetails,
  onEdit,
  onRequestDelete,
}: CompanyExpensesSectionProps) {
  const companyExpenses = expenses.filter((e) => e.expense_type === "company_wide");
  const companySummary = computeExpenseSummaryFromRecords(companyExpenses);

  return (
    <div className="ops-dashboard-stack">
      <section className="ops-section-card" aria-labelledby="company-finance-heading">
        <div className="ops-section-header">
          <div className="ops-section-title-group">
            <span className="eyebrow">
              Company-Wide Finance {isDemoMode ? "· DEMO DATA" : ""}
            </span>
            <h2 id="company-finance-heading" style={{ fontSize: "1.25rem" }}>
              Central Corporate &amp; Head-Office Expenses
            </h2>
            <p className="ops-status-note">
              Central administration, software subscriptions, corporate marketing, and head-office
              operational costs. Kept strictly separate and never auto-allocated to branch P&amp;L.
            </p>
          </div>
          <span className="badge badge-gold">
            <Globe2 size={13} aria-hidden="true" />
            Unallocated Central Spend
          </span>
        </div>

        <div className="avail-banner avail-banner-info" role="note" style={{ marginBottom: "var(--space-4)" }}>
          <div className="ops-inline-badges">
            <ShieldAlert size={16} aria-hidden="true" />
            <span>
              <strong>Branch Isolation Policy:</strong> Company-wide expenses are visible only to
              the Owner and never allocated to individual branch ledgers.
            </span>
          </div>
        </div>

        <div className="exp-highlight-row">
          <div className="pricing-tile">
            <div className="ops-inline-badges" style={{ marginBottom: "4px" }}>
              <IndianRupee size={15} aria-hidden="true" />
              <span className="field-label">Total Company-Wide Spend</span>
            </div>
            <div className="ops-cell-primary" style={{ fontSize: "1.3rem" }}>
              {formatInr(companySummary.total_expenses)}
            </div>
            <div className="ops-cell-secondary">
              {companySummary.record_count} central record{companySummary.record_count === 1 ? "" : "s"}
            </div>
          </div>

          <div className="pricing-tile">
            <span className="field-label">Company Categories</span>
            {companySummary.by_category.length === 0 ? (
              <div className="ops-cell-secondary" style={{ marginTop: "6px" }}>No entries</div>
            ) : (
              <div className="ops-cell-secondary" style={{ marginTop: "6px" }}>
                {companySummary.by_category
                  .map((c) => `${c.category}: ${formatInr(c.total_amount)}`)
                  .join(" · ")}
              </div>
            )}
          </div>

          <div className="pricing-tile">
            <span className="field-label">Payment Channels</span>
            {(companySummary.by_payment_method?.length ?? 0) === 0 ? (
              <div className="ops-cell-secondary" style={{ marginTop: "6px" }}>No entries</div>
            ) : (
              <div className="ops-cell-secondary" style={{ marginTop: "6px" }}>
                {companySummary.by_payment_method!
                  .map((p) => `${p.payment_method}: ${formatInr(p.total_amount)}`)
                  .join(" · ")}
              </div>
            )}
          </div>
        </div>
      </section>

      {companyExpenses.length === 0 && !loading && !error ? (
        <section className="ops-section-card">
          <EmptyState
            icon={<Globe2 size={24} />}
            title="No company-wide expenses recorded"
            message="Central marketing, corporate SaaS, or head-office operational costs will appear here."
          />
        </section>
      ) : (
        <ExpenseTable
          expenses={companyExpenses}
          activeTab="company_wide"
          loading={loading}
          error={error}
          readOnlyDemo={isDemoMode}
          onTabChange={() => undefined}
          onViewDetails={onViewDetails}
          onEdit={onEdit}
          onRequestDelete={onRequestDelete}
        />
      )}
    </div>
  );
}
