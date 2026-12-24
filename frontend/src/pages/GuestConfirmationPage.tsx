import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  MapPin,
  ShieldCheck,
  Snowflake,
  Star,
  Wind,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Button, ButtonLink } from "../components/common/Button.tsx";
import { Card, CardBody } from "../components/common/Card.tsx";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback.tsx";
import {
  fetchPublicGuestBooking,
  fetchPublicGuestFeedback,
  fetchPublicGuestPaymentStatus,
  submitPublicGuestFeedback,
} from "../services/publicApi.ts";
import type {
  BookingType,
  GuestBooking,
  GuestPaymentStatusResponse,
  PublicGuestFeedbackRecord,
} from "../types/api";
import { formatInr } from "../utils/format.ts";
import { formatGuestBookingApiError } from "../utils/guestBooking.ts";
import { getGuestBookingToken } from "../utils/guestTokenStorage.ts";
import {
  formatBookingDateTime,
  formatBookingDuration,
  getBookingStatusBadgeClass,
  getBookingStatusLabel,
  getBookingTypeLabel,
  getPaymentMethodLabel,
} from "../utils/operations.ts";

interface ConfirmationRouteState {
  booking?: GuestBooking;
  paymentStatus?: GuestPaymentStatusResponse;
  tokenSaved?: boolean;
  tokenRetainedInMemory?: boolean;
}

export interface GuestConfirmationPageViewProps {
  bookingReference: string;
  loading: boolean;
  loadError: string | null;
  tokenMissing: boolean;
  booking: GuestBooking | null;
  paymentStatus?: GuestPaymentStatusResponse | null;
  tokenSaved?: boolean;
  tokenRetainedInMemory?: boolean;
  onRetryLoad: () => void;
  existingFeedback?: PublicGuestFeedbackRecord | null;
  feedbackLoading?: boolean;
  feedbackLoadError?: string | null;
  feedbackRating?: number;
  feedbackComment?: string;
  feedbackSubmitting?: boolean;
  feedbackError?: string | null;
  feedbackSuccess?: string | null;
  onFeedbackRatingChange?: (rating: number) => void;
  onFeedbackCommentChange?: (comment: string) => void;
  onSubmitFeedback?: (event: FormEvent<HTMLFormElement>) => void;
}

export interface ExecuteGuestConfirmationLoadOptions {
  bookingReference: string;
  requestIdRef: { current: number };
  abortRef: { current: AbortController | null };
  getTokenFn?: typeof getGuestBookingToken;
  fetchBookingFn?: typeof fetchPublicGuestBooking;
  fetchPaymentStatusFn?: (
    bookingReference: string,
    guestToken: string,
    options?: { reconcile?: boolean; signal?: AbortSignal }
  ) => Promise<GuestPaymentStatusResponse>;
  onBookingChange: (booking: GuestBooking | null) => void;
  onPaymentStatusChange?: (status: GuestPaymentStatusResponse | null) => void;
  onLoadingChange: (loading: boolean) => void;
  onLoadErrorChange: (error: string | null) => void;
  onTokenMissingChange: (missing: boolean) => void;
}

