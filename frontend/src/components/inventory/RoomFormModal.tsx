import { Plus, RotateCcw, Snowflake, Wind, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createStaffRoom, updateStaffRoom } from "../../services/inventoryApi";
import type { PublicBranch, RoomCategory, RoomStatus, StaffRoom } from "../../types/api";
import { formatInr } from "../../utils/format";
import {
  createInitialRoomFormState,
  formatCategoryRateOptionLabel,
  PRESET_AMENITIES,
  type RoomFormErrors,
  type RoomFormState,
  validateAmenityCandidate,
  validateAndBuildRoomPayload,
} from "../../utils/roomForm";
import { Button } from "../common/Button";

interface RoomFormModalProps {
  isOpen: boolean;
  room: StaffRoom | null;
  branches: readonly PublicBranch[];
  categories: readonly RoomCategory[];
  isOwner: boolean;
  fixedBranchId: number | null;
  defaultBranchId: number | null;
  preferredCategoryId?: number | null;
  onClose: () => void;
  onSaved: (saved: StaffRoom) => void;
  onRequestNewCategory: (branchId: number | null) => void;
}

export function RoomFormModal({
  isOpen,
  room,
  branches,
  categories,
  isOwner,
  fixedBranchId,
  defaultBranchId,
  preferredCategoryId,
  onClose,
  onSaved,
  onRequestNewCategory,
}: RoomFormModalProps) {
  const isEdit = Boolean(room);
  const [form, setForm] = useState<RoomFormState>(() =>
    createInitialRoomFormState({ room, defaultBranchId: fixedBranchId ?? defaultBranchId })
  );
  const [errors, setErrors] = useState<RoomFormErrors>({});
  const [amenityInput, setAmenityInput] = useState("");
  const [amenityError, setAmenityError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const effectiveBranchId = useMemo(() => {
    if (isEdit && room) {
      return room.branch_id;
    }
    if (!isOwner && fixedBranchId) {
      return fixedBranchId;
    }
    const parsed = Number(form.branchId);
    return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
  }, [isEdit, room, isOwner, fixedBranchId, form.branchId]);

  const branchCategories = useMemo(() => {
    if (!effectiveBranchId) {
      return [];
    }
    return categories.filter((c) => c.branch_id === effectiveBranchId && c.is_active);
  }, [categories, effectiveBranchId]);

  const selectedCategory = useMemo(() => {
    const parsedCat = Number(form.categoryId);
    if (!Number.isInteger(parsedCat) || parsedCat < 1) {
      return null;
    }
    return categories.find((c) => c.id === parsedCat) ?? null;
  }, [categories, form.categoryId]);

  const prevInitKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      prevInitKeyRef.current = null;
      return;
    }
    const initKey = `${room ? `edit:${room.id}` : "create"}:${fixedBranchId ?? ""}:${defaultBranchId ?? ""}`;
    if (prevInitKeyRef.current === initKey) {
      return;
    }
    prevInitKeyRef.current = initKey;

    const initialBranch = room
      ? room.branch_id
      : fixedBranchId ?? defaultBranchId ?? branches[0]?.id ?? null;
    const initialCat = room
      ? room.category_id
      : categories.find((c) => c.branch_id === initialBranch && c.is_active)?.id ?? null;

    setForm(
      createInitialRoomFormState({
        room,
        defaultBranchId: initialBranch,
        defaultCategoryId: initialCat,
      })
    );
    setErrors({});
    setAmenityInput("");
    setAmenityError(null);
    setServerError(null);
  }, [isOpen, room, fixedBranchId, defaultBranchId, branches, categories]);

  // Auto-select newly created category without resetting other form fields.
  useEffect(() => {
    if (!isOpen || !preferredCategoryId) {
      return;
    }
    if (branchCategories.some((c) => c.id === preferredCategoryId)) {
      setForm((prev) => ({ ...prev, categoryId: String(preferredCategoryId) }));
      setErrors((prev) => ({ ...prev, categoryId: undefined }));
    }
  }, [isOpen, preferredCategoryId, branchCategories]);

  // Keep category selection aligned when owner switches branch or adds a new category.
  useEffect(() => {
    if (!isOpen || isEdit) {
      return;
    }
    if (branchCategories.length === 0) {
      if (form.categoryId !== "") {
        setForm((prev) => ({ ...prev, categoryId: "" }));
      }
      return;
    }
    const stillValid = branchCategories.some((c) => String(c.id) === form.categoryId);
    if (!stillValid) {
      setForm((prev) => ({ ...prev, categoryId: String(branchCategories[0].id) }));
    }
  }, [isOpen, isEdit, branchCategories, form.categoryId]);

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

  const branchLabel =
    branches.find((b) => b.id === effectiveBranchId)?.name ??
    room?.branch?.name ??
    (effectiveBranchId ? `Branch #${effectiveBranchId}` : "No branch selected");

  const addAmenity = (candidate: string) => {
    const check = validateAmenityCandidate(candidate, form.amenities);
    if (!check.ok) {
      setAmenityError(check.error);
      return;
    }
    setForm((prev) => ({ ...prev, amenities: [...prev.amenities, check.value] }));
    setAmenityInput("");
    setAmenityError(null);
  };

  const removeAmenity = (target: string) => {
    setForm((prev) => ({
      ...prev,
      amenities: prev.amenities.filter((item) => item !== target),
    }));
    setAmenityError(null);
  };

  const togglePresetAmenity = (preset: string) => {
    const exists = form.amenities.some((a) => a.toLowerCase() === preset.toLowerCase());
    if (exists) {
      setForm((prev) => ({
        ...prev,
        amenities: prev.amenities.filter((a) => a.toLowerCase() !== preset.toLowerCase()),
      }));
      setAmenityError(null);
    } else {
      addAmenity(preset);
    }
  };

  const handleAmenityKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addAmenity(amenityInput);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setServerError(null);

    const validation = validateAndBuildRoomPayload(form, {
      isCreate: !isEdit,
      isOwner,
    });
    if (!validation.ok) {
      setErrors(validation.errors);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const saved =
        isEdit && room
          ? await updateStaffRoom(room.id, validation.updatePayload)
          : await createStaffRoom(validation.createPayload);
      onSaved(saved);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "Unable to save room details.");
    } finally {
      setSubmitting(false);
    }
  };

  const categoryName = selectedCategory?.name ?? room?.category?.name ?? "Category";
  const categoryHourly =
    selectedCategory?.base_hourly_rate ?? room?.category?.base_hourly_rate ?? null;
  const categoryFullDay =
    selectedCategory?.base_full_day_rate ?? room?.category?.base_full_day_rate ?? null;
  const categoryMinHours =
    selectedCategory?.min_booking_hours ?? room?.category?.min_booking_hours ?? null;
  const categoryMaxOcc = selectedCategory?.max_occupancy ?? room?.category?.max_occupancy ?? null;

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
        className="modal-dialog modal-dialog-lg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="room-modal-title"
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">Room Inventory</span>
            <h2 id="room-modal-title" style={{ fontSize: "1.45rem", marginTop: "4px" }}>
              {isEdit ? `Edit Room ${room?.room_number}` : "Add New Room"}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close room dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="modal-body" noValidate>
          {serverError ? (
            <div className="avail-banner avail-banner-error" role="alert">
              {serverError}
            </div>
          ) : null}

          <div className="form-grid-2">
            <div className="field-group">
              <label htmlFor="room-branch" className="field-label">
                Branch
              </label>
              {isOwner && !isEdit ? (
                <select
                  id="room-branch"
                  className={`select ${errors.branchId ? "input-invalid" : ""}`}
                  value={form.branchId}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, branchId: e.target.value }));
                    setErrors((prev) => ({ ...prev, branchId: undefined }));
                  }}
                  aria-invalid={Boolean(errors.branchId)}
                  aria-describedby={errors.branchId ? "room-branch-error" : undefined}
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
                  id="room-branch"
                  type="text"
                  className="input input-readonly"
                  value={branchLabel}
                  readOnly
                />
              )}
              {errors.branchId ? (
                <p id="room-branch-error" className="field-error" role="alert">
                  {errors.branchId}
                </p>
              ) : null}
            </div>

            <div className="field-group">
              <div className="field-label-row">
                <label htmlFor="room-category" className="field-label">
                  Room Category
                </label>
                <button
                  type="button"
                  className="inline-link-btn"
                  onClick={() => onRequestNewCategory(effectiveBranchId)}
                >
                  + New category
                </button>
              </div>
              <select
                id="room-category"
                className={`select ${errors.categoryId ? "input-invalid" : ""}`}
                value={form.categoryId}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, categoryId: e.target.value }));
                  setErrors((prev) => ({ ...prev, categoryId: undefined }));
                }}
                aria-invalid={Boolean(errors.categoryId)}
                aria-describedby={errors.categoryId ? "room-category-error" : undefined}
              >
                <option value="">
                  {branchCategories.length === 0
                    ? "No active categories in this branch"
                    : "Select category"}
                </option>
                {branchCategories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {formatCategoryRateOptionLabel(cat)}
                  </option>
                ))}
              </select>
              {errors.categoryId ? (
                <p id="room-category-error" className="field-error" role="alert">
                  {errors.categoryId}
                </p>
              ) : null}
            </div>

            <div className="field-group">
              <label htmlFor="room-number" className="field-label">
                Room Number
              </label>
              <input
                id="room-number"
                type="text"
                maxLength={20}
                className={`input ${errors.roomNumber ? "input-invalid" : ""}`}
                placeholder="e.g. 101, 204A"
                value={form.roomNumber}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, roomNumber: e.target.value }));
                  setErrors((prev) => ({ ...prev, roomNumber: undefined }));
                }}
                aria-invalid={Boolean(errors.roomNumber)}
                aria-describedby={errors.roomNumber ? "room-number-error" : undefined}
                required
              />
              {errors.roomNumber ? (
                <p id="room-number-error" className="field-error" role="alert">
                  {errors.roomNumber}
                </p>
              ) : (
                <p className="field-hint">Must be unique within the selected branch.</p>
              )}
            </div>

            <div className="field-group">
              <label htmlFor="room-floor" className="field-label">
                Floor (optional)
              </label>
              <input
                id="room-floor"
                type="number"
                step={1}
                className={`input ${errors.floor ? "input-invalid" : ""}`}
                placeholder="e.g. 1"
                value={form.floor}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, floor: e.target.value }));
                  setErrors((prev) => ({ ...prev, floor: undefined }));
                }}
                aria-invalid={Boolean(errors.floor)}
                aria-describedby={errors.floor ? "room-floor-error" : undefined}
              />
              {errors.floor ? (
                <p id="room-floor-error" className="field-error" role="alert">
                  {errors.floor}
                </p>
              ) : null}
            </div>
          </div>

          {/* AC / Non-AC Accessible Segmented Control */}
          <div className="field-group">
            <span id="ac-type-label" className="field-label">
              Climate Control (AC / Non-AC)
            </span>
            <div className="segmented-control" role="radiogroup" aria-labelledby="ac-type-label">
              <button
                type="button"
                role="radio"
                aria-checked={form.isAc}
                className={`segment-btn ${form.isAc ? "segment-btn-active" : ""}`}
                onClick={() => setForm((prev) => ({ ...prev, isAc: true }))}
              >
                <Snowflake size={15} aria-hidden="true" />
                <span>AC Room</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={!form.isAc}
                className={`segment-btn ${!form.isAc ? "segment-btn-active" : ""}`}
                onClick={() => setForm((prev) => ({ ...prev, isAc: false }))}
              >
                <Wind size={15} aria-hidden="true" />
                <span>Non-AC Room</span>
              </button>
            </div>
          </div>

          {/* Amenities Management */}
          <div className="field-group">
            <label htmlFor="room-amenity-input" className="field-label">
              Facilities &amp; Amenities ({form.amenities.length}/30)
            </label>
            <div className="amenity-input-row">
              <input
                id="room-amenity-input"
                type="text"
                maxLength={50}
                className={`input ${amenityError ? "input-invalid" : ""}`}
                placeholder="Add custom amenity (e.g. Smart TV, Rain Shower)"
                value={amenityInput}
                onChange={(e) => {
                  setAmenityInput(e.target.value);
                  if (amenityError) {
                    setAmenityError(null);
                  }
                }}
                onKeyDown={handleAmenityKeyDown}
                aria-invalid={Boolean(amenityError)}
                aria-describedby={amenityError ? "amenity-input-error" : "amenity-preset-hint"}
              />
              <Button
                variant="secondary"
                onClick={() => addAmenity(amenityInput)}
                aria-label="Add amenity"
              >
                <Plus size={16} aria-hidden="true" />
                Add
              </Button>
            </div>
            {amenityError ? (
              <p id="amenity-input-error" className="field-error" role="alert">
                {amenityError}
              </p>
            ) : (
              <p id="amenity-preset-hint" className="field-hint">
                Click quick tags below or enter custom facilities. Empty and duplicate entries are
                automatically prevented.
              </p>
            )}

            <div className="preset-amenities-row" aria-label="Suggested amenities">
              {PRESET_AMENITIES.map((preset) => {
                const active = form.amenities.some(
                  (a) => a.toLowerCase() === preset.toLowerCase()
                );
                return (
                  <button
                    key={preset}
                    type="button"
                    className={`preset-chip ${active ? "preset-chip-active" : ""}`}
                    onClick={() => togglePresetAmenity(preset)}
                    aria-pressed={active}
                  >
                    {active ? "✓ " : "+ "}
                    {preset}
                  </button>
                );
              })}
            </div>

            {form.amenities.length > 0 ? (
              <div className="selected-amenities-box" aria-label="Selected room amenities">
                {form.amenities.map((amenity) => (
                  <span key={amenity} className="amenity-chip amenity-chip-selected">
                    <span>{amenity}</span>
                    <button
                      type="button"
                      className="amenity-remove-btn"
                      onClick={() => removeAmenity(amenity)}
                      aria-label={`Remove ${amenity}`}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          {/* Category Defaults vs Optional Room-Level Overrides */}
          <div className="overrides-panel">
            <div className="overrides-panel-header">
              <div>
                <h3 style={{ fontSize: "1rem" }}>Pricing, Duration &amp; Occupancy Rules</h3>
                <p className="field-hint">
                  Leave any field blank to inherit the{" "}
                  <strong>{categoryName}</strong> default. Enter a custom value only if this room
                  overrides the category rule.
                </p>
              </div>
            </div>

            <div className="form-grid-2">
              {/* Hourly rate override */}
              <div className="override-field-card">
                <div className="override-card-top">
                  <label htmlFor="override-hourly" className="field-label">
                    Hourly Rate Override (INR)
                  </label>
                  <span
                    className={`badge ${form.hourlyRateInput.trim() ? "badge-gold" : "badge-navy"}`}
                  >
                    {form.hourlyRateInput.trim() ? "Custom room rate" : "Inherited"}
                  </span>
                </div>
                <input
                  id="override-hourly"
                  type="number"
                  min={0}
                  step="0.01"
                  className={`input ${errors.hourlyRateInput ? "input-invalid" : ""}`}
                  placeholder={
                    categoryHourly !== null
                      ? `Inherit (${formatInr(categoryHourly)} / hr)`
                      : "Inherit category rate"
                  }
                  value={form.hourlyRateInput}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, hourlyRateInput: e.target.value }));
                    setErrors((prev) => ({ ...prev, hourlyRateInput: undefined }));
                  }}
                  aria-invalid={Boolean(errors.hourlyRateInput)}
                />
                {errors.hourlyRateInput ? (
                  <p className="field-error" role="alert">
                    {errors.hourlyRateInput}
                  </p>
                ) : (
                  <div className="override-card-meta">
                    <span className="field-hint">
                      {categoryHourly !== null
                        ? `Inherited from ${categoryName} Category: ${formatInr(categoryHourly)} / hour`
                        : selectedCategory
                          ? `${categoryName} Category hourly rate is not configured`
                          : "Select a category to preview default hourly rate"}
                    </span>
                    {form.hourlyRateInput.trim() ? (
                      <button
                        type="button"
                        className="inline-link-btn"
                        onClick={() => setForm((prev) => ({ ...prev, hourlyRateInput: "" }))}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        Clear override
                      </button>
                    ) : null}
                  </div>
                )}
              </div>

              {/* Full-day rate override */}
              <div className="override-field-card">
                <div className="override-card-top">
                  <label htmlFor="override-fullday" className="field-label">
                    Full-Day Rate Override (INR)
                  </label>
                  <span
                    className={`badge ${form.fullDayRateInput.trim() ? "badge-gold" : "badge-navy"}`}
                  >
                    {form.fullDayRateInput.trim() ? "Custom room rate" : "Inherited"}
                  </span>
                </div>
                <input
                  id="override-fullday"
                  type="number"
                  min={0}
                  step="0.01"
                  className={`input ${errors.fullDayRateInput ? "input-invalid" : ""}`}
                  placeholder={
                    categoryFullDay !== null
                      ? `Inherit (${formatInr(categoryFullDay)} / day)`
                      : "Inherit category rate"
                  }
                  value={form.fullDayRateInput}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, fullDayRateInput: e.target.value }));
                    setErrors((prev) => ({ ...prev, fullDayRateInput: undefined }));
                  }}
                  aria-invalid={Boolean(errors.fullDayRateInput)}
                />
                {errors.fullDayRateInput ? (
                  <p className="field-error" role="alert">
                    {errors.fullDayRateInput}
                  </p>
                ) : (
                  <div className="override-card-meta">
                    <span className="field-hint">
                      {categoryFullDay !== null
                        ? `Inherited from ${categoryName} Category: ${formatInr(categoryFullDay)} / day`
                        : selectedCategory
                          ? `${categoryName} Category full-day rate is not configured`
                          : "Select a category to preview default full-day rate"}
                    </span>
                    {form.fullDayRateInput.trim() ? (
                      <button
                        type="button"
                        className="inline-link-btn"
                        onClick={() => setForm((prev) => ({ ...prev, fullDayRateInput: "" }))}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        Clear override
                      </button>
                    ) : null}
                  </div>
                )}
              </div>

              {/* Min booking hours override */}
              <div className="override-field-card">
                <div className="override-card-top">
                  <label htmlFor="override-min-hours" className="field-label">
                    Min Booking Hours Override
                  </label>
                  <span
                    className={`badge ${form.minBookingHoursInput.trim() ? "badge-gold" : "badge-navy"}`}
                  >
                    {form.minBookingHoursInput.trim() ? "Custom room rule" : "Inherited"}
                  </span>
                </div>
                <input
                  id="override-min-hours"
                  type="number"
                  min={1}
                  step={1}
                  className={`input ${errors.minBookingHoursInput ? "input-invalid" : ""}`}
                  placeholder={
                    categoryMinHours !== null
                      ? `Inherit (${categoryMinHours} hr${categoryMinHours === 1 ? "" : "s"})`
                      : "Inherit category rule"
                  }
                  value={form.minBookingHoursInput}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, minBookingHoursInput: e.target.value }));
                    setErrors((prev) => ({ ...prev, minBookingHoursInput: undefined }));
                  }}
                  aria-invalid={Boolean(errors.minBookingHoursInput)}
                />
                {errors.minBookingHoursInput ? (
                  <p className="field-error" role="alert">
                    {errors.minBookingHoursInput}
                  </p>
                ) : (
                  <div className="override-card-meta">
                    <span className="field-hint">
                      {categoryMinHours !== null
                        ? `Inherited from ${categoryName} Category: ${categoryMinHours} hour${categoryMinHours === 1 ? "" : "s"}`
                        : "Select a category to preview minimum hourly duration"}
                    </span>
                    {form.minBookingHoursInput.trim() ? (
                      <button
                        type="button"
                        className="inline-link-btn"
                        onClick={() => setForm((prev) => ({ ...prev, minBookingHoursInput: "" }))}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        Clear override
                      </button>
                    ) : null}
                  </div>
                )}
              </div>

              {/* Max occupancy override */}
              <div className="override-field-card">
                <div className="override-card-top">
                  <label htmlFor="override-max-occ" className="field-label">
                    Max Guest Occupancy Override
                  </label>
                  <span
                    className={`badge ${form.maxOccupancyInput.trim() ? "badge-gold" : "badge-navy"}`}
                  >
                    {form.maxOccupancyInput.trim() ? "Custom room rule" : "Inherited"}
                  </span>
                </div>
                <input
                  id="override-max-occ"
                  type="number"
                  min={1}
                  step={1}
                  className={`input ${errors.maxOccupancyInput ? "input-invalid" : ""}`}
                  placeholder={
                    categoryMaxOcc !== null
                      ? `Inherit (${categoryMaxOcc} guest${categoryMaxOcc === 1 ? "" : "s"})`
                      : "Inherit category occupancy"
                  }
                  value={form.maxOccupancyInput}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, maxOccupancyInput: e.target.value }));
                    setErrors((prev) => ({ ...prev, maxOccupancyInput: undefined }));
                  }}
                  aria-invalid={Boolean(errors.maxOccupancyInput)}
                />
                {errors.maxOccupancyInput ? (
                  <p className="field-error" role="alert">
                    {errors.maxOccupancyInput}
                  </p>
                ) : (
                  <div className="override-card-meta">
                    <span className="field-hint">
                      {categoryMaxOcc !== null
                        ? `Inherited from ${categoryName} Category: ${categoryMaxOcc} guest${categoryMaxOcc === 1 ? "" : "s"}`
                        : "Select a category to preview maximum occupancy"}
                    </span>
                    {form.maxOccupancyInput.trim() ? (
                      <button
                        type="button"
                        className="inline-link-btn"
                        onClick={() => setForm((prev) => ({ ...prev, maxOccupancyInput: "" }))}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        Clear override
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Operational Status & Active Flag */}
          <div className="form-grid-2">
            <div className="field-group">
              <label htmlFor="room-status" className="field-label">
                Operational Status
              </label>
              <select
                id="room-status"
                className="select"
                value={form.status}
                disabled={isEdit && room?.status === "occupied"}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, status: e.target.value as RoomStatus }))
                }
              >
                <option value="available">Available</option>
                <option value="cleaning">Cleaning</option>
                {isEdit && room?.status === "occupied" ? (
                  <option value="occupied">Occupied (checked-in booking active)</option>
                ) : null}
                <option value="maintenance">Maintenance</option>
                <option value="out_of_service">Out of Service</option>
              </select>
              <p className="field-hint">
                Operational status is separate from time-slot booking availability.
              </p>
            </div>

            <div className="field-group" style={{ justifyContent: "center" }}>
              <label className="checkbox-row" style={{ marginTop: "18px" }}>
                <input
                  type="checkbox"
                  checked={form.isActive}
                  onChange={(e) => setForm((prev) => ({ ...prev, isActive: e.target.checked }))}
                />
                <span>Room is active (published &amp; bookable when operationally available)</span>
              </label>
            </div>
          </div>

          <div className="field-group">
            <label htmlFor="room-notes" className="field-label">
              Internal Staff Notes (optional)
            </label>
            <textarea
              id="room-notes"
              className="input textarea"
              rows={2}
              placeholder="Housekeeping notes, maintenance remarks, or room view details (never shown to guests)..."
              value={form.notes}
              onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
            />
          </div>

          <div className="modal-footer">
            <Button variant="ghost" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Saving..." : isEdit ? "Save Changes" : "Create Room"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
