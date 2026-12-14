import { CheckCircle2, Edit3, History, Plus, Power, Snowflake, Tag, Wind } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { useAsyncData } from "../../hooks/useAsyncData";
import {
  createStaffPricingRule,
  fetchPricingAuditLogs,
  fetchStaffPricingRules,
  toggleStaffPricingRuleStatus,
  updateStaffPricingRule,
} from "../../services/inventoryApi";
import type {
  BranchPricingRule,
  CreateBranchPricingRulePayload,
  PublicBranch,
  RoomCategory,
  UserRole,
} from "../../types/api";
import { formatInr, formatOptionalInr } from "../../utils/format";
import { formatBookingDateTime } from "../../utils/operations";
import { Button } from "../common/Button";
import { Card, CardBody } from "../common/Card";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback";

const WEEKDAY_LABELS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

export function canManageBranchPricing(role: UserRole | null | undefined): boolean {
  return role === "owner";
}

export function formatPricingWeekdayLabel(weekday: number | null): string {
  if (weekday === null || weekday === undefined) {
    return "All Days";
  }
  return WEEKDAY_LABELS[weekday] ?? `Day ${weekday}`;
}

function formatAuditStateSummary(state: Record<string, unknown> | null): string {
  if (!state) {
    return "—";
  }
  const ac = state.is_ac ? "AC" : "Non-AC";
  const hrs = typeof state.duration_hours === "number" ? `${state.duration_hours}h` : "?h";
  const price =
    typeof state.package_price === "number" ? formatInr(state.package_price) : "—";
  const active = state.is_active === false ? "Inactive" : "Active";
  const day =
    typeof state.weekday === "number" ? formatPricingWeekdayLabel(state.weekday) : "All Days";
  return `${ac} · ${hrs} · ${price} · ${day} (${active})`;
}

export interface BranchPricingSectionProps {
  isOwner: boolean;
  branches: PublicBranch[];
  categories: RoomCategory[];
  selectedBranchId: number | null;
}

