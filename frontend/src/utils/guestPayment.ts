import { ApiError } from "../services/api.ts";
import {
  createPublicGuestPaymentOrder,
  fetchPublicGuestPaymentStatus,
  verifyPublicGuestPayment,
} from "../services/publicApi.ts";
import type {
  CreateGuestPaymentOrderResponse,
  GuestBooking,
  GuestPaymentStatusResponse,
  RazorpayCheckoutDescriptor,
  VerifyGuestPaymentPayload,
  VerifyGuestPaymentResponse,
} from "../types/api";
import {
  openRazorpayStandardCheckout,
  type RazorpayFailureEvent,
  type RazorpaySuccessPayload,
} from "./razorpayCheckout.ts";

export type GuestPaymentUiState =
  | "unpaid"
  | "pending"
  | "paid"
  | "failed"
  | "cancelled"
  | "late_payment_review";

export type GuestPaymentLocalPhase =
  | "idle"
  | "creating_order"
  | "checkout_open"
  | "verifying"
  | "polling";

export interface RetryEligibilityResult {
  allowed: boolean;
  reason: string | null;
  remainingRetries: number | null;
}

export interface PaymentStatusBadgeMeta {
  uiState: GuestPaymentUiState;
  label: string;
  badgeClass: string;
}

export const DEFAULT_PAYMENT_POLL_BACKOFF_MS = [1500, 3000, 5000] as const;

/** Evaluate whether a failed attempt may initiate a new online payment order under server policy. */
export function evaluateGuestRetryEligibility(
  statusResponse: GuestPaymentStatusResponse | null | undefined,
  nowMs: number = Date.now()
): RetryEligibilityResult {
  if (!statusResponse) {
    return { allowed: true, reason: null, remainingRetries: null };
  }

  const attemptStatus = statusResponse.latest_attempt?.attempt_status;
  if (
    statusResponse.reconciliation_pending ||
    attemptStatus === "initiating" ||
    attemptStatus === "pending" ||
    attemptStatus === "reconciling"
  ) {
    return {
      allowed: false,
      reason:
        "An active payment attempt is still open or awaiting gateway verification. Please check payment status.",
      remainingRetries: 0,
    };
  }

  const policy = statusResponse.retry_policy;
  if (!policy) {
    return { allowed: true, reason: null, remainingRetries: null };
  }

  if (typeof policy.allowed === "boolean" && !policy.allowed) {
    return {
      allowed: false,
      reason:
        policy.reason ??
        "Online payment retry is not permitted for this booking right now.",
      remainingRetries: 0,
    };
  }

  if (policy.failed_attempts_count === 0) {
    return { allowed: true, reason: null, remainingRetries: null };
  }

  if (!policy.configured) {
    return {
      allowed: false,
      reason:
        policy.reason ??
        "Online payment retry deadline is not configured on the server yet. Please contact the hotel front desk with your booking reference.",
      remainingRetries: 0,
    };
  }

  if (
    policy.max_retry_count !== null &&
    policy.failed_attempts_count > policy.max_retry_count
  ) {
    return {
      allowed: false,
      reason:
        policy.reason ??
        "Maximum online payment retry attempts have been reached for this booking.",
      remainingRetries: 0,
    };
  }

  if (policy.retry_deadline_at) {
    const deadlineMs = Date.parse(policy.retry_deadline_at);
    if (Number.isFinite(deadlineMs) && nowMs > deadlineMs) {
      return {
        allowed: false,
        reason:
          policy.reason ??
          "The online payment retry window (until 30 minutes after scheduled check-in) has expired.",
        remainingRetries: 0,
      };
    }
  }

  const remaining =
    policy.max_retry_count !== null
      ? Math.max(0, policy.max_retry_count - policy.failed_attempts_count + 1)
      : null;

  return {
    allowed: true,
    reason: null,
    remainingRetries: remaining,
  };
}

/**
 * Derive authoritative UI state directly from backend booking + payment status payloads.
 * Never promotes a booking to `paid` from client callbacks alone.
 */
