import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  Lock,
  MapPin,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Button, ButtonLink } from "../components/common/Button.tsx";
import { Card, CardBody } from "../components/common/Card.tsx";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback.tsx";
import {
  fetchPublicGuestBooking,
  fetchPublicGuestPaymentStatus,
} from "../services/publicApi.ts";
import type { GuestBooking, GuestPaymentStatusResponse } from "../types/api";
import { formatInr } from "../utils/format.ts";
import {
  deriveGuestPaymentUiState,
  evaluateGuestRetryEligibility,
  executeGuestPaymentCheckout,
  formatGuestPaymentApiError,
  getGuestPaymentUiBadgeMeta,
  pollGuestPaymentStatusWithBackoff,
  type GuestPaymentLocalPhase,
  type GuestPaymentUiState,
} from "../utils/guestPayment.ts";
import { getGuestBookingToken } from "../utils/guestTokenStorage.ts";
import {
  formatBookingDateTime,
  formatBookingDuration,
  getBookingStatusBadgeClass,
  getBookingStatusLabel,
  getBookingTypeLabel,
} from "../utils/operations.ts";

interface GuestPaymentRouteState {
  booking?: GuestBooking;
  tokenSaved?: boolean;
  tokenRetainedInMemory?: boolean;
}

export interface GuestPaymentPageViewProps {
  bookingReference: string;
  loading: boolean;
  loadError: string | null;
  tokenMissing: boolean;
  booking: GuestBooking | null;
  paymentStatus: GuestPaymentStatusResponse | null;
  localPhase: GuestPaymentLocalPhase;
  modalDismissedAfterAttempt?: boolean;
  verificationUnresolved?: boolean;
  checkingStatus: boolean;
  actionNotice: string | null;
  actionError: string | null;
  tokenSavedWarning: boolean;
  onRetryLoad: () => void;
  onPayNow: () => void;
  onCheckStatus: () => void;
}

function getLoadingActionLabel(
  localPhase: GuestPaymentLocalPhase,
  uiState: GuestPaymentUiState,
  amountPayableNow: number
): string {
  switch (localPhase) {
    case "creating_order":
      return "Preparing Razorpay Checkout...";
    case "checkout_open":
      return "Razorpay Checkout Open...";
    case "verifying":
      return "Verifying Payment...";
    case "polling":
      return "Checking Payment Status...";
    case "idle":
    default:
      if (uiState === "failed") {
        return `Retry Payment · ${formatInr(amountPayableNow)}`;
      }
      if (uiState === "pending") {
        return `Resume Payment · ${formatInr(amountPayableNow)}`;
      }
      return `Pay Now · ${formatInr(amountPayableNow)}`;
  }
}