export async function executeGuestConfirmationLoad({
  bookingReference,
  requestIdRef,
  abortRef,
  getTokenFn = getGuestBookingToken,
  fetchBookingFn = fetchPublicGuestBooking,
  fetchPaymentStatusFn = fetchPublicGuestPaymentStatus,
  onBookingChange,
  onPaymentStatusChange,
  onLoadingChange,
  onLoadErrorChange,
  onTokenMissingChange,
}: ExecuteGuestConfirmationLoadOptions): Promise<GuestBooking | null> {
  abortRef.current?.abort();

  if (!bookingReference) {
    onBookingChange(null);
    onPaymentStatusChange?.(null);
    onTokenMissingChange(false);
    onLoadErrorChange(null);
    onLoadingChange(false);
    return null;
  }

  const tokenRecord = getTokenFn(bookingReference);
  if (!tokenRecord?.token) {
    onBookingChange(null);
    onPaymentStatusChange?.(null);
    onTokenMissingChange(true);
    onLoadErrorChange(null);
    onLoadingChange(false);
    return null;
  }

  const controller = new AbortController();
  abortRef.current = controller;
  const reqId = ++requestIdRef.current;

  onTokenMissingChange(false);
  onLoadingChange(true);
  onLoadErrorChange(null);

  try {
    const freshBooking = await fetchBookingFn(
      bookingReference,
      tokenRecord.token,
      controller.signal
    );
    if (controller.signal.aborted || requestIdRef.current !== reqId) {
      return null;
    }

    let resolvedPaymentStatus: GuestPaymentStatusResponse | null = null;
    if (freshBooking.booking_source === "online") {
      try {
        resolvedPaymentStatus = await fetchPaymentStatusFn(
          bookingReference,
          tokenRecord.token,
          { reconcile: true, signal: controller.signal }
        );
      } catch (payErr) {
        if (
          controller.signal.aborted ||
          requestIdRef.current !== reqId ||
          (payErr instanceof DOMException && payErr.name === "AbortError")
        ) {
          return null;
        }
        resolvedPaymentStatus = null;
      }
      if (controller.signal.aborted || requestIdRef.current !== reqId) {
        return null;
      }
    }

    const authoritativeBooking: GuestBooking = resolvedPaymentStatus
      ? {
          ...freshBooking,
          status: resolvedPaymentStatus.booking_status ?? freshBooking.status,
          payment_status: resolvedPaymentStatus.payment_status,
          paid_amount: resolvedPaymentStatus.paid_amount,
          refunded_amount: resolvedPaymentStatus.refunded_amount,
          outstanding_balance: resolvedPaymentStatus.outstanding_balance,
          late_payment_review: resolvedPaymentStatus.late_payment_review,
        }
      : freshBooking;

    onPaymentStatusChange?.(resolvedPaymentStatus);
    onBookingChange(authoritativeBooking);
    return authoritativeBooking;
  } catch (err) {
    if (
      controller.signal.aborted ||
      requestIdRef.current !== reqId ||
      (err instanceof DOMException && err.name === "AbortError")
    ) {
      return null;
    }
    onBookingChange(null);
    onLoadErrorChange(
      formatGuestBookingApiError(err, "Could not verify authoritative booking confirmation.")
    );
    return null;
  } finally {
    if (!controller.signal.aborted && requestIdRef.current === reqId) {
      onLoadingChange(false);
    }
  }
}

function getRateSuffix(bookingType: BookingType): string {
  return bookingType === "hourly" ? "/ hr" : "/ day";
}

