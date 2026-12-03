import { Building2 } from "lucide-react";
import {
  formatOccupancyPercent,
  formatOptionalInr,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";

export interface BranchComparisonRow {
  branchId: number;
  branchName: string;
  branchCode?: string | null;
  city?: string | null;
  activeRooms: number | null;
  occupiedRooms: number | null;
  availableRooms?: number | null;
  cleaningRooms?: number | null;
  maintenanceRooms?: number | null;
  occupancyPercent: number | null;
  todayRevenue: number | null;
  bookingCount: number | null;
}

export interface BranchComparisonTableProps {
  rows: readonly BranchComparisonRow[];
  selectedBranchId?: number | null;
  onSelectBranch?: (branchId: number) => void;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}

function formatOptionalCount(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "—";
  }
  return String(value);
}

function formatRowOccupancy(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "—";
  }
  return formatOccupancyPercent(value);
}

export function BranchComparisonTable({
  rows,
  selectedBranchId = null,
  onSelectBranch,
  loading = false,
  error = null,
  onRetry,
}: BranchComparisonTableProps) {
  return (
    <section className="ops-section-card" aria-labelledby="ops-branch-comparison-heading">
      <div className="ops-section-header">
        <div className="ops-section-title-group">
          <span className="eyebrow">Portfolio Overview</span>
          <h2 id="ops-branch-comparison-heading" style={{ fontSize: "1.25rem" }}>
            Branch Performance Comparison
          </h2>
          <p className="ops-status-note">
            Consolidated operational room occupancy, today&apos;s net collections, and booking volume
            by property. Unavailable metrics display &ldquo;—&rdquo; without estimation.
          </p>
        </div>
      </div>

      {loading ? (
        <div className="ops-state-slot">
          <LoadingState label="Loading branch performance comparison..." />
        </div>
      ) : null}

      {!loading && error ? (
        <div className="ops-state-slot">
          <ErrorState
            title="Unable to load branch comparison"
            message={error}
            onRetry={onRetry}
          />
        </div>
      ) : null}

      {!loading && !error && rows.length === 0 ? (
        <div className="ops-state-slot">
          <EmptyState
            icon={<Building2 size={24} />}
            title="No branches available"
            message="No active HotelHGrand properties were returned for branch comparison."
          />
        </div>
      ) : null}

      {!loading && !error && rows.length > 0 ? (
        <>
          {/* Desktop & Tablet Table */}
          <div className="ops-table-card ops-desktop-table-only">
            <div
              className="ops-table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Branch performance comparison table"
            >
              <table className="ops-table ops-table-compact">
                <thead>
                  <tr>
                    <th scope="col">Branch</th>
                    <th scope="col" className="ops-cell-num">
                      Active Rooms
                    </th>
                    <th scope="col" className="ops-cell-num">
                      Occupied
                    </th>
                    <th scope="col" className="ops-cell-num">
                      Operational Occupancy
                    </th>
                    <th scope="col" className="ops-cell-num">
                      Today&apos;s Collections
                    </th>
                    <th scope="col" className="ops-cell-num">
                      Bookings
                    </th>
                    {onSelectBranch ? (
                      <th scope="col" className="ops-cell-num">
                        Inspect
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const isSelected = selectedBranchId === row.branchId;
                    return (
                      <tr key={row.branchId}>
                        <th scope="row" style={{ fontWeight: 400 }}>
                          <div className="ops-cell-primary">{row.branchName}</div>
                          {row.branchCode || row.city ? (
                            <div className="ops-cell-secondary">
                              {[row.branchCode, row.city].filter(Boolean).join(" · ")}
                            </div>
                          ) : null}
                        </th>
                        <td className="ops-cell-num">{formatOptionalCount(row.activeRooms)}</td>
                        <td className="ops-cell-num">{formatOptionalCount(row.occupiedRooms)}</td>
                        <td className="ops-cell-num">
                          {formatRowOccupancy(row.occupancyPercent)}
                        </td>
                        <td className="ops-cell-num">{formatOptionalInr(row.todayRevenue)}</td>
                        <td className="ops-cell-num">{formatOptionalCount(row.bookingCount)}</td>
                        {onSelectBranch ? (
                          <td className="ops-cell-num">
                            <Button
                              variant={isSelected ? "gold" : "secondary"}
                              size="sm"
                              aria-pressed={isSelected}
                              onClick={() => onSelectBranch(row.branchId)}
                            >
                              {isSelected ? "Viewing" : "Inspect"}
                            </Button>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Card Fallback */}
          <div className="ops-mobile-list" role="list" aria-label="Branch performance cards">
            {rows.map((row) => {
              const isSelected = selectedBranchId === row.branchId;
              return (
                <article key={row.branchId} className="ops-mobile-row-card" role="listitem">
                  <div className="ops-mobile-row-header">
                    <div>
                      <div className="ops-cell-primary">{row.branchName}</div>
                      {row.branchCode || row.city ? (
                        <div className="ops-cell-secondary">
                          {[row.branchCode, row.city].filter(Boolean).join(" · ")}
                        </div>
                      ) : null}
                    </div>
                    {onSelectBranch ? (
                      <Button
                        variant={isSelected ? "gold" : "secondary"}
                        size="sm"
                        aria-pressed={isSelected}
                        onClick={() => onSelectBranch(row.branchId)}
                      >
                        {isSelected ? "Viewing" : "Inspect"}
                      </Button>
                    ) : null}
                  </div>

                  <div className="ops-mobile-meta-grid">
                    <div>
                      <span className="ops-cell-secondary">Active Rooms</span>
                      <div className="ops-cell-primary">
                        {formatOptionalCount(row.activeRooms)}
                      </div>
                    </div>
                    <div>
                      <span className="ops-cell-secondary">Occupied</span>
                      <div className="ops-cell-primary">
                        {formatOptionalCount(row.occupiedRooms)}
                      </div>
                    </div>
                    <div>
                      <span className="ops-cell-secondary">Operational Occupancy</span>
                      <div className="ops-cell-primary">
                        {formatRowOccupancy(row.occupancyPercent)}
                      </div>
                    </div>
                    <div>
                      <span className="ops-cell-secondary">Today&apos;s Collections</span>
                      <div className="ops-cell-primary">
                        {formatOptionalInr(row.todayRevenue)}
                      </div>
                    </div>
                    <div>
                      <span className="ops-cell-secondary">Bookings</span>
                      <div className="ops-cell-primary">
                        {formatOptionalCount(row.bookingCount)}
                      </div>
                    </div>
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
