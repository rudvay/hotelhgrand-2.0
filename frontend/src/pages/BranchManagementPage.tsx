import { Building2, CheckCircle2, ExternalLink, MapPin, Phone, Plus, Power, RefreshCw, ShieldCheck, X } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { BranchFormModal } from "../components/branches/BranchFormModal.tsx";
import { BranchStatusConfirmModal } from "../components/branches/BranchStatusConfirmModal.tsx";
import { Button } from "../components/common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback.tsx";
import { OperationsKpiGrid, type OperationsKpiItem } from "../components/operations/OperationsKpiGrid.tsx";
import { useAuth } from "../context/AuthContext.tsx";
import { useAsyncData } from "../hooks/useAsyncData.ts";
import { fetchAdminBranches, updateAdminBranchStatus } from "../services/branchesApi.ts";
import type { AdminBranchRecord, AuthUser } from "../types/api";
import { filterAdminBranches, summarizeAdminBranches } from "../utils/branches.ts";

export interface BranchManagementViewProps {
  user: AuthUser | null;
  branches: readonly AdminBranchRecord[];
  loading: boolean;
  error: string | null;
  searchQuery: string;
  statusFilter: "" | "active" | "inactive";
  feedbackBanner: { type: "success" | "error"; message: string } | null;
  formModalOpen: boolean;
  editingBranch: AdminBranchRecord | null;
  statusConfirmBranch: AdminBranchRecord | null;
  statusSubmitting: boolean;
  statusError: string | null;
  onSearchQueryChange: (value: string) => void;
  onStatusFilterChange: (value: "" | "active" | "inactive") => void;
  onResetFilters: () => void;
  onRefresh: () => void;
  onDismissBanner: () => void;
  onOpenCreate: () => void;
  onOpenEdit: (branch: AdminBranchRecord) => void;
  onCloseFormModal: () => void;
  onFormSaved: (branch: AdminBranchRecord, message: string) => void;
  onRequestStatusToggle: (branch: AdminBranchRecord) => void;
  onConfirmStatusToggle: () => void;
  onCancelStatusToggle: () => void;
}

