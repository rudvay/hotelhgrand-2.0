import { AlertTriangle, X } from "lucide-react";
import type { AdminBranchRecord } from "../../types/api";
import { Button } from "../common/Button.tsx";

export interface BranchStatusConfirmModalProps {
  branch: AdminBranchRecord | null;
  submitting?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export function BranchStatusConfirmModal({
  branch,
  submitting = false,
  error = null,
  onConfirm,
  onCancel,
}: BranchStatusConfirmModalProps) {
  if (!branch) {
    return null;
  }

  const nextActive = !branch.is_active;
  const hasBlockers =
    !nextActive && (branch.active_bookings_count > 0 || branch.active_managers_count > 0);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="branch-status-modal-title"
    >
      <div className="modal-card">
        <div className="modal-header">
          <div>
            <span className="eyebrow">Branch Lifecycle</span>
            <h2 id="branch-status-modal-title">
              {nextActive ? `Activate ${branch.name}?` : `Deactivate ${branch.name}?`}
            </h2>
          </div>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="Close modal">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="modal-body">
          {error ? (
            <div className="avail-banner avail-banner-error" role="alert" style={{ marginBottom: "var(--space-3)" }}>
              <span>{error}</span>
            </div>
          ) : null}

          {nextActive ? (
            <p>
              Reactivating <strong>{branch.name}</strong> ({branch.code}) will allow public discovery
              and operational booking workflows for this property again.
            </p>
          ) : (
            <>
              <p>
                Deactivating <strong>{branch.name}</strong> ({branch.code}) hides it from new public
                bookings while preserving all historical bookings, rooms, expenses, and records.
              </p>
              {hasBlockers ? (
                <div className="avail-banner avail-banner-warning" role="alert" style={{ marginTop: "var(--space-3)" }}>
                  <div className="avail-banner-title">
                    <AlertTriangle size={16} aria-hidden="true" />
                    <span>Active operational dependencies detected</span>
                  </div>
                  <span>
                    This branch currently has {branch.active_bookings_count} active/upcoming booking(s)
                    and {branch.active_managers_count} active branch manager(s). Complete or cancel active
                    bookings and reassign or deactivate managers before deactivating.
                  </span>
                </div>
              ) : null}
            </>
          )}

          <div className="modal-footer" style={{ marginTop: "var(--space-4)" }}>
            <Button type="button" variant="secondary" onClick={onCancel} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="button"
              variant={nextActive ? "primary" : "secondary"}
              className={nextActive ? undefined : "ops-btn-danger"}
              disabled={submitting}
              onClick={onConfirm}
            >
              {submitting
                ? "Updating..."
                : nextActive
                  ? "Confirm Activation"
                  : "Confirm Deactivation"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
