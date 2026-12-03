import {
  AlertTriangle,
  CalendarCheck2,
  CheckCircle2,
  LogIn,
  LogOut,
  X,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import type {
  BookingFinancialSummary,
  BookingSource,
  BookingType,
  ExtendBookingPayload,
  RoomStatus,
  StaffBooking,
} from "../../types/api";
import {
  canCheckInBooking,
  canCheckOutBooking,
  formatBookingDateTime,
  formatBookingDuration,
  getBookingSourceLabel,
  getBookingStatusBadgeClass,
  getBookingStatusLabel,
  getBookingTypeLabel,
  getCheckInBlockReason,
  getCheckOutBlockReason,
  getRoomStatusLabel,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState } from "../common/StateFeedback.tsx";
import { BookingExtensionPanel } from "./BookingExtensionPanel.tsx";

export type BookingLifecycleActionKind = "check_in" | "check_out";

export const LIFECYCLE_PAYMENT_DISCLOSURE =
  "Check-in and check-out do not collect payments or settle outstanding balances. Record payments separately.";

export interface BookingLifecycleActionsProps {
  booking: StaffBooking | null;
  busyBookingId?: number | null;
  onCheckIn: (bookingId: number) => void | Promise<void>;
  onCheckOut: (bookingId: number) => void | Promise<void>;
  onExtend?: (bookingId: number, payload: ExtendBookingPayload) => void | Promise<void>;
  extensionFinancialSummary?: BookingFinancialSummary | null;
  onDismissFinancialSummary?: () => void;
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
  const fullName = booking.customer?.full_name?.trim();
  return fullName || `Customer #${booking.user_id}`;
}

function formatRoomLabel(booking: StaffBooking): string {
  const roomNumber = booking.room?.room_number?.trim();
  return roomNumber ? `Room ${roomNumber}` : `Room #${booking.room_id}`;
}

export function BookingLifecycleActionsView({
  idPrefix = "ops-booking-lifecycle",
  booking,
  busyBookingId = null,
  onCheckIn: _onCheckIn,
  onCheckOut: _onCheckOut,
  onExtend,
  extensionFinancialSummary = null,
  onDismissFinancialSummary,
  successMessage = null,
  errorMessage = null,
  onDismissSuccess,
  onDismissError,
  onClose,
  pendingAction,
  onRequestAction,
  onConfirmAction,
  onCancelAction,
}: BookingLifecycleActionsViewProps) {
  const headingId = `${idPrefix}-heading`;
  const confirmHeadingId = `${idPrefix}-confirm-heading`;

  const isBusy = booking !== null && busyBookingId === booking.id;
  const checkInAllowed = canCheckInBooking(booking);
  const checkInBlockReason = getCheckInBlockReason(booking);
  const checkOutAllowed = canCheckOutBooking(booking);
  const checkOutBlockReason = getCheckOutBlockReason(booking);

  const isConfirmed = booking?.status === "confirmed";
  const isCheckedIn = booking?.status === "checked_in";

  return (
    <section className="ops-section-card" aria-labelledby={headingId}>
      <div className="ops-section-header">
        <div className="ops-section-title-group">
          <span className="eyebrow">Front-Desk Lifecycle</span>
          <h2 id={headingId} style={{ fontSize: "1.25rem" }}>
            Reservation Check-In &amp; Check-Out
          </h2>
          <p className="ops-status-note">
            Confirm guest arrivals and departures. Room operational status updates automatically on
            check-in and check-out.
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
                      {booking.customer?.phone || booking.customer?.email ? (
                        <div className="ops-cell-secondary">
                          {booking.customer?.phone || booking.customer?.email}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <div className="ops-cell-primary">{formatRoomLabel(booking)}</div>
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
                      <span className={`badge ${getBookingStatusBadgeClass(booking.status)}`}>
                        {getBookingStatusLabel(booking.status)}
                      </span>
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

          {!isConfirmed && !isCheckedIn ? (
            <div className="avail-banner avail-banner-warning" role="status">
              <div className="avail-banner-title">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>Lifecycle actions unavailable for {getBookingStatusLabel(booking.status)}</span>
              </div>
              <span>{checkInBlockReason || checkOutBlockReason}</span>
            </div>
          ) : null}

          {/* Lifecycle Action Bar (strictly no booking-status select control) */}
          {isConfirmed || isCheckedIn ? (
            <div className="ops-inline-badges">
              {isConfirmed ? (
                <Button
                  variant="primary"
                  size="md"
                  disabled={isBusy || !checkInAllowed}
                  aria-disabled={isBusy || !checkInAllowed}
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

              {isCheckedIn ? (
                <Button
                  variant="gold"
                  size="md"
                  disabled={isBusy || !checkOutAllowed}
                  aria-disabled={isBusy || !checkOutAllowed}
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

          {onExtend && isCheckedIn ? (
            <BookingExtensionPanel
              embedded
              booking={booking}
              busyBookingId={busyBookingId}
              onExtend={onExtend}
              financialSummary={extensionFinancialSummary}
              onDismissFinancialSummary={onDismissFinancialSummary}
            />
          ) : null}
        </>
      )}

      {/* Confirmation Dialog */}
      {booking && pendingAction ? (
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
                <span className="eyebrow">
                  {pendingAction === "check_in" ? "Confirm Arrival" : "Confirm Departure"}
                </span>
                <h3 id={confirmHeadingId} style={{ marginTop: "4px" }}>
                  {pendingAction === "check_in"
                    ? `Check In ${booking.booking_reference}?`
                    : `Check Out ${booking.booking_reference}?`}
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
              <p>
                <strong>Customer:</strong> {formatCustomerLabel(booking)} ·{" "}
                <strong>Room:</strong> {formatRoomLabel(booking)}
              </p>
              <p className="ops-status-note">
                <strong>Scheduled window:</strong>{" "}
                {formatBookingDateTime(booking.check_in_at)} →{" "}
                {formatBookingDateTime(booking.check_out_at)} (
                {getBookingTypeLabel(booking.booking_type)})
              </p>

              <div className="avail-banner avail-banner-warning">
                <div className="avail-banner-title">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>
                    {pendingAction === "check_in"
                      ? `${formatRoomLabel(booking)} will become Occupied`
                      : `${formatRoomLabel(booking)} will become Cleaning`}
                  </span>
                </div>
                <p>
                  {pendingAction === "check_in"
                    ? `Proceeding marks booking ${booking.booking_reference} as Checked In and updates ${formatRoomLabel(booking)} operational status to Occupied.`
                    : `Proceeding marks booking ${booking.booking_reference} as Checked Out and transitions ${formatRoomLabel(booking)} operational status to Cleaning until housekeeping clears it.`}
                </p>
              </div>

              <div className="avail-banner" style={{ border: "1px solid var(--color-border)" }}>
                <span>{LIFECYCLE_PAYMENT_DISCLOSURE}</span>
              </div>

              <div className="modal-footer">
                <Button variant="ghost" onClick={onCancelAction} disabled={isBusy}>
                  Cancel
                </Button>
                <Button
                  variant={pendingAction === "check_in" ? "primary" : "gold"}
                  disabled={isBusy}
                  onClick={onConfirmAction}
                >
                  {pendingAction === "check_in" ? "Confirm Check In" : "Confirm Check Out"}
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
  const { booking, busyBookingId, onCheckIn, onCheckOut } = props;
  const isBusy = booking !== null && busyBookingId === booking.id;

  useEffect(() => {
    setPendingAction(null);
  }, [booking?.id, booking?.status]);

  useEffect(() => {
    if (!pendingAction) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isBusy) {
        setPendingAction(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [pendingAction, isBusy]);

  function handleRequestAction(action: BookingLifecycleActionKind) {
    if (!booking || isBusy) {
      return;
    }
    setPendingAction(action);
  }

  function handleCancelAction() {
    if (isBusy) {
      return;
    }
    setPendingAction(null);
  }

  function handleConfirmAction() {
    if (!booking || !pendingAction || isBusy) {
      return;
    }
    const actionToRun = pendingAction;
    setPendingAction(null);
    if (actionToRun === "check_in") {
      void onCheckIn(booking.id);
    } else {
      void onCheckOut(booking.id);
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
    />
  );
}