export function GuestPaymentPageView({
  bookingReference,
  loading,
  loadError,
  tokenMissing,
  booking,
  paymentStatus,
  localPhase,
  modalDismissedAfterAttempt = false,
  verificationUnresolved = false,
  checkingStatus,
  actionNotice,
  actionError,
  tokenSavedWarning,
  onRetryLoad,
  onPayNow,
  onCheckStatus,
}: GuestPaymentPageViewProps) {
  if (!bookingReference) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <EmptyState
            icon={<CreditCard size={24} />}
            title="Booking reference required"
            message="Please select a room and complete a reservation before proceeding to online payment."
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
            title="Guest payment session unavailable"
            message={`We could not verify an active guest access session for booking ${bookingReference} in this browser tab. For your security, please return from the tab where you created the reservation or contact the hotel front desk with your booking reference.`}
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

  if (loading && (!booking || !paymentStatus)) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <LoadingState label="Loading reservation and authoritative payment status..." />
          {booking ? (
            <p className="rate-subtext" style={{ textAlign: "center", marginTop: "12px" }}>
              Reservation <strong>{booking.booking_reference}</strong>
              {booking.branch?.name ? ` · ${booking.branch.name}` : ""}
              {booking.room?.category_name ? ` · ${booking.room.category_name}` : ""}
            </p>
          ) : null}
        </div>
      </section>
    );
  }

  if (loadError || !booking || !paymentStatus) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <ErrorState
            title="Unable to load booking payment details"
            message={
              loadError ??
              "Authoritative reservation and payment details could not be verified right now."
            }
            onRetry={onRetryLoad}
          />
          {booking ? (
            <p className="rate-subtext" style={{ textAlign: "center", marginTop: "12px" }}>
              Temporary navigation context: Reservation{" "}
              <strong>{booking.booking_reference}</strong>
              {booking.branch?.name ? ` · ${booking.branch.name}` : ""}. Payment status is hidden
              until authoritative server data loads.
            </p>
          ) : null}
        </div>
      </section>
    );
  }

  const resolvedBooking = booking;
  const latestAttempt = paymentStatus.latest_attempt ?? null;
  const hasUnresolvedVerification = Boolean(
    verificationUnresolved ||
      paymentStatus.reconciliation_pending ||
      latestAttempt?.attempt_status === "initiating" ||
      latestAttempt?.attempt_status === "reconciling" ||
      (latestAttempt?.attempt_status === "pending" && Boolean(latestAttempt.gateway_payment_id))
  );
  const uiState = deriveGuestPaymentUiState(
    resolvedBooking,
    paymentStatus,
    localPhase,
    hasUnresolvedVerification
  );
  const badgeMeta = getGuestPaymentUiBadgeMeta(uiState);
  const retryEligibility = evaluateGuestRetryEligibility(paymentStatus);

  const authoritativeTotal = paymentStatus.booking_total ?? resolvedBooking.total_amount;
  const authoritativePaid = paymentStatus.paid_amount ?? resolvedBooking.paid_amount;
  const authoritativeDue =
    paymentStatus.outstanding_balance ?? resolvedBooking.outstanding_balance;
  const currency = paymentStatus.currency ?? resolvedBooking.currency ?? "INR";

  const isBusy = localPhase !== "idle" || checkingStatus;
  const effectiveBookingStatus = paymentStatus.booking_status ?? resolvedBooking.status;
  const canResumePendingOrder =
    uiState === "pending" &&
    localPhase === "idle" &&
    latestAttempt?.attempt_status === "pending" &&
    Boolean(latestAttempt.gateway_order_id) &&
    !hasUnresolvedVerification &&
    (!modalDismissedAfterAttempt || !latestAttempt.gateway_payment_id);

  const isGatewayPaused = paymentStatus.gateway_configured === false;

  const canInitiatePayment =
    !isGatewayPaused &&
    (uiState === "unpaid" ||
      (uiState === "failed" && retryEligibility.allowed) ||
      canResumePendingOrder) &&
    effectiveBookingStatus === "confirmed" &&
    authoritativeDue > 0;

  const confirmationUrl = `/bookings/${encodeURIComponent(resolvedBooking.booking_reference)}/confirmation`;

  return (
    <section className="section">
      <div className="container booking-flow-container">
        <div className="detail-back-row">
          <ButtonLink to="/categories" variant="ghost" size="sm">
            <ArrowLeft size={16} aria-hidden="true" />
            Browse Categories
          </ButtonLink>
        </div>

        <div className="section-header" style={{ marginBottom: "24px" }}>
          <span className="eyebrow">HotelHGrand Secure Checkout</span>
          <h1>Complete Your Reservation Payment</h1>
          <p style={{ maxWidth: "66ch" }}>
            Pay 100% of your server-calculated reservation total in INR through Razorpay Standard
            Checkout. Booking confirmation completes once our server verifies capture.
          </p>
        </div>

        <div className="booking-stepper" aria-label="Checkout progress">
          <span className="booking-step-pill booking-step-done">1. Booking Created</span>
          <span
            className={`booking-step-pill ${
              uiState === "paid" ? "booking-step-done" : "booking-step-active"
            }`}
          >
            2. Secure Payment
          </span>
          <span
            className={`booking-step-pill ${
              uiState === "paid" ? "booking-step-active" : "booking-step-pending"
            }`}
          >
            3. Confirmation
          </span>
        </div>

        {tokenSavedWarning ? (
          <div
            className="avail-banner avail-banner-warning"
            role="note"
            style={{ marginBottom: "16px" }}
          >
            <div className="avail-banner-title">
              <ShieldCheck size={18} aria-hidden="true" />
              Current-Tab Session Active
            </div>
            <p className="rate-subtext" style={{ color: "var(--color-text)" }}>
              Browser session storage is restricted; your guest session is held in memory for this
              tab only. Please complete payment before refreshing or closing this page, and note
              booking reference <strong>{resolvedBooking.booking_reference}</strong>.
            </p>
          </div>
        ) : null}

        <div className="detail-layout">
          <div className="detail-main-col">
            <Card>
              <CardBody className="detail-card-body">
                <div className="booking-ref-panel">
                  <div>
                    <div className="field-label">Booking Reference</div>
                    <div className="booking-ref-value">{resolvedBooking.booking_reference}</div>
                  </div>
                  <div className="detail-badges-row">
                    <span className={`badge ${getBookingStatusBadgeClass(effectiveBookingStatus)}`}>
                      {getBookingStatusLabel(effectiveBookingStatus)}
                    </span>
                    <span className={`badge ${badgeMeta.badgeClass}`}>
                      Payment: {badgeMeta.label}
                    </span>
                  </div>
                </div>

                {isGatewayPaused &&
                uiState !== "paid" &&
                uiState !== "cancelled" &&
                uiState !== "late_payment_review" ? (
                  <div className="avail-banner avail-banner-warning" role="status">
                    <div className="avail-banner-title">
                      <AlertTriangle size={18} aria-hidden="true" />
                      Online Payment Unavailable — Gateway Configuration Paused
                    </div>
                    <p style={{ color: "var(--color-text)" }}>
                      Razorpay checkout is currently paused while gateway credentials and webhook
                      verification are being configured. <strong>No payment has been charged</strong>{" "}
                      for booking <strong>{resolvedBooking.booking_reference}</strong>. Your
                      reservation details are saved; please check status later once payment activation
                      is complete or contact the branch front desk.
                    </p>
                  </div>
                ) : null}

                {uiState === "paid" ? (
                  <div className="avail-banner avail-banner-success" role="status">
                    <div className="avail-banner-title">
                      <CheckCircle2 size={20} aria-hidden="true" />
                      Payment Verified &amp; Completed
                    </div>
                    <p style={{ color: "var(--color-text)" }}>
                      Your payment of <strong>{formatInr(authoritativePaid)}</strong> ({currency}) has
                      been verified by HotelHGrand. Proceed to view your official booking
                      confirmation.
                    </p>
                  </div>
                ) : null}

                {uiState === "pending" ? (
                  <div className="avail-banner avail-banner-warning" role="status">
                    <div className="avail-banner-title">
                      <RefreshCw size={18} aria-hidden="true" />
                      Payment Processing &amp; Verification
                    </div>
                    <p style={{ color: "var(--color-text)" }}>
                      {latestAttempt?.reconciliation_status === "manual_review_required"
                        ? "This payment attempt requires manual reconciliation by our staff before a new order can be created. Please check status or contact the hotel front desk."
                        : "Your payment is awaiting final verification from Razorpay. Do not initiate a duplicate payment—use Check Payment Status to confirm."}
                    </p>
                  </div>
                ) : null}

                {uiState === "failed" ? (
                  <div className="avail-banner avail-banner-error" role="alert">
                    <div className="avail-banner-title">
                      <XCircle size={18} aria-hidden="true" />
                      Payment Failed
                    </div>
                    <p style={{ color: "var(--color-text)" }}>
                      {latestAttempt?.failure_reason ||
                        "Your previous payment attempt did not succeed and no amount was captured."}
                    </p>
                    {!retryEligibility.allowed && retryEligibility.reason ? (
                      <p className="rate-subtext" style={{ color: "var(--color-text)" }}>
                        {retryEligibility.reason}
                        {paymentStatus?.retry_policy?.retry_deadline_at
                          ? ` (Window ended ${formatBookingDateTime(
                              paymentStatus.retry_policy.retry_deadline_at
                            )} IST)`
                          : ""}
                      </p>
                    ) : retryEligibility.remainingRetries !== null ? (
                      <p className="rate-subtext" style={{ color: "var(--color-text)" }}>
                        Remaining retry attempts permitted: {retryEligibility.remainingRetries}.
                      </p>
                    ) : retryEligibility.allowed && paymentStatus?.retry_policy?.retry_deadline_at ? (
                      <p className="rate-subtext" style={{ color: "var(--color-text)" }}>
                        Payment retry remains allowed until{" "}
                        <strong>
                          {formatBookingDateTime(paymentStatus.retry_policy.retry_deadline_at)} (IST)
                        </strong>{" "}
                        (30 minutes after scheduled check-in).
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {uiState === "cancelled" ? (
                  <div className="avail-banner avail-banner-error" role="alert">
                    <div className="avail-banner-title">
                      <XCircle size={18} aria-hidden="true" />
                      Booking Cancelled — Payment Unavailable
                    </div>
                    <p style={{ color: "var(--color-text)" }}>
                      This reservation has been cancelled and can no longer accept online payment.
                      {resolvedBooking.cancellation_reason
                        ? ` Reason: ${resolvedBooking.cancellation_reason}`
                        : ""}
                    </p>
                  </div>
                ) : null}

                {uiState === "late_payment_review" ? (
                  <div className="avail-banner avail-banner-warning" role="alert">
                    <div className="avail-banner-title">
                      <AlertTriangle size={18} aria-hidden="true" />
                      Late Payment Under Staff Investigation
                    </div>
                    <p style={{ color: "var(--color-text)" }}>
                      A verified payment capture arrived after this booking was already cancelled.
                      The reservation remains cancelled, your payment record is preserved safely, and
                      our branch manager has been notified to contact you regarding manual resolution.
                    </p>
                  </div>
                ) : null}

                {actionNotice ? (
                  <div className="avail-banner avail-banner-warning" role="status">
                    <p style={{ color: "var(--color-text)" }}>{actionNotice}</p>
                  </div>
                ) : null}

                {actionError ? (
                  <div className="avail-banner avail-banner-error" role="alert">
                    {actionError}
                  </div>
                ) : null}

                <div className="booking-review-grid">
                  <div className="booking-review-item">
                    <span className="field-label">Property &amp; Category</span>
                    <strong>
                      {resolvedBooking.room?.category_name ?? "Selected Room Category"}
                      {typeof resolvedBooking.room?.is_ac === "boolean"
                        ? resolvedBooking.room.is_ac
                          ? " · Air Conditioned (AC)"
                          : " · Non-AC"
                        : ""}
                    </strong>
                    {resolvedBooking.branch ? (
                      <span className="rate-subtext">
                        {resolvedBooking.branch.name}, {resolvedBooking.branch.city}
                      </span>
                    ) : null}
                    <span className="rate-subtext">
                      Room assigned internally upon confirmation
                    </span>
                  </div>

                  <div className="booking-review-item">
                    <span className="field-label">Stay Schedule &amp; Duration</span>
                    <strong>
                      {getBookingTypeLabel(resolvedBooking.booking_type)} &middot;{" "}
                      {formatBookingDuration(
                        resolvedBooking.booking_type,
                        resolvedBooking.duration_units
                      )}
                    </strong>
                    <span className="rate-subtext">
                      {formatBookingDateTime(resolvedBooking.check_in_at)} &rarr;{" "}
                      {formatBookingDateTime(resolvedBooking.check_out_at)} (IST)
                    </span>
                  </div>

                  <div className="booking-review-item">
                    <span className="field-label">Guest Name &amp; Contact</span>
                    <strong>{resolvedBooking.guest?.full_name ?? "Guest"}</strong>
                    <span className="rate-subtext">
                      {resolvedBooking.guest?.email ?? ""}
                      {resolvedBooking.guest?.email && resolvedBooking.guest?.phone ? " · " : ""}
                      {resolvedBooking.guest?.phone ?? ""}
                    </span>
                  </div>

                  <div className="booking-review-item">
                    <span className="field-label">Authoritative Payment Breakdown ({currency})</span>
                    <strong>Total Booking Amount: {formatInr(authoritativeTotal)}</strong>
                    <span className="rate-subtext">
                      Amount Payable Now:{" "}
                      <strong>
                        {uiState === "paid" ? formatInr(0) : formatInr(authoritativeDue)}
                      </strong>
                      {authoritativePaid > 0 ? ` · Paid: ${formatInr(authoritativePaid)}` : ""}
                    </span>
                  </div>
                </div>

                <div className="payment-policy-box" role="note">
                  <div className="avail-banner-title" style={{ color: "var(--color-accent-text)" }}>
                    <Lock size={16} aria-hidden="true" />
                    100% Online Payment Policy
                  </div>
                  <ul className="payment-policy-list">
                    <li>
                      Online bookings require <strong>100% upfront payment in INR</strong> via
                      Razorpay (UPI, Cards, NetBanking, or Wallets).
                    </li>
                    <li>
                      Pay at Property and online partial payments are not available. Amounts are
                      locked to the backend reservation total and cannot be modified.
                    </li>
                    <li>
                      Completely unpaid online bookings are automatically cancelled 30 minutes after
                      the scheduled check-in time.
                    </li>
                  </ul>
                </div>

                <div className="booking-actions-row">
                  {uiState === "paid" ? (
                    <ButtonLink to={confirmationUrl} variant="gold">
                      View Booking Confirmation
                      <ArrowRight size={15} aria-hidden="true" />
                    </ButtonLink>
                  ) : null}

                  {uiState === "cancelled" || uiState === "late_payment_review" ? (
                    <ButtonLink to="/rooms" variant="primary">
                      Browse Available Rooms
                    </ButtonLink>
                  ) : null}

                  {uiState === "pending" ||
                  uiState === "failed" ||
                  (uiState === "unpaid" && latestAttempt !== null) ? (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={onCheckStatus}
                      disabled={isBusy}
                    >
                      <RefreshCw size={15} aria-hidden="true" />
                      {checkingStatus ? "Checking Status..." : "Check Payment Status"}
                    </Button>
                  ) : null}

                  {canInitiatePayment ? (
                    <Button
                      type="button"
                      variant="gold"
                      onClick={onPayNow}
                      disabled={isBusy}
                    >
                      <CreditCard size={16} aria-hidden="true" />
                      {getLoadingActionLabel(localPhase, uiState, authoritativeDue)}
                    </Button>
                  ) : null}

                  {uiState !== "paid" ? (
                    <ButtonLink to={confirmationUrl} variant="secondary">
                      View Booking Summary
                      <ArrowRight size={15} aria-hidden="true" />
                    </ButtonLink>
                  ) : null}
                </div>
              </CardBody>
            </Card>
          </div>

          <Card className="avail-card payment-summary-card">
            <CardBody className="detail-card-body">
              <div className="avail-header">
                <ShieldCheck size={20} className="avail-header-icon" aria-hidden="true" />
                <h2>Payment Summary</h2>
              </div>

              <div className="payment-brand-chip">
                <span className="brand-crest" aria-hidden="true">
                  HG
                </span>
                <div style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                    <strong>HotelHGrand</strong>
                    <span
                      className={`badge ${
                        (paymentStatus?.gateway_environment ?? "test") === "live"
                          ? "badge-success"
                          : "badge-warning"
                      }`}
                    >
                      {(paymentStatus?.gateway_environment ?? "test") === "live"
                        ? "Live Checkout"
                        : "Test Mode"}
                    </span>
                  </div>
                  <div className="rate-subtext">Razorpay Standard Checkout</div>
                </div>
              </div>

              <div className="meta-list">
                <div className="meta-item">
                  <MapPin size={16} aria-hidden="true" />
                  <span>
                    {resolvedBooking.branch?.name ?? `Branch #${resolvedBooking.branch_id}`}
                    {resolvedBooking.branch?.city ? `, ${resolvedBooking.branch.city}` : ""}
                  </span>
                </div>
                <div className="meta-item">
                  <CalendarClock size={16} aria-hidden="true" />
                  <span>
                    {formatBookingDateTime(resolvedBooking.check_in_at)} &rarr;{" "}
                    {formatBookingDateTime(resolvedBooking.check_out_at)}
                  </span>
                </div>
                <div className="meta-item">
                  <UserCheck size={16} aria-hidden="true" />
                  <span>{resolvedBooking.guest?.full_name ?? "Guest"}</span>
                </div>
              </div>

              <div className="pricing-tile payment-amount-tile">
                <div className="field-label">Amount Payable Now ({currency})</div>
                <div className="price-figure">
                  {uiState === "paid" ? formatInr(0) : formatInr(authoritativeDue)}
                </div>
                <div className="rate-subtext">
                  Total booking value: {formatInr(authoritativeTotal)} · 100% online payment
                </div>
              </div>
            </CardBody>
          </Card>
        </div>
      </div>
    </section>
  );
}

function scrubTokenQueryParamsFromAddressBar(): void {
  if (typeof window === "undefined" || !window.location?.search) {
    return;
  }
  const params = new URLSearchParams(window.location.search);
  if (!params.has("guest_token") && !params.has("token")) {
    return;
  }
  params.delete("guest_token");
  params.delete("token");
  const nextSearch = params.toString();
  const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash || ""}`;
  window.history.replaceState(window.history.state, "", cleanUrl);
}

function mergeBookingWithPaymentStatus(
  prev: GuestBooking | null,
  status: GuestPaymentStatusResponse
): GuestBooking | null {
  if (!prev) {
    return prev;
  }
  return {
    ...prev,
    status: status.booking_status,
    payment_status: status.payment_status,
    paid_amount: status.paid_amount,
    refunded_amount: status.refunded_amount,
    outstanding_balance: status.outstanding_balance,
    late_payment_review: status.late_payment_review,
  };
}

export function GuestPaymentPage() {
  const { bookingReference: rawRef } = useParams<{ bookingReference: string }>();
  const location = useLocation();
  const navigate = useNavigate();

  const bookingReference = typeof rawRef === "string" ? rawRef.trim().toUpperCase() : "";
  const routeState = (location.state as GuestPaymentRouteState | null) ?? null;
  const matchingRouteBooking =
    routeState?.booking?.booking_reference?.toUpperCase() === bookingReference
      ? routeState.booking
      : null;

  const [booking, setBooking] = useState<GuestBooking | null>(matchingRouteBooking);
  const [paymentStatus, setPaymentStatus] = useState<GuestPaymentStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tokenMissing, setTokenMissing] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [localPhase, setLocalPhase] = useState<GuestPaymentLocalPhase>("idle");
  const [modalDismissedAfterAttempt, setModalDismissedAfterAttempt] = useState(false);
  const [verificationUnresolved, setVerificationUnresolved] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const inFlightCheckoutRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef(0);
  const bookingRefRef = useRef(bookingReference);
  bookingRefRef.current = bookingReference;

  const storedTokenRecord = bookingReference ? getGuestBookingToken(bookingReference) : null;
  const guestToken = storedTokenRecord?.token ?? null;

  useEffect(() => {
    scrubTokenQueryParamsFromAddressBar();
  }, []);

  useEffect(() => {
    return () => {
      activeRequestIdRef.current += 1;
      abortRef.current?.abort();
      loadAbortRef.current?.abort();
      pollAbortRef.current?.abort();
      inFlightCheckoutRef.current = false;
    };
  }, []);

  // Reset booking-scoped state whenever the route bookingReference changes
  useEffect(() => {
    activeRequestIdRef.current += 1;
    abortRef.current?.abort();
    loadAbortRef.current?.abort();
    pollAbortRef.current?.abort();
    inFlightCheckoutRef.current = false;

    const nextRouteBooking =
      routeState?.booking?.booking_reference?.toUpperCase() === bookingReference
        ? routeState.booking
        : null;
    setBooking(nextRouteBooking);
    setPaymentStatus(null);
    setLoading(true);
    setLoadError(null);
    setTokenMissing(false);
    setLocalPhase("idle");
    setModalDismissedAfterAttempt(false);
    setVerificationUnresolved(false);
    setCheckingStatus(false);
    setActionNotice(null);
    setActionError(null);
  }, [bookingReference]);

  const navigateToConfirmation = useCallback(
    (freshBooking: GuestBooking | null, freshStatus?: GuestPaymentStatusResponse) => {
      const mergedBooking =
        freshBooking && freshStatus
          ? mergeBookingWithPaymentStatus(freshBooking, freshStatus)
          : freshBooking;
      navigate(`/bookings/${encodeURIComponent(bookingReference)}/confirmation`, {
        replace: true,
        state: {
          booking: mergedBooking ?? undefined,
          paymentStatus: freshStatus,
        },
      });
    },
    [bookingReference, navigate]
  );

  const loadAuthoritativeState = useCallback(
    async (reconcile = true) => {
      if (!bookingReference) {
        setLoading(false);
        return;
      }
      const tokenRecord = getGuestBookingToken(bookingReference);
      if (!tokenRecord?.token) {
        setTokenMissing(true);
        setLoading(false);
        return;
      }

      loadAbortRef.current?.abort();
      const controller = new AbortController();
      loadAbortRef.current = controller;
      const reqId = ++activeRequestIdRef.current;

      setTokenMissing(false);
      setLoading(true);
      setLoadError(null);

      try {
        const freshPaymentStatus = await fetchPublicGuestPaymentStatus(
          bookingReference,
          tokenRecord.token,
          { reconcile, signal: controller.signal }
        );
        const freshBooking = await fetchPublicGuestBooking(
          bookingReference,
          tokenRecord.token,
          controller.signal
        );
        if (controller.signal.aborted || activeRequestIdRef.current !== reqId) {
          return;
        }

        setPaymentStatus(freshPaymentStatus);
        setBooking(freshBooking);

        const attemptStatus = freshPaymentStatus.latest_attempt?.attempt_status;
        if (
          freshPaymentStatus.payment_status === "paid" ||
          freshPaymentStatus.late_payment_review ||
          freshPaymentStatus.booking_status === "cancelled" ||
          freshPaymentStatus.booking_status === "no_show" ||
          attemptStatus === "failed"
        ) {
          setVerificationUnresolved(false);
        } else if (
          freshPaymentStatus.reconciliation_pending ||
          attemptStatus === "reconciling" ||
          attemptStatus === "initiating" ||
          (attemptStatus === "pending" &&
            Boolean(freshPaymentStatus.latest_attempt?.gateway_payment_id))
        ) {
          setVerificationUnresolved(true);
        }

        if (
          freshPaymentStatus.payment_status === "paid" &&
          !freshPaymentStatus.late_payment_review
        ) {
          navigateToConfirmation(freshBooking, freshPaymentStatus);
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          activeRequestIdRef.current !== reqId ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        setPaymentStatus(null);
        setLoadError(
          formatGuestPaymentApiError(err, "Unable to load authoritative payment details.")
        );
      } finally {
        if (!controller.signal.aborted && activeRequestIdRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    [bookingReference, navigateToConfirmation]
  );

  useEffect(() => {
    void loadAuthoritativeState(true);
  }, [loadAuthoritativeState, reloadNonce]);

  const handlePayNow = useCallback(() => {
    if (!bookingReference || !guestToken) {
      setTokenMissing(true);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const activeRef = bookingReference;

    void executeGuestPaymentCheckout({
      inFlightRef: inFlightCheckoutRef,
      bookingReference,
      guestToken,
      signal: controller.signal,
      onPhaseChange: (phase) => {
        if (!controller.signal.aborted && bookingRefRef.current === activeRef) {
          setLocalPhase(phase);
        }
      },
      onNoticeChange: (notice) => {
        if (!controller.signal.aborted && bookingRefRef.current === activeRef) {
          setActionNotice(notice);
        }
      },
      onErrorChange: (errMsg) => {
        if (!controller.signal.aborted && bookingRefRef.current === activeRef) {
          setActionError(errMsg);
        }
      },
      onStatusUpdated: (nextStatus) => {
        if (controller.signal.aborted || bookingRefRef.current !== activeRef) {
          return;
        }
        setPaymentStatus(nextStatus);
        setBooking((prev) => mergeBookingWithPaymentStatus(prev, nextStatus));
      },
      onVerificationUnresolvedChange: (unresolved) => {
        if (!controller.signal.aborted && bookingRefRef.current === activeRef) {
          setVerificationUnresolved(unresolved);
        }
      },
      onModalDismissed: () => {
        if (!controller.signal.aborted && bookingRefRef.current === activeRef) {
          setModalDismissedAfterAttempt(true);
        }
      },
      onVerifiedPaid: (verifiedData) => {
        if (controller.signal.aborted || bookingRefRef.current !== activeRef) {
          return;
        }
        setVerificationUnresolved(false);
        if ("booking_total" in verifiedData) {
          navigateToConfirmation(mergeBookingWithPaymentStatus(booking, verifiedData), verifiedData);
        } else {
          navigateToConfirmation(null);
        }
      },
      onManualReview: (statusSnapshot) => {
        if (controller.signal.aborted || bookingRefRef.current !== activeRef) {
          return;
        }
        setVerificationUnresolved(false);
        if (statusSnapshot) {
          setPaymentStatus(statusSnapshot);
          setBooking((prev) => mergeBookingWithPaymentStatus(prev, statusSnapshot));
        }
      },
    });
  }, [booking, bookingReference, guestToken, navigateToConfirmation]);

  const applyCheckStatusTerminalOrPending = useCallback(
    async (
      statusSnapshot: GuestPaymentStatusResponse,
      signal: AbortSignal,
      activeRef: string
    ) => {
      if (signal.aborted || bookingRefRef.current !== activeRef) {
        return;
      }
      setPaymentStatus(statusSnapshot);
      setBooking((prev) => mergeBookingWithPaymentStatus(prev, statusSnapshot));

      if (statusSnapshot.late_payment_review) {
        setVerificationUnresolved(false);
        setActionNotice(null);
        return;
      }

      if (
        statusSnapshot.booking_status === "cancelled" ||
        statusSnapshot.booking_status === "no_show"
      ) {
        setVerificationUnresolved(false);
        setActionNotice(null);
        return;
      }

      if (statusSnapshot.payment_status === "paid") {
        setVerificationUnresolved(false);
        setActionNotice(null);
        try {
          const freshBooking = await fetchPublicGuestBooking(activeRef, guestToken!, signal);
          if (!signal.aborted && bookingRefRef.current === activeRef) {
            navigateToConfirmation(freshBooking, statusSnapshot);
          }
        } catch {
          if (!signal.aborted && bookingRefRef.current === activeRef) {
            navigateToConfirmation(
              mergeBookingWithPaymentStatus(booking, statusSnapshot),
              statusSnapshot
            );
          }
        }
        return;
      }

      if (statusSnapshot.latest_attempt?.attempt_status === "failed") {
        setVerificationUnresolved(false);
        setActionNotice(null);
        setActionError(
          statusSnapshot.latest_attempt.failure_reason ||
            "Payment failed at Razorpay and was not captured."
        );
        return;
      }

      const attemptStatus = statusSnapshot.latest_attempt?.attempt_status;
      if (
        statusSnapshot.reconciliation_pending ||
        attemptStatus === "reconciling" ||
        attemptStatus === "initiating" ||
        (attemptStatus === "pending" && Boolean(statusSnapshot.latest_attempt?.gateway_payment_id))
      ) {
        setVerificationUnresolved(true);
        setActionNotice(
          "Payment is still awaiting gateway settlement. Please check again shortly—do not start a second payment."
        );
        return;
      }

      if (attemptStatus === "pending") {
        setActionNotice(
          "Your existing Razorpay payment order is still open. Resume payment or check again once payment is submitted."
        );
        return;
      }

      setVerificationUnresolved(false);
      setActionNotice(
        "No payment has been captured yet. Click Pay Now to complete your 100% online payment."
      );
    },
    [booking, guestToken, navigateToConfirmation]
  );

  const handleCheckStatus = useCallback(async () => {
    if (!bookingReference || !guestToken || checkingStatus || inFlightCheckoutRef.current) {
      return;
    }
    pollAbortRef.current?.abort();
    const controller = new AbortController();
    pollAbortRef.current = controller;
    const activeRef = bookingReference;

    setCheckingStatus(true);
    setActionError(null);
    setActionNotice("Checking authoritative payment status with HotelHGrand...");
    try {
      const freshStatus = await fetchPublicGuestPaymentStatus(bookingReference, guestToken, {
        reconcile: true,
        signal: controller.signal,
      });
      if (controller.signal.aborted || bookingRefRef.current !== activeRef) {
        return;
      }

      const needsBackoffPoll =
        !freshStatus.late_payment_review &&
        freshStatus.booking_status !== "cancelled" &&
        freshStatus.booking_status !== "no_show" &&
        freshStatus.payment_status !== "paid" &&
        freshStatus.latest_attempt?.attempt_status !== "failed" &&
        (freshStatus.reconciliation_pending ||
          freshStatus.latest_attempt?.attempt_status === "reconciling" ||
          freshStatus.latest_attempt?.attempt_status === "initiating");

      if (!needsBackoffPoll) {
        await applyCheckStatusTerminalOrPending(freshStatus, controller.signal, activeRef);
        return;
      }

      setPaymentStatus(freshStatus);
      setBooking((prev) => mergeBookingWithPaymentStatus(prev, freshStatus));
      setVerificationUnresolved(true);

      const pollRes = await pollGuestPaymentStatusWithBackoff({
        bookingReference,
        guestToken,
        signal: controller.signal,
        onTick: (st) => {
          if (!controller.signal.aborted && bookingRefRef.current === activeRef) {
            setPaymentStatus(st);
            setBooking((prev) => mergeBookingWithPaymentStatus(prev, st));
          }
        },
      });
      if (
        pollRes.outcome === "aborted" ||
        controller.signal.aborted ||
        bookingRefRef.current !== activeRef
      ) {
        return;
      }

      if (pollRes.outcome === "error") {
        setActionNotice(null);
        setActionError(
          formatGuestPaymentApiError(
            pollRes.error,
            "Unable to confirm payment status right now. Please try Check Payment Status again."
          )
        );
        return;
      }

      if (pollRes.status) {
        await applyCheckStatusTerminalOrPending(pollRes.status, controller.signal, activeRef);
      } else {
        setActionNotice(
          "Payment is still awaiting gateway settlement. Please check again shortly—do not start a second payment."
        );
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        bookingRefRef.current !== activeRef ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return;
      }
      setActionNotice(null);
      setActionError(formatGuestPaymentApiError(err, "Could not retrieve payment status."));
    } finally {
      if (!controller.signal.aborted && bookingRefRef.current === activeRef) {
        setCheckingStatus(false);
      }
    }
  }, [applyCheckStatusTerminalOrPending, bookingReference, checkingStatus, guestToken]);

  const tokenSavedWarning = Boolean(
    routeState && routeState.tokenSaved === false && routeState.tokenRetainedInMemory
  );

  return (
    <GuestPaymentPageView
      bookingReference={bookingReference}
      loading={loading}
      loadError={loadError}
      tokenMissing={tokenMissing}
      booking={booking}
      paymentStatus={paymentStatus}
      localPhase={localPhase}
      modalDismissedAfterAttempt={modalDismissedAfterAttempt}
      verificationUnresolved={verificationUnresolved}
      checkingStatus={checkingStatus}
      actionNotice={actionNotice}
      actionError={actionError}
      tokenSavedWarning={tokenSavedWarning}
      onRetryLoad={() => setReloadNonce((n) => n + 1)}
      onPayNow={handlePayNow}
      onCheckStatus={handleCheckStatus}
    />
  );
}
