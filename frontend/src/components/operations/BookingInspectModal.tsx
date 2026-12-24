import { AlertTriangle, Building2, CalendarClock, CreditCard, DoorOpen, User, X } from "lucide-react";
import { useEffect, useId } from "react";
import type { BookingPaymentsResponse, StaffBooking } from "../../types/api";
import { formatInr } from "../../utils/format.ts";
import {
  formatBookingDateTime,
  formatBookingDuration,
  getBookingOverallPaymentStatusBadgeClass,
  getBookingOverallPaymentStatusLabel,
  getBookingSourceLabel,
  getBookingStatusBadgeClass,
  getBookingStatusLabel,
  getBookingTypeLabel,
  getCancellationInitiatorLabel,
  getCancellationSourceLabel,
  getPaymentMethodLabel,
  getPaymentStatusBadgeClass,
  getPaymentStatusLabel,
  getRoomStatusLabel,
  resolveEffectiveCancellationInitiator,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";

export interface BookingInspectModalProps {
  isOpen: boolean;
  booking: StaffBooking | null;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  bookingPayments?: BookingPaymentsResponse | null;
  paymentsLoading?: boolean;
  paymentsError?: string | null;
  onClose: () => void;
  onJumpToLifecycle?: (booking: StaffBooking) => void;
}

export function BookingInspectModal({
  isOpen,
  booking,
  loading = false,
  error = null,
  onRetry,
  bookingPayments = null,
  paymentsLoading = false,
  paymentsError = null,
  onClose,
  onJumpToLifecycle,
}: BookingInspectModalProps) {
  const headingId = useId();

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  if (!booking) {
    return (
      <div
        className="modal-backdrop"
        role="presentation"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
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
              <span className="eyebrow">Booking Inspection</span>
              <h2 id={headingId} style={{ fontSize: "1.35rem", margin: "4px 0 0" }}>
                Reservation Details
              </h2>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label="Close booking inspection"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <div className="modal-body" style={{ display: "grid", gap: "var(--space-4)" }}>
            {loading ? (
              <LoadingState label="Loading reservation details..." />
            ) : error ? (
              <ErrorState
                title="Unable to load reservation details"
                message={error}
                onRetry={onRetry}
              />
            ) : (
              <EmptyState
                title="No reservation selected"
                message="Select a reservation from the table to inspect its complete details."
              />
            )}

            <div className="modal-footer">
              <Button variant="secondary" onClick={onClose}>
                Close
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const guestName =
    booking.guest?.full_name?.trim() ||
    booking.customer?.full_name?.trim() ||
    `Customer #${booking.user_id}`;
  const guestPhone = booking.guest?.phone?.trim() || booking.customer?.phone?.trim() || "Not provided";
  const guestEmail = booking.guest?.email?.trim() || booking.customer?.email?.trim() || "Not provided";

  const branchLabel = booking.branch
    ? `${booking.branch.name} (${booking.branch.code})${booking.branch.city ? ` · ${booking.branch.city}` : ""}`
    : `Branch #${booking.branch_id}`;

  const roomLabel = booking.room
    ? `Room ${booking.room.room_number}${booking.room.category_name ? ` · ${booking.room.category_name}` : ""}`
    : `Room #${booking.room_id}`;
  const categoryLabel = booking.room?.category_name?.trim() || "Not specified";
  const floorLabel =
    booking.room?.floor !== null && booking.room?.floor !== undefined
      ? `Floor ${booking.room.floor}`
      : "Not specified";

  const paidAmount = bookingPayments?.paid_amount ?? booking.paid_amount ?? 0;
  const refundedAmount = bookingPayments?.refunded_amount ?? booking.refunded_amount ?? 0;
  const totalAmount = bookingPayments?.booking_total ?? booking.total_amount;
  const packageRate = booking.base_package_price ?? booking.unit_rate;
  const extraPersonFee = booking.extra_person_fee_total ?? 0;
  const outstandingBalance =
    bookingPayments?.outstanding_balance ??
    booking.outstanding_balance ??
    Math.max(0, totalAmount - paidAmount);

  const latestTransactionRef =
    bookingPayments?.payments?.find((payment) => Boolean(payment.transaction_reference?.trim()))
      ?.transaction_reference?.trim() ?? null;

  const derivedPaymentStatus =
    booking.payment_status ??
    (paidAmount <= 0 && refundedAmount > 0
      ? "refunded"
      : paidAmount <= 0
        ? "unpaid"
        : outstandingBalance <= 0
          ? "paid"
          : "partially_paid");

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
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
            <span className="eyebrow">Booking Inspection</span>
            <div className="ops-inline-badges" style={{ marginTop: "4px" }}>
              <h2 id={headingId} style={{ fontSize: "1.35rem", margin: 0 }}>
                {booking.booking_reference}
              </h2>
              <span className={`badge ${getBookingStatusBadgeClass(booking.status)}`}>
                {getBookingStatusLabel(booking.status)}
              </span>
              <span className={`badge ${getBookingOverallPaymentStatusBadgeClass(derivedPaymentStatus)}`}>
                Payment: {getBookingOverallPaymentStatusLabel(derivedPaymentStatus)}
              </span>
            </div>
            <p className="ops-status-note" style={{ marginTop: "4px" }}>
              {getBookingSourceLabel(booking.booking_source)} ·{" "}
              {getBookingTypeLabel(booking.booking_type)} ·{" "}
              {formatBookingDuration(booking.booking_type, booking.duration_units)}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close booking inspection"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="modal-body" style={{ display: "grid", gap: "var(--space-4)" }}>
          {loading ? <LoadingState label="Refreshing latest reservation details..." /> : null}
          {error ? (
            <ErrorState
              title="Could not refresh reservation details"
              message={error}
              onRetry={onRetry}
            />
          ) : null}

          <div className="pricing-grid">
            <div className="pricing-tile">
              <div className="ops-inline-badges" style={{ marginBottom: "6px" }}>
                <User size={15} aria-hidden="true" />
                <span className="field-label">Guest Information</span>
              </div>
              <div className="ops-cell-primary">{guestName}</div>
              <div className="ops-cell-secondary">Phone: {guestPhone}</div>
              <div className="ops-cell-secondary">Email: {guestEmail}</div>
              <div className="ops-cell-secondary">
                Guests: {booking.guest_count} guest{booking.guest_count === 1 ? "" : "s"}
              </div>
            </div>

            <div className="pricing-tile">
              <div className="ops-inline-badges" style={{ marginBottom: "6px" }}>
                <Building2 size={15} aria-hidden="true" />
                <span className="field-label">Branch &amp; Room Allocation</span>
              </div>
              <div className="ops-cell-primary">{branchLabel}</div>
              <div className="ops-cell-secondary">
                {roomLabel}
                {booking.room ? ` · ${booking.room.is_ac ? "AC" : "Non-AC"}` : ""}
              </div>
              <div className="ops-cell-secondary">
                Category: {categoryLabel} · {floorLabel}
              </div>
              <div className="ops-inline-badges" style={{ marginTop: "6px" }}>
                <DoorOpen size={14} aria-hidden="true" />
                <span className="badge badge-neutral">
                  Room status: {booking.room ? getRoomStatusLabel(booking.room.status) : "Unknown"}
                </span>
              </div>
            </div>
          </div>

          <div className="pricing-grid">
            <div className="pricing-tile">
              <div className="ops-inline-badges" style={{ marginBottom: "6px" }}>
                <CalendarClock size={15} aria-hidden="true" />
                <span className="field-label">Stay Schedule &amp; Duration</span>
              </div>
              <div className="ops-cell-secondary">
                <strong>Booking Source:</strong> {getBookingSourceLabel(booking.booking_source)}
              </div>
              <div className="ops-cell-secondary">
                <strong>Scheduled Check-In:</strong> {formatBookingDateTime(booking.check_in_at)}
              </div>
              <div className="ops-cell-secondary">
                <strong>Scheduled Check-Out:</strong> {formatBookingDateTime(booking.check_out_at)}
              </div>
              <div className="ops-cell-secondary">
                <strong>Duration:</strong>{" "}
                {formatBookingDuration(booking.booking_type, booking.duration_units)}
              </div>
              {booking.actual_check_in_at ? (
                <div className="ops-cell-secondary">
                  <strong>Actual Check-In:</strong>{" "}
                  {formatBookingDateTime(booking.actual_check_in_at)}
                </div>
              ) : null}
              {booking.actual_check_out_at ? (
                <div className="ops-cell-secondary">
                  <strong>Actual Check-Out:</strong>{" "}
                  {formatBookingDateTime(booking.actual_check_out_at)}
                </div>
              ) : null}
            </div>

            <div className="pricing-tile">
              <div className="ops-inline-badges" style={{ marginBottom: "6px" }}>
                <CreditCard size={15} aria-hidden="true" />
                <span className="field-label">Payment Status &amp; Summary</span>
              </div>
              <div className="ops-cell-secondary">
                <strong>Package Rate:</strong> {formatInr(packageRate)}
                {extraPersonFee > 0 ? ` · Extra Guest Fee: ${formatInr(extraPersonFee)}` : ""}
              </div>
              <div className="ops-cell-primary">
                Total: {formatInr(totalAmount)} · Paid: {formatInr(paidAmount)}
              </div>
              <div className="ops-cell-secondary">
                Payment Status: {getBookingOverallPaymentStatusLabel(derivedPaymentStatus)} ·{" "}
                Outstanding Balance: {formatInr(outstandingBalance)}
                {refundedAmount > 0 ? ` · Refunded: ${formatInr(refundedAmount)}` : ""}
              </div>
              <div className="ops-cell-secondary ops-cell-mono">
                <strong>Transaction Ref:</strong>{" "}
                {paymentsLoading
                  ? "Loading..."
                  : latestTransactionRef ?? "None recorded"}
              </div>
              {booking.late_payment_review ? (
                <div className="avail-banner avail-banner-warning" style={{ marginTop: "8px" }}>
                  <div className="avail-banner-title">
                    <AlertTriangle size={15} aria-hidden="true" />
                    <span>Late Payment Investigation Required</span>
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          {booking.status === "cancelled" || booking.cancellation_reason ? (() => {
            const initiator = resolveEffectiveCancellationInitiator(booking);
            const initiatorLabel = getCancellationInitiatorLabel(
              initiator,
              booking.cancelled_by_user
            );
            const cancelledTimestamp = booking.cancelled_at_ist ?? booking.cancelled_at ?? null;
            const sourceLabel = getCancellationSourceLabel(
              booking.cancellation_audit?.cancellation_source ?? booking.cancellation_source
            );
            const actorUserId =
              booking.cancellation_audit?.cancelled_by_user_id ?? booking.cancelled_by ?? null;
            return (
              <div className="avail-banner avail-banner-warning" role="status">
                <div className="avail-banner-title">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span>Cancellation Reason &amp; Audit Details</span>
                </div>
                <div className="ops-cell-primary" style={{ marginTop: "4px" }}>
                  {booking.cancellation_reason || "Cancelled"}
                </div>
                <div className="ops-cell-secondary" style={{ marginTop: "6px" }}>
                  <span>
                    <strong>Booking:</strong> #{booking.id} ({booking.booking_reference})
                  </span>{" "}
                  ·{" "}
                  <span>
                    <strong>Cancelled by:</strong> {initiatorLabel}
                    {actorUserId ? ` (User #${actorUserId})` : ""}
                  </span>{" "}
                  ·{" "}
                  <span>
                    <strong>Source:</strong> {sourceLabel}
                  </span>
                  {cancelledTimestamp ? (
                    <>
                      {" "}
                      ·{" "}
                      <span>
                        <strong>Cancelled at (IST):</strong>{" "}
                        {formatBookingDateTime(cancelledTimestamp)}
                      </span>
                    </>
                  ) : null}
                </div>
              </div>
            );
          })() : null}

          {booking.special_requests ? (
            <div className="booking-review-item">
              <span className="field-label">Special Requests</span>
              <p style={{ margin: "4px 0 0" }}>{booking.special_requests}</p>
            </div>
          ) : null}

          {paymentsLoading ? (
            <LoadingState label="Loading payment transactions..." />
          ) : paymentsError ? (
            <div className="avail-banner avail-banner-warning" role="alert">
              <div className="avail-banner-title">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>Payment Ledger Warning</span>
              </div>
              <span>{paymentsError}</span>
            </div>
          ) : bookingPayments && bookingPayments.payments.length > 0 ? (
            <div className="booking-review-item">
              <span className="field-label">Recorded Payment Transactions</span>
              <div className="ops-dashboard-stack" style={{ gap: "var(--space-2)", marginTop: "8px" }}>
                {bookingPayments.payments.map((payment) => (
                  <div
                    key={payment.id}
                    className="ops-section-header"
                    style={{ marginBottom: 0, padding: "6px 0", borderBottom: "1px solid var(--color-border)" }}
                  >
                    <div className="ops-inline-badges">
                      <span className={`badge ${getPaymentStatusBadgeClass(payment.status)}`}>
                        {getPaymentStatusLabel(payment.status)}
                      </span>
                      <span className="ops-cell-primary">{formatInr(payment.amount)}</span>
                      <span className="ops-cell-secondary">
                        {getPaymentMethodLabel(payment.payment_method)}
                      </span>
                      {payment.transaction_reference ? (
                        <span className="ops-cell-secondary ops-cell-mono">
                          Ref: {payment.transaction_reference}
                        </span>
                      ) : null}
                    </div>
                    <span className="ops-cell-secondary">
                      {formatBookingDateTime(payment.created_at)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="modal-footer">
            {onJumpToLifecycle ? (
              <Button
                variant="primary"
                onClick={() => onJumpToLifecycle(booking)}
              >
                Manage in Lifecycle &amp; Payments
              </Button>
            ) : null}
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
