import {
  Building2,
  CreditCard,
  Plus,
  ReceiptIndianRupee,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Button } from "../components/common/Button";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAuth } from "../context/AuthContext";
import { useAsyncData } from "../hooks/useAsyncData";
import {
  createFinanceExpense,
  fetchFinanceExpenses,
  fetchFinanceSummary,
} from "../services/financeApi";
import { fetchPublicBranches } from "../services/publicApi";
import { formatInr } from "../utils/format";

function generateRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `fin-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function BranchFinancePage() {
  const { user } = useAuth();
  const isOwner = user?.role === "owner";

  const [selectedBranchId, setSelectedBranchId] = useState<string>("");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [categoryFilter, setCategoryFilter] = useState<string>("");
  const [searchTerm, setSearchTerm] = useState<string>("");

  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expName, setExpName] = useState("");
  const [expCategory, setExpCategory] = useState("Room Maintenance");
  const [expAmount, setExpAmount] = useState("");
  const [expDate, setExpDate] = useState(getTodayIsoDate());
  const [expMethod, setExpMethod] = useState("UPI");
  const [expVendor, setExpVendor] = useState("");
  const [expNotes, setExpNotes] = useState("");
  const [expBranchId, setExpBranchId] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const effectiveBranchId = useMemo(() => {
    if (!isOwner) {
      return user?.branch_id ?? null;
    }
    const parsed = Number(selectedBranchId);
    return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
  }, [isOwner, user?.branch_id, selectedBranchId]);

  const branchesState = useAsyncData((signal) => fetchPublicBranches(signal), []);
  const summaryState = useAsyncData(
    (signal) =>
      fetchFinanceSummary(
        {
          branch_id: effectiveBranchId,
          date_from: dateFrom || undefined,
          date_to: dateTo || undefined,
        },
        signal
      ),
    [effectiveBranchId, dateFrom, dateTo]
  );
  const expensesState = useAsyncData(
    (signal) =>
      fetchFinanceExpenses(
        {
          branch_id: effectiveBranchId,
          category: categoryFilter || undefined,
          date_from: dateFrom || undefined,
          date_to: dateTo || undefined,
          q: searchTerm || undefined,
          limit: 25,
        },
        signal
      ),
    [effectiveBranchId, categoryFilter, dateFrom, dateTo, searchTerm]
  );

  const reloadAll = () => {
    summaryState.reload();
    expensesState.reload();
  };

  const handleOpenExpenseModal = () => {
    setFeedback(null);
    setExpName("");
    setExpAmount("");
    setExpDate(getTodayIsoDate());
    setExpVendor("");
    setExpNotes("");
    setExpBranchId(
      effectiveBranchId ? String(effectiveBranchId) : String(branchesState.data?.[0]?.id ?? "")
    );
    setExpenseModalOpen(true);
  };

  const handleCreateExpense = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const numericAmt = Number(expAmount);
    if (!expName.trim() || !Number.isFinite(numericAmt) || numericAmt <= 0) {
      setFeedback({ type: "error", text: "Provide an expense description and amount > 0." });
      return;
    }
    const targetBranch = isOwner ? Number(expBranchId) : user?.branch_id ?? null;
    if (!targetBranch) {
      setFeedback({ type: "error", text: "Select a valid target branch." });
      return;
    }

    setSubmitting(true);
    try {
      const resp = await createFinanceExpense({
        expense_name: expName.trim(),
        category: expCategory,
        expense_type: "branch",
        branch_id: targetBranch,
        amount: numericAmt,
        expense_date: expDate,
        payment_method: expMethod,
        vendor_name: expVendor.trim() || null,
        notes: expNotes.trim() || null,
        client_request_id: generateRequestId(),
      });
      setExpenseModalOpen(false);
      setFeedback({ type: "success", text: resp.message });
      reloadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Could not record branch expense.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const summaryData = summaryState.data;
  const maxCatTotal = useMemo(() => {
    const items = summaryData?.expense_by_category ?? [];
    return Math.max(1, ...items.map((c) => c.total_amount));
  }, [summaryData]);

  return (
    <section className="section">
      <div className="container">
        <header className="page-header">
          <div className="page-header-row">
            <div>
              <span className="eyebrow">
                {isOwner ? "Company & Branch Financial Control" : "Branch Financial Workspace"}
              </span>
              <h1>
                {isOwner ? "Consolidated Income, Collections & P&L" : "Branch Income & Expenditure"}
              </h1>
              <p className="page-subtitle">
                {isOwner
                  ? "Company-wide revenue, channel collections, pending balances, branch comparisons, and profit & loss overview."
                  : `Daily, weekly, and monthly collections, expenditure, pending balances, and profit & loss strictly for ${
                      user?.branch?.name ?? "your assigned branch"
                    }.`}
              </p>
            </div>

            <div className="ops-inline-badges">
              <Button variant="secondary" size="sm" onClick={reloadAll} disabled={summaryState.loading}>
                <RefreshCw size={15} aria-hidden="true" />
                Refresh
              </Button>
              <Button variant="primary" size="sm" onClick={handleOpenExpenseModal}>
                <Plus size={15} aria-hidden="true" />
                Record Branch Expense
              </Button>
            </div>
          </div>
        </header>

        {feedback ? (
          <div
            className={`avail-banner ${
              feedback.type === "success" ? "avail-banner-success" : "avail-banner-error"
            }`}
            role={feedback.type === "error" ? "alert" : "status"}
            style={{ marginBottom: "var(--space-4)" }}
          >
            <span>{feedback.text}</span>
          </div>
        ) : null}

        {/* Filter Bar */}
        <div className="filter-bar" role="region" aria-label="Financial scope and date filters" style={{ marginBottom: "var(--space-4)" }}>
          {isOwner ? (
            <div className="field-group">
              <label htmlFor="fin-branch-select" className="field-label">Branch Scope</label>
              <select
                id="fin-branch-select"
                className="select"
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
              >
                <option value="">All Branches (Company-Wide)</option>
                {(branchesState.data ?? []).map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="field-group">
              <span className="field-label">Branch Scope</span>
              <span className="badge badge-gold">
                <Building2 size={13} aria-hidden="true" />
                {user?.branch?.name ?? `Branch #${user?.branch_id}`}
              </span>
            </div>
          )}

          <div className="field-group">
            <label htmlFor="fin-date-from" className="field-label">Date From</label>
            <input
              id="fin-date-from"
              type="date"
              className="input"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label htmlFor="fin-date-to" className="field-label">Date To</label>
            <input
              id="fin-date-to"
              type="date"
              className="input"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
            />
          </div>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (isOwner) setSelectedBranchId("");
              setDateFrom("");
              setDateTo("");
              setCategoryFilter("");
              setSearchTerm("");
            }}
          >
            Reset Filters
          </Button>
        </div>

        {summaryState.loading && !summaryData ? (
          <LoadingState label="Calculating financial metrics..." />
        ) : summaryState.error && !summaryData ? (
          <ErrorState title="Could not load financial summary" message={summaryState.error} onRetry={reloadAll} />
        ) : summaryData ? (
          <div className="ops-dashboard-stack" style={{ gap: "var(--space-5)" }}>
            {/* Period Income Summary Cards (Daily / Weekly / Monthly) */}
            <div className="grid grid-3">
              {(
                [
                  { key: "daily", label: "Today (Daily IST)", data: summaryData.periods.daily },
                  { key: "weekly", label: "Last 7 Days (Weekly)", data: summaryData.periods.weekly },
                  { key: "monthly", label: "This Month (Monthly)", data: summaryData.periods.monthly },
                ] as const
              ).map((period) => (
                <div key={period.key} className="ops-section-card">
                  <div className="override-card-top">
                    <span className="eyebrow">{period.label}</span>
                    <span className="badge badge-navy">{period.data.payment_count} payments</span>
                  </div>
                  <div className="price-figure" style={{ marginTop: "8px" }}>
                    {formatInr(period.data.net_revenue)}
                  </div>
                  <div className="ops-cell-secondary" style={{ marginTop: "6px" }}>
                    Expenses: {formatInr(period.data.expenses)} · Net P&amp;L:{" "}
                    <strong style={{ color: period.data.net_profit_loss >= 0 ? "var(--color-success)" : "var(--color-danger)" }}>
                      {formatInr(period.data.net_profit_loss)}
                    </strong>
                  </div>
                </div>
              ))}
            </div>

            {/* Collections by Payment Channel & P&L Summary */}
            <div className="grid grid-2">
              <div className="ops-section-card">
                <div className="ops-section-header">
                  <div>
                    <span className="eyebrow">Payment Channels</span>
                    <h2 style={{ fontSize: "1.2rem" }}>Collections Breakdown</h2>
                  </div>
                  <CreditCard size={18} aria-hidden="true" />
                </div>
                <div className="booking-review-grid">
                  <div className="booking-review-item">
                    <span className="field-label">Online Booking Payments</span>
                    <strong>{formatInr(summaryData.collections.online)}</strong>
                  </div>
                  <div className="booking-review-item">
                    <span className="field-label">Cash Collections</span>
                    <strong>{formatInr(summaryData.collections.cash)}</strong>
                  </div>
                  <div className="booking-review-item">
                    <span className="field-label">UPI Collections</span>
                    <strong>{formatInr(summaryData.collections.upi)}</strong>
                  </div>
                  <div className="booking-review-item">
                    <span className="field-label">Card Collections</span>
                    <strong>{formatInr(summaryData.collections.card)}</strong>
                  </div>
                </div>
                <div className="ops-cell-secondary" style={{ marginTop: "var(--space-2)" }}>
                  Pending Balance Queue: <strong>{summaryData.pending_payments.count} booking(s)</strong> totalling{" "}
                  <strong>{formatInr(summaryData.pending_payments.total_amount)}</strong>
                </div>
              </div>

              <div className="ops-section-card">
                <div className="ops-section-header">
                  <div>
                    <span className="eyebrow">Profit &amp; Loss</span>
                    <h2 style={{ fontSize: "1.2rem" }}>Filtered Period Summary</h2>
                  </div>
                  {summaryData.summary.net_profit_loss >= 0 ? (
                    <TrendingUp size={18} aria-hidden="true" />
                  ) : (
                    <TrendingDown size={18} aria-hidden="true" />
                  )}
                </div>
                <div className="booking-review-grid">
                  <div className="booking-review-item">
                    <span className="field-label">Net Revenue</span>
                    <strong>{formatInr(summaryData.summary.net_revenue)}</strong>
                  </div>
                  <div className="booking-review-item">
                    <span className="field-label">Total Expenditure</span>
                    <strong>{formatInr(summaryData.summary.total_expenses)}</strong>
                  </div>
                  <div className="booking-review-item">
                    <span className="field-label">Net Profit / Loss</span>
                    <strong style={{ color: summaryData.summary.net_profit_loss >= 0 ? "var(--color-success)" : "var(--color-danger)" }}>
                      {formatInr(summaryData.summary.net_profit_loss)}
                    </strong>
                  </div>
                  <div className="booking-review-item">
                    <span className="field-label">Profit Margin</span>
                    <strong>
                      {summaryData.summary.profit_margin_percent !== null
                        ? `${summaryData.summary.profit_margin_percent}%`
                        : "N/A"}
                    </strong>
                  </div>
                </div>
              </div>
            </div>

            {/* Category Expenditure Chart */}
            <div className="ops-section-card">
              <span className="eyebrow">Cost Analytics</span>
              <h2 style={{ fontSize: "1.2rem", marginBottom: "var(--space-3)" }}>
                Expenditure by Category
              </h2>
              {summaryData.expense_by_category.length === 0 ? (
                <p className="field-hint">No expenses recorded in this date window.</p>
              ) : (
                <div className="ops-dashboard-stack" style={{ gap: "12px" }}>
                  {summaryData.expense_by_category.map((cat) => (
                    <div key={cat.category}>
                      <div className="override-card-top" style={{ marginBottom: "4px" }}>
                        <span>{cat.category} ({cat.count})</span>
                        <strong>{formatInr(cat.total_amount)}</strong>
                      </div>
                      <div className="exp-comparison-track" style={{ height: "12px" }}>
                        <div
                          className="exp-comparison-seg-branch"
                          style={{ width: `${Math.max(4, Math.round((cat.total_amount / maxCatTotal) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Owner-Only Branch Comparison Table */}
            {isOwner && summaryData.branch_comparison.length > 0 ? (
              <div className="ops-section-card">
                <span className="eyebrow">Owner Executive View</span>
                <h2 style={{ fontSize: "1.2rem", marginBottom: "var(--space-3)" }}>
                  Branch-Wise Income, Expenditure &amp; P&amp;L Comparison
                </h2>
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Branch</th>
                        <th>Net Income</th>
                        <th>Branch Expenses</th>
                        <th>Net P&amp;L</th>
                        <th>Margin</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summaryData.branch_comparison.map((row) => (
                        <tr key={row.branch_id}>
                          <td>
                            <strong>{row.branch_name}</strong>{" "}
                            <span className="ops-cell-secondary">({row.branch_code})</span>
                          </td>
                          <td>{formatInr(row.net_revenue)}</td>
                          <td>{formatInr(row.branch_expenses)}</td>
                          <td>
                            <strong style={{ color: row.net_profit_loss >= 0 ? "var(--color-success)" : "var(--color-danger)" }}>
                              {formatInr(row.net_profit_loss)}
                            </strong>
                          </td>
                          <td>{row.profit_margin_percent !== null ? `${row.profit_margin_percent}%` : "N/A"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            {/* Pending Payments Queue */}
            {summaryData.pending_payments.items.length > 0 ? (
              <div className="ops-section-card">
                <div className="ops-section-header">
                  <div>
                    <span className="eyebrow">Receivables</span>
                    <h2 style={{ fontSize: "1.2rem" }}>Pending Booking Balances</h2>
                  </div>
                  <Wallet size={18} aria-hidden="true" />
                </div>
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Booking Ref</th>
                        <th>Room</th>
                        <th>Status</th>
                        <th>Total</th>
                        <th>Paid</th>
                        <th>Outstanding</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summaryData.pending_payments.items.map((item) => (
                        <tr key={item.booking_id}>
                          <td className="ops-cell-mono">{item.booking_reference}</td>
                          <td>{item.room_number ? `Room ${item.room_number}` : "Auto"}</td>
                          <td><span className="badge badge-warning">{item.status}</span></td>
                          <td>{formatInr(item.total_amount)}</td>
                          <td>{formatInr(item.paid_amount)}</td>
                          <td><strong>{formatInr(item.outstanding_balance)}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            {/* Branch Expenditure Ledger */}
            <div className="ops-section-card">
              <div className="ops-section-header">
                <div>
                  <span className="eyebrow">Audit Ledger</span>
                  <h2 style={{ fontSize: "1.2rem" }}>Branch Expenses</h2>
                </div>
                <div className="ops-inline-badges">
                  <input
                    type="search"
                    className="input"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Search expense or vendor..."
                    style={{ maxWidth: "220px", minHeight: "36px", padding: "6px 12px" }}
                  />
                  <select
                    className="select"
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    style={{ maxWidth: "180px", minHeight: "36px", padding: "6px 10px" }}
                  >
                    <option value="">All Categories</option>
                    {(expensesState.data?.categories ?? []).map((cat) => (
                      <option key={cat} value={cat}>{cat}</option>
                    ))}
                  </select>
                </div>
              </div>

              {expensesState.loading ? (
                <LoadingState label="Loading expense ledger..." />
              ) : (expensesState.data?.expenses?.length ?? 0) === 0 ? (
                <EmptyState
                  icon={<ReceiptIndianRupee size={22} />}
                  title="No expenses recorded"
                  message="Use Record Branch Expense to log branch expenditures with audit history."
                />
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Expense</th>
                        <th>Category</th>
                        {isOwner ? <th>Branch</th> : null}
                        <th>Method</th>
                        <th>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {expensesState.data!.expenses.map((exp) => (
                        <tr key={exp.id}>
                          <td>{exp.expense_date}</td>
                          <td>
                            <strong>{exp.expense_name}</strong>
                            {exp.vendor_name ? (
                              <div className="ops-cell-secondary">Vendor: {exp.vendor_name}</div>
                            ) : null}
                          </td>
                          <td><span className="badge badge-navy">{exp.category}</span></td>
                          {isOwner ? <td>{exp.branch?.name ?? "Company-Wide"}</td> : null}
                          <td>{exp.payment_method ?? "N/A"}</td>
                          <td><strong>{formatInr(exp.amount)}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : null}

        {expenseModalOpen ? (
          <div className="modal-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) setExpenseModalOpen(false); }}>
            <div className="modal-dialog modal-dialog-md" role="dialog" aria-modal="true" aria-labelledby="fin-exp-modal-title">
              <div className="modal-header">
                <div>
                  <span className="eyebrow">Expenditure Entry</span>
                  <h2 id="fin-exp-modal-title" style={{ fontSize: "1.3rem" }}>Record Branch Expense</h2>
                </div>
                <button type="button" className="icon-btn" onClick={() => setExpenseModalOpen(false)} aria-label="Close">
                  &times;
                </button>
              </div>
              <form onSubmit={handleCreateExpense} className="modal-body">
                {isOwner ? (
                  <div className="field-group">
                    <label htmlFor="fin-exp-branch" className="field-label">Branch</label>
                    <select id="fin-exp-branch" className="select" value={expBranchId} onChange={(e) => setExpBranchId(e.target.value)} required>
                      {(branchesState.data ?? []).map((b) => (
                        <option key={b.id} value={String(b.id)}>{b.name} ({b.code})</option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <div className="field-group">
                  <label htmlFor="fin-exp-name" className="field-label">Expense Name</label>
                  <input id="fin-exp-name" className="input" value={expName} onChange={(e) => setExpName(e.target.value)} required placeholder="e.g. Linen laundry service" />
                </div>
                <div className="booking-review-grid">
                  <div className="field-group">
                    <label htmlFor="fin-exp-cat" className="field-label">Category</label>
                    <select id="fin-exp-cat" className="select" value={expCategory} onChange={(e) => setExpCategory(e.target.value)}>
                      {(expensesState.data?.categories ?? [
                        "Room Maintenance",
                        "Food & Kitchen",
                        "Staff Salaries",
                        "Electricity & Utilities",
                        "Housekeeping",
                        "Furniture & Equipment",
                        "Marketing",
                        "Other",
                      ]).map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field-group">
                    <label htmlFor="fin-exp-amt" className="field-label">Amount (INR)</label>
                    <input id="fin-exp-amt" type="number" step="0.01" min="0.01" className="input" value={expAmount} onChange={(e) => setExpAmount(e.target.value)} required />
                  </div>
                  <div className="field-group">
                    <label htmlFor="fin-exp-date" className="field-label">Date</label>
                    <input id="fin-exp-date" type="date" className="input" value={expDate} onChange={(e) => setExpDate(e.target.value)} required />
                  </div>
                  <div className="field-group">
                    <label htmlFor="fin-exp-method" className="field-label">Payment Method</label>
                    <select id="fin-exp-method" className="select" value={expMethod} onChange={(e) => setExpMethod(e.target.value)}>
                      {["Cash", "UPI", "Bank Transfer", "Card", "Cheque", "Other"].map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="field-group">
                  <label htmlFor="fin-exp-vendor" className="field-label">Vendor (Optional)</label>
                  <input id="fin-exp-vendor" className="input" value={expVendor} onChange={(e) => setExpVendor(e.target.value)} />
                </div>
                <div className="field-group">
                  <label htmlFor="fin-exp-notes" className="field-label">Notes (Optional)</label>
                  <input id="fin-exp-notes" className="input" value={expNotes} onChange={(e) => setExpNotes(e.target.value)} />
                </div>
                <div className="modal-footer">
                  <Button type="button" variant="ghost" onClick={() => setExpenseModalOpen(false)}>Cancel</Button>
                  <Button type="submit" variant="primary" disabled={submitting}>
                    {submitting ? "Saving..." : "Save Expense"}
                  </Button>
                </div>
              </form>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
