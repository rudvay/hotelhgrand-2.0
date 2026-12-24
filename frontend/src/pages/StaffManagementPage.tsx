import {
  Building2,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  UserPlus,
  UserX,
  Users,
  X,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Button } from "../components/common/Button.tsx";
import { OperationsKpiGrid, type OperationsKpiItem } from "../components/operations/OperationsKpiGrid.tsx";
import { StaffManagerDetailModal } from "../components/staff/StaffManagerDetailModal.tsx";
import { StaffManagerFormModal } from "../components/staff/StaffManagerFormModal.tsx";
import { StaffManagerTable } from "../components/staff/StaffManagerTable.tsx";
import { StaffStatusConfirmModal } from "../components/staff/StaffStatusConfirmModal.tsx";
import { useAuth } from "../context/AuthContext.tsx";
import { useAsyncData } from "../hooks/useAsyncData.ts";
import { fetchPublicBranches } from "../services/publicApi.ts";
import { fetchBranchManagers, updateBranchManagerStatus } from "../services/staffApi.ts";
import type { AuthUser, BranchManagerRecord, PublicBranch } from "../types/api";
import {
  filterBranchManagers,
  summarizeStaffManagers,
} from "../utils/staffManagement.ts";

export interface StaffManagementViewProps {
  user: AuthUser | null;
  managers: readonly BranchManagerRecord[];
  branches: readonly PublicBranch[];
  loading: boolean;
  error: string | null;
  branchesError?: string | null;
  searchQuery: string;
  branchFilter: string;
  statusFilter: "" | "active" | "inactive";
  feedbackBanner: { type: "success" | "error"; message: string } | null;
  busyManagerId: number | null;
  formModalOpen: boolean;
  editingManager: BranchManagerRecord | null;
  detailManager: BranchManagerRecord | null;
  confirmDeactivateManager: BranchManagerRecord | null;
  confirmDeactivateError?: string | null;
  onSearchQueryChange: (value: string) => void;
  onBranchFilterChange: (value: string) => void;
  onStatusFilterChange: (value: "" | "active" | "inactive") => void;
  onResetFilters: () => void;
  onRefresh: () => void;
  onDismissBanner: () => void;
  onOpenCreate: () => void;
  onOpenEdit: (manager: BranchManagerRecord) => void;
  onOpenDetail: (manager: BranchManagerRecord) => void;
  onCloseFormModal: () => void;
  onFormSaved: (saved: BranchManagerRecord, message: string) => void;
  onCloseDetailModal: () => void;
  onPasswordResetSuccess?: (updated: BranchManagerRecord) => void;
  onRequestStatusToggle: (manager: BranchManagerRecord) => void;
  onConfirmDeactivate: () => void;
  onCancelDeactivate: () => void;
}

