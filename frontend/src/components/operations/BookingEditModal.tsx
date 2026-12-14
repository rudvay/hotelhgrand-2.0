import { AlertTriangle, Save, X } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import type {
  BookingPaymentsResponse,
  StaffBooking,
  StaffRoom,
  UpdateBookingPayload,
} from "../../types/api";
import { formatInr } from "../../utils/format.ts";
import {
  MAX_SPECIAL_REQUESTS_LENGTH,
  buildUpdateStaffBookingPayload,
  formatBookingDateTime,
  formatBookingDuration,
  getBookingSourceLabel,
  getBookingStatusBadgeClass,
  getBookingStatusLabel,
  getBookingTypeLabel,
  type OperationsRoleScope,
  type UpdateStaffBookingBuildResult,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";

export const BOOKING_EDIT_LOCKED_FIELDS_DISCLOSURE =
  "Customer, room, branch, booking source, booking status, stay option, and scheduled check-in/check-out times are locked and cannot be edited. Handle stay duration or schedule changes offline at the branch.";

export interface BookingEditFormState {
  guestCount: string;
  specialRequests: string;
}

export function createInitialBookingEditFormState(
  booking: StaffBooking | null | undefined
): BookingEditFormState {
  return {
    guestCount: booking ? String(booking.guest_count) : "1",
    specialRequests: booking?.special_requests ?? "",
  };
}

export interface BookingEditModalProps {
  isOpen: boolean;
  booking: StaffBooking | null;
  room?: StaffRoom | null;
  scope: OperationsRoleScope;
  bookingPayments?: BookingPaymentsResponse | null;
  busyBookingId?: number | null;
  serverError?: string | null;
  onDismissServerError?: () => void;
  onClose: () => void;
  onSubmit: (bookingId: number, payload: UpdateBookingPayload) => void | Promise<void>;
}

export interface BookingEditModalViewProps extends BookingEditModalProps {
  idPrefix?: string;
  form: BookingEditFormState;
  validation: UpdateStaffBookingBuildResult;
  maxOccupancy?: number;
  showValidationErrors: boolean;
  onFieldChange: <K extends keyof BookingEditFormState>(
    field: K,
    value: BookingEditFormState[K]
  ) => void;
  onFormSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function BookingEditModalView({
  idPrefix = "ops-booking-edit",
  isOpen,
  booking,
  room = null,
  bookingPayments = null,
  busyBookingId = null,
  serverError = null,
  onDismissServerError,
  onClose,
  form,
  validation,
  maxOccupancy,
  showValidationErrors,
  onFieldChange,
  onFormSubmit,
}: BookingEditModalViewProps) {
  if (!isOpen || !booking) {
    return null;
  }

  const headingId = `${idPrefix}-heading`;
  const guestCountId = `${idPrefix}-guest-count`;
  const specialReqId = `${idPrefix}-special-requests`;

  const isBusy = busyBookingId === booking.id;
  const customerName = booking.customer?.full_name?.trim() || `Customer #${booking.user_id}`;
  const roomNumber = room?.room_number ?? booking.room?.room_number;
  const roomLabel = roomNumber ? `Room ${roomNumber}` : `Room #${booking.room_id}`;
  const categoryName = room?.category?.name ?? booking.room?.category_name ?? null;
  const maxAllowedGuests =
    maxOccupancy !== undefined && maxOccupancy > 0 ? maxOccupancy : 4;

  const collectedPaidAmount =
    bookingPayments && bookingPayments.booking_id === booking.id
      ? bookingPayments.paid_amount
      : null;

  const fieldErrors = validation.fieldErrors;
  const showGuestErr = showValidationErrors || Boolean(fieldErrors.guestCount);
  const showReqErr = showValidationErrors || Boolean(fieldErrors.specialRequests);

  const disableSave = isBusy || !validation.valid || !validation.hasChanges;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !isBusy) {
          onClose();
        }
      }}
    >
      <div
        className="modal-dialog modal-dialog-lg"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">Modify Pre-Arrival Reservation</span>
            <h3 id={headingId} style={{ marginTop: "4px" }}>
              Edit Booking — <span className="ops-cell-mono">{booking.booking_reference}</span>
            </h3>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={isBusy}
            aria-label="Close edit booking dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={onFormSubmit} className="modal-body" noValidate>
          {/* Read-Only Immutable Context */}
          <div className="override-card" style={{ padding: "14px" }}>
            <div className="override-card-top" style={{ marginBottom: "8px" }}>
              <span className="field-label" style={{ margin: 0 }}>
                Locked Booking Context (Read-Only)
              </span>
              <span className={`badge ${getBookingStatusBadgeClass(booking.status)}`}>
                {getBookingStatusLabel(booking.status)}
              </span>
            </div>

            <div className="ops-mobile-meta-grid">
              <div>
                <span className="ops-cell-secondary">Customer</span>
                <div className="ops-cell-primary">{customerName}</div>
                {booking.customer?.phone || booking.customer?.email ? (
                  <div className="ops-cell-secondary">
                    {booking.customer?.phone || booking.customer?.email}
                  </div>
                ) : null}
              </div>
              <div>
                <span className="ops-cell-secondary">Room &amp; Branch</span>
                <div className="ops-cell-primary">
                  {roomLabel}
                  {categoryName ? ` · ${categoryName}` : ""}
                </div>
                <div className="ops-cell-secondary">
                  {room?.branch?.name ? `${room.branch.name} (#${booking.branch_id})` : `Branch #${booking.branch_id}`}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Booking Source &amp; Stay Option</span>
                <div className="ops-cell-primary">
                  {getBookingSourceLabel(booking.booking_source)} ·{" "}
                  {getBookingTypeLabel(booking.booking_type)} (
                  {formatBookingDuration(booking.booking_type, booking.duration_units)})
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Scheduled Stay Window</span>
                <div className="ops-cell-primary">
                  {formatBookingDateTime(booking.check_in_at)} →{" "}
                  {formatBookingDateTime(booking.check_out_at)}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Current Total &amp; Collected</span>
                <div className="ops-cell-primary">{formatInr(booking.total_amount)}</div>
                {collectedPaidAmount !== null ? (
                  <div className="ops-cell-secondary">
                    Net collected: {formatInr(collectedPaidAmount)}
                  </div>
                ) : null}
              </div>
            </div>

            <p className="field-hint" style={{ marginTop: "8px" }}>
              {BOOKING_EDIT_LOCKED_FIELDS_DISCLOSURE}
            </p>
          </div>

          {serverError ? (
            <div className="avail-banner avail-banner-error" role="alert">
              <div className="override-card-top">
                <span className="avail-banner-title">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>{serverError}</span>
                </span>
                {onDismissServerError ? (
                  <button
                    type="button"
                    className="inline-link-btn"
                    onClick={onDismissServerError}
                    aria-label="Dismiss save error"
                  >
                    Dismiss
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="field-group">
            <label htmlFor={guestCountId} className="field-label">
              Guests
            </label>
            <input
              id={guestCountId}
              type="number"
              min={1}
              max={maxAllowedGuests}
              step={1}
              disabled={isBusy}
              className={`input${showGuestErr && fieldErrors.guestCount ? " input-invalid" : ""}`}
              value={form.guestCount}
              aria-invalid={Boolean(showGuestErr && fieldErrors.guestCount)}
              aria-describedby={
                showGuestErr && fieldErrors.guestCount ? `${guestCountId}-error` : `${guestCountId}-hint`
              }
              onChange={(event) => onFieldChange("guestCount", event.target.value)}
            />
            {showGuestErr && fieldErrors.guestCount ? (
              <span id={`${guestCountId}-error`} className="field-error" role="alert">
                {fieldErrors.guestCount}
              </span>
            ) : (
              <span id={`${guestCountId}-hint`} className="field-hint">
                Maximum room capacity: {maxAllowedGuests} guest{maxAllowedGuests === 1 ? "" : "s"}.
                Included occupancy covers 2 guests; extra-person fees are recalculated authoritatively
                by the server on save.
              </span>
            )}
          </div>

          <div className="field-group">
            <label htmlFor={specialReqId} className="field-label">
              Special requests (optional)
            </label>
            <textarea
              id={specialReqId}
              className={`textarea${showReqErr && fieldErrors.specialRequests ? " input-invalid" : ""}`}
              rows={2}
              maxLength={MAX_SPECIAL_REQUESTS_LENGTH}
              disabled={isBusy}
              value={form.specialRequests}
              aria-invalid={Boolean(showReqErr && fieldErrors.specialRequests)}
              aria-describedby={
                showReqErr && fieldErrors.specialRequests ? `${specialReqId}-error` : `${specialReqId}-hint`
              }
              placeholder="Optional room notes or guest requests..."
              onChange={(event) => onFieldChange("specialRequests", event.target.value)}
            />
            {showReqErr && fieldErrors.specialRequests ? (
              <span id={`${specialReqId}-error`} className="field-error" role="alert">
                {fieldErrors.specialRequests}
              </span>
            ) : (
              <span id={`${specialReqId}-hint`} className="field-hint">
                Maximum {MAX_SPECIAL_REQUESTS_LENGTH} characters. Blank text clears special requests.
              </span>
            )}
          </div>

          <div className="avail-banner" style={{ border: "1px solid var(--color-border)" }}>
            <span>
              Schedule, duration, and stay option are locked in software. Updating guest count
              recalculates package and extra-person pricing on the server ({formatInr(booking.total_amount)}{" "}
              current total).
            </span>
          </div>

          {showValidationErrors && !validation.valid && validation.error ? (
            <div className="avail-banner avail-banner-error" role="alert">
              <div className="avail-banner-title">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>{validation.error}</span>
              </div>
            </div>
          ) : null}

          <div className="modal-footer">
            <Button type="button" variant="ghost" onClick={onClose} disabled={isBusy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={disableSave}>
              <Save size={16} aria-hidden="true" />
              {isBusy ? "Saving Changes..." : "Save Booking Changes"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function BookingEditModal(props: BookingEditModalProps) {
  const {
    isOpen,
    booking,
    room = null,
    scope,
    busyBookingId = null,
    onClose,
    onSubmit,
  } = props;
  const idPrefix = useId();

  const [form, setForm] = useState<BookingEditFormState>(() =>
    createInitialBookingEditFormState(booking)
  );
  const [showValidationErrors, setShowValidationErrors] = useState(false);

  const isBusy = booking !== null && busyBookingId === booking.id;
  const maxOccupancy = room?.effective_max_occupancy ?? undefined;

  useEffect(() => {
    if (!isOpen || !booking) {
      setShowValidationErrors(false);
      return;
    }

    setForm(createInitialBookingEditFormState(booking));
    setShowValidationErrors(false);
  }, [isOpen, booking?.id, booking?.updated_at]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isBusy) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isBusy, onClose]);

  const validation = buildUpdateStaffBookingPayload({
    booking,
    scope,
    guestCount: form.guestCount,
    specialRequests: form.specialRequests,
    maxOccupancy,
  });

  function handleFieldChange<K extends keyof BookingEditFormState>(
    field: K,
    value: BookingEditFormState[K]
  ) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!booking || isBusy) {
      return;
    }
    setShowValidationErrors(true);
    if (!validation.valid || !validation.hasChanges || !validation.payload) {
      return;
    }
    void onSubmit(booking.id, validation.payload);
  }

  return (
    <BookingEditModalView
      {...props}
      idPrefix={idPrefix}
      form={form}
      validation={validation}
      maxOccupancy={maxOccupancy}
      showValidationErrors={showValidationErrors}
      onFieldChange={handleFieldChange}
      onFormSubmit={handleFormSubmit}
    />
  );
}