function getConfirmationBannerMeta(
  booking: GuestBooking,
  paymentStatus: GuestPaymentStatusResponse | null | undefined
) {
  const guestName = booking.guest?.full_name ?? "Guest";
  const branchName = booking.branch?.name ?? "the hotel front desk";
  const effectivePaymentStatus = paymentStatus?.payment_status ?? booking.payment_status;
  const effectivePaidAmount = paymentStatus?.paid_amount ?? booking.paid_amount;
  const effectiveOutstanding = paymentStatus?.outstanding_balance ?? booking.outstanding_balance;
  const isLatePaymentReview = Boolean(
    paymentStatus?.late_payment_review || booking.late_payment_review
  );
  const isOnlineBooking = booking.booking_source === "online";

  if (isLatePaymentReview) {
    return {
      bannerClass: "avail-banner avail-banner-warning",
      role: "alert" as const,
      icon: <AlertTriangle size={20} aria-hidden="true" />,
      title: "Late Payment Under Staff Investigation",
      message: `Reservation ${booking.booking_reference} was already cancelled before payment capture arrived. Your payment record has been safely flagged for manual review by our branch desk.`,
      reason: booking.cancellation_reason?.trim() || null,
    };
  }

  switch (booking.status) {
    case "confirmed":
      if (isOnlineBooking && effectivePaymentStatus !== "paid") {
        return {
          bannerClass: "avail-banner avail-banner-warning",
          role: "status" as const,
          icon: <CreditCard size={20} aria-hidden="true" />,
          title: "Payment Required to Complete Booking",
          message: `Thank you, ${guestName}. Reservation ${booking.booking_reference} still requires full online payment of ${formatInr(effectiveOutstanding)} before final confirmation.`,
          reason: null,
        };
      }
      return {
        bannerClass: "avail-banner avail-banner-success",
        role: "status" as const,
        icon: <CheckCircle2 size={20} aria-hidden="true" />,
        title: isOnlineBooking ? "Booking Confirmed & Paid" : "Booking Confirmed",
        message: isOnlineBooking
          ? `Thank you, ${guestName}. Full payment of ${formatInr(effectivePaidAmount)} for ${booking.booking_reference} is verified. Please keep your booking reference handy when checking in at ${branchName}.`
          : `Thank you, ${guestName}. Your reservation ${booking.booking_reference} is confirmed. Please keep your booking reference handy when checking in at ${branchName}.`,
        reason: null,
      };
    case "checked_in":
      return {
        bannerClass: "avail-banner avail-banner-success",
        role: "status" as const,
        icon: <CheckCircle2 size={20} aria-hidden="true" />,
        title: "Checked In",
        message: booking.actual_check_in_at
          ? `Reservation ${booking.booking_reference} is currently checked in (checked in on ${formatBookingDateTime(booking.actual_check_in_at)} IST).`
          : `Reservation ${booking.booking_reference} is currently checked in at ${branchName}.`,
        reason: null,
      };
    case "checked_out":
      return {
        bannerClass: "avail-banner avail-banner-success",
        role: "status" as const,
        icon: <CheckCircle2 size={20} aria-hidden="true" />,
        title: "Stay Completed — Checked Out",
        message: booking.actual_check_out_at
          ? `Reservation ${booking.booking_reference} was checked out on ${formatBookingDateTime(booking.actual_check_out_at)} IST. Thank you for staying with HotelHGrand.`
          : `Reservation ${booking.booking_reference} has been checked out. Thank you for staying with HotelHGrand.`,
        reason: null,
      };
    case "cancelled": {
      const initiatorText =
        booking.cancellation_initiator === "customer"
          ? "by you"
          : booking.cancellation_initiator === "system"
            ? "automatically due to unpaid grace-period expiry"
            : booking.cancellation_initiator === "manager" || booking.cancellation_initiator === "owner"
              ? "by hotel staff"
              : "";
      const cancelledWhen = booking.cancelled_at_ist ?? booking.cancelled_at;
      const whenSuffix = cancelledWhen
        ? ` on ${formatBookingDateTime(cancelledWhen)} IST`
        : "";
      return {
        bannerClass: "avail-banner avail-banner-error",
        role: "alert" as const,
        icon: <XCircle size={20} aria-hidden="true" />,
        title: "Booking Cancelled",
        message: `Reservation ${booking.booking_reference} was cancelled${initiatorText ? ` ${initiatorText}` : ""}${whenSuffix} and is no longer active.`,
        reason: booking.cancellation_reason?.trim() || null,
      };
    }
    case "no_show":
      return {
        bannerClass: "avail-banner avail-banner-warning",
        role: "alert" as const,
        icon: <AlertTriangle size={20} aria-hidden="true" />,
        title: "Marked as No-Show",
        message: `Reservation ${booking.booking_reference} was marked as a no-show and is no longer active. Please contact ${branchName} if you need assistance.`,
        reason: booking.cancellation_reason?.trim() || null,
      };
    case "pending":
    default:
      return {
        bannerClass: "avail-banner avail-banner-warning",
        role: "status" as const,
        icon: <Clock size={20} aria-hidden="true" />,
        title: "Reservation Pending",
        message: `Reservation ${booking.booking_reference} is currently pending confirmation with ${branchName}.`,
        reason: null,
      };
  }
}