export function BranchManagementView({
  user,
  branches,
  loading,
  error,
  searchQuery,
  statusFilter,
  feedbackBanner,
  formModalOpen,
  editingBranch,
  statusConfirmBranch,
  statusSubmitting,
  statusError,
  onSearchQueryChange,
  onStatusFilterChange,
  onResetFilters,
  onRefresh,
  onDismissBanner,
  onOpenCreate,
  onOpenEdit,
  onCloseFormModal,
  onFormSaved,
  onRequestStatusToggle,
  onConfirmStatusToggle,
  onCancelStatusToggle,
}: BranchManagementViewProps) {
  const filteredBranches = useMemo(
    () => filterAdminBranches(branches, { q: searchQuery, status: statusFilter }),
    [branches, searchQuery, statusFilter]
  );

  const stats = useMemo(() => summarizeAdminBranches(branches), [branches]);
  const hasFilters = Boolean(searchQuery.trim() || statusFilter);

  const kpis: OperationsKpiItem[] = [
    {
      id: "br-total",
      label: "Total Branches",
      value: stats.total,
      description: "All registered HotelHGrand properties",
      accent: "navy",
      icon: <Building2 size={18} aria-hidden="true" />,
    },
    {
      id: "br-active",
      label: "Active Branches",
      value: stats.active,
      description: "Open for public discovery and bookings",
      accent: "gold",
      icon: <CheckCircle2 size={18} aria-hidden="true" />,
    },
    {
      id: "br-rooms",
      label: "Active Rooms",
      value: stats.totalActiveRooms,
      description: "Total active rooms across properties",
      accent: "navy",
      icon: <MapPin size={18} aria-hidden="true" />,
    },
    {
      id: "br-managers",
      label: "Active Managers",
      value: stats.totalActiveManagers,
      description: "Assigned active branch managers",
      accent: "gold",
      icon: <Power size={18} aria-hidden="true" />,
    },
  ];

  return (
    <section className="section">
      <div className="container">
        <div className="section-header-row">
          <div className="section-header" style={{ marginBottom: 0 }}>
            <span className="eyebrow">Owner Property Administration</span>
            <h1>Branch Management</h1>
            <p className="ops-status-note">
              Manage HotelHGrand properties, contact details, Google Maps links, and safe activation
              lifecycle while preserving core branch IDs and historical records.
            </p>
            {user ? (
              <div className="ops-inline-badges" style={{ marginTop: "var(--space-2)" }}>
                <span className="badge badge-gold">
                  <ShieldCheck size={13} aria-hidden="true" />
                  Owner · {user.full_name}
                </span>
              </div>
            ) : null}
          </div>

          <div className="ops-inline-badges">
            <Button variant="secondary" size="sm" onClick={onRefresh} disabled={loading}>
              <RefreshCw size={14} aria-hidden="true" />
              Refresh
            </Button>
            <Button variant="primary" size="sm" onClick={onOpenCreate}>
              <Plus size={14} aria-hidden="true" />
              New Branch
            </Button>
          </div>
        </div>

        <div className="ops-dashboard-stack" style={{ marginTop: "var(--space-4)" }}>
          {feedbackBanner ? (
            <div
              className={`avail-banner ${
                feedbackBanner.type === "success" ? "avail-banner-success" : "avail-banner-error"
              }`}
              role={feedbackBanner.type === "error" ? "alert" : "status"}
            >
              <span>{feedbackBanner.message}</span>
              <button
                type="button"
                className="icon-btn"
                onClick={onDismissBanner}
                aria-label="Dismiss message"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <OperationsKpiGrid columns={4} items={kpis} ariaLabel="Branch portfolio KPIs" />

          <section className="ops-section-card" aria-label="Branch filters and directory">
            <div className="ops-filter-grid">
              <div className="field-group">
                <label htmlFor="br-search-input" className="field-label">
                  Search Branch
                </label>
                <input
                  id="br-search-input"
                  type="search"
                  className="input"
                  placeholder="Name, code, city, or phone..."
                  value={searchQuery}
                  onChange={(e) => onSearchQueryChange(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label htmlFor="br-status-filter" className="field-label">
                  Status
                </label>
                <select
                  id="br-status-filter"
                  className="select"
                  value={statusFilter}
                  onChange={(e) =>
                    onStatusFilterChange(e.target.value as "" | "active" | "inactive")
                  }
                >
                  <option value="">All statuses</option>
                  <option value="active">Active only</option>
                  <option value="inactive">Inactive only</option>
                </select>
              </div>

              {hasFilters ? (
                <div className="ops-filter-actions">
                  <Button variant="secondary" size="sm" onClick={onResetFilters}>
                    Reset filters
                  </Button>
                </div>
              ) : null}
            </div>

            {loading && branches.length === 0 ? (
              <div className="ops-state-slot">
                <LoadingState label="Loading branches..." />
              </div>
            ) : error && branches.length === 0 ? (
              <div className="ops-state-slot">
                <ErrorState title="Unable to load branches" message={error} onRetry={onRefresh} />
              </div>
            ) : filteredBranches.length === 0 ? (
              <div className="ops-state-slot">
                <EmptyState
                  icon={<Building2 size={24} />}
                  title="No matching branches"
                  message="Adjust filters or create a new expansion branch."
                />
              </div>
            ) : (
              <div className="ops-table-card" style={{ marginTop: "var(--space-3)" }}>
                <div className="ops-table-wrap" tabIndex={0}>
                  <table className="ops-table ops-table-compact">
                    <thead>
                      <tr>
                        <th scope="col">ID &amp; Branch</th>
                        <th scope="col">Contact &amp; Location</th>
                        <th scope="col" className="ops-cell-num">Rooms</th>
                        <th scope="col" className="ops-cell-num">Active Mgrs</th>
                        <th scope="col" className="ops-cell-num">Active Bookings</th>
                        <th scope="col">Status</th>
                        <th scope="col">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredBranches.map((branch) => (
                        <tr key={branch.id}>
                          <th scope="row" style={{ fontWeight: 500 }}>
                            <div className="ops-cell-primary">
                              #{branch.id} · {branch.name}
                            </div>
                            <div className="ops-cell-secondary">
                              {branch.code}
                              {branch.identity_locked ? " · Identity Protected" : ""}
                            </div>
                          </th>
                          <td>
                            <div className="ops-cell-primary">
                              <Phone size={12} aria-hidden="true" /> {branch.phone}
                              {branch.whatsapp ? ` · WA: ${branch.whatsapp}` : ""}
                            </div>
                            <div className="ops-cell-secondary">
                              {[branch.address, branch.city, branch.state].filter(Boolean).join(", ")}
                              {branch.google_maps_url ? (
                                <>
                                  {" · "}
                                  <a
                                    href={branch.google_maps_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                  >
                                    Map <ExternalLink size={11} aria-hidden="true" />
                                  </a>
                                </>
                              ) : null}
                            </div>
                          </td>
                          <td className="ops-cell-num">
                            {branch.active_rooms_count} / {branch.total_rooms_count}
                          </td>
                          <td className="ops-cell-num">{branch.active_managers_count}</td>
                          <td className="ops-cell-num">{branch.active_bookings_count}</td>
                          <td>
                            <span
                              className={`badge ${branch.is_active ? "badge-success" : "badge-neutral"}`}
                            >
                              {branch.is_active ? "Active" : "Inactive"}
                            </span>
                          </td>
                          <td>
                            <div className="ops-inline-badges">
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => onOpenEdit(branch)}
                              >
                                Edit
                              </Button>
                              <Button
                                variant={branch.is_active ? "ghost" : "primary"}
                                size="sm"
                                onClick={() => onRequestStatusToggle(branch)}
                              >
                                {branch.is_active ? "Deactivate" : "Activate"}
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>

      <BranchFormModal
        isOpen={formModalOpen}
        branch={editingBranch}
        onClose={onCloseFormModal}
        onSaved={onFormSaved}
      />

      <BranchStatusConfirmModal
        branch={statusConfirmBranch}
        submitting={statusSubmitting}
        error={statusError}
        onConfirm={onConfirmStatusToggle}
        onCancel={onCancelStatusToggle}
      />
    </section>
  );
}

export function BranchManagementPage() {
  const { user } = useAuth();
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | "active" | "inactive">("");
  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editingBranch, setEditingBranch] = useState<AdminBranchRecord | null>(null);
  const [statusConfirmBranch, setStatusConfirmBranch] = useState<AdminBranchRecord | null>(null);
  const [statusSubmitting, setStatusSubmitting] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const branchesState = useAsyncData((signal) => fetchAdminBranches(undefined, signal), []);

  const handleSaved = useCallback(
    (_saved: AdminBranchRecord, message: string) => {
      setFormModalOpen(false);
      setEditingBranch(null);
      setFeedbackBanner({ type: "success", message });
      branchesState.reload();
    },
    [branchesState]
  );

  const handleConfirmStatusToggle = useCallback(async () => {
    if (!statusConfirmBranch) {
      return;
    }
    setStatusSubmitting(true);
    setStatusError(null);
    try {
      const res = await updateAdminBranchStatus(statusConfirmBranch.id, {
        is_active: !statusConfirmBranch.is_active,
      });
      setStatusConfirmBranch(null);
      setFeedbackBanner({ type: "success", message: res.message });
      branchesState.reload();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Unable to update branch status.");
    } finally {
      setStatusSubmitting(false);
    }
  }, [statusConfirmBranch, branchesState]);

  return (
    <BranchManagementView
      user={user}
      branches={branchesState.data ?? []}
      loading={branchesState.loading}
      error={branchesState.error}
      searchQuery={searchQuery}
      statusFilter={statusFilter}
      feedbackBanner={feedbackBanner}
      formModalOpen={formModalOpen}
      editingBranch={editingBranch}
      statusConfirmBranch={statusConfirmBranch}
      statusSubmitting={statusSubmitting}
      statusError={statusError}
      onSearchQueryChange={setSearchQuery}
      onStatusFilterChange={setStatusFilter}
      onResetFilters={() => {
        setSearchQuery("");
        setStatusFilter("");
      }}
      onRefresh={() => branchesState.reload()}
      onDismissBanner={() => setFeedbackBanner(null)}
      onOpenCreate={() => {
        setEditingBranch(null);
        setFormModalOpen(true);
      }}
      onOpenEdit={(branch) => {
        setEditingBranch(branch);
        setFormModalOpen(true);
      }}
      onCloseFormModal={() => {
        setFormModalOpen(false);
        setEditingBranch(null);
      }}
      onFormSaved={handleSaved}
      onRequestStatusToggle={(branch) => {
        setStatusError(null);
        setStatusConfirmBranch(branch);
      }}
      onConfirmStatusToggle={() => {
        void handleConfirmStatusToggle();
      }}
      onCancelStatusToggle={() => {
        setStatusConfirmBranch(null);
        setStatusError(null);
      }}
    />
  );
}