export function deriveGuestPaymentUiState(
  booking: GuestBooking | null | undefined,
  paymentStatus: GuestPaymentStatusResponse | null | undefined,
  localPhase: GuestPaymentLocalPhase = "idle",
  verificationUnresolved = false
): GuestPaymentUiState {
  const effectiveBookingStatus = paymentStatus?.booking_status ?? booking?.status;
  const effectiveLateReview = Boolean(
    paymentStatus?.late_payment_review ??
      booking?.late_payment_review ??
      paymentStatus?.latest_attempt?.attempt_status === "late_after_cancellation"
  );

  if (effectiveLateReview) {
    return "late_payment_review";
  }

  if (effectiveBookingStatus === "cancelled" || effectiveBookingStatus === "no_show") {
    return "cancelled";
  }

  const backendPaymentStatus = paymentStatus?.payment_status ?? booking?.payment_status;
  if (backendPaymentStatus === "paid") {
    return "paid";
  }

  const latestAttempt = paymentStatus?.latest_attempt ?? null;
  if (
    localPhase === "verifying" ||
    localPhase === "polling" ||
    verificationUnresolved ||
    paymentStatus?.reconciliation_pending ||
    latestAttempt?.attempt_status === "initiating" ||
    latestAttempt?.attempt_status === "reconciling" ||
    latestAttempt?.attempt_status === "pending"
  ) {
    return "pending";
  }

  if (latestAttempt?.attempt_status === "failed") {
    return "failed";
  }

  return "unpaid";
}

/** Map payment UI state to human-readable status label and design-system badge class. */
export function getGuestPaymentUiBadgeMeta(uiState: GuestPaymentUiState): PaymentStatusBadgeMeta {
  switch (uiState) {
    case "paid":
      return {
        uiState,
        label: "Paid",
        badgeClass: "badge-success",
      };
    case "pending":
      return {
        uiState,
        label: "Payment Processing",
        badgeClass: "badge-warning",
      };
    case "failed":
      return {
        uiState,
        label: "Payment Failed",
        badgeClass: "badge-danger",
      };
    case "cancelled":
      return {
        uiState,
        label: "Booking Cancelled",
        badgeClass: "badge-danger",
      };
    case "late_payment_review":
      return {
        uiState,
        label: "Staff Review Required",
        badgeClass: "badge-warning",
      };
    case "unpaid":
    default:
      return {
        uiState: "unpaid",
        label: "Payment Required",
        badgeClass: "badge-warning",
      };
  }
}

function formatWaitDuration(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  }
  const mins = Math.ceil(seconds / 60);
  return `${mins} minute${mins === 1 ? "" : "s"}`;
}

/** Normalize backend payment/checkout errors into clear, safe guest-facing messages. */
export function formatGuestPaymentApiError(
  error: unknown,
  fallbackMessage = "Unable to process your payment request right now. Please try again."
): string {
  if (!(error instanceof ApiError)) {
    if (error instanceof Error && error.message.trim()) {
      return error.message;
    }
    return fallbackMessage;
  }

  switch (error.code) {
    case "guest_token_required":
    case "invalid_guest_token":
    case "guest_token_expired":
    case "forbidden":
      return "This booking payment session cannot be verified in this browser tab. Please return from the tab where you booked or contact the hotel front desk with your booking reference.";
    case "booking_already_paid":
      return "This booking has already been paid in full.";
    case "invalid_booking_status":
      return "Online payment is no longer available because this booking is no longer active.";
    case "invalid_booking_source":
      return "Online guest payment is only available for online reservations.";
    case "pricing_not_configured":
    case "full_online_payment_required":
      return "A valid 100% INR booking total is required before online payment can proceed.";
    case "payment_initiation_in_progress":
      return "A payment order is already being prepared for this booking. Please wait a moment and check payment status.";
    case "payment_reconciliation_required":
      return "Your payment is still being verified with Razorpay. Please use Check Payment Status before trying again—no duplicate order was created.";
    case "payment_attempt_reconciled_failed":
      return "The previous timed-out payment attempt was confirmed not created by Razorpay. You can retry payment now if allowed.";
    case "payment_retry_policy_not_configured":
      return "Online payment retries cannot be verified because the server retry deadline is not configured. Please contact the hotel front desk with your booking reference.";
    case "payment_retry_limit_exceeded":
      return "Maximum online payment retry attempts have been reached for this booking.";
    case "payment_retry_deadline_exceeded":
      return "The online payment retry window (until 30 minutes after scheduled check-in) for this booking has expired.";
    case "payment_not_captured":
      return "Payment authorization has not been captured yet. We are checking final capture status with Razorpay.";
    case "payment_failed":
      return "Payment failed at Razorpay and was not captured. Please retry using another payment method if permitted.";
    case "invalid_gateway_signature":
    case "order_mismatch":
    case "amount_mismatch":
    case "currency_mismatch":
      return "We could not verify the payment signature or amount with our server. Do not pay again until you check payment status.";
    case "late_payment_after_cancellation":
      return "This payment was captured after the booking was already cancelled. The booking remains cancelled and has been flagged for hotel staff investigation.";
    case "gateway_not_configured":
    case "live_mode_not_approved":
    case "gateway_configuration_error":
      return "Online payment gateway is currently unavailable. Please contact the hotel front desk.";
    case "rate_limit_exceeded":
      if (typeof error.retryAfterSeconds === "number" && error.retryAfterSeconds > 0) {
        return `Too many payment requests. Please wait ${formatWaitDuration(error.retryAfterSeconds)} and check payment status.`;
      }
      return "Too many payment requests. Please wait a moment and try again.";
    case "network_error":
    case "database_error":
      return "Connection was interrupted while contacting HotelHGrand. Use Check Payment Status to recover without creating a duplicate order.";
    default:
      if (error.status >= 500) {
        return fallbackMessage;
      }
      return error.message || fallbackMessage;
  }
}

