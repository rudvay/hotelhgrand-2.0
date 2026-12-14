import { MessageSquare, RefreshCw, Star } from "lucide-react";
import type { OwnerFeedbackRecord, OwnerFeedbackSummaryStats, PublicBranch } from "../../types/api";
import { formatBookingDateTime } from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";
import { OperationsKpiGrid, type OperationsKpiItem } from "./OperationsKpiGrid.tsx";

export interface OwnerFeedbackSectionProps {
  feedback: readonly OwnerFeedbackRecord[];
  summary: OwnerFeedbackSummaryStats | null;
  branches: readonly PublicBranch[];
  branchFilter: number | null;
  ratingFilter: number | null;
  dateFrom: string;
  dateTo: string;
  loading?: boolean;
  error?: string | null;
  onBranchFilterChange: (branchId: number | null) => void;
  onRatingFilterChange: (rating: number | null) => void;
  onDateFromChange: (val: string) => void;
  onDateToChange: (val: string) => void;
  onResetFilters: () => void;
  onRefresh: () => void;
}

export function OwnerFeedbackSection({
  feedback,
  summary,
  branches,
  branchFilter,
  ratingFilter,
  dateFrom,
  dateTo,
  loading = false,
  error = null,
  onBranchFilterChange,
  onRatingFilterChange,
  onDateFromChange,
  onDateToChange,
  onResetFilters,
  onRefresh,
}: OwnerFeedbackSectionProps) {
  const totalCount = summary?.total_count ?? 0;
  const avgText =
    summary?.average_rating !== null && summary?.average_rating !== undefined
      ? `${summary.average_rating.toFixed(2)} / 5`
      : "—";

  const kpis: OperationsKpiItem[] = [
    {
      id: "fb-avg-rating",
      label: "Average Guest Rating",
      value: avgText,
      description: "Authoritative completed-stay feedback score",
      accent: "gold",
      icon: <Star size={18} aria-hidden="true" />,
    },
    {
      id: "fb-total-count",
      label: "Feedback Submissions",
      value: totalCount,
      description: "Verified booking-linked guest reviews",
      accent: "navy",
      icon: <MessageSquare size={18} aria-hidden="true" />,
    },
  ];

  const hasFilters = Boolean(branchFilter || ratingFilter || dateFrom || dateTo);

  return (
    <section className="ops-section-card" aria-labelledby="owner-feedback-heading">
      <div className="ops-section-header">
        <div className="ops-section-title-group">
          <span className="eyebrow">Guest Experience</span>
          <h2 id="owner-feedback-heading" style={{ fontSize: "1.25rem" }}>
            Customer Feedback Overview
          </h2>
          <p className="ops-status-note">
            Booking-linked guest ratings submitted after completed check-outs.
          </p>
        </div>

        <Button variant="secondary" size="sm" onClick={onRefresh} disabled={loading}>
          <RefreshCw size={14} aria-hidden="true" />
          Refresh
        </Button>
      </div>

      <OperationsKpiGrid columns={2} items={kpis} ariaLabel="Customer feedback KPIs" />

      <div className="ops-filter-grid" style={{ marginTop: "var(--space-3)" }}>
        <div className="field-group">
          <label htmlFor="fb-filter-branch" className="field-label">
            Branch
          </label>
          <select
            id="fb-filter-branch"
            className="select"
            value={branchFilter ?? ""}
            onChange={(e) =>
              onBranchFilterChange(e.target.value ? Number(e.target.value) : null)
            }
          >
            <option value="">All branches</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.code})
              </option>
            ))}
          </select>
        </div>

        <div className="field-group">
          <label htmlFor="fb-filter-rating" className="field-label">
            Rating
          </label>
          <select
            id="fb-filter-rating"
            className="select"
            value={ratingFilter ?? ""}
            onChange={(e) =>
              onRatingFilterChange(e.target.value ? Number(e.target.value) : null)
            }
          >
            <option value="">All ratings</option>
            {[5, 4, 3, 2, 1].map((r) => (
              <option key={r} value={r}>
                {r} Star{r === 1 ? "" : "s"}
              </option>
            ))}
          </select>
        </div>

        <div className="field-group">
          <label htmlFor="fb-filter-from" className="field-label">
            From Date
          </label>
          <input
            id="fb-filter-from"
            type="date"
            className="input"
            value={dateFrom}
            onChange={(e) => onDateFromChange(e.target.value)}
          />
        </div>

        <div className="field-group">
          <label htmlFor="fb-filter-to" className="field-label">
            To Date
          </label>
          <input
            id="fb-filter-to"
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

      {loading && feedback.length === 0 ? (
        <div className="ops-state-slot">
          <LoadingState label="Loading customer feedback..." />
        </div>
      ) : error && feedback.length === 0 ? (
        <div className="ops-state-slot">
          <ErrorState title="Unable to load customer feedback" message={error} onRetry={onRefresh} />
        </div>
      ) : feedback.length === 0 ? (
        <div className="ops-state-slot">
          <EmptyState
            icon={<Star size={22} />}
            title="No customer feedback yet"
            message="Guest ratings submitted after completed stays will appear here."
          />
        </div>
      ) : (
        <div className="ops-dashboard-stack" style={{ gap: "var(--space-3)", marginTop: "var(--space-3)" }}>
          {feedback.map((item) => (
            <article key={item.id} className="booking-review-item">
              <div className="ops-section-header" style={{ marginBottom: "4px" }}>
                <div className="ops-inline-badges">
                  <span className="badge badge-gold">
                    {item.rating} / 5 ★
                  </span>
                  {item.branch ? (
                    <span className="badge badge-navy">
                      {item.branch.name} ({item.branch.code})
                    </span>
                  ) : null}
                  {item.booking_reference ? (
                    <span className="ops-cell-secondary">Ref: {item.booking_reference}</span>
                  ) : null}
                </div>
                <span className="ops-cell-secondary">{formatBookingDateTime(item.created_at)}</span>
              </div>
              <div className="ops-cell-primary" style={{ marginBottom: "4px" }}>
                {item.guest_name || "Guest"}
              </div>
              <p style={{ margin: 0, fontSize: "0.9375rem" }}>
                {item.comment || <span className="ops-cell-secondary">No written comment provided.</span>}
              </p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
