import { Building2, Calendar, Edit3, Mail, Phone, Power, ShieldCheck, X } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchBranchManager } from "../../services/staffApi.ts";
import type { BranchManagerRecord, PublicBranch } from "../../types/api";
import {
  formatManagerBranchLabel,
  formatManagerCreatedDate,
} from "../../utils/staffManagement.ts";
import { Button } from "../common/Button.tsx";
import { LoadingState } from "../common/StateFeedback.tsx";

export interface StaffManagerDetailModalViewProps {
  isOpen: boolean;
  manager: BranchManagerRecord | null;
  branches: readonly PublicBranch[];
  loading?: boolean;
  error?: string | null;
  onClose: () => void;
  onEdit: (manager: BranchManagerRecord) => void;
  onRequestStatusToggle: (manager: BranchManagerRecord) => void;
}

export function StaffManagerDetailModalView({
  isOpen,
  manager,
  branches,
  loading = false,
  error = null,
  onClose,
  onEdit,
  onRequestStatusToggle,
}: StaffManagerDetailModalViewProps) {
  if (!isOpen || !manager) {
    return null;
  }

  const branchInfo = formatManagerBranchLabel(manager, branches);
  const createdLabel = formatManagerCreatedDate(manager.created_at);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="modal-dialog modal-dialog-md"
        role="dialog"
        aria-modal="true"
        aria-labelledby="staff-detail-modal-title"
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">Branch Manager Profile</span>
            <h2
              id="staff-detail-modal-title"
              style={{ fontSize: "1.35rem", marginTop: "4px" }}
            >
              {manager.full_name}
            </h2>
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close manager details"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="modal-body">
          {loading ? <LoadingState label="Refreshing manager details..." /> : null}

          {error ? (
            <div className="avail-banner avail-banner-warning" role="alert">
              <div className="avail-banner-title">Showing cached manager details</div>
              <span>{error}</span>
            </div>
          ) : null}

          <div className="detail-badges-row">
            <span className={`badge ${manager.is_active ? "badge-success" : "badge-danger"}`}>
              {manager.is_active ? "Active Account" : "Deactivated Account"}
            </span>
            <span className="badge badge-navy">Role: Branch Manager</span>
            {branchInfo.meta ? <span className="badge badge-gold">{branchInfo.meta}</span> : null}
          </div>

          <div className="booking-review-grid">
            <div className="booking-review-item">
              <span className="field-label">Email Address</span>
              <span
                className="ops-cell-mono"
                style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
              >
                <Mail size={14} aria-hidden="true" />
                {manager.email}
              </span>
            </div>

            <div className="booking-review-item">
              <span className="field-label">Assigned Branch</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: 600 }}>
                <Building2 size={14} aria-hidden="true" />
                {branchInfo.name}
              </span>
            </div>

            <div className="booking-review-item">
              <span className="field-label">Phone Number</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <Phone size={14} aria-hidden="true" />
                {manager.phone ?? "Not provided"}
              </span>
            </div>

            <div className="booking-review-item">
              <span className="field-label">Created Date</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <Calendar size={14} aria-hidden="true" />
                {createdLabel}
              </span>
            </div>
          </div>

          <div className="booking-review-item">
            <span className="field-label">Security &amp; Scope</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "0.875rem" }}>
              <ShieldCheck size={15} aria-hidden="true" />
              Scoped strictly to {branchInfo.name}. Cannot access Owner staff management or other branches.
            </span>
          </div>

          <div className="modal-footer">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button
              variant="secondary"
              className={manager.is_active ? "ops-btn-danger-outline" : undefined}
              onClick={() => onRequestStatusToggle(manager)}
            >
              <Power size={15} aria-hidden="true" />
              {manager.is_active ? "Deactivate" : "Activate"}
            </Button>
            <Button variant="primary" onClick={() => onEdit(manager)}>
              <Edit3 size={15} aria-hidden="true" />
              Edit Manager
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface StaffManagerDetailModalProps {
  manager: BranchManagerRecord | null;
  branches: readonly PublicBranch[];
  onClose: () => void;
  onEdit: (manager: BranchManagerRecord) => void;
  onRequestStatusToggle: (manager: BranchManagerRecord) => void;
}

export function StaffManagerDetailModal({
  manager,
  branches,
  onClose,
  onEdit,
  onRequestStatusToggle,
}: StaffManagerDetailModalProps) {
  const [freshManager, setFreshManager] = useState<BranchManagerRecord | null>(manager);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFreshManager(manager);
    setError(null);
    if (!manager) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    fetchBranchManager(manager.id, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) {
          setFreshManager(loaded);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "Could not refresh manager profile.");
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [manager]);

  useEffect(() => {
    if (!manager) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [manager, onClose]);

  return (
    <StaffManagerDetailModalView
      isOpen={Boolean(manager)}
      manager={freshManager ?? manager}
      branches={branches}
      loading={loading}
      error={error}
      onClose={onClose}
      onEdit={onEdit}
      onRequestStatusToggle={onRequestStatusToggle}
    />
  );
}
