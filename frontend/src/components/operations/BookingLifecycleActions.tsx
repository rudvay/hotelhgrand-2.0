import {
  AlertTriangle,
  CalendarCheck2,
  CheckCircle2,
  Edit3,
  LogIn,
  LogOut,
  UserX,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import type {
  BookingSource,
  BookingType,
  RoomStatus,
  StaffBooking,
} from "../../types/api";
import {
  canCancelBooking,
  canCheckInBooking,
  canCheckOutBooking,
  canConfirmBooking,
  canEditBooking,
  canMarkNoShowBooking,
  formatBookingDateTime,
  formatBookingDuration,
  getBookingOverallPaymentStatusBadgeClass,
  getBookingOverallPaymentStatusLabel,
  getBookingSourceLabel,
  getBookingStatusBadgeClass,
  getBookingStatusLabel,
  getBookingTypeLabel,
  getCancelBookingBlockReason,
  getCancellationInitiatorLabel,
  getCancellationSourceLabel,
  getCheckInBlockReason,
  getCheckOutBlockReason,
  getConfirmBookingBlockReason,
  getEditBookingBlockReason,
  getMarkNoShowBlockReason,
  getRoomStatusLabel,
  resolveEffectiveCancellationInitiator,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState } from "../common/StateFeedback.tsx";

export type BookingLifecycleActionKind =
  | "confirm"
  | "check_in"
  | "check_out"
  | "cancel"
  | "no_show";

export const LIFECYCLE_PAYMENT_DISCLOSURE =
  "Check-in and check-out do not collect payments or settle outstanding balances. Record payments separately.";

export const CONFIRMATION_SLOT_DISCLOSURE =
  "Confirming a booking reserves this time slot without collecting payments. Record payments separately.";

export const CANCELLATION_PAYMENT_DISCLOSURE =
  "Cancellation does not automatically refund collected payments. Staff must review and process refunds separately in the Payments panel.";

export const NO_SHOW_PAYMENT_DISCLOSURE =
  "Marking a booking as no-show does not modify or refund existing payments. Staff must review and process refunds separately in the Payments panel.";

export const MAX_CANCELLATION_REASON_LENGTH = 500;

export function normalizeCancellationReason(rawReason: string): string | undefined {
  const trimmed = rawReason.trim();
  return trimmed ? trimmed : undefined;
}

export interface BookingLifecycleActionsProps {
  booking: StaffBooking | null;
  busyBookingId?: number | null;
  onCheckIn: (bookingId: number) => void | Promise<void>;
  onCheckOut: (bookingId: number) => void | Promise<void>;
  onConfirm?: (bookingId: number) => void | Promise<void>;
  onEdit?: (booking: StaffBooking) => void;
  onCancel?: (bookingId: number, cancellationReason?: string | null) => void | Promise<void>;
  onMarkNoShow?: (bookingId: number) => void | Promise<void>;
  successMessage?: string | null;
  errorMessage?: string | null;
  onDismissSuccess?: () => void;
  onDismissError?: () => void;
  onClose?: () => void;
}

export interface BookingLifecycleActionsViewProps extends BookingLifecycleActionsProps {
  idPrefix?: string;
  pendingAction: BookingLifecycleActionKind | null;
  onRequestAction: (action: BookingLifecycleActionKind) => void;
  onConfirmAction: () => void;
  onCancelAction: () => void;
  cancellationReason?: string;
  onCancellationReasonChange?: (reason: string) => void;
}

function getRoomStatusBadgeClass(status: RoomStatus | string | null | undefined): string {
  switch (status) {
    case "available":
      return "badge-success";
    case "occupied":
      return "badge-navy";
    case "cleaning":
      return "badge-gold";
    case "maintenance":
      return "badge-warning";
    case "out_of_service":
      return "badge-danger";
    default:
      return "badge-neutral";
  }
}

function getBookingSourceBadgeClass(source: BookingSource | string | null | undefined): string {
  switch (source) {
    case "online":
      return "badge-source-online";
    case "offline":
      return "badge-source-offline";
    case "walk_in":
      return "badge-source-walk-in";
    default:
      return "badge-neutral";
  }
}

function getBookingTypeBadgeClass(bookingType: BookingType | string | null | undefined): string {
  switch (bookingType) {
    case "hourly":
      return "badge-type-hourly";
    case "full_day":
      return "badge-type-full-day";
    default:
      return "badge-neutral";
  }
}

function formatCustomerLabel(booking: StaffBooking): string {
  const fullName = booking.guest?.full_name?.trim() || booking.customer?.full_name?.trim();
  return fullName || `Customer #${booking.user_id}`;
}

function formatRoomLabel(booking: StaffBooking): string {
  const roomNumber = booking.room?.room_number?.trim();
  return roomNumber ? `Room ${roomNumber}` : `Room #${booking.room_id}`;
}

function formatBranchLabel(booking: StaffBooking): string {
  if (booking.branch) {
    return `${booking.branch.name} (${booking.branch.code})`;
  }
  return `Branch #${booking.branch_id}`;
}

interface ActionDialogMeta {
  eyebrow: string;
  title: string;
  warningTitle: string;
  warningBody: string;
  paymentNotice: string;
  confirmLabel: string;
  confirmVariant: "primary" | "gold" | "secondary";
  confirmClassName?: string;
}

function getActionDialogMeta(
  action: BookingLifecycleActionKind,
  booking: StaffBooking
): ActionDialogMeta {
  const roomLabel = formatRoomLabel(booking);
  const ref = booking.booking_reference;

  switch (action) {
    case "confirm":
      return {
        eyebrow: "Confirm Reservation",
        title: `Confirm ${ref}?`,
        warningTitle: `Reserves time slot on ${roomLabel}`,
        warningBody: `Confirming transitions booking ${ref} from Pending to Confirmed and reserves the selected schedule slot on ${roomLabel}, blocking overlapping reservations.`,
        paymentNotice: CONFIRMATION_SLOT_DISCLOSURE,
        confirmLabel: "Confirm Reservation",
        confirmVariant: "primary",
      };
    case "check_in":
      return {
        eyebrow: "Confirm Arrival",
        title: `Check In ${ref}?`,
        warningTitle: `${roomLabel} will become Occupied`,
        warningBody: `Proceeding marks booking ${ref} as Checked In and updates ${roomLabel} operational status to Occupied.`,
        paymentNotice: LIFECYCLE_PAYMENT_DISCLOSURE,
        confirmLabel: "Confirm Check In",
        confirmVariant: "primary",
      };
    case "check_out":
      return {
        eyebrow: "Confirm Departure",
        title: `Check Out ${ref}?`,
        warningTitle: `${roomLabel} will become Cleaning`,
        warningBody: `Proceeding marks booking ${ref} as Checked Out and transitions ${roomLabel} operational status to Cleaning until housekeeping clears it.`,
        paymentNotice: LIFECYCLE_PAYMENT_DISCLOSURE,
        confirmLabel: "Confirm Check Out",
        confirmVariant: "gold",
      };
    case "cancel":
      return {
        eyebrow: "Cancel Reservation",
        title: `Cancel ${ref}?`,
        warningTitle: `${roomLabel} booking slot will be released`,
        warningBody: `Proceeding permanently marks booking ${ref} as Cancelled and releases its time-slot reservation on ${roomLabel}.`,
        paymentNotice: CANCELLATION_PAYMENT_DISCLOSURE,
        confirmLabel: "Confirm Cancellation",
        confirmVariant: "secondary",
        confirmClassName: "ops-btn-danger",
      };
    case "no_show":
      return {
        eyebrow: "Mark No-Show",
        title: `Mark ${ref} as No-Show?`,
        warningTitle: "Booking slot will no longer be blocking",
        warningBody: `Proceeding marks booking ${ref} as No-Show. Its scheduled time slot on ${roomLabel} will no longer block new reservations.`,
        paymentNotice: NO_SHOW_PAYMENT_DISCLOSURE,
        confirmLabel: "Confirm No-Show",
        confirmVariant: "secondary",
        confirmClassName: "ops-btn-danger",
      };
  }
}

export function BookingLifecycleActionsView({
  idPrefix = "ops-booking-lifecycle",
  booking,
  busyBookingId = null,
  onCheckIn: _onCheckIn,
  onCheckOut: _onCheckOut,
  onConfirm: _onConfirm,
  onEdit,
  onCancel: _onCancel,
  onMarkNoShow: _onMarkNoShow,
  successMessage = null,
  errorMessage = null,
  onDismissSuccess,
  onDismissError,
  onClose,
  pendingAction,
  onRequestAction,
  onConfirmAction,
  onCancelAction,
  cancellationReason = "",
  onCancellationReasonChange,
}: BookingLifecycleActionsViewProps) {
  const headingId = `${idPrefix}-heading`;
  const confirmHeadingId = `${idPrefix}-confirm-heading`;
  const cancelReasonId = `${idPrefix}-cancel-reason`;

  const isBusy = booking !== null && busyBookingId === booking.id;
  const confirmAllowed = canConfirmBooking(booking);
  const confirmBlockReason = getConfirmBookingBlockReason(booking);
  const editAllowed = canEditBooking(booking);
  const editBlockReason = getEditBookingBlockReason(booking);
  const checkInAllowed = canCheckInBooking(booking);
  const checkInBlockReason = getCheckInBlockReason(booking);
  const checkOutAllowed = canCheckOutBooking(booking);
  const checkOutBlockReason = getCheckOutBlockReason(booking);
  const cancelAllowed = canCancelBooking(booking);
  const cancelBlockReason = getCancelBookingBlockReason(booking);
  const noShowAllowed = canMarkNoShowBooking(booking);
  const noShowBlockReason = getMarkNoShowBlockReason(booking);

  const isPending = booking?.status === "pending";
  const isConfirmed = booking?.status === "confirmed";
  const isCheckedIn = booking?.status === "checked_in";
  const isTerminalStatus = Boolean(booking && !isPending && !isConfirmed && !isCheckedIn);

  const dialogMeta =
    booking && pendingAction ? getActionDialogMeta(pendingAction, booking) : null;

  return (
    <section
      id="ops-booking-lifecycle"
      className="ops-section-card"
      aria-labelledby={headingId}
    >
      <div className="ops-section-header">
        <div className="ops-section-title-group">
          <span className="eyebrow">Front-Desk Lifecycle</span>
          <h2 id={headingId} style={{ fontSize: "1.25rem" }}>
            Reservation Check-In &amp; Check-Out
          </h2>
          <p className="ops-status-note">
            Confirm pending holds, adjust pre-arrival stays, check in or check out guests, cancel
            reservations, or mark no-shows cleanly against authoritative backend status rules.
          </p>
        </div>

        <div className="ops-inline-badges">
          {booking && onClose ? (
            <Button variant="ghost" size="sm" onClick={onClose} disabled={isBusy}>
              Clear selection
            </Button>
          ) : null}
        </div>
      </div>

      {successMessage ? (
        <div className="avail-banner avail-banner-success" role="status" aria-live="polite">
          <div className="override-card-top">
            <span className="avail-banner-title">
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>{successMessage}</span>
            </span>
            {onDismissSuccess ? (
              <button
                type="button"
                className="inline-link-btn"
                onClick={onDismissSuccess}
                aria-label="Dismiss lifecycle success message"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {errorMessage ? (
        <div className="avail-banner avail-banner-error" role="alert">
          <div className="override-card-top">
            <span className="avail-banner-title">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{errorMessage}</span>
            </span>
            {onDismissError ? (
              <button
                type="button"
                className="inline-link-btn"
                onClick={onDismissError}
                aria-label="Dismiss lifecycle error message"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {!booking ? (
        <div className="ops-state-slot">
          <EmptyState
            icon={<CalendarCheck2 size={24} />}
            title="No reservation selected"
            message="Select a reservation from the Bookings Overview table to inspect check-in readiness or complete check-out."
          />
        </div>
      ) : (
        <>
          {/* Desktop & Tablet Summary Table */}
          <div className="ops-table-card ops-desktop-table-only">
            <div
              className="ops-table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Selected reservation lifecycle summary"
            >
              <table className="ops-table ops-table-compact">
                <thead>
                  <tr>
                    <th scope="col">Reference</th>
                    <th scope="col">Customer</th>
                    <th scope="col">Room &amp; Room Status</th>
                    <th scope="col">Source &amp; Type</th>
                    <th scope="col">Scheduled Check-In</th>
                    <th scope="col">Scheduled Check-Out</th>
                    <th scope="col">Booking Status</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">
                      <div className="ops-cell-primary ops-cell-mono">
                        {booking.booking_reference}
                      </div>
                      <div className="ops-cell-secondary">
                        {formatBookingDuration(booking.booking_type, booking.duration_units)}
                      </div>
                    </th>
                    <td>
                      <div className="ops-cell-primary">{formatCustomerLabel(booking)}</div>
                      {booking.guest?.phone || booking.customer?.phone ? (
                        <div className="ops-cell-secondary">
                          {booking.guest?.phone || booking.customer?.phone}
                        </div>
                      ) : null}
                      {booking.guest?.email || booking.customer?.email ? (
                        <div className="ops-cell-secondary">
                          {booking.guest?.email || booking.customer?.email}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <div className="ops-cell-primary">{formatRoomLabel(booking)}</div>
                      <div className="ops-cell-secondary">{formatBranchLabel(booking)}</div>
                      <div className="ops-inline-badges" style={{ marginTop: "4px" }}>
                        <span
                          className={`badge ${getRoomStatusBadgeClass(booking.room?.status)}`}
                        >
                          {booking.room
                            ? getRoomStatusLabel(booking.room.status)
                            : "Status Unknown"}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="ops-inline-badges">
                        <span
                          className={`badge ${getBookingSourceBadgeClass(booking.booking_source)}`}
                        >
                          {getBookingSourceLabel(booking.booking_source)}
                        </span>
                        <span className={`badge ${getBookingTypeBadgeClass(booking.booking_type)}`}>
                          {getBookingTypeLabel(booking.booking_type)}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="ops-cell-primary">
                        {formatBookingDateTime(booking.check_in_at)}
                      </div>
                    </td>
                    <td>
                      <div className="ops-cell-primary">
                        {formatBookingDateTime(booking.check_out_at)}
                      </div>
                    </td>
                    <td>
                      <div className="ops-inline-badges">
                        <span className={`badge ${getBookingStatusBadgeClass(booking.status)}`}>
                          {getBookingStatusLabel(booking.status)}
                        </span>
                        {booking.payment_status ? (
                          <span
                            className={`badge ${getBookingOverallPaymentStatusBadgeClass(
                              booking.payment_status
                            )}`}
                          >
                            {getBookingOverallPaymentStatusLabel(booking.payment_status)}
                          </span>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Card Fallback */}
          <div className="ops-mobile-list" role="list" aria-label="Selected reservation card">
            <article className="ops-mobile-row-card" role="listitem">
              <div className="ops-mobile-row-header">
                <div>
                  <div className="ops-cell-primary ops-cell-mono">
                    {booking.booking_reference}
                  </div>
                  <div className="ops-cell-secondary">{formatCustomerLabel(booking)}</div>
                </div>

                <span className={`badge ${getBookingStatusBadgeClass(booking.status)}`}>
                  {getBookingStatusLabel(booking.status)}
                </span>
              </div>

              <div className="ops-inline-badges">
                <span className={`badge ${getBookingSourceBadgeClass(booking.booking_source)}`}>
                  {getBookingSourceLabel(booking.booking_source)}
                </span>
                <span className={`badge ${getBookingTypeBadgeClass(booking.booking_type)}`}>
                  {getBookingTypeLabel(booking.booking_type)}
                </span>
                <span className={`badge ${getRoomStatusBadgeClass(booking.room?.status)}`}>
                  {booking.room ? getRoomStatusLabel(booking.room.status) : "Status Unknown"}
                </span>
              </div>

              <div className="ops-mobile-meta-grid">
                <div>
                  <span className="ops-cell-secondary">Room</span>
                  <div className="ops-cell-primary">{formatRoomLabel(booking)}</div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Room Operational Status</span>
                  <div className="ops-cell-primary">
                    {booking.room ? getRoomStatusLabel(booking.room.status) : "Unknown"}
                  </div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Scheduled Check-In</span>
                  <div className="ops-cell-primary">
                    {formatBookingDateTime(booking.check_in_at)}
                  </div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Scheduled Check-Out</span>
                  <div className="ops-cell-primary">
                    {formatBookingDateTime(booking.check_out_at)}
                  </div>
                </div>
              </div>
            </article>
          </div>

          {/* Block / Readiness Explanation Banner */}
          {isConfirmed && !checkInAllowed && checkInBlockReason ? (
            <div className="avail-banner avail-banner-warning" role="status">
              <div className="avail-banner-title">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>Check-In Blocked</span>
              </div>
              <span>{checkInBlockReason}</span>
            </div>
          ) : null}

          {isTerminalStatus ? (
            <div className="avail-banner avail-banner-warning" role="status">
              <div className="avail-banner-title">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>Lifecycle actions unavailable for {getBookingStatusLabel(booking.status)}</span>
              </div>
              <span>
                {checkInBlockReason ||
                  confirmBlockReason ||
                  editBlockReason ||
                  cancelBlockReason ||
                  noShowBlockReason ||
                  checkOutBlockReason}
              </span>
              {booking.status === "cancelled" &&
              (booking.cancelled_by_user ||
                booking.cancelled_at_ist ||
                booking.cancelled_at ||
                booking.cancellation_reason ||
                booking.cancellation_initiator) ? (
                <div className="ops-cell-secondary" style={{ marginTop: "6px" }}>
                  <div>
                    <strong>Initiated by:</strong>{" "}
                    {getCancellationInitiatorLabel(
                      resolveEffectiveCancellationInitiator(booking),
                      booking.cancelled_by_user
                    )}
                    {booking.cancelled_by ? ` (User #${booking.cancelled_by})` : ""}
                    {booking.cancellation_source
                      ? ` · Source: ${getCancellationSourceLabel(booking.cancellation_source)}`
                      : ""}
                    {booking.cancelled_at_ist || booking.cancelled_at
                      ? ` · ${formatBookingDateTime(
                          booking.cancelled_at_ist ?? booking.cancelled_at
                        )}`
                      : ""}
                  </div>
                  {booking.cancellation_reason ? (
                    <div style={{ marginTop: "2px" }}>
                      <strong>Reason:</strong> {booking.cancellation_reason}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Lifecycle Action Bar (strictly no booking-status select control) */}
          {isPending || isConfirmed || isCheckedIn ? (
            <div className="ops-lifecycle-action-bar">
              {isPending ? (
                <Button
                  variant="primary"
                  size="md"
                  disabled={isBusy || !confirmAllowed}
                  aria-disabled={isBusy || !confirmAllowed}
                  title={confirmBlockReason ?? undefined}
                  onClick={() => {
                    if (!isBusy && confirmAllowed) {
                      onRequestAction("confirm");
                    }
                  }}
                >
                  <CheckCircle2 size={16} aria-hidden="true" />
                  {isBusy ? "Processing..." : "Confirm Booking"}
                </Button>
              ) : null}

              {isConfirmed ? (
                <Button
                  variant="primary"
                  size="md"
                  disabled={isBusy || !checkInAllowed}
                  aria-disabled={isBusy || !checkInAllowed}
                  title={checkInBlockReason ?? undefined}
                  onClick={() => {
                    if (!isBusy && checkInAllowed) {
                      onRequestAction("check_in");
                    }
                  }}
                >
                  <LogIn size={16} aria-hidden="true" />
                  {isBusy ? "Processing Check-In..." : "Check In"}
                </Button>
              ) : null}

              {isPending || isConfirmed ? (
                <>
                  <Button
                    variant="secondary"
                    size="md"
                    disabled={isBusy || !editAllowed}
                    aria-disabled={isBusy || !editAllowed}
                    title={editBlockReason ?? undefined}
                    onClick={() => {
                      if (!isBusy && editAllowed && booking && onEdit) {
                        onEdit(booking);
                      }
                    }}
                  >
                    <Edit3 size={16} aria-hidden="true" />
                    Edit Details
                  </Button>

                  <Button
                    variant="secondary"
                    size="md"
                    className="ops-btn-danger-outline"
                    disabled={isBusy || !cancelAllowed}
                    aria-disabled={isBusy || !cancelAllowed}
                    title={cancelBlockReason ?? undefined}
                    onClick={() => {
                      if (!isBusy && cancelAllowed) {
                        onRequestAction("cancel");
                      }
                    }}
                  >
                    <XCircle size={16} aria-hidden="true" />
                    Cancel Booking
                  </Button>
                </>
              ) : null}

              {isConfirmed ? (
                <Button
                  variant="secondary"
                  size="md"
                  disabled={isBusy || !noShowAllowed}
                  aria-disabled={isBusy || !noShowAllowed}
                  title={noShowBlockReason ?? undefined}
                  onClick={() => {
                    if (!isBusy && noShowAllowed) {
                      onRequestAction("no_show");
                    }
                  }}
                >
                  <UserX size={16} aria-hidden="true" />
                  Mark No-Show
                </Button>
              ) : null}

              {isCheckedIn ? (
                <Button
                  variant="gold"
                  size="md"
                  disabled={isBusy || !checkOutAllowed}
                  aria-disabled={isBusy || !checkOutAllowed}
                  title={checkOutBlockReason ?? undefined}
                  onClick={() => {
                    if (!isBusy && checkOutAllowed) {
                      onRequestAction("check_out");
                    }
                  }}
                >
                  <LogOut size={16} aria-hidden="true" />
                  {isBusy ? "Processing Check-Out..." : "Check Out"}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      )}

      {/* Confirmation Dialog */}
      {booking && pendingAction && dialogMeta && !isTerminalStatus ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !isBusy) {
              onCancelAction();
            }
          }}
        >
          <div
            className="modal-dialog modal-dialog-md"
            role="dialog"
            aria-modal="true"
            aria-labelledby={confirmHeadingId}
          >
            <div className="modal-header">
              <div>
                <span className="eyebrow">{dialogMeta.eyebrow}</span>
                <h3 id={confirmHeadingId} style={{ marginTop: "4px" }}>
                  {dialogMeta.title}
                </h3>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={onCancelAction}
                disabled={isBusy}
                aria-label="Cancel booking action"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-body">
              <div className="ops-mobile-meta-grid" style={{ marginBottom: "4px" }}>
                <div>
                  <span className="ops-cell-secondary">Booking Reference</span>
                  <div className="ops-cell-primary ops-cell-mono">{booking.booking_reference}</div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Customer</span>
                  <div className="ops-cell-primary">{formatCustomerLabel(booking)}</div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Room Category</span>
                  <div className="ops-cell-primary">
                    {booking.room?.category_name ?? "Standard"} (
                    {booking.room?.is_ac === false ? "Non-AC" : "AC"}) &middot;{" "}
                    {formatRoomLabel(booking)}
                  </div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Payment Status</span>
                  <div style={{ marginTop: "2px" }}>
                    <span className={`badge ${getBookingOverallPaymentStatusBadgeClass(booking.payment_status ?? "unpaid")}`}>
                      {getBookingOverallPaymentStatusLabel(booking.payment_status ?? "unpaid")}
                    </span>
                  </div>
                </div>
              </div>
              <p className="ops-status-note">
                <strong>Scheduled window:</strong>{" "}
                {formatBookingDateTime(booking.check_in_at)} →{" "}
                {formatBookingDateTime(booking.check_out_at)} (
                {getBookingTypeLabel(booking.booking_type)})
              </p>

              <div className="avail-banner avail-banner-warning">
                <div className="avail-banner-title">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>{dialogMeta.warningTitle}</span>
                </div>
                <p>{dialogMeta.warningBody}</p>
              </div>

              {pendingAction === "cancel" &&
              (booking.payment_status === "paid" ||
                booking.payment_status === "partially_paid" ||
                (booking.paid_amount ?? 0) > 0) ? (
                <div className="avail-banner avail-banner-error" role="status">
                  <div className="avail-banner-title">
                    <AlertTriangle size={16} aria-hidden="true" />
                    <span>Collected payment requires staff-assisted refund review</span>
                  </div>
                  <span>
                    This booking already has a collected payment. Cancelling releases the room slot
                    only; existing payment records are preserved and will NOT be marked refunded
                    automatically unless confirmed via Razorpay / Payments review.
                  </span>
                </div>
              ) : null}

              {pendingAction === "cancel" ? (
                <div className="field-group">
                  <label htmlFor={cancelReasonId} className="field-label">
                    Cancellation reason (optional)
                  </label>
                  <textarea
                    id={cancelReasonId}
                    className="textarea"
                    rows={3}
                    maxLength={MAX_CANCELLATION_REASON_LENGTH}
                    disabled={isBusy}
                    placeholder="Optional note for guest request or front-desk reference..."
                    value={cancellationReason}
                    onChange={(event) => onCancellationReasonChange?.(event.target.value)}
                  />
                  <span className="field-hint">
                    Blank whitespace is omitted when sent to the server.
                  </span>
                </div>
              ) : null}

              <div className="avail-banner" style={{ border: "1px solid var(--color-border)" }}>
                <span>{dialogMeta.paymentNotice}</span>
              </div>

              <div className="modal-footer">
                <Button variant="ghost" onClick={onCancelAction} disabled={isBusy}>
                  Cancel
                </Button>
                <Button
                  variant={dialogMeta.confirmVariant}
                  className={dialogMeta.confirmClassName}
                  disabled={isBusy}
                  onClick={onConfirmAction}
                >
                  {dialogMeta.confirmLabel}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function BookingLifecycleActions(props: BookingLifecycleActionsProps) {
  const idPrefix = useId();
  const [pendingAction, setPendingAction] = useState<BookingLifecycleActionKind | null>(null);
  const [cancellationReason, setCancellationReason] = useState<string>("");
  const { booking, busyBookingId, onCheckIn, onCheckOut, onConfirm, onCancel, onMarkNoShow } = props;
  const isBusy = booking !== null && busyBookingId === booking.id;

  useEffect(() => {
    setPendingAction(null);
    setCancellationReason("");
  }, [booking?.id, booking?.status]);

  useEffect(() => {
    if (!pendingAction) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isBusy) {
        setPendingAction(null);
        setCancellationReason("");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [pendingAction, isBusy]);

  function handleRequestAction(action: BookingLifecycleActionKind) {
    if (!booking || isBusy) {
      return;
    }
    if (action === "cancel") {
      setCancellationReason("");
    }
    setPendingAction(action);
  }

  function handleCancelAction() {
    if (isBusy) {
      return;
    }
    setPendingAction(null);
    setCancellationReason("");
  }

  function handleConfirmAction() {
    if (!booking || !pendingAction || isBusy) {
      return;
    }
    const actionToRun = pendingAction;
    const normalizedReason = normalizeCancellationReason(cancellationReason);
    setPendingAction(null);
    setCancellationReason("");

    switch (actionToRun) {
      case "confirm":
        if (onConfirm) {
          void onConfirm(booking.id);
        }
        break;
      case "check_in":
        void onCheckIn(booking.id);
        break;
      case "check_out":
        void onCheckOut(booking.id);
        break;
      case "cancel":
        if (onCancel) {
          void onCancel(booking.id, normalizedReason);
        }
        break;
      case "no_show":
        if (onMarkNoShow) {
          void onMarkNoShow(booking.id);
        }
        break;
    }
  }

  return (
    <BookingLifecycleActionsView
      {...props}
      idPrefix={idPrefix}
      pendingAction={pendingAction}
      onRequestAction={handleRequestAction}
      onConfirmAction={handleConfirmAction}
      onCancelAction={handleCancelAction}
      cancellationReason={cancellationReason}
      onCancellationReasonChange={setCancellationReason}
    />
  );
}
