import { Building2, Edit3, Eye, KeyRound, Power, UserPlus, Users } from "lucide-react";
import type { BranchManagerRecord, PublicBranch } from "../../types/api";
import {
  formatManagerBranchLabel,
  formatManagerCreatedDate,
} from "../../utils/staffManagement.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";

export interface StaffManagerTableProps {
  managers: readonly BranchManagerRecord[];
  branches: readonly PublicBranch[];
  loading?: boolean;
  error?: string | null;
  hasActiveFilters?: boolean;
  busyManagerId?: number | null;
  onRetry?: () => void;
  onClearFilters?: () => void;
  onCreateClick?: () => void;
  onViewDetails: (manager: BranchManagerRecord) => void;
  onResetPassword?: (manager: BranchManagerRecord) => void;
  onEdit: (manager: BranchManagerRecord) => void;
  onRequestStatusToggle: (manager: BranchManagerRecord) => void;
}

export function StaffManagerTable({
  managers,
  branches,
  loading = false,
  error = null,
  hasActiveFilters = false,
  busyManagerId = null,
  onRetry,
  onClearFilters,
  onCreateClick,
  onViewDetails,
  onResetPassword,
  onEdit,
  onRequestStatusToggle,
}: StaffManagerTableProps) {
  return (
    <section className="ops-section-card" aria-labelledby="staff-managers-heading">
      <div className="ops-section-header">
        <div className="ops-section-title-group">
          <span className="eyebrow">Branch Leadership Directory</span>
          <h2 id="staff-managers-heading" style={{ fontSize: "1.25rem" }}>
            Branch Managers
          </h2>
          <p className="ops-status-note">
            View branch assignments, update manager details, and control account access across all HotelHGrand branches.
          </p>
        </div>

        <div className="ops-inline-badges">
          <span className="badge badge-navy">
            {managers.length} manager{managers.length === 1 ? "" : "s"}
          </span>
        </div>
      </div>

      {loading ? (
        <div className="ops-state-slot">
          <LoadingState label="Loading branch managers..." />
        </div>
      ) : null}

      {!loading && error ? (
        <div className="ops-state-slot">
          <ErrorState
            title="Unable to load branch managers"
            message={error}
            onRetry={onRetry}
          />
        </div>
      ) : null}

      {!loading && !error && managers.length === 0 ? (
        <div className="ops-state-slot">
          <EmptyState
            icon={<Users size={24} />}
            title={hasActiveFilters ? "No matching branch managers" : "No branch managers yet"}
            message={
              hasActiveFilters
                ? "No branch manager accounts matched your active search, branch, or status filters."
                : "Create your first branch manager account to delegate branch operations and room status management."
            }
            action={
              hasActiveFilters && onClearFilters ? (
                <Button variant="secondary" size="sm" onClick={onClearFilters}>
                  Clear filters
                </Button>
              ) : onCreateClick ? (
                <Button variant="primary" size="sm" onClick={onCreateClick}>
                  <UserPlus size={15} aria-hidden="true" />
                  Add Branch Manager
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : null}

      {!loading && !error && managers.length > 0 ? (
        <>
          {/* Desktop & Tablet Table */}
          <div className="ops-table-card ops-desktop-table-only">
            <div
              className="ops-table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Branch managers directory table"
            >
              <table className="ops-table">
                <thead>
                  <tr>
                    <th scope="col">Manager Name</th>
                    <th scope="col">Email Address</th>
                    <th scope="col">Assigned Branch</th>
                    <th scope="col">Account Status</th>
                    <th scope="col">Created Date</th>
                    <th scope="col" className="ops-cell-num">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {managers.map((manager) => {
                    const branchInfo = formatManagerBranchLabel(manager, branches);
                    const createdLabel = formatManagerCreatedDate(manager.created_at);
                    const isBusy = busyManagerId === manager.id;

                    return (
                      <tr key={manager.id}>
                        <td>
                          <div className="ops-cell-primary">{manager.full_name}</div>
                          {manager.phone ? (
                            <div className="ops-cell-secondary">{manager.phone}</div>
                          ) : null}
                        </td>
                        <td>
                          <span className="ops-cell-mono">{manager.email}</span>
                        </td>
                        <td>
                          <div className="ops-cell-primary">{branchInfo.name}</div>
                          {branchInfo.meta ? (
                            <div className="ops-cell-secondary">{branchInfo.meta}</div>
                          ) : null}
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              manager.is_active ? "badge-success" : "badge-danger"
                            }`}
                          >
                            {manager.is_active ? "Active" : "Inactive"}
                          </span>
                        </td>
                        <td>{createdLabel}</td>
                        <td className="ops-cell-num">
                          <div
                            className="ops-lifecycle-action-bar"
                            style={{ justifyContent: "flex-end" }}
                          >
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={isBusy}
                              onClick={() => onViewDetails(manager)}
                              aria-label={`View details for ${manager.full_name}`}
                            >
                              <Eye size={14} aria-hidden="true" />
                              View
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={isBusy}
                              onClick={() => (onResetPassword ?? onViewDetails)(manager)}
                              aria-label={`Reset password for ${manager.full_name}`}
                            >
                              <KeyRound size={14} aria-hidden="true" />
                              Reset Password
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={isBusy}
                              onClick={() => onEdit(manager)}
                              aria-label={`Edit ${manager.full_name}`}
                            >
                              <Edit3 size={14} aria-hidden="true" />
                              Edit
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={isBusy}
                              className={manager.is_active ? "ops-btn-danger-outline" : undefined}
                              onClick={() => onRequestStatusToggle(manager)}
                              aria-label={
                                manager.is_active
                                  ? `Deactivate ${manager.full_name}`
                                  : `Activate ${manager.full_name}`
                              }
                            >
                              <Power size={14} aria-hidden="true" />
                              {isBusy
                                ? "Updating..."
                                : manager.is_active
                                  ? "Deactivate"
                                  : "Activate"}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Responsive Card List */}
          <div className="ops-mobile-list" role="list" aria-label="Branch managers list">
            {managers.map((manager) => {
              const branchInfo = formatManagerBranchLabel(manager, branches);
              const createdLabel = formatManagerCreatedDate(manager.created_at);
              const isBusy = busyManagerId === manager.id;

              return (
                <article key={manager.id} className="ops-mobile-row-card" role="listitem">
                  <div className="ops-mobile-row-header">
                    <div>
                      <div className="ops-cell-primary">{manager.full_name}</div>
                      <div className="ops-cell-secondary ops-cell-mono">{manager.email}</div>
                    </div>
                    <span
                      className={`badge ${manager.is_active ? "badge-success" : "badge-danger"}`}
                    >
                      {manager.is_active ? "Active" : "Inactive"}
                    </span>
                  </div>

                  <div className="ops-mobile-meta-grid">
                    <div>
                      <div className="ops-cell-secondary">Assigned Branch</div>
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "5px",
                          fontWeight: 600,
                        }}
                      >
                        <Building2 size={13} aria-hidden="true" />
                        <span>{branchInfo.name}</span>
                      </div>
                      {branchInfo.meta ? (
                        <div className="ops-cell-secondary">{branchInfo.meta}</div>
                      ) : null}
                    </div>
                    <div>
                      <div className="ops-cell-secondary">Created Date</div>
                      <div style={{ fontWeight: 600 }}>{createdLabel}</div>
                      {manager.phone ? (
                        <div className="ops-cell-secondary">{manager.phone}</div>
                      ) : null}
                    </div>
                  </div>

                  <div className="ops-lifecycle-action-bar" style={{ paddingTop: "6px" }}>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => onViewDetails(manager)}
                    >
                      <Eye size={14} aria-hidden="true" />
                      View
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => (onResetPassword ?? onViewDetails)(manager)}
                    >
                      <KeyRound size={14} aria-hidden="true" />
                      Reset Password
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => onEdit(manager)}
                    >
                      <Edit3 size={14} aria-hidden="true" />
                      Edit
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      className={manager.is_active ? "ops-btn-danger-outline" : undefined}
                      onClick={() => onRequestStatusToggle(manager)}
                    >
                      <Power size={14} aria-hidden="true" />
                      {isBusy
                        ? "Updating..."
                        : manager.is_active
                          ? "Deactivate"
                          : "Activate"}
                    </Button>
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