export function BranchPricingSection({
  isOwner,
  branches,
  categories,
  selectedBranchId,
}: BranchPricingSectionProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<BranchPricingRule | null>(null);
  const [branchIdInput, setBranchIdInput] = useState<string>("");
  const [categoryIdInput, setCategoryIdInput] = useState<string>("");
  const [isAcInput, setIsAcInput] = useState<boolean>(true);
  const [durationHoursInput, setDurationHoursInput] = useState<string>("2");
  const [packagePriceInput, setPackagePriceInput] = useState<string>("");
  const [includedOccInput, setIncludedOccInput] = useState<string>("2");
  const [maxOccInput, setMaxOccInput] = useState<string>("3");
  const [extraPersonFeeInput, setExtraPersonFeeInput] = useState<string>("");
  const [weekdayInput, setWeekdayInput] = useState<string>("");
  const [specialNameInput, setSpecialNameInput] = useState<string>("");
  const [specialInclusionsInput, setSpecialInclusionsInput] = useState<string>("");
  const [reasonInput, setReasonInput] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [busyRuleId, setBusyRuleId] = useState<number | null>(null);
  const [banner, setBanner] = useState<{ type: "success" | "error"; message: string } | null>(null);

  const rulesState = useAsyncData(
    (signal) => fetchStaffPricingRules({ branch_id: selectedBranchId }, signal),
    [selectedBranchId]
  );
  const auditState = useAsyncData(
    (signal) => fetchPricingAuditLogs({ branch_id: selectedBranchId, limit: 20 }, signal),
    [selectedBranchId]
  );

  const branchCategories = useMemo(() => {
    const bid = Number(branchIdInput);
    if (!Number.isInteger(bid) || bid < 1) {
      return categories;
    }
    return categories.filter((c) => c.branch_id === bid);
  }, [branchIdInput, categories]);

  const reloadPricingData = () => {
    rulesState.reload();
    auditState.reload();
  };

  const openCreateForm = () => {
    setBanner(null);
    setEditingRule(null);
    const defaultBranchId =
      selectedBranchId ?? (branches.length > 0 ? branches[0].id : null);
    setBranchIdInput(defaultBranchId ? String(defaultBranchId) : "");
    setCategoryIdInput("");
    setIsAcInput(true);
    setDurationHoursInput("2");
    setPackagePriceInput("");
    setIncludedOccInput("2");
    setMaxOccInput("3");
    setExtraPersonFeeInput("");
    setWeekdayInput("");
    setSpecialNameInput("");
    setSpecialInclusionsInput("");
    setReasonInput("");
    setFormOpen(true);
  };

  const openEditForm = (rule: BranchPricingRule) => {
    setBanner(null);
    setEditingRule(rule);
    setBranchIdInput(String(rule.branch_id));
    setCategoryIdInput(rule.category_id ? String(rule.category_id) : "");
    setIsAcInput(rule.is_ac);
    setDurationHoursInput(String(rule.duration_hours));
    setPackagePriceInput(rule.package_price !== null ? String(rule.package_price) : "");
    setIncludedOccInput(String(rule.included_occupancy));
    setMaxOccInput(rule.max_occupancy !== null ? String(rule.max_occupancy) : "");
    setExtraPersonFeeInput(
      rule.extra_person_fee !== null ? String(rule.extra_person_fee) : ""
    );
    setWeekdayInput(rule.weekday !== null ? String(rule.weekday) : "");
    setSpecialNameInput(rule.special_name ?? "");
    setSpecialInclusionsInput(rule.special_inclusions ?? "");
    setReasonInput("");
    setFormOpen(true);
  };

  const handleSaveRule = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBanner(null);
    const branchId = Number(branchIdInput);
    const durationHours = Number(durationHoursInput);
    const packagePrice = Number(packagePriceInput);
    const includedOcc = Number(includedOccInput);

    if (!Number.isInteger(branchId) || branchId < 1) {
      setBanner({ type: "error", message: "Select a valid branch." });
      return;
    }
    if (!Number.isInteger(durationHours) || durationHours < 1) {
      setBanner({ type: "error", message: "Duration hours must be a positive whole number." });
      return;
    }
    if (!Number.isFinite(packagePrice) || packagePrice <= 0) {
      setBanner({ type: "error", message: "Package price must be greater than 0." });
      return;
    }
    if (!Number.isInteger(includedOcc) || includedOcc < 1) {
      setBanner({ type: "error", message: "Included occupancy must be at least 1." });
      return;
    }

    const parsedMaxOcc = maxOccInput.trim() ? Number(maxOccInput) : null;
    if (parsedMaxOcc !== null && (!Number.isInteger(parsedMaxOcc) || parsedMaxOcc < includedOcc)) {
      setBanner({
        type: "error",
        message: "Max occupancy must be >= included occupancy.",
      });
      return;
    }

    const parsedExtraFee = extraPersonFeeInput.trim() ? Number(extraPersonFeeInput) : null;
    if (parsedExtraFee !== null && (!Number.isFinite(parsedExtraFee) || parsedExtraFee < 0)) {
      setBanner({ type: "error", message: "Extra person fee must be >= 0." });
      return;
    }

    const payload: CreateBranchPricingRulePayload = {
      branch_id: branchId,
      category_id: categoryIdInput ? Number(categoryIdInput) : null,
      is_ac: isAcInput,
      duration_hours: durationHours,
      package_price: packagePrice,
      included_occupancy: includedOcc,
      max_occupancy: parsedMaxOcc,
      extra_person_fee: parsedExtraFee,
      weekday: weekdayInput !== "" ? Number(weekdayInput) : null,
      special_name: specialNameInput.trim() || null,
      special_inclusions: specialInclusionsInput.trim() || null,
      reason: reasonInput.trim() || null,
    };

    setSaving(true);
    try {
      if (editingRule) {
        await updateStaffPricingRule(editingRule.id, payload);
        setBanner({
          type: "success",
          message: `Pricing rule #${editingRule.id} updated and logged.`,
        });
      } else {
        const created = await createStaffPricingRule(payload);
        setBanner({
          type: "success",
          message: `Pricing rule #${created.id} created and logged.`,
        });
      }
      setFormOpen(false);
      setEditingRule(null);
      reloadPricingData();
    } catch (err) {
      setBanner({
        type: "error",
        message: err instanceof Error ? err.message : "Could not save pricing rule.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleRuleStatus = async (rule: BranchPricingRule) => {
    setBanner(null);
    setBusyRuleId(rule.id);
    try {
      await toggleStaffPricingRuleStatus(rule.id, !rule.is_active);
      setBanner({
        type: "success",
        message: `Pricing rule #${rule.id} is now ${!rule.is_active ? "active" : "inactive"}.`,
      });
      reloadPricingData();
    } catch (err) {
      setBanner({
        type: "error",
        message: err instanceof Error ? err.message : "Could not update pricing rule status.",
      });
    } finally {
      setBusyRuleId(null);
    }
  };

  const rules = rulesState.data ?? [];
  const auditLogs = auditState.data?.audit_logs ?? [];

  return (
    <div style={{ display: "grid", gap: "var(--space-5)" }}>
      <div className="section-header-row" style={{ marginBottom: 0 }}>
        <div>
          <h2 style={{ fontSize: "1.25rem", marginBottom: "4px" }}>
            Branch Duration Packages &amp; Specials
          </h2>
          <p className="field-hint">
            {isOwner
              ? "Configure branch-specific AC/Non-AC fixed duration packages, extra-person fees, and weekday specials. Every mutation creates an immutable audit log entry."
              : "Read-only branch pricing overview. Only the Owner can create or modify branch tariff rules."}
          </p>
        </div>

        {isOwner ? (
          <Button variant="primary" onClick={openCreateForm}>
            <Plus size={16} aria-hidden="true" />
            Add Pricing Rule
          </Button>
        ) : null}
      </div>

      {banner ? (
        <div
          className={`avail-banner ${
            banner.type === "success" ? "avail-banner-success" : "avail-banner-error"
          }`}
          role={banner.type === "error" ? "alert" : "status"}
        >
          {banner.message}
        </div>
      ) : null}

      {isOwner && formOpen ? (
        <Card>
          <CardBody className="detail-card-body">
            <h3 style={{ fontSize: "1.1rem" }}>
              {editingRule ? `Edit Pricing Rule #${editingRule.id}` : "Create Pricing Rule"}
            </h3>
            <form onSubmit={handleSaveRule} className="filters-grid">
              <div className="field-group">
                <label htmlFor="pr-branch" className="field-label">
                  Branch
                </label>
                <select
                  id="pr-branch"
                  className="select"
                  value={branchIdInput}
                  disabled={Boolean(editingRule)}
                  onChange={(e) => {
                    setBranchIdInput(e.target.value);
                    setCategoryIdInput("");
                  }}
                >
                  <option value="">Select branch</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field-group">
                <label htmlFor="pr-category" className="field-label">
                  Room Category (optional)
                </label>
                <select
                  id="pr-category"
                  className="select"
                  value={categoryIdInput}
                  onChange={(e) => setCategoryIdInput(e.target.value)}
                >
                  <option value="">All categories in branch</option>
                  {branchCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field-group">
                <label htmlFor="pr-ac" className="field-label">
                  Classification
                </label>
                <select
                  id="pr-ac"
                  className="select"
                  value={isAcInput ? "ac" : "non_ac"}
                  onChange={(e) => setIsAcInput(e.target.value === "ac")}
                >
                  <option value="ac">AC</option>
                  <option value="non_ac">Non-AC</option>
                </select>
              </div>

              <div className="field-group">
                <label htmlFor="pr-duration" className="field-label">
                  Duration (hours)
                </label>
                <input
                  id="pr-duration"
                  type="number"
                  min={1}
                  max={720}
                  className="input"
                  value={durationHoursInput}
                  onChange={(e) => setDurationHoursInput(e.target.value)}
                  required
                />
              </div>

              <div className="field-group">
                <label htmlFor="pr-price" className="field-label">
                  Package Price (INR)
                </label>
                <input
                  id="pr-price"
                  type="number"
                  min={1}
                  step="0.01"
                  className="input"
                  value={packagePriceInput}
                  onChange={(e) => setPackagePriceInput(e.target.value)}
                  required
                />
              </div>

              <div className="field-group">
                <label htmlFor="pr-included" className="field-label">
                  Included Guests
                </label>
                <input
                  id="pr-included"
                  type="number"
                  min={1}
                  max={50}
                  className="input"
                  value={includedOccInput}
                  onChange={(e) => setIncludedOccInput(e.target.value)}
                  required
                />
              </div>

              <div className="field-group">
                <label htmlFor="pr-max" className="field-label">
                  Max Guests (optional)
                </label>
                <input
                  id="pr-max"
                  type="number"
                  min={1}
                  max={50}
                  className="input"
                  value={maxOccInput}
                  onChange={(e) => setMaxOccInput(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label htmlFor="pr-extra" className="field-label">
                  Extra Person Fee (INR)
                </label>
                <input
                  id="pr-extra"
                  type="number"
                  min={0}
                  step="0.01"
                  className="input"
                  value={extraPersonFeeInput}
                  onChange={(e) => setExtraPersonFeeInput(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label htmlFor="pr-weekday" className="field-label">
                  Weekday Special (IST)
                </label>
                <select
                  id="pr-weekday"
                  className="select"
                  value={weekdayInput}
                  onChange={(e) => setWeekdayInput(e.target.value)}
                >
                  <option value="">All days (default rule)</option>
                  {WEEKDAY_LABELS.map((label, idx) => (
                    <option key={label} value={idx}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field-group">
                <label htmlFor="pr-special-name" className="field-label">
                  Special Name (optional)
                </label>
                <input
                  id="pr-special-name"
                  type="text"
                  maxLength={120}
                  className="input"
                  value={specialNameInput}
                  onChange={(e) => setSpecialNameInput(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label htmlFor="pr-special-inc" className="field-label">
                  Special Inclusions (optional)
                </label>
                <input
                  id="pr-special-inc"
                  type="text"
                  maxLength={255}
                  className="input"
                  value={specialInclusionsInput}
                  onChange={(e) => setSpecialInclusionsInput(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label htmlFor="pr-reason" className="field-label">
                  Audit Reason (optional)
                </label>
                <input
                  id="pr-reason"
                  type="text"
                  maxLength={255}
                  className="input"
                  value={reasonInput}
                  onChange={(e) => setReasonInput(e.target.value)}
                />
              </div>

              <div className="inventory-card-actions" style={{ gridColumn: "1 / -1" }}>
                <Button type="submit" variant="primary" disabled={saving}>
                  <CheckCircle2 size={15} aria-hidden="true" />
                  {saving ? "Saving..." : editingRule ? "Update Rule" : "Create Rule"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => {
                    setFormOpen(false);
                    setEditingRule(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </CardBody>
        </Card>
      ) : null}

      {rulesState.loading ? <LoadingState label="Loading branch pricing rules..." /> : null}

      {!rulesState.loading && rulesState.error ? (
        <ErrorState
          title="Unable to load pricing rules"
          message={rulesState.error}
          onRetry={reloadPricingData}
        />
      ) : null}

      {!rulesState.loading && !rulesState.error && rules.length === 0 ? (
        <EmptyState
          icon={<Tag size={24} />}
          title="No branch pricing rules configured yet"
          message={
            isOwner
              ? "Add verified branch-specific AC/Non-AC duration package rules here. Public booking stays disabled until tariff rules or base rates are configured."
              : "No duration package rules are currently configured for your branch."
          }
          action={
            isOwner ? (
              <Button variant="primary" onClick={openCreateForm}>
                <Plus size={16} aria-hidden="true" />
                Add Pricing Rule
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {!rulesState.loading && !rulesState.error && rules.length > 0 ? (
        <div className="grid grid-3">
          {rules.map((rule) => (
            <Card key={rule.id} className={!rule.is_active ? "card-muted" : undefined}>
              <CardBody className="room-card-body">
                <div className="room-card-top">
                  <div className="detail-badges-row">
                    <span className={`badge ${rule.is_ac ? "badge-ac" : "badge-non-ac"}`}>
                      {rule.is_ac ? (
                        <>
                          <Snowflake size={12} aria-hidden="true" />
                          AC
                        </>
                      ) : (
                        <>
                          <Wind size={12} aria-hidden="true" />
                          Non-AC
                        </>
                      )}
                    </span>
                    <span className="badge badge-gold">{rule.duration_hours}h Package</span>
                  </div>
                  <span className={`badge ${rule.is_active ? "badge-success" : "badge-danger"}`}>
                    {rule.is_active ? "Active" : "Inactive"}
                  </span>
                </div>

                <div>
                  <h3>
                    {rule.branch_name ?? `Branch #${rule.branch_id}`} &middot;{" "}
                    {rule.category_name ?? "All Categories"}
                  </h3>
                  <div className="room-rate-value" style={{ marginTop: "6px" }}>
                    {formatOptionalInr(rule.package_price, "Not set")}
                  </div>
                  <p className="rate-subtext">
                    {formatPricingWeekdayLabel(rule.weekday)} &middot; Includes{" "}
                    {rule.included_occupancy} guest{rule.included_occupancy === 1 ? "" : "s"}
                    {rule.max_occupancy ? ` (max ${rule.max_occupancy})` : ""}
                  </p>
                  {rule.extra_person_fee !== null ? (
                    <p className="rate-subtext">
                      Extra person fee: {formatInr(rule.extra_person_fee)}
                    </p>
                  ) : null}
                  {rule.special_name ? (
                    <p className="rate-subtext">
                      <strong>{rule.special_name}</strong>
                      {rule.special_inclusions ? ` · ${rule.special_inclusions}` : ""}
                    </p>
                  ) : null}
                </div>

                {isOwner ? (
                  <div className="inventory-card-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => openEditForm(rule)}
                    >
                      <Edit3 size={14} aria-hidden="true" />
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busyRuleId === rule.id}
                      onClick={() => handleToggleRuleStatus(rule)}
                    >
                      <Power size={14} aria-hidden="true" />
                      {rule.is_active ? "Deactivate" : "Activate"}
                    </Button>
                  </div>
                ) : null}
              </CardBody>
            </Card>
          ))}
        </div>
      ) : null}

      <Card>
        <CardBody className="detail-card-body">
          <div className="avail-header">
            <History size={18} className="avail-header-icon" aria-hidden="true" />
            <h3 style={{ fontSize: "1.1rem" }}>Pricing Change Audit Log</h3>
          </div>
          {auditState.loading ? (
            <LoadingState label="Loading pricing audit history..." />
          ) : auditLogs.length === 0 ? (
            <p className="field-hint">No pricing changes have been recorded yet.</p>
          ) : (
            <div style={{ display: "grid", gap: "10px" }}>
              {auditLogs.map((entry) => (
                <div key={entry.id} className="pricing-tile">
                  <div className="override-card-top">
                    <strong>
                      Rule #{entry.pricing_rule_id} &middot; {entry.action.toUpperCase()}
                    </strong>
                    <span className="rate-subtext">
                      {entry.created_at ? `${formatBookingDateTime(entry.created_at)} IST` : "—"}
                    </span>
                  </div>
                  <div className="rate-subtext">
                    {entry.branch_name ?? `Branch #${entry.branch_id}`} &middot; By{" "}
                    {entry.actor_name ?? "Owner"}
                  </div>
                  <div className="rate-subtext">
                    {entry.previous_state
                      ? `${formatAuditStateSummary(entry.previous_state)} → `
                      : ""}
                    {formatAuditStateSummary(entry.new_state)}
                  </div>
                  {entry.reason ? <div className="rate-subtext">Reason: {entry.reason}</div> : null}
                </div>
              ))}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