export function GuestConfirmationPageView({
  bookingReference,
  loading,
  loadError,
  tokenMissing,
  booking,
  paymentStatus = null,
  tokenSaved,
  tokenRetainedInMemory,
  onRetryLoad,
  existingFeedback = null,
  feedbackLoading = false,
  feedbackLoadError = null,
  feedbackRating = 5,
  feedbackComment = "",
  feedbackSubmitting = false,
  feedbackError = null,
  feedbackSuccess = null,
  onFeedbackRatingChange,
  onFeedbackCommentChange,
  onSubmitFeedback,
}: GuestConfirmationPageViewProps) {
  if (!bookingReference) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <EmptyState
            icon={<CheckCircle2 size={24} />}
            title="Booking reference required"
            message="Please open a reservation from the guest booking flow."
            action={
              <ButtonLink to="/categories" variant="primary">
                Browse Categories
              </ButtonLink>
            }
          />
        </div>
      </section>
    );
  }

  if (tokenMissing) {
    return (
      <section className="section">
        <div className="container booking-flow-container">
          <ErrorState
            title="Guest confirmation session unavailable"
            message={`We could not verify an active guest access session for booking ${bookingReference} in this browser tab. Use Retrieve Booking with your reference, email, and mobile number, or contact the hotel front desk.`}
          />
          <div className="booking-actions-row" style={{ marginTop: "16px", justifyContent: "flex-start" }}>
            <ButtonLink to="/bookings/lookup" variant="primary">
              Retrieve Booking Details
            </ButtonLink>
            <ButtonLink to="/categories" variant="secondary">
              Browse Categories
            </ButtonLink>
          </div>
        </div>
      </section>
    );
  }

  if (loading) {
    return (
      <section className="section">
        <div className="container">
          <LoadingState label="Loading authoritative booking confirmation..." />
        </div>
      </section>
    );
  }

  if (loadError || !booking) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <ErrorState
            title="Unable to verify booking confirmation"
            message={loadError ?? "Authoritative booking details could not be loaded."}
            onRetry={onRetryLoad}
          />
        </div>
      </section>
    );
  }

  const resolvedBooking = booking;
  const statusBanner = getConfirmationBannerMeta(resolvedBooking, paymentStatus);
  const effectivePaymentStatus = paymentStatus?.payment_status ?? resolvedBooking.payment_status;
  const effectivePaidAmount = paymentStatus?.paid_amount ?? resolvedBooking.paid_amount;
  const effectiveOutstanding =
    paymentStatus?.outstanding_balance ?? resolvedBooking.outstanding_balance;
  const isLatePaymentReview = Boolean(
    paymentStatus?.late_payment_review || resolvedBooking.late_payment_review
  );
  const needsOnlinePayment =
    resolvedBooking.booking_source === "online" &&
    resolvedBooking.status === "confirmed" &&
    effectivePaymentStatus !== "paid" &&
    !isLatePaymentReview &&
    effectiveOutstanding > 0;
  const latestPaidMethod =
    paymentStatus?.latest_attempt?.attempt_status === "succeeded"
      ? paymentStatus.latest_attempt.gateway_method
      : null;
  const paymentUrl = `/bookings/${encodeURIComponent(resolvedBooking.booking_reference)}/payment`;
  const specialRequestsText =
    resolvedBooking.special_requests && resolvedBooking.special_requests.trim()
      ? resolvedBooking.special_requests.trim()
      : "None provided";
  const isInactiveBooking =
    resolvedBooking.status === "cancelled" || resolvedBooking.status === "no_show";

  return (
    <section className="section">
      <div className="container booking-flow-container">
        <div className="detail-back-row">
          <ButtonLink to="/categories" variant="ghost" size="sm">
            <ArrowLeft size={16} aria-hidden="true" />
            Browse Categories
          </ButtonLink>
        </div>

        <div className="booking-stepper" aria-label="Booking progress">
          <span className="booking-step-pill booking-step-done">1. Guest Details</span>
          <span className="booking-step-pill booking-step-done">2. Review Booking</span>
          <span className="booking-step-pill booking-step-active">3. Booking Confirmation</span>
        </div>

        <Card>
          <CardBody className="detail-card-body">
            <div className={statusBanner.bannerClass} role={statusBanner.role}>
              <div className="avail-banner-title">
                {statusBanner.icon}
                {statusBanner.title}
              </div>
              <p style={{ color: "var(--color-text)" }}>{statusBanner.message}</p>
              {statusBanner.reason ? (
                <p className="rate-subtext">Reason: {statusBanner.reason}</p>
              ) : null}
            </div>

            <div className="booking-ref-panel">
              <div>
                <div className="field-label">Booking Reference</div>
                <div className="booking-ref-value">{resolvedBooking.booking_reference}</div>
              </div>
              <div className="detail-badges-row">
                <span className={`badge ${getBookingStatusBadgeClass(resolvedBooking.status)}`}>
                  {getBookingStatusLabel(resolvedBooking.status)}
                </span>
                {resolvedBooking.booking_source === "online" ? (
                  <span
                    className={`badge ${
                      effectivePaymentStatus === "paid" ? "badge-success" : "badge-warning"
                    }`}
                  >
                    Payment:{" "}
                    {isLatePaymentReview
                      ? "Under Review"
                      : effectivePaymentStatus === "paid"
                        ? "Paid"
                        : "Payment Required"}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="booking-review-grid">
              <div className="booking-review-item">
                <span className="field-label">Branch &amp; Category Details</span>
                <strong>
                  {resolvedBooking.room?.category_name ?? "Selected Room Category"}
                </strong>
                {resolvedBooking.room ? (
                  <div className="detail-badges-row" style={{ marginTop: "4px" }}>
                    <span
                      className={`badge ${resolvedBooking.room.is_ac ? "badge-ac" : "badge-non-ac"}`}
                    >
                      {resolvedBooking.room.is_ac ? (
                        <>
                          <Snowflake size={12} aria-hidden="true" />
                          Air Conditioned (AC)
                        </>
                      ) : (
                        <>
                          <Wind size={12} aria-hidden="true" />
                          Non-AC
                        </>
                      )}
                    </span>
                  </div>
                ) : null}
                {resolvedBooking.branch ? (
                  <span className="rate-subtext">
                    <MapPin size={13} aria-hidden="true" style={{ verticalAlign: "text-bottom" }} />{" "}
                    {resolvedBooking.branch.name}, {resolvedBooking.branch.city}
                  </span>
                ) : null}
              </div>

              <div className="booking-review-item">
                <span className="field-label">Stay Schedule (IST · Asia/Kolkata)</span>
                <strong>
                  {getBookingTypeLabel(resolvedBooking.booking_type)} &middot;{" "}
                  {formatBookingDuration(
                    resolvedBooking.booking_type,
                    resolvedBooking.duration_units
                  )}{" "}
                  &middot; {resolvedBooking.guest_count} guest
                  {resolvedBooking.guest_count === 1 ? "" : "s"}
                </strong>
                <span className="rate-subtext">
                  <CalendarClock
                    size={13}
                    aria-hidden="true"
                    style={{ verticalAlign: "text-bottom" }}
                  />{" "}
                  {formatBookingDateTime(resolvedBooking.check_in_at)} &rarr;{" "}
                  {formatBookingDateTime(resolvedBooking.check_out_at)}
                </span>
                {resolvedBooking.actual_check_in_at ? (
                  <span className="rate-subtext">
                    Actual check-in: {formatBookingDateTime(resolvedBooking.actual_check_in_at)} IST
                  </span>
                ) : null}
                {resolvedBooking.actual_check_out_at ? (
                  <span className="rate-subtext">
                    Actual check-out: {formatBookingDateTime(resolvedBooking.actual_check_out_at)}{" "}
                    IST
                  </span>
                ) : null}
              </div>

              <div className="booking-review-item">
                <span className="field-label">Guest Details</span>
                <strong>{resolvedBooking.guest?.full_name ?? "Guest"}</strong>
                <span className="rate-subtext">
                  {resolvedBooking.guest?.email ?? ""}
                  {resolvedBooking.guest?.email && resolvedBooking.guest?.phone ? " · " : ""}
                  {resolvedBooking.guest?.phone ?? ""}
                </span>
              </div>

              <div className="booking-review-item">
                <span className="field-label">Special Requests</span>
                <strong>{specialRequestsText}</strong>
              </div>

              <div className="booking-review-item">
                <span className="field-label">
                  Authoritative Pricing ({resolvedBooking.currency})
                </span>
                <strong>Booking Total: {formatInr(resolvedBooking.total_amount)}</strong>
                {resolvedBooking.pricing_mode === "package" &&
                resolvedBooking.base_package_price !== null &&
                resolvedBooking.base_package_price !== undefined ? (
                  <span className="rate-subtext">
                    {typeof resolvedBooking.pricing_snapshot?.standard_package_price === "number" &&
                    resolvedBooking.pricing_snapshot.standard_package_price >
                      resolvedBooking.base_package_price ? (
                      <>
                        Standard:{" "}
                        {formatInr(resolvedBooking.pricing_snapshot.standard_package_price)} &middot;{" "}
                        {typeof resolvedBooking.pricing_snapshot.special_name === "string"
                          ? resolvedBooking.pricing_snapshot.special_name
                          : "Weekday Offer"}
                        : {formatInr(resolvedBooking.base_package_price)}
                      </>
                    ) : (
                      <>
                        Package ({formatBookingDuration(resolvedBooking.booking_type, resolvedBooking.duration_units)}
                        ): {formatInr(resolvedBooking.base_package_price)}
                      </>
                    )}
                    {resolvedBooking.extra_person_count && resolvedBooking.extra_person_count > 0
                      ? ` · Extra guests (${resolvedBooking.extra_person_count}): ${formatInr(
                          resolvedBooking.extra_person_fee_total ?? 0
                        )}`
                      : ""}
                    {typeof resolvedBooking.pricing_snapshot?.special_inclusions === "string"
                      ? ` · ${resolvedBooking.pricing_snapshot.special_inclusions}`
                      : ""}
                  </span>
                ) : (
                  <span className="rate-subtext">
                    Rate: {formatInr(resolvedBooking.unit_rate)}{" "}
                    {getRateSuffix(resolvedBooking.booking_type)}
                  </span>
                )}
                {resolvedBooking.booking_source === "online" ? (
                  <span className="rate-subtext" style={{ display: "block", marginTop: "4px" }}>
                    {effectivePaymentStatus === "paid"
                      ? `Paid in full: ${formatInr(effectivePaidAmount)}${
                          latestPaidMethod ? ` (${getPaymentMethodLabel(latestPaidMethod)})` : ""
                        }`
                      : `Outstanding balance: ${formatInr(effectiveOutstanding)}`}
                  </span>
                ) : null}
              </div>
            </div>

            {needsOnlinePayment ? (
              <div className="booking-actions-row" style={{ justifyContent: "flex-start" }}>
                <ButtonLink to={paymentUrl} variant="gold">
                  <CreditCard size={16} aria-hidden="true" />
                  Complete Payment ({formatInr(effectiveOutstanding)})
                  <ArrowRight size={15} aria-hidden="true" />
                </ButtonLink>
              </div>
            ) : null}

            {!isInactiveBooking ? (
              <div className="avail-banner avail-banner-warning" role="note">
                <div className="avail-banner-title">
                  <ShieldCheck size={18} aria-hidden="true" />
                  Reservation Reference &amp; Arrival Details
                </div>
                <p style={{ fontSize: "0.875rem", color: "var(--color-text)" }}>
                  Please present booking reference <strong>{resolvedBooking.booking_reference}</strong>{" "}
                  when checking in at{" "}
                  {resolvedBooking.branch?.name ?? "the hotel front desk"}. If you need to modify
                  or cancel this reservation, please contact the hotel front desk directly.
                </p>
                {tokenRetainedInMemory && tokenSaved === false ? (
                  <p className="rate-subtext">
                    Browser session storage is unavailable; your booking access token is held in
                    memory only for the current browser page session and will not survive a page
                    refresh, tab close, browser restart, or device switch.
                  </p>
                ) : tokenSaved === false && !tokenRetainedInMemory ? (
                  <p className="rate-subtext">
                    Booking access credentials could not be stored in this browser; please save your
                    booking reference above.
                  </p>
                ) : null}
              </div>
            ) : null}

            {resolvedBooking.status === "checked_out" && (onSubmitFeedback || existingFeedback) ? (
              <section
                className="booking-review-item"
                aria-labelledby="guest-feedback-heading"
                style={{ marginTop: "var(--space-3)" }}
              >
                <div className="ops-section-header" style={{ marginBottom: "var(--space-2)" }}>
                  <div className="ops-inline-badges">
                    <Star size={16} aria-hidden="true" />
                    <strong id="guest-feedback-heading">Share Your Stay Feedback</strong>
                  </div>
                </div>

                {feedbackLoading ? (
                  <p className="rate-subtext">Checking feedback status...</p>
                ) : existingFeedback ? (
                  <div>
                    <div className="ops-inline-badges" style={{ marginBottom: "6px" }}>
                      <span className="badge badge-gold">
                        Rated {existingFeedback.rating} / 5 ★
                      </span>
                      {feedbackSuccess ? (
                        <span className="badge badge-success">{feedbackSuccess}</span>
                      ) : (
                        <span className="badge badge-neutral">Submitted</span>
                      )}
                    </div>
                    <p style={{ margin: 0 }}>
                      {existingFeedback.comment || "Thank you for rating your stay with HotelHGrand."}
                    </p>
                  </div>
                ) : (
                  <form onSubmit={onSubmitFeedback} noValidate>
                    {feedbackLoadError ? (
                      <p className="field-error" style={{ marginBottom: "8px" }}>
                        {feedbackLoadError}
                      </p>
                    ) : null}
                    {feedbackError ? (
                      <div className="avail-banner avail-banner-error" role="alert" style={{ marginBottom: "10px" }}>
                        <span>{feedbackError}</span>
                      </div>
                    ) : null}

                    <div className="field-group" style={{ marginBottom: "10px" }}>
                      <span className="field-label">Rating (1 to 5 stars)</span>
                      <div className="ops-inline-badges" role="radiogroup" aria-label="Stay rating">
                        {[1, 2, 3, 4, 5].map((value) => (
                          <Button
                            key={value}
                            type="button"
                            size="sm"
                            variant={feedbackRating === value ? "primary" : "secondary"}
                            aria-pressed={feedbackRating === value}
                            onClick={() => onFeedbackRatingChange?.(value)}
                            disabled={feedbackSubmitting}
                          >
                            {value} ★
                          </Button>
                        ))}
                      </div>
                    </div>

                    <div className="field-group" style={{ marginBottom: "10px" }}>
                      <label htmlFor="guest-feedback-comment" className="field-label">
                        Written Comment (Optional)
                      </label>
                      <textarea
                        id="guest-feedback-comment"
                        className="input"
                        rows={3}
                        maxLength={1000}
                        placeholder="Share highlights from your stay or suggestions for our team..."
                        value={feedbackComment}
                        onChange={(e) => onFeedbackCommentChange?.(e.target.value)}
                        disabled={feedbackSubmitting}
                      />
                    </div>

                    <Button type="submit" variant="primary" size="sm" disabled={feedbackSubmitting}>
                      {feedbackSubmitting ? "Submitting..." : "Submit Feedback"}
                    </Button>
                  </form>
                )}
              </section>
            ) : null}

            <div className="booking-actions-row">
              <ButtonLink to="/categories" variant="primary">
                Browse More Categories
              </ButtonLink>
              <ButtonLink to="/branches" variant="secondary">
                Explore Branches
              </ButtonLink>
            </div>
          </CardBody>
        </Card>
      </div>
    </section>
  );
}

/** Remove any manually supplied guest_token or token query params from the address bar without reading them. */
export function scrubConfirmationTokenQueryParams(
  locationObj: Pick<Location, "pathname" | "search" | "hash"> | undefined =
    typeof window !== "undefined" ? window.location : undefined,
  historyObj: Pick<History, "state" | "replaceState"> | undefined =
    typeof window !== "undefined" ? window.history : undefined
): boolean {
  if (!locationObj?.search || !historyObj?.replaceState) {
    return false;
  }
  const params = new URLSearchParams(locationObj.search);
  if (!params.has("guest_token") && !params.has("token")) {
    return false;
  }
  params.delete("guest_token");
  params.delete("token");
  const nextSearch = params.toString();
  const cleanUrl = `${locationObj.pathname}${nextSearch ? `?${nextSearch}` : ""}${locationObj.hash || ""}`;
  historyObj.replaceState(historyObj.state, "", cleanUrl);
  return true;
}

export function GuestConfirmationPage() {
  const { bookingReference: rawRef } = useParams<{ bookingReference: string }>();
  const location = useLocation();

  const bookingReference = typeof rawRef === "string" ? rawRef.trim().toUpperCase() : "";
  const routeState = (location.state as ConfirmationRouteState | null) ?? null;
  const routeStateMatchesBooking =
    routeState?.booking?.booking_reference?.toUpperCase() === bookingReference;

  const [booking, setBooking] = useState<GuestBooking | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<GuestPaymentStatusResponse | null>(
    routeStateMatchesBooking ? (routeState?.paymentStatus ?? null) : null
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tokenMissing, setTokenMissing] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [existingFeedback, setExistingFeedback] = useState<PublicGuestFeedbackRecord | null>(null);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackLoadError, setFeedbackLoadError] = useState<string | null>(null);
  const [feedbackRating, setFeedbackRating] = useState<number>(5);
  const [feedbackComment, setFeedbackComment] = useState("");
  const [feedbackSubmitting, setFeedbackSubmitting] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);

  const loadAbortRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef(0);

  useEffect(() => {
    scrubConfirmationTokenQueryParams();
  }, [location.search]);

  useEffect(() => {
    return () => {
      activeRequestIdRef.current += 1;
      loadAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    activeRequestIdRef.current += 1;
    loadAbortRef.current?.abort();
    setBooking(null);
    setPaymentStatus(null);
    setLoading(true);
    setLoadError(null);
    setTokenMissing(false);
  }, [bookingReference]);

  const loadConfirmationState = useCallback(async () => {
    await executeGuestConfirmationLoad({
      bookingReference,
      requestIdRef: activeRequestIdRef,
      abortRef: loadAbortRef,
      onBookingChange: setBooking,
      onPaymentStatusChange: setPaymentStatus,
      onLoadingChange: setLoading,
      onLoadErrorChange: setLoadError,
      onTokenMissingChange: setTokenMissing,
    });
  }, [bookingReference]);

  useEffect(() => {
    void loadConfirmationState();
  }, [loadConfirmationState, reloadNonce]);

  useEffect(() => {
    setExistingFeedback(null);
    setFeedbackLoadError(null);
    setFeedbackError(null);
    setFeedbackSuccess(null);
    if (!booking || booking.status !== "checked_out" || !bookingReference) {
      return;
    }
    const tokenRecord = getGuestBookingToken(bookingReference);
    if (!tokenRecord?.token) {
      return;
    }
    const controller = new AbortController();
    setFeedbackLoading(true);
    void fetchPublicGuestFeedback(bookingReference, tokenRecord.token, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setExistingFeedback(res.feedback);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setFeedbackLoadError(formatGuestBookingApiError(err, "Unable to check feedback status."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setFeedbackLoading(false);
        }
      });
    return () => controller.abort();
  }, [booking, bookingReference]);

  const handleSubmitFeedback = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!bookingReference || !booking || booking.status !== "checked_out") {
        return;
      }
      const tokenRecord = getGuestBookingToken(bookingReference);
      if (!tokenRecord?.token) {
        setFeedbackError("Guest booking session token is missing in this tab.");
        return;
      }
      if (!Number.isInteger(feedbackRating) || feedbackRating < 1 || feedbackRating > 5) {
        setFeedbackError("Please select a star rating between 1 and 5.");
        return;
      }
      setFeedbackSubmitting(true);
      setFeedbackError(null);
      setFeedbackSuccess(null);
      try {
        const res = await submitPublicGuestFeedback(bookingReference, tokenRecord.token, {
          rating: feedbackRating,
          comment: feedbackComment.trim() || null,
        });
        setExistingFeedback(res.feedback);
        setFeedbackSuccess(res.message || "Thank you for your feedback.");
      } catch (err) {
        setFeedbackError(formatGuestBookingApiError(err, "Unable to submit feedback."));
      } finally {
        setFeedbackSubmitting(false);
      }
    },
    [bookingReference, booking, feedbackRating, feedbackComment]
  );

  return (
    <GuestConfirmationPageView
      bookingReference={bookingReference}
      loading={loading}
      loadError={loadError}
      tokenMissing={tokenMissing}
      booking={booking}
      paymentStatus={paymentStatus}
      tokenSaved={routeStateMatchesBooking ? routeState?.tokenSaved : undefined}
      tokenRetainedInMemory={
        routeStateMatchesBooking ? routeState?.tokenRetainedInMemory : undefined
      }
      onRetryLoad={() => setReloadNonce((n) => n + 1)}
      existingFeedback={existingFeedback}
      feedbackLoading={feedbackLoading}
      feedbackLoadError={feedbackLoadError}
      feedbackRating={feedbackRating}
      feedbackComment={feedbackComment}
      feedbackSubmitting={feedbackSubmitting}
      feedbackError={feedbackError}
      feedbackSuccess={feedbackSuccess}
      onFeedbackRatingChange={setFeedbackRating}
      onFeedbackCommentChange={setFeedbackComment}
      onSubmitFeedback={handleSubmitFeedback}
    />
  );
}
