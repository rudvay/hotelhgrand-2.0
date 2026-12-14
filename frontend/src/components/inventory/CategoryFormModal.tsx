import { X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { createStaffCategory, updateStaffCategory } from "../../services/inventoryApi";
import type { PublicBranch, RoomCategory } from "../../types/api";
import { validateAndBuildCategoryPayload } from "../../utils/roomForm";
import { Button } from "../common/Button";

interface CategoryFormModalProps {
  isOpen: boolean;
  category: RoomCategory | null;
  branches: readonly PublicBranch[];
  isOwner: boolean;
  fixedBranchId: number | null;
  defaultBranchId: number | null;
  onClose: () => void;
  onSaved: (saved: RoomCategory) => void;
}

export function CategoryFormModal({
  isOpen,
  category,
  branches,
  isOwner,
  fixedBranchId,
  defaultBranchId,
  onClose,
  onSaved,
}: CategoryFormModalProps) {
  const isEdit = Boolean(category);
  const [branchId, setBranchId] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [baseHourlyRate, setBaseHourlyRate] = useState("");
  const [baseFullDayRate, setBaseFullDayRate] = useState("");
  const [minBookingHours, setMinBookingHours] = useState("1");
  const [maxOccupancy, setMaxOccupancy] = useState("2");
  const [isActive, setIsActive] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setError(null);
    if (category) {
      setBranchId(String(category.branch_id));
      setName(category.name);
      setDescription(category.description ?? "");
      setBaseHourlyRate(
        category.base_hourly_rate !== null ? String(category.base_hourly_rate) : ""
      );
      setBaseFullDayRate(
        category.base_full_day_rate !== null ? String(category.base_full_day_rate) : ""
      );
      setMinBookingHours(String(category.min_booking_hours));
      setMaxOccupancy(String(category.max_occupancy));
      setIsActive(category.is_active);
    } else {
      const initialBranch = fixedBranchId ?? defaultBranchId ?? branches[0]?.id ?? "";
      setBranchId(initialBranch ? String(initialBranch) : "");
      setName("");
      setDescription("");
      setBaseHourlyRate("");
      setBaseFullDayRate("");
      setMinBookingHours("1");
      setMaxOccupancy("2");
      setIsActive(true);
    }
  }, [isOpen, category, fixedBranchId, defaultBranchId, branches]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const validation = validateAndBuildCategoryPayload({
      isEdit,
      isOwner,
      branchId,
      name,
      description,
      baseHourlyRate,
      baseFullDayRate,
      minBookingHours,
      maxOccupancy,
      isActive,
    });
    if (!validation.ok) {
      setError(validation.error);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const saved =
        isEdit && category
          ? await updateStaffCategory(category.id, validation.payload)
          : await createStaffCategory(validation.payload);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save room category.");
    } finally {
      setSubmitting(false);
    }
  };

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
        aria-labelledby="category-modal-title"
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">Category Configuration</span>
            <h2 id="category-modal-title" style={{ fontSize: "1.375rem", marginTop: "4px" }}>
              {isEdit ? `Edit ${category?.name}` : "Add Room Category"}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close category dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="modal-body" noValidate>
          {error ? (
            <div className="avail-banner avail-banner-error" role="alert">
              {error}
            </div>
          ) : null}

          <div className="form-grid-2">
            <div className="field-group">
              <label htmlFor="cat-branch" className="field-label">
                Branch
              </label>
              {isOwner && !isEdit ? (
                <select
                  id="cat-branch"
                  className="select"
                  value={branchId}
                  onChange={(e) => setBranchId(e.target.value)}
                  required
                >
                  <option value="">Select branch</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="cat-branch"
                  type="text"
                  className="input input-readonly"
                  value={
                    branches.find((b) => b.id === Number(branchId))?.name ??
                    (branchId ? `Branch #${branchId}` : "Assigned branch")
                  }
                  readOnly
                />
              )}
            </div>

            <div className="field-group">
              <label htmlFor="cat-name" className="field-label">
                Category name
              </label>
              <input
                id="cat-name"
                type="text"
                className="input"
                maxLength={100}
                placeholder="e.g. Standard, Deluxe, Executive"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="field-group">
            <label htmlFor="cat-description" className="field-label">
              Description (optional)
            </label>
            <textarea
              id="cat-description"
              className="input textarea"
              rows={2}
              placeholder="Summary of room category comfort, furnishings, and target stay style..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="form-grid-2">
            <div className="field-group">
              <label htmlFor="cat-hourly" className="field-label">
                Base Hourly Rate (INR, optional)
              </label>
              <input
                id="cat-hourly"
                type="number"
                min={0}
                step="0.01"
                className="input"
                placeholder="Not set (leave blank)"
                value={baseHourlyRate}
                onChange={(e) => setBaseHourlyRate(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label htmlFor="cat-fullday" className="field-label">
                Base Full-Day Rate (INR, optional)
              </label>
              <input
                id="cat-fullday"
                type="number"
                min={0}
                step="0.01"
                className="input"
                placeholder="Not set (leave blank)"
                value={baseFullDayRate}
                onChange={(e) => setBaseFullDayRate(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label htmlFor="cat-min-hours" className="field-label">
                Min Hourly Duration (hours)
              </label>
              <input
                id="cat-min-hours"
                type="number"
                min={1}
                step={1}
                className="input"
                value={minBookingHours}
                onChange={(e) => setMinBookingHours(e.target.value)}
                required
              />
            </div>

            <div className="field-group">
              <label htmlFor="cat-max-occ" className="field-label">
                Max Guest Occupancy
              </label>
              <input
                id="cat-max-occ"
                type="number"
                min={1}
                step={1}
                className="input"
                value={maxOccupancy}
                onChange={(e) => setMaxOccupancy(e.target.value)}
                required
              />
            </div>
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            <span>Category is active and selectable for rooms</span>
          </label>

          <div className="modal-footer">
            <Button variant="ghost" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Saving..." : isEdit ? "Save Category" : "Create Category"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