export function StaffManagementView({
  user,
  managers,
  branches,
  loading,
  error,
  branchesError = null,
  searchQuery,
  branchFilter,
  statusFilter,
  feedbackBanner,
  busyManagerId,
  formModalOpen,
  editingManager,
  detailManager,
  confirmDeactivateManager,
  confirmDeactivateError = null,
  onSearchQueryChange,
  onBranchFilterChange,
  onStatusFilterChange,
  onResetFilters,
  onRefresh,
  onDismissBanner,
  onOpenCreate,
  onOpenEdit,
  onOpenDetail,
  onCloseFormModal,
  onFormSaved,
  onCloseDetailModal,
  onPasswordResetSuccess,
  onRequestStatusToggle,
  onConfirmDeactivate,
  onCancelDeactivate,
}: StaffManagementViewProps) {
  const hasActiveFilters = Boolean(searchQuery.trim() || branchFilter || statusFilter);

  const filteredManagers = useMemo(
    () =>
      filterBranchManagers(managers, {
        q: searchQuery,
        branchId: branchFilter,
        status: statusFilter,
      }),
    [managers, searchQuery, branchFilter, statusFilter]
  );

  const stats = useMemo(
    () => summarizeStaffManagers(managers, branches),
    [managers, branches]
  );

  const kpiItems: OperationsKpiItem[] = [
    {
      id: "total-managers",
      label: "Total Branch Managers",
      value: stats.total,
      description: "Provisioned branch leadership accounts",
      accent: "navy",
      icon: <Users size={18} aria-hidden="true" />,
    },
    {
      id: "active-managers",
      label: "Active Accounts",
      value: stats.active,
      description: "Authorized for branch operations",
      accent: "gold",
      badgeLabel: stats.active > 0 ? "Enabled" : undefined,
      badgeTone: "positive",
      icon: <UserCheck size={18} aria-hidden="true" />,
    },
    {
      id: "inactive-managers",
      label: "Deactivated Accounts",
      value: stats.inactive,
      description: "Blocked from API and token refresh",
      accent: "navy",
      badgeLabel: stats.inactive > 0 ? "Restricted" : undefined,
      badgeTone: stats.inactive > 0 ? "warning" : "neutral",
      icon: <UserX size={18} aria-hidden="true" />,
    },
    {
      id: "branch-coverage",
      label: "Active Branch Coverage",
      value:
        stats.totalBranchesCount > 0
          ? `${stats.coveredBranchesCount} / ${stats.totalBranchesCount}`
          : String(stats.coveredBranchesCount),
      description: "Branches with an active manager",
      accent: "gold",
      icon: <Building2 size={18} aria-hidden="true" />,
    },
  ];

  return (
    <section className="section">
      <div className="container">
        <div className="section-header-row">
          <div className="section-header" style={{ marginBottom: 0 }}>
            <span className="eyebrow">Owner Staff Administration</span>
            <h1>Staff Management</h1>
            <p style={{ maxWidth: "66ch" }}>
              Create branch manager accounts, reassign branch coverage across all HotelHGrand
              properties, and activate or deactivate manager access securely.
            </p>
          </div>

          <div className="inventory-header-actions">
            <Button variant="secondary" onClick={onRefresh} disabled={loading}>
              <RefreshCw size={16} aria-hidden="true" />
              Refresh
            </Button>
            <Button variant="primary" onClick={onOpenCreate}>
              <UserPlus size={16} aria-hidden="true" />
              Add Branch Manager
            </Button>
          </div>
        </div>

        <div className="branch-context-banner" role="region" aria-label="Owner access scope">
          <div className="branch-context-meta">
            <ShieldCheck size={17} aria-hidden="true" />
            <span>
              Signed in as <strong>{user?.full_name ?? "Owner"}</strong> (Owner) &middot;
              Managing branch manager accounts across{" "}
              <strong>{branches.length || 4}</strong> active HotelHGrand branch
              {branches.length === 1 ? "" : "es"}.
            </span>
          </div>
          <span className="badge badge-gold">Owner Exclusive</span>
        </div>

        {branchesError ? (
          <div
            className="avail-banner avail-banner-warning"
            style={{ marginBottom: "var(--space-4)" }}
            role="alert"
          >
            <div className="avail-banner-title">Unable to load branch directory</div>
            <span>{branchesError}</span>
          </div>
        ) : null}

        {feedbackBanner ? (
          <div
            className={`avail-banner ${
              feedbackBanner.type === "success" ? "avail-banner-success" : "avail-banner-error"
            }`}
            style={{ marginBottom: "var(--space-4)" }}
            role={feedbackBanner.type === "error" ? "alert" : "status"}
          >
            <div className="override-card-top">
              <span>{feedbackBanner.message}</span>
              <button
                type="button"
                className="inline-link-btn"
                onClick={onDismissBanner}
                aria-label="Dismiss notification"
              >
                Dismiss
              </button>
            </div>
          </div>
        ) : null}

        <div className="ops-dashboard-stack">
          <OperationsKpiGrid
            columns={4}
            items={kpiItems}
            ariaLabel="Staff management summary"
          />

          <div
            className="ops-filter-bar"
            role="search"
            aria-label="Filter branch managers"
          >
            <div className="field-group">
              <label htmlFor="staff-search-input" className="field-label">
                Search Manager
              </label>
              <div className="search-input-wrap">
                <input
                  id="staff-search-input"
                  type="search"
                  className="input"
                  placeholder="Name, email, or branch..."
                  value={searchQuery}
                  onChange={(e) => onSearchQueryChange(e.target.value)}
                />
                {searchQuery ? (
                  <button
                    type="button"
                    className="search-clear-btn"
                    onClick={() => onSearchQueryChange("")}
                    aria-label="Clear search query"
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="staff-branch-filter" className="field-label">
                Assigned Branch
              </label>
              <select
                id="staff-branch-filter"
                className="select"
                value={branchFilter}
                onChange={(e) => onBranchFilterChange(e.target.value)}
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
              <label htmlFor="staff-status-filter" className="field-label">
                Account Status
              </label>
              <select
                id="staff-status-filter"
                className="select"
                value={statusFilter}
                onChange={(e) =>
                  onStatusFilterChange(e.target.value as "" | "active" | "inactive")
                }
              >
                <option value="">All statuses</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>

            <div className="ops-filter-actions">
              {hasActiveFilters ? (
                <Button variant="secondary" size="sm" onClick={onResetFilters}>
                  Reset filters
                </Button>
              ) : null}
            </div>
          </div>

          <StaffManagerTable
            managers={filteredManagers}
            branches={branches}
            loading={loading}
            error={error}
            hasActiveFilters={hasActiveFilters}
            busyManagerId={busyManagerId}
            onRetry={onRefresh}
            onClearFilters={onResetFilters}
            onCreateClick={onOpenCreate}
            onViewDetails={onOpenDetail}
            onEdit={onOpenEdit}
            onRequestStatusToggle={onRequestStatusToggle}
          />
        </div>
      </div>

      <StaffManagerFormModal
        isOpen={formModalOpen}
        manager={editingManager}
        branches={branches}
        onClose={onCloseFormModal}
        onSaved={onFormSaved}
      />

      <StaffManagerDetailModal
        manager={detailManager}
        branches={branches}
        onClose={onCloseDetailModal}
        onEdit={onOpenEdit}
        onRequestStatusToggle={onRequestStatusToggle}
        onPasswordResetSuccess={onPasswordResetSuccess}
      />

      <StaffStatusConfirmModal
        manager={confirmDeactivateManager}
        branches={branches}
        submitting={
          confirmDeactivateManager !== null &&
          busyManagerId === confirmDeactivateManager.id
        }
        error={confirmDeactivateError}
        onConfirm={onConfirmDeactivate}
        onCancel={onCancelDeactivate}
      />
    </section>
  );
}

export function StaffManagementPage() {
  const { user } = useAuth();

  const [searchQuery, setSearchQuery] = useState("");
  const [branchFilter, setBranchFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | "active" | "inactive">("");
  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [busyManagerId, setBusyManagerId] = useState<number | null>(null);

  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editingManager, setEditingManager] = useState<BranchManagerRecord | null>(null);
  const [detailManager, setDetailManager] = useState<BranchManagerRecord | null>(null);
  const [confirmDeactivateManager, setConfirmDeactivateManager] =
    useState<BranchManagerRecord | null>(null);
  const [confirmDeactivateError, setConfirmDeactivateError] = useState<string | null>(null);

  const branchesState = useAsyncData((signal) => fetchPublicBranches(signal), []);
  const managersState = useAsyncData((signal) => fetchBranchManagers({}, signal), []);

  const branches = branchesState.data ?? [];
  const managers = managersState.data ?? [];

  const handleRefresh = useCallback(() => {
    branchesState.reload();
    managersState.reload();
  }, [branchesState, managersState]);

  const handleResetFilters = useCallback(() => {
    setSearchQuery("");
    setBranchFilter("");
    setStatusFilter("");
  }, []);

  const handleOpenCreate = useCallback(() => {
    setFeedbackBanner(null);
    setEditingManager(null);
    setFormModalOpen(true);
  }, []);

  const handleOpenEdit = useCallback((manager: BranchManagerRecord) => {
    setFeedbackBanner(null);
    setDetailManager(null);
    setEditingManager(manager);
    setFormModalOpen(true);
  }, []);

  const handleOpenDetail = useCallback((manager: BranchManagerRecord) => {
    setFeedbackBanner(null);
    setDetailManager(manager);
  }, []);

  const handleFormSaved = useCallback(
    (saved: BranchManagerRecord, message: string) => {
      setFormModalOpen(false);
      setEditingManager(null);
      setFeedbackBanner({
        type: "success",
        message: message || `Saved branch manager ${saved.full_name}.`,
      });
      managersState.reload();
    },
    [managersState]
  );

  const executeStatusChange = useCallback(
    async (manager: BranchManagerRecord, targetActive: boolean) => {
      setFeedbackBanner(null);
      setConfirmDeactivateError(null);
      setBusyManagerId(manager.id);
      try {
        const res = await updateBranchManagerStatus(manager.id, targetActive);
        setConfirmDeactivateManager(null);
        setDetailManager((prev) =>
          prev && prev.id === manager.id ? res.branch_manager : prev
        );
        setFeedbackBanner({
          type: "success",
          message:
            res.message ||
            `${res.branch_manager.full_name} is now ${
              res.branch_manager.is_active ? "active" : "inactive"
            }.`,
        });
        managersState.reload();
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Could not update branch manager status.";
        if (!targetActive && confirmDeactivateManager?.id === manager.id) {
          setConfirmDeactivateError(msg);
        } else {
          setFeedbackBanner({ type: "error", message: msg });
        }
      } finally {
        setBusyManagerId(null);
      }
    },
    [managersState, confirmDeactivateManager]
  );

  const handleRequestStatusToggle = useCallback(
    (manager: BranchManagerRecord) => {
      if (manager.is_active) {
        setDetailManager(null);
        setConfirmDeactivateError(null);
        setConfirmDeactivateManager(manager);
      } else {
        void executeStatusChange(manager, true);
      }
    },
    [executeStatusChange]
  );

  const handlePasswordResetSuccess = useCallback(
    (updated: BranchManagerRecord) => {
      setDetailManager(updated);
      managersState.reload();
    },
    [managersState]
  );

  const handleConfirmDeactivate = useCallback(() => {
    if (!confirmDeactivateManager) {
      return;
    }
    void executeStatusChange(confirmDeactivateManager, false);
  }, [confirmDeactivateManager, executeStatusChange]);

  return (
    <StaffManagementView
      user={user}
      managers={managers}
      branches={branches}
      loading={managersState.loading}
      error={managersState.error}
      branchesError={branchesState.error}
      searchQuery={searchQuery}
      branchFilter={branchFilter}
      statusFilter={statusFilter}
      feedbackBanner={feedbackBanner}
      busyManagerId={busyManagerId}
      formModalOpen={formModalOpen}
      editingManager={editingManager}
      detailManager={detailManager}
      confirmDeactivateManager={confirmDeactivateManager}
      confirmDeactivateError={confirmDeactivateError}
      onSearchQueryChange={setSearchQuery}
      onBranchFilterChange={setBranchFilter}
      onStatusFilterChange={setStatusFilter}
      onResetFilters={handleResetFilters}
      onRefresh={handleRefresh}
      onDismissBanner={() => setFeedbackBanner(null)}
      onOpenCreate={handleOpenCreate}
      onOpenEdit={handleOpenEdit}
      onOpenDetail={handleOpenDetail}
      onCloseFormModal={() => {
        setFormModalOpen(false);
        setEditingManager(null);
      }}
      onFormSaved={handleFormSaved}
      onCloseDetailModal={() => setDetailManager(null)}
      onPasswordResetSuccess={handlePasswordResetSuccess}
      onRequestStatusToggle={handleRequestStatusToggle}
      onConfirmDeactivate={handleConfirmDeactivate}
      onCancelDeactivate={() => {
        setConfirmDeactivateManager(null);
        setConfirmDeactivateError(null);
      }}
    />
  );
}