export interface PollPaymentStatusOptions {
  bookingReference: string;
  guestToken: string;
  fetchStatusFn?: typeof fetchPublicGuestPaymentStatus;
  backoffScheduleMs?: readonly number[];
  sleepFn?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  onTick?: (status: GuestPaymentStatusResponse, attemptIndex: number) => void;
}

export interface PollPaymentStatusResult {
  outcome: "paid" | "failed" | "cancelled" | "late_payment_review" | "still_pending" | "aborted" | "error";
  status: GuestPaymentStatusResponse | null;
  error?: unknown;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Bounded backoff poller for recovering pending verifications or missed browser callbacks.
 * Never retries indefinitely and terminates immediately once backend resolves a terminal state.
 */
export async function pollGuestPaymentStatusWithBackoff({
  bookingReference,
  guestToken,
  fetchStatusFn = fetchPublicGuestPaymentStatus,
  backoffScheduleMs = DEFAULT_PAYMENT_POLL_BACKOFF_MS,
  sleepFn = defaultSleep,
  signal,
  onTick,
}: PollPaymentStatusOptions): Promise<PollPaymentStatusResult> {
  let latestStatus: GuestPaymentStatusResponse | null = null;

  for (let index = 0; index < backoffScheduleMs.length; index += 1) {
    if (signal?.aborted) {
      return { outcome: "aborted", status: latestStatus };
    }

    const waitMs = backoffScheduleMs[index];
    if (waitMs > 0) {
      await sleepFn(waitMs);
    }
    if (signal?.aborted) {
      return { outcome: "aborted", status: latestStatus };
    }

    try {
      const nextStatus = await fetchStatusFn(bookingReference, guestToken, {
        reconcile: true,
        signal,
      });
      latestStatus = nextStatus;
      onTick?.(nextStatus, index + 1);

      if (nextStatus.late_payment_review) {
        return { outcome: "late_payment_review", status: nextStatus };
      }
      if (nextStatus.booking_status === "cancelled" || nextStatus.booking_status === "no_show") {
        return { outcome: "cancelled", status: nextStatus };
      }
      if (nextStatus.payment_status === "paid") {
        return { outcome: "paid", status: nextStatus };
      }
      if (nextStatus.latest_attempt?.attempt_status === "failed") {
        return { outcome: "failed", status: nextStatus };
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return { outcome: "aborted", status: latestStatus };
      }
      // On the final poll attempt, surface error; otherwise continue bounded backoff.
      if (index === backoffScheduleMs.length - 1) {
        return { outcome: "error", status: latestStatus, error: err };
      }
    }
  }

  return { outcome: "still_pending", status: latestStatus };
}

export interface ExecuteGuestPaymentCheckoutOptions {
  inFlightRef: { current: boolean };
  bookingReference: string;
  guestToken: string;
  createOrderFn?: typeof createPublicGuestPaymentOrder;
  verifyPaymentFn?: typeof verifyPublicGuestPayment;
  fetchStatusFn?: typeof fetchPublicGuestPaymentStatus;
  openCheckoutFn?: (params: {
    descriptor: RazorpayCheckoutDescriptor;
    onSuccess: (payload: RazorpaySuccessPayload) => void;
    onDismiss: () => void;
    onPaymentFailed?: (event: RazorpayFailureEvent) => void;
  }) => Promise<void>;
  backoffScheduleMs?: readonly number[];
  sleepFn?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  onPhaseChange: (phase: GuestPaymentLocalPhase) => void;
  onNoticeChange: (notice: string | null) => void;
  onErrorChange: (error: string | null) => void;
  onStatusUpdated: (status: GuestPaymentStatusResponse) => void;
  onVerificationUnresolvedChange?: (unresolved: boolean) => void;
  onModalDismissed?: () => void;
  onVerifiedPaid: (response: VerifyGuestPaymentResponse | GuestPaymentStatusResponse) => void;
  onManualReview?: (status?: GuestPaymentStatusResponse) => void;
}

/**
 * End-to-end duplicate-safe guest checkout orchestrator:
 * 1. Guards against duplicate Pay Now clicks with `inFlightRef`.
 * 2. Calls POST /payments/order (never sends raw amounts or tokens in URL/body).
 * 3. Opens Razorpay Standard Checkout using backend-supplied order_id, amount_paise, INR, key_id.
 * 4. Verifies signature + server capture via POST /payments/verify before reporting paid.
 * 5. Falls back to bounded backoff polling (`?reconcile=true`) on timeout/uncaptured pending states.
 */
export async function executeGuestPaymentCheckout({
  inFlightRef,
  bookingReference,
  guestToken,
  createOrderFn = createPublicGuestPaymentOrder,
  verifyPaymentFn = verifyPublicGuestPayment,
  fetchStatusFn = fetchPublicGuestPaymentStatus,
  openCheckoutFn = (params) => openRazorpayStandardCheckout(params),
  backoffScheduleMs = DEFAULT_PAYMENT_POLL_BACKOFF_MS,
  sleepFn = defaultSleep,
  signal,
  onPhaseChange,
  onNoticeChange,
  onErrorChange,
  onStatusUpdated,
  onVerificationUnresolvedChange,
  onModalDismissed,
  onVerifiedPaid,
  onManualReview,
}: ExecuteGuestPaymentCheckoutOptions): Promise<boolean> {
  if (inFlightRef.current) {
    return false;
  }

  inFlightRef.current = true;
  onErrorChange(null);
  onNoticeChange(null);
  onPhaseChange("creating_order");

  let releaseInFinally = true;

  try {
    const orderResponse: CreateGuestPaymentOrderResponse = await createOrderFn(
      bookingReference,
      guestToken,
      signal
    );

    if (orderResponse.payment_status === "paid" || orderResponse.attempt.attempt_status === "succeeded") {
      const latestStatus = await fetchStatusFn(bookingReference, guestToken, { signal });
      onStatusUpdated(latestStatus);
      onPhaseChange("idle");
      if (latestStatus.payment_status === "paid") {
        onVerifiedPaid(latestStatus);
        return true;
      }
      return false;
    }

    if (!orderResponse.checkout || !orderResponse.checkout.order_id) {
      const latestStatus = await fetchStatusFn(bookingReference, guestToken, { signal });
      onStatusUpdated(latestStatus);
      onPhaseChange("idle");
      onErrorChange("Payment order details were incomplete. Please check payment status before retrying.");
      return false;
    }

    onPhaseChange("checkout_open");
    releaseInFinally = false;

    const attemptRef = orderResponse.attempt.attempt_reference;

    const refreshStatusSafely = async (reconcile = false) => {
      try {
        const refreshed = await fetchStatusFn(bookingReference, guestToken, { reconcile, signal });
        onStatusUpdated(refreshed);
        if (refreshed.late_payment_review) {
          onManualReview?.(refreshed);
        } else if (refreshed.payment_status === "paid") {
          onVerifiedPaid(refreshed);
        }
        return refreshed;
      } catch {
        return null;
      }
    };

    try {
      await openCheckoutFn({
        descriptor: orderResponse.checkout,
        onSuccess: (rzpPayload) => {
          void (async () => {
            if (signal?.aborted) {
              inFlightRef.current = false;
              return;
            }
            onVerificationUnresolvedChange?.(true);
            onPhaseChange("verifying");
            onErrorChange(null);
            onNoticeChange("Payment submitted. Verifying capture with HotelHGrand server...");
            try {
              const verifyPayload: VerifyGuestPaymentPayload = {
                razorpay_order_id: rzpPayload.razorpay_order_id,
                razorpay_payment_id: rzpPayload.razorpay_payment_id,
                razorpay_signature: rzpPayload.razorpay_signature,
                attempt_reference: attemptRef,
              };
              const verifyRes = await verifyPaymentFn(
                bookingReference,
                guestToken,
                verifyPayload,
                signal
              );
              if (signal?.aborted) {
                inFlightRef.current = false;
                return;
              }
              let confirmedStatus: GuestPaymentStatusResponse | null = null;
              try {
                confirmedStatus = await fetchStatusFn(bookingReference, guestToken, { signal });
                onStatusUpdated(confirmedStatus);
              } catch {
                confirmedStatus = null;
              }
              onPhaseChange("idle");
              onNoticeChange(null);
              inFlightRef.current = false;

              if (confirmedStatus?.late_payment_review || verifyRes.late_payment_review) {
                onVerificationUnresolvedChange?.(false);
                onManualReview?.(confirmedStatus ?? undefined);
                return;
              }
              if (
                verifyRes.payment_status === "paid" &&
                (confirmedStatus === null || confirmedStatus.payment_status === "paid")
              ) {
                onVerificationUnresolvedChange?.(false);
                onVerifiedPaid(confirmedStatus ?? verifyRes);
                return;
              }
              onNoticeChange(
                "Payment verification returned an unpaid state. Please check status before retrying."
              );
            } catch (verifyErr) {
              if (signal?.aborted || (verifyErr instanceof DOMException && verifyErr.name === "AbortError")) {
                inFlightRef.current = false;
                return;
              }

              const shouldPoll =
                verifyErr instanceof ApiError &&
                (verifyErr.code === "payment_reconciliation_required" ||
                  verifyErr.code === "payment_not_captured" ||
                  verifyErr.code === "network_error" ||
                  verifyErr.status === 503);

              if (verifyErr instanceof ApiError && verifyErr.code === "late_payment_after_cancellation") {
                onVerificationUnresolvedChange?.(false);
                onPhaseChange("idle");
                onNoticeChange(null);
                onErrorChange(formatGuestPaymentApiError(verifyErr));
                await refreshStatusSafely(false);
                inFlightRef.current = false;
                return;
              }

              if (verifyErr instanceof ApiError && verifyErr.code === "payment_failed") {
                onVerificationUnresolvedChange?.(false);
                onPhaseChange("idle");
                onNoticeChange(null);
                onErrorChange(formatGuestPaymentApiError(verifyErr));
                await refreshStatusSafely(false);
                inFlightRef.current = false;
                return;
              }

              if (shouldPoll) {
                onVerificationUnresolvedChange?.(true);
                onPhaseChange("polling");
                onNoticeChange(
                  "Awaiting final capture confirmation from Razorpay. Do not initiate a second payment..."
                );
                const pollRes = await pollGuestPaymentStatusWithBackoff({
                  bookingReference,
                  guestToken,
                  fetchStatusFn,
                  backoffScheduleMs,
                  sleepFn,
                  signal,
                  onTick: (st) => {
                    onStatusUpdated(st);
                  },
                });
                if (pollRes.outcome === "aborted" || signal?.aborted) {
                  inFlightRef.current = false;
                  return;
                }
                onPhaseChange("idle");
                inFlightRef.current = false;

                if (pollRes.outcome === "paid" && pollRes.status) {
                  onVerificationUnresolvedChange?.(false);
                  onNoticeChange(null);
                  onVerifiedPaid(pollRes.status);
                  return;
                }
                if (pollRes.outcome === "late_payment_review" && pollRes.status) {
                  onVerificationUnresolvedChange?.(false);
                  onNoticeChange(null);
                  onManualReview?.(pollRes.status);
                  return;
                }
                if (pollRes.outcome === "cancelled") {
                  onVerificationUnresolvedChange?.(false);
                  onNoticeChange(null);
                  onErrorChange("This booking was cancelled before payment capture completed.");
                  return;
                }
                if (pollRes.outcome === "failed") {
                  onVerificationUnresolvedChange?.(false);
                  onNoticeChange(null);
                  onErrorChange(
                    "Payment was marked failed by Razorpay. You can retry if allowed by booking policy."
                  );
                  return;
                }
                if (pollRes.outcome === "error") {
                  onVerificationUnresolvedChange?.(true);
                  onNoticeChange(
                    "Verification is still pending while status checks experienced a connection error. Use Check Payment Status shortly."
                  );
                  onErrorChange(
                    formatGuestPaymentApiError(
                      pollRes.error,
                      "Unable to reach payment verification status. Please check status again shortly."
                    )
                  );
                  return;
                }
                onVerificationUnresolvedChange?.(true);
                onNoticeChange(
                  "Payment verification is still pending confirmation. Use Check Payment Status shortly."
                );
                return;
              }

              onPhaseChange("idle");
              onNoticeChange(null);
              onErrorChange(formatGuestPaymentApiError(verifyErr));
              const refreshed = await refreshStatusSafely(false);
              if (refreshed?.latest_attempt?.attempt_status === "failed") {
                onVerificationUnresolvedChange?.(false);
              }
              inFlightRef.current = false;
            }
          })();
        },
        onPaymentFailed: (failureEvent) => {
          const failureDesc = failureEvent?.error?.description?.trim();
          onVerificationUnresolvedChange?.(false);
          onNoticeChange(null);
          onErrorChange(
            failureDesc
              ? `Payment failed: ${failureDesc}`
              : "Payment failed inside Razorpay Checkout."
          );
          void refreshStatusSafely(false);
        },
        onDismiss: () => {
          void (async () => {
            if (signal?.aborted) {
              inFlightRef.current = false;
              return;
            }
            onModalDismissed?.();
            onPhaseChange("idle");
            onNoticeChange(
              "Razorpay Checkout was closed before completion. Checking authoritative booking payment status..."
            );
            await refreshStatusSafely(true);
            inFlightRef.current = false;
          })();
        },
      });
      return true;
    } catch (openErr) {
      inFlightRef.current = false;
      onPhaseChange("idle");
      onErrorChange(
        openErr instanceof Error
          ? openErr.message
          : "Could not open Razorpay Checkout. Please try again."
      );
      await refreshStatusSafely(false);
      return false;
    }
  } catch (orderErr) {
    if (
      orderErr instanceof ApiError &&
      (orderErr.code === "payment_reconciliation_required" ||
        orderErr.code === "payment_initiation_in_progress" ||
        orderErr.code === "network_error")
    ) {
      onNoticeChange(
        orderErr.code === "payment_reconciliation_required"
          ? "Checking payment order reconciliation status with Razorpay..."
          : null
      );
      try {
        const refreshed = await fetchStatusFn(bookingReference, guestToken, {
          reconcile: true,
          signal,
        });
        onStatusUpdated(refreshed);
        if (refreshed.late_payment_review) {
          onManualReview?.(refreshed);
          return false;
        }
        if (refreshed.payment_status === "paid") {
          onVerifiedPaid(refreshed);
          return true;
        }
      } catch {
        // Keep original recovery guidance error below.
      }
    }

    onErrorChange(formatGuestPaymentApiError(orderErr));
    onPhaseChange("idle");
    try {
      const latest = await fetchStatusFn(bookingReference, guestToken, { signal });
      onStatusUpdated(latest);
      if (latest.late_payment_review) {
        onManualReview?.(latest);
      } else if (latest.payment_status === "paid") {
        onVerifiedPaid(latest);
      }
    } catch {
      // Ignore secondary refresh failure cleanly.
    }
    return false;
  } finally {
    if (releaseInFinally) {
      inFlightRef.current = false;
    }
  }
}
