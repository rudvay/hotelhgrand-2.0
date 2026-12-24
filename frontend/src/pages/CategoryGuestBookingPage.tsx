import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  MapPin,
  ShieldCheck,
  Snowflake,
  UserCheck,
  Users,
  Wind,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Button, ButtonLink } from "../components/common/Button.tsx";
import { Card, CardBody } from "../components/common/Card.tsx";
import { PhoneNumberField } from "../components/common/PhoneNumberField.tsx";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback.tsx";
import { ApiError } from "../services/api.ts";
import { createPublicGuestBooking, fetchPublicCategoryDetail } from "../services/publicApi.ts";
import type {
  BookingType,
  GuestBooking,
  PublicCategoryDetail,
  PublicCategoryOption,
} from "../types/api";
import {
  CATEGORY_UNAVAILABLE_NOTICE,
  computePackageBreakdownPreview,
  findMatchingPricingPackage,
  getConfiguredCategoryRateForBookingType,
  isCategoryOptionInPackageMode,
  isPublicCategoryOptionBookableWithPricing,
  validateAvailabilityInput,
  validateGuestAvailabilityInput,
  validateGuestCheckInLocal,
  type AvailabilityValidationResult,
} from "../utils/availability.ts";
import { DEFAULT_PHONE_COUNTRY } from "../utils/authValidation.ts";
import { formatInr } from "../utils/format.ts";
import {
  MAX_SPECIAL_REQUESTS_LENGTH,
  buildCategoryDetailsReturnState,
  buildCategoryDetailsUrl,
  buildCreatePublicCategoryBookingPayload,
  buildGuestCategoryBookingPayloadFingerprint,
  doGuestCategoryBookingPayloadFingerprintsMatch,
  formatGuestBookingApiError,
  generateGuestBookingIdempotencyKey,
  getStoredGuestCategoryBookingIdempotencyKey,
  isAmbiguousBookingSubmissionError,
  isRouteStateForCategory,
  parseCategoryBookingSearchParams,
  removeStoredGuestCategoryBookingIdempotencyKey,
  sanitizeDraftGuestForm,
  saveStoredGuestCategoryBookingIdempotencyKey,
  shouldPreserveBookingIdempotencyKeyOnError,
  validateGuestBookingDetails,
  type GuestBookingDetailsInput,
  type GuestBookingDraftRouteState,
  type GuestBookingFieldErrors,
  type GuestBookingStep,
  type GuestCategoryBookingScheduleSelection,
} from "../utils/guestBooking.ts";
import {
  saveGuestBookingTokenWithResult,
  type GuestTokenSaveResult,
} from "../utils/guestTokenStorage.ts";
import {
  formatBookingDateTime,
  formatBookingDuration,
  getBookingTypeLabel,
} from "../utils/operations.ts";
import { subscribePropertyMinuteRollover } from "../utils/propertyTime.ts";
import type { GuestBookingSubmissionResult } from "./GuestBookingPage.tsx";

function createInitialGuestForm(initialDraft?: GuestBookingDetailsInput): GuestBookingDetailsInput {
  return {
    fullName: initialDraft?.fullName ?? "",
    email: initialDraft?.email ?? "",
    phone: initialDraft?.phone ?? "",
    phoneCountry: initialDraft?.phoneCountry ?? DEFAULT_PHONE_COUNTRY,
    specialRequests: initialDraft?.specialRequests ?? "",
  };
}

function getRateSuffix(bookingType: BookingType): string {
  return bookingType === "hourly" ? "/ hr" : "/ day";
}

export interface CategoryBookingSubmissionParams {
  categoryId: number | null;
  selection: GuestCategoryBookingScheduleSelection | null;
  selectedOption: PublicCategoryOption | null;
  guestForm: GuestBookingDetailsInput;
  allowRecoveryReplay?: boolean;
  submittingRef: { current: boolean };
  isMountedRef?: { current: boolean };
  abortRef: { current: AbortController | null };
  idempotencyKeyRef?: { current: string | null };
  expectedPayloadFingerprintRef?: { current: string | null };
  hasEditedUncertainDetails?: boolean;
  idempotencyMismatch?: boolean;
  onSubmittingChange: (submitting: boolean) => void;
  onSubmitErrorChange: (error: string | null) => void;
  onFieldErrorsChange: (errors: GuestBookingFieldErrors) => void;
  onRecoveryModeChange?: (active: boolean) => void;
  onIdempotencyMismatchChange?: (mismatch: boolean) => void;
  onSubmitted: (result: GuestBookingSubmissionResult) => void;
  onNavigateConfirmation?: (booking: GuestBooking, tokenSaveResult: GuestTokenSaveResult) => void;
  createBookingFn?: typeof createPublicGuestBooking;
  generateIdempotencyKeyFn?: typeof generateGuestBookingIdempotencyKey;
}

export async function executeCategoryBookingSubmission({
  categoryId,
  selection,
  selectedOption,
  guestForm,
  allowRecoveryReplay = false,
  submittingRef,
  isMountedRef,
  abortRef,
  idempotencyKeyRef,
  expectedPayloadFingerprintRef,
  hasEditedUncertainDetails = false,
  idempotencyMismatch = false,
  onSubmittingChange,
  onSubmitErrorChange,
  onFieldErrorsChange,
  onRecoveryModeChange,
  onIdempotencyMismatchChange,
  onSubmitted,
  onNavigateConfirmation,
  createBookingFn = createPublicGuestBooking,
  generateIdempotencyKeyFn = generateGuestBookingIdempotencyKey,
}: CategoryBookingSubmissionParams): Promise<GuestBookingSubmissionResult | null> {
  if (submittingRef.current) {
    return null;
  }
  if (!selectedOption || !selection || categoryId === null) {
    return null;
  }

  const effectiveKey =
    idempotencyKeyRef?.current ??
    getStoredGuestCategoryBookingIdempotencyKey(categoryId, selection) ??
    generateIdempotencyKeyFn();
  if (idempotencyKeyRef) {
    idempotencyKeyRef.current = effectiveKey;
  }
  const hasExistingRecoveryKey =
    Boolean(getStoredGuestCategoryBookingIdempotencyKey(categoryId, selection)) ||
    allowRecoveryReplay;

  if (hasEditedUncertainDetails || idempotencyMismatch) {
    onSubmitErrorChange(
      "Your previous pending booking attempt in this browser tab used different guest details. Restore those original details or start a new booking attempt before submitting."
    );
    return null;
  }

  if (
    expectedPayloadFingerprintRef?.current &&
    !doGuestCategoryBookingPayloadFingerprintsMatch(expectedPayloadFingerprintRef.current, {
      option: selectedOption,
      schedule: selection,
      guest: guestForm,
    })
  ) {
    onIdempotencyMismatchChange?.(true);
    onSubmitErrorChange(
      "Your previous pending booking attempt in this browser tab used different guest details. Restore those original details or start a new booking attempt before submitting."
    );
    return null;
  }

  const buildResult = buildCreatePublicCategoryBookingPayload({
    option: selectedOption,
    schedule: selection,
    guest: guestForm,
    allowRecoveryWithoutEstimate: hasExistingRecoveryKey,
  });
  if (!buildResult.ok) {
    if (buildResult.fieldErrors) {
      onFieldErrorsChange(buildResult.fieldErrors);
    }
    onSubmitErrorChange(buildResult.error);
    return null;
  }

  const safeUpdateState = (fn: () => void) => {
    if (!isMountedRef || isMountedRef.current) {
      fn();
    }
  };

  submittingRef.current = true;
  safeUpdateState(() => {
    onSubmittingChange(true);
    onSubmitErrorChange(null);
  });

  if (expectedPayloadFingerprintRef && !expectedPayloadFingerprintRef.current) {
    expectedPayloadFingerprintRef.current = buildGuestCategoryBookingPayloadFingerprint({
      option: selectedOption,
      schedule: selection,
      guest: guestForm,
    });
  }
  saveStoredGuestCategoryBookingIdempotencyKey(categoryId, selection, effectiveKey);

  abortRef.current?.abort();
  const controller = new AbortController();
  abortRef.current = controller;

  let postDispatched = false;
  try {
    postDispatched = true;
    const response = await createBookingFn(buildResult.payload, {
      signal: controller.signal,
      idempotencyKey: effectiveKey,
    });
    if (controller.signal.aborted) {
      if (idempotencyKeyRef) {
        idempotencyKeyRef.current = effectiveKey;
      }
      saveStoredGuestCategoryBookingIdempotencyKey(categoryId, selection, effectiveKey);
      safeUpdateState(() => {
        onRecoveryModeChange?.(true);
        onSubmitErrorChange(
          "Your booking request may still have reached the server before it was interrupted. Click Confirm Booking again with the same details to safely confirm or recover it without creating a duplicate."
        );
      });
      return null;
    }

    const tokenSaveResult = saveGuestBookingTokenWithResult(
      response.booking.booking_reference,
      response.guest_token,
      response.guest_token_expires_at
    );
    removeStoredGuestCategoryBookingIdempotencyKey(categoryId, selection);
    if (idempotencyKeyRef) {
      idempotencyKeyRef.current = null;
    }
    if (expectedPayloadFingerprintRef) {
      expectedPayloadFingerprintRef.current = null;
    }

    const result: GuestBookingSubmissionResult = {
      booking: response.booking,
      tokenSaved: tokenSaveResult.persistedToSessionStorage,
      tokenRetainedInMemory: tokenSaveResult.retainedInMemory,
    };

    if (isMountedRef && !isMountedRef.current) {
      return result;
    }

    onRecoveryModeChange?.(false);
    onIdempotencyMismatchChange?.(false);
    onSubmitted(result);
    if (onNavigateConfirmation) {
      onNavigateConfirmation(response.booking, tokenSaveResult);
    }
    return result;
  } catch (err) {
    const keepKey = shouldPreserveBookingIdempotencyKeyOnError(err, postDispatched);
    if (keepKey) {
      saveStoredGuestCategoryBookingIdempotencyKey(categoryId, selection, effectiveKey);
      if (idempotencyKeyRef) {
        idempotencyKeyRef.current = effectiveKey;
      }
    } else {
      removeStoredGuestCategoryBookingIdempotencyKey(categoryId, selection);
      if (idempotencyKeyRef) {
        idempotencyKeyRef.current = null;
      }
      if (expectedPayloadFingerprintRef) {
        expectedPayloadFingerprintRef.current = null;
      }
    }

    if (err instanceof DOMException && err.name === "AbortError") {
      if (postDispatched && keepKey) {
        safeUpdateState(() => {
          onRecoveryModeChange?.(true);
          onSubmitErrorChange(
            "Your booking request may still have reached the server before the connection was interrupted. Click Confirm Booking again with the same details to safely confirm or recover it without creating duplicates."
          );
        });
      }
      return null;
    }

    if (err instanceof ApiError && err.code === "idempotency_payload_mismatch") {
      safeUpdateState(() => {
        onRecoveryModeChange?.(true);
        onIdempotencyMismatchChange?.(true);
        onSubmitErrorChange(formatGuestBookingApiError(err));
      });
      return null;
    }

    if (isAmbiguousBookingSubmissionError(err, postDispatched)) {
      safeUpdateState(() => {
        onRecoveryModeChange?.(true);
        onSubmitErrorChange(
          "We could not confirm whether your booking completed because of a network or timeout interruption. Click Confirm Booking again with the exact same details to safely recover or complete it without creating duplicates."
        );
      });
      return null;
    }

    safeUpdateState(() => {
      onRecoveryModeChange?.(keepKey);
      onSubmitErrorChange(formatGuestBookingApiError(err));
    });
    return null;
  } finally {
    submittingRef.current = false;
    safeUpdateState(() => {
      onSubmittingChange(false);
    });
  }
}

export interface CategoryGuestBookingPageViewProps {
  categoryId: number | null;
  categoryDetailsUrl: string;
  backToCategoriesUrl: string;
  loading: boolean;
  loadError: string | null;
  onRetryLoad?: () => void;
  selection: GuestCategoryBookingScheduleSelection | null;
  availabilityValidation: AvailabilityValidationResult | null;
  category: PublicCategoryDetail | null;
  selectedOption: PublicCategoryOption | null;
  step: GuestBookingStep;
  guestForm: GuestBookingDetailsInput;
  fieldErrors: GuestBookingFieldErrors;
  checkInExpiredError?: string | null;
  isRecoveryMode?: boolean;
  hasEditedUncertainDetails?: boolean;
  idempotencyMismatch?: boolean;
  onStartNewBookingAttempt?: () => void;
  submitError: string | null;
  submitting: boolean;
  onGuestFieldChange: <K extends keyof GuestBookingDetailsInput>(
    field: K,
    value: string
  ) => void;
  onProceedToReview: (event: FormEvent<HTMLFormElement>) => void;
  onBackToDetails: () => void;
  onConfirmBooking: () => void;
}

export function CategoryGuestBookingPageView({
  categoryId,
  categoryDetailsUrl,
  backToCategoriesUrl,
  loading,
  loadError,
  onRetryLoad,
  selection,
  availabilityValidation,
  category,
  selectedOption,
  step,
  guestForm,
  fieldErrors,
  checkInExpiredError = null,
  isRecoveryMode = false,
  hasEditedUncertainDetails = false,
  idempotencyMismatch = false,
  onStartNewBookingAttempt,
  submitError,
  submitting,
  onGuestFieldChange,
  onProceedToReview,
  onBackToDetails,
  onConfirmBooking,
}: CategoryGuestBookingPageViewProps) {
  const categoryDetailsReturnState =
    categoryId !== null && selection !== null
      ? buildCategoryDetailsReturnState({
          categoryId,
          backTo: backToCategoriesUrl,
          guestForm,
          schedule: selection,
        })
      : undefined;

  if (categoryId === null || !selection) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <EmptyState
            icon={<CalendarClock size={24} />}
            title="Select stay dates and a room category first"
            message="Please choose a branch, room category, and stay duration before entering guest details."
            action={
              <ButtonLink to="/categories" variant="primary">
                Browse Room Categories
              </ButtonLink>
            }
          />
        </div>
      </section>
    );
  }

  if (loading) {
    return (
      <section className="section">
        <div className="container">
          <LoadingState label="Verifying category availability and rates..." />
        </div>
      </section>
    );
  }

  if (loadError || !category || !selectedOption) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <ErrorState
            title="Unable to start guest booking"
            message={loadError ?? "We could not load this room category for booking."}
            onRetry={onRetryLoad}
          />
          <div className="detail-back-row" style={{ marginTop: "16px" }}>
            <ButtonLink to={backToCategoriesUrl} variant="secondary" size="sm">
              <ArrowLeft size={16} aria-hidden="true" />
              Back to Categories
            </ButtonLink>
          </div>
        </div>
      </section>
    );
  }

  if (!availabilityValidation || !availabilityValidation.ok) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <ErrorState
            title="Stay selection requires adjustment"
            message={
              availabilityValidation && !availabilityValidation.ok
                ? availabilityValidation.error
                : "Please verify your check-in date, duration, and guest count on the category page."
            }
          />
          <div className="detail-back-row" style={{ marginTop: "16px" }}>
            <ButtonLink
              to={categoryDetailsUrl}
              state={categoryDetailsReturnState}
              variant="primary"
              size="sm"
            >
              <ArrowLeft size={16} aria-hidden="true" />
              Adjust Dates on Category Details
            </ButtonLink>
          </div>
        </div>
      </section>
    );
  }

  const bookingType = selection.bookingType;
  const isPackageMode = isCategoryOptionInPackageMode(selectedOption);
  const totalRequestedHours =
    bookingType === "full_day"
      ? availabilityValidation.durationUnits * 24
      : availabilityValidation.durationUnits;
  const matchedPackage = isPackageMode
    ? findMatchingPricingPackage(selectedOption, totalRequestedHours, selection.checkInLocal)
    : null;
  const pkgBreakdown = computePackageBreakdownPreview(
    matchedPackage,
    availabilityValidation.guestCount
  );
  const configuredRate = getConfiguredCategoryRateForBookingType(selectedOption, bookingType);
  const pricingValid = isRecoveryMode
    ? Boolean(
        matchedPackage ||
          (isPackageMode &&
            selectedOption.is_price_configured &&
            (selectedOption.pricing_packages?.length ?? 0) > 0) ||
          configuredRate !== null
      )
    : isPublicCategoryOptionBookableWithPricing(selectedOption, bookingType);
  const effectiveCheckInExpiredError = isRecoveryMode ? null : checkInExpiredError;
  const submissionBlockedByMismatch = Boolean(hasEditedUncertainDetails || idempotencyMismatch);
  const specialRequestsLength = (guestForm.specialRequests ?? "").length;
  const estimatedTotal =
    selectedOption.estimated_total ??
    (isPackageMode
      ? pkgBreakdown?.totalAmount ?? null
      : configuredRate !== null
        ? Math.round(configuredRate * availabilityValidation.durationUnits * 100) / 100
        : null);

  return (
    <section className="section">
      <div className="container booking-flow-container">
        <div className="detail-back-row">
          {submitting ? (
            <Button type="button" variant="ghost" size="sm" disabled>
              <ArrowLeft size={16} aria-hidden="true" />
              Back to {category.name}
            </Button>
          ) : (
            <ButtonLink
              to={categoryDetailsUrl}
              state={categoryDetailsReturnState}
              variant="ghost"
              size="sm"
            >
              <ArrowLeft size={16} aria-hidden="true" />
              Back to {category.name}
            </ButtonLink>
          )}
        </div>

        <div className="section-header" style={{ marginBottom: "24px" }}>
          <span className="eyebrow">Guest Reservation</span>
          <h1>{step === "details" ? "Enter Guest Details" : "Review & Confirm Booking"}</h1>
          <p style={{ maxWidth: "66ch" }}>
            {step === "details"
              ? "Complete your contact details below to confirm your reservation. A room in your selected category will be automatically assigned."
              : "Verify every category, schedule, rate, and contact detail below before confirming your reservation."}
          </p>
        </div>

        <div className="booking-stepper" aria-label="Booking progress">
          <span
            className={`booking-step-pill ${
              step === "details" ? "booking-step-active" : "booking-step-done"
            }`}
          >
            1. Guest Details
          </span>
          <span
            className={`booking-step-pill ${
              step === "review" ? "booking-step-active" : "booking-step-pending"
            }`}
          >
            2. Review Booking
          </span>
          <span className="booking-step-pill booking-step-pending">3. Booking Confirmation</span>
        </div>

        {isRecoveryMode && !submissionBlockedByMismatch ? (
          <div
            id="booking-recovery-banner"
            className="avail-banner avail-banner-warning"
            role="status"
            style={{ marginBottom: "20px" }}
          >
            <div className="avail-banner-title">
              <ShieldCheck size={18} aria-hidden="true" />
              Pending Booking Recovery Active
            </div>
            <p>
              A previous booking submission for this schedule did not receive final confirmation.
              Submit the exact same guest details to safely confirm or recover your reservation
              without creating duplicates.
            </p>
            {onStartNewBookingAttempt && !submitting ? (
              <div className="avail-cta-row">
                <Button type="button" variant="ghost" size="sm" onClick={onStartNewBookingAttempt}>
                  Start New Booking Attempt
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {submissionBlockedByMismatch ? (
          <div
            id="booking-idempotency-mismatch-banner"
            className="avail-banner avail-banner-error"
            role="alert"
            style={{ marginBottom: "20px" }}
          >
            <div className="avail-banner-title">
              <XCircle size={18} aria-hidden="true" />
              Edited details do not match your previous pending attempt
            </div>
            <p>
              Your previous pending booking attempt in this browser tab used different guest details.
              Restore those details to recover that reservation, or start a new booking attempt.
            </p>
            {onStartNewBookingAttempt && !submitting ? (
              <div className="avail-cta-row">
                <Button type="button" variant="primary" size="sm" onClick={onStartNewBookingAttempt}>
                  Start New Booking Attempt
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {!effectiveCheckInExpiredError && !selectedOption.is_price_configured ? (
          <div className="avail-banner avail-banner-warning" role="alert" style={{ marginBottom: "20px" }}>
            <div className="avail-banner-title">
              <XCircle size={18} aria-hidden="true" />
              Price not configured
            </div>
            <p>Online booking cannot proceed because this category does not have a valid configured price.</p>
          </div>
        ) : !effectiveCheckInExpiredError && selectedOption.available_rooms_count < 1 && !isRecoveryMode ? (
          <div className="avail-banner avail-banner-warning" role="alert" style={{ marginBottom: "20px" }}>
            <div className="avail-banner-title">
              <XCircle size={18} aria-hidden="true" />
              {CATEGORY_UNAVAILABLE_NOTICE}
            </div>
          </div>
        ) : null}

        {effectiveCheckInExpiredError ? (
          <div
            id="check-in-rollover-error"
            className="avail-banner avail-banner-error"
            role="alert"
            style={{ marginBottom: "20px" }}
          >
            <div className="avail-banner-title">
              <XCircle size={18} aria-hidden="true" />
              Selected check-in time is no longer valid
            </div>
            <p>{effectiveCheckInExpiredError}</p>
            {!submitting ? (
              <div className="avail-cta-row">
                <ButtonLink
                  to={categoryDetailsUrl}
                  state={categoryDetailsReturnState}
                  variant="primary"
                  size="sm"
                >
                  Change Time Slot
                </ButtonLink>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="detail-layout">
          <div className="detail-main-col">
            {step === "details" ? (
              <Card>
                <CardBody className="detail-card-body">
                  <div className="avail-header">
                    <UserCheck size={20} className="avail-header-icon" aria-hidden="true" />
                    <h2>Guest Contact Information</h2>
                  </div>
                  <p className="rate-subtext">
                    No registration or password required. Your booking confirmation will use these
                    contact details.
                  </p>

                  {submitError ? (
                    <div className="avail-banner avail-banner-error" role="alert">
                      {submitError}
                    </div>
                  ) : null}

                  <form onSubmit={onProceedToReview} className="avail-form" noValidate>
                    <div className="field-group">
                      <label htmlFor="guest-full-name" className="field-label">
                        Full name
                      </label>
                      <input
                        id="guest-full-name"
                        name="fullName"
                        type="text"
                        autoComplete="name"
                        maxLength={120}
                        className="input"
                        placeholder="e.g. Asha Rao"
                        value={guestForm.fullName}
                        onChange={(e) => onGuestFieldChange("fullName", e.target.value)}
                        aria-invalid={Boolean(fieldErrors.fullName)}
                        disabled={submitting}
                        required
                      />
                      {fieldErrors.fullName ? (
                        <p className="booking-field-error" role="alert">
                          {fieldErrors.fullName}
                        </p>
                      ) : null}
                    </div>

                    <div className="field-group">
                      <label htmlFor="guest-phone" className="field-label">
                        Phone number
                      </label>
                      <PhoneNumberField
                        id="guest-phone"
                        countrySelectId="guest-phone-country"
                        name="phone"
                        phone={guestForm.phone}
                        phoneCountry={guestForm.phoneCountry ?? DEFAULT_PHONE_COUNTRY}
                        onPhoneChange={(value) => onGuestFieldChange("phone", value)}
                        onCountryChange={(country) => onGuestFieldChange("phoneCountry", country)}
                        error={fieldErrors.phone}
                        errorId="guest-phone-error"
                        disabled={submitting}
                        required
                      />
                      <p className="field-hint">
                        Select your country code (defaults to India +91) and enter a valid phone number.
                      </p>
                      {fieldErrors.phone ? (
                        <p id="guest-phone-error" className="booking-field-error" role="alert">
                          {fieldErrors.phone}
                        </p>
                      ) : null}
                    </div>

                    <div className="field-group">
                      <label htmlFor="guest-email" className="field-label">
                        Email address
                      </label>
                      <input
                        id="guest-email"
                        name="email"
                        type="email"
                        autoComplete="email"
                        maxLength={255}
                        className="input"
                        placeholder="e.g. asha@example.com"
                        value={guestForm.email}
                        onChange={(e) => onGuestFieldChange("email", e.target.value)}
                        aria-invalid={Boolean(fieldErrors.email)}
                        disabled={submitting}
                        required
                      />
                      {fieldErrors.email ? (
                        <p className="booking-field-error" role="alert">
                          {fieldErrors.email}
                        </p>
                      ) : null}
                    </div>

                    <div className="field-group">
                      <div className="booking-label-row">
                        <label htmlFor="guest-special-requests" className="field-label">
                          Special requests (optional)
                        </label>
                        <span className="rate-subtext">
                          {specialRequestsLength}/{MAX_SPECIAL_REQUESTS_LENGTH}
                        </span>
                      </div>
                      <textarea
                        id="guest-special-requests"
                        name="specialRequests"
                        rows={3}
                        maxLength={MAX_SPECIAL_REQUESTS_LENGTH}
                        className="input booking-textarea"
                        placeholder="Optional arrival notes or preferences..."
                        value={guestForm.specialRequests ?? ""}
                        onChange={(e) => onGuestFieldChange("specialRequests", e.target.value)}
                        disabled={submitting}
                      />
                      {fieldErrors.specialRequests ? (
                        <p className="booking-field-error" role="alert">
                          {fieldErrors.specialRequests}
                        </p>
                      ) : null}
                    </div>

                    <div className="booking-actions-row">
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={
                          submitting ||
                          !pricingValid ||
                          Boolean(effectiveCheckInExpiredError) ||
                          (!isRecoveryMode && !selectedOption.is_bookable)
                        }
                      >
                        Review Booking
                        <ArrowRight size={16} aria-hidden="true" />
                      </Button>
                    </div>
                  </form>
                </CardBody>
              </Card>
            ) : (
              <Card>
                <CardBody className="detail-card-body">
                  <div className="avail-header">
                    <ClipboardCheck size={20} className="avail-header-icon" aria-hidden="true" />
                    <h2>Review Reservation Summary</h2>
                  </div>

                  {submitError ? (
                    <div className="avail-banner avail-banner-error" role="alert">
                      <div>{submitError}</div>
                      {!isRecoveryMode && !submitting ? (
                        <div className="avail-cta-row">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={onBackToDetails}
                          >
                            Edit Guest Details
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="booking-review-grid">
                    <div className="booking-review-item">
                      <span className="field-label">Branch &amp; Category</span>
                      <strong>
                        {category.name}
                        {selectedOption.ac_label ? ` · ${selectedOption.ac_label}` : ""}
                      </strong>
                      {category.branch ? (
                        <span className="rate-subtext">
                          <MapPin size={13} aria-hidden="true" /> {category.branch.name},{" "}
                          {category.branch.city}
                        </span>
                      ) : null}
                      <span className="rate-subtext">
                        Automatic room allocation within category upon confirmation
                      </span>
                    </div>

                    <div className="booking-review-item">
                      <span className="field-label">Stay Schedule (IST)</span>
                      <strong>
                        {getBookingTypeLabel(bookingType)} &middot;{" "}
                        {formatBookingDuration(bookingType, availabilityValidation.durationUnits)} &middot;{" "}
                        {availabilityValidation.guestCount} guest
                        {availabilityValidation.guestCount === 1 ? "" : "s"}
                      </strong>
                      <span className="rate-subtext">
                        {formatBookingDateTime(availabilityValidation.checkInIso)} &rarr;{" "}
                        {formatBookingDateTime(availabilityValidation.checkOutIso)}
                      </span>
                    </div>

                    <div className="booking-review-item">
                      <span className="field-label">Guest Contact Details</span>
                      <strong>{guestForm.fullName.trim()}</strong>
                      <span className="rate-subtext">
                        {guestForm.email.trim()} &middot; {guestForm.phone.trim()}
                      </span>
                    </div>

                    <div className="booking-review-item">
                      <span className="field-label">Special Requests</span>
                      <strong>{guestForm.specialRequests?.trim() || "None provided"}</strong>
                    </div>
                  </div>

                  <div className="pricing-tile">
                    <div className="field-label">Total Booking Amount (INR)</div>
                    <div className="room-rate-value" style={{ fontSize: "1.35rem" }}>
                      {estimatedTotal !== null ? formatInr(estimatedTotal) : "Price not configured"}
                    </div>
                    {isPackageMode && matchedPackage ? (
                      <div className="rate-subtext">
                        {matchedPackage.is_special &&
                        matchedPackage.standard_package_price !== undefined &&
                        matchedPackage.standard_package_price > matchedPackage.package_price ? (
                          <>
                            Standard ({matchedPackage.duration_hours}h):{" "}
                            {formatInr(matchedPackage.standard_package_price)} &middot; Offer (
                            {matchedPackage.special_name ?? "Weekday Offer"}):{" "}
                            {formatInr(matchedPackage.package_price)}
                          </>
                        ) : (
                          <>
                            Package ({matchedPackage.duration_hours}h):{" "}
                            {formatInr(matchedPackage.package_price)}
                          </>
                        )}
                        {matchedPackage.extra_person_count > 0
                          ? ` + ${matchedPackage.extra_person_count} extra guest(s): ${formatInr(
                              matchedPackage.extra_person_fee_total
                            )}`
                          : ""}
                        {matchedPackage.special_inclusions
                          ? ` · ${matchedPackage.special_inclusions}`
                          : ""}
                      </div>
                    ) : configuredRate !== null ? (
                      <div className="rate-subtext">
                        {availabilityValidation.durationUnits} × {formatInr(configuredRate)}{" "}
                        {getRateSuffix(bookingType)}
                      </div>
                    ) : null}
                  </div>

                  <div className="booking-actions-row">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={onBackToDetails}
                      disabled={submitting}
                    >
                      <ArrowLeft size={16} aria-hidden="true" />
                      Edit Guest Details
                    </Button>
                    <Button
                      type="button"
                      variant="gold"
                      onClick={onConfirmBooking}
                      disabled={
                        submitting ||
                        !pricingValid ||
                        Boolean(effectiveCheckInExpiredError) ||
                        submissionBlockedByMismatch
                      }
                    >
                      {submitting ? "Preparing Payment..." : "Confirm & Proceed to Payment"}
                      <CheckCircle2 size={16} aria-hidden="true" />
                    </Button>
                  </div>
                </CardBody>
              </Card>
            )}
          </div>

          <aside>
            <Card className="avail-card">
              <CardBody className="detail-card-body">
                <div className="detail-badges-row">
                  <span className="badge badge-gold">{category.name}</span>
                  {selectedOption.ac_label ? (
                    <span
                      className={`badge ${selectedOption.is_ac ? "badge-ac" : "badge-non-ac"}`}
                    >
                      {selectedOption.is_ac ? (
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
                  ) : null}
                </div>

                <div>
                  <h2 style={{ fontSize: "1.25rem" }}>
                    {category.name}
                    {selectedOption.ac_label ? ` · ${selectedOption.ac_label}` : ""}
                  </h2>
                  {category.branch ? (
                    <p className="rate-subtext" style={{ marginTop: "4px" }}>
                      {category.branch.name} &middot; {category.branch.city}
                    </p>
                  ) : null}
                </div>

                <div className="booking-summary-list">
                  <div className="booking-summary-row">
                    <span>Available rooms</span>
                    <strong>{selectedOption.available_rooms_count}</strong>
                  </div>
                  <div className="booking-summary-row">
                    <span>Check-in (IST)</span>
                    <strong>{formatBookingDateTime(availabilityValidation.checkInIso)}</strong>
                  </div>
                  <div className="booking-summary-row">
                    <span>Check-out (IST)</span>
                    <strong>{formatBookingDateTime(availabilityValidation.checkOutIso)}</strong>
                  </div>
                  <div className="booking-summary-row">
                    <span>Duration</span>
                    <strong>
                      {formatBookingDuration(bookingType, availabilityValidation.durationUnits)}
                    </strong>
                  </div>
                  <div className="booking-summary-row">
                    <span>Guests</span>
                    <strong>
                      <Users size={13} aria-hidden="true" /> {availabilityValidation.guestCount}
                    </strong>
                  </div>
                  <div className="booking-summary-row">
                    <span>{isPackageMode ? "Package Rate" : "Hourly / unit rate"}</span>
                    <strong>
                      {isPackageMode && matchedPackage
                        ? `${formatInr(matchedPackage.package_price)} (${matchedPackage.duration_hours}h)`
                        : configuredRate !== null
                          ? `${formatInr(configuredRate)} ${getRateSuffix(bookingType)}`
                          : "Price not configured"}
                    </strong>
                  </div>
                  {isPackageMode && matchedPackage && matchedPackage.extra_person_count > 0 ? (
                    <div className="booking-summary-row">
                      <span>Extra guest fee ({matchedPackage.extra_person_count})</span>
                      <strong>{formatInr(matchedPackage.extra_person_fee_total)}</strong>
                    </div>
                  ) : null}
                  <div className="booking-summary-row booking-summary-total">
                    <span>Total Amount (INR)</span>
                    <strong>
                      {estimatedTotal !== null ? formatInr(estimatedTotal) : "Price not configured"}
                    </strong>
                  </div>
                </div>
              </CardBody>
            </Card>
          </aside>
        </div>
      </div>
    </section>
  );
}

export function CategoryGuestBookingPage() {
  const { categoryId: rawCatId } = useParams<{ categoryId: string }>();
  const location = useLocation();
  const navigate = useNavigate();

  const categoryId = rawCatId && /^\d+$/.test(rawCatId) ? Number(rawCatId) : null;
  const selection = useMemo(
    () => parseCategoryBookingSearchParams(location.search),
    [location.search]
  );
  const routeState = (location.state as GuestBookingDraftRouteState | null) ?? null;
  const routeSelectionKey = selection
    ? `${categoryId ?? "none"}|${String(selection.isAc)}|${selection.bookingType}|${selection.checkInLocal}|${selection.checkOutLocal}|${selection.guestCountInput}`
    : `${categoryId ?? "none"}|invalid`;

  const restoredDraftGuest = isRouteStateForCategory(routeState, categoryId, selection)
    ? sanitizeDraftGuestForm(routeState?.draftGuestForm)
    : undefined;

  const [loading, setLoading] = useState(Boolean(categoryId !== null && selection));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [category, setCategory] = useState<PublicCategoryDetail | null>(null);
  const [selectedOption, setSelectedOption] = useState<PublicCategoryOption | null>(null);
  const [step, setStep] = useState<GuestBookingStep>("details");
  const [guestForm, setGuestForm] = useState<GuestBookingDetailsInput>(() =>
    createInitialGuestForm(restoredDraftGuest)
  );
  const [fieldErrors, setFieldErrors] = useState<GuestBookingFieldErrors>({});
  const [checkInExpiredError, setCheckInExpiredError] = useState<string | null>(() =>
    selection?.checkInLocal ? validateGuestCheckInLocal(selection.checkInLocal) : null
  );
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [isRecoveryMode, setIsRecoveryMode] = useState<boolean>(() =>
    Boolean(getStoredGuestCategoryBookingIdempotencyKey(categoryId, selection))
  );
  const [hasEditedUncertainDetails, setHasEditedUncertainDetails] = useState(false);
  const [idempotencyMismatch, setIdempotencyMismatch] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const loadAbortRef = useRef<AbortController | null>(null);
  const submitAbortRef = useRef<AbortController | null>(null);
  const submittingRef = useRef(false);
  const isMountedRef = useRef(true);
  const idempotencyKeyRef = useRef<string | null>(
    getStoredGuestCategoryBookingIdempotencyKey(categoryId, selection)
  );
  const expectedPayloadFingerprintRef = useRef<string | null>(null);
  const previousRouteKeyRef = useRef(routeSelectionKey);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      loadAbortRef.current?.abort();
      submitAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (previousRouteKeyRef.current === routeSelectionKey) {
      return;
    }
    previousRouteKeyRef.current = routeSelectionKey;
    loadAbortRef.current?.abort();
    submitAbortRef.current?.abort();
    submittingRef.current = false;
    setStep("details");
    setSubmitError(null);
    setFieldErrors({});
    setSubmitting(false);
    setCategory(null);
    setSelectedOption(null);
    setHasEditedUncertainDetails(false);
    setIdempotencyMismatch(false);
    expectedPayloadFingerprintRef.current = null;
    idempotencyKeyRef.current = getStoredGuestCategoryBookingIdempotencyKey(categoryId, selection);
    setIsRecoveryMode(Boolean(idempotencyKeyRef.current));
    setGuestForm(createInitialGuestForm(restoredDraftGuest));
  }, [
    categoryId,
    restoredDraftGuest?.email,
    restoredDraftGuest?.fullName,
    restoredDraftGuest?.phone,
    restoredDraftGuest?.phoneCountry,
    restoredDraftGuest?.specialRequests,
    routeSelectionKey,
    selection,
  ]);

  useEffect(() => {
    if (!selection?.checkInLocal) {
      setCheckInExpiredError(null);
      return;
    }
    setCheckInExpiredError(validateGuestCheckInLocal(selection.checkInLocal));
    return subscribePropertyMinuteRollover({
      onMinuteChange: (_next, nowMs) => {
        setCheckInExpiredError(validateGuestCheckInLocal(selection.checkInLocal, nowMs));
      },
    });
  }, [selection?.checkInLocal]);

  const loadCategoryForBooking = useCallback(async () => {
    if (categoryId === null || !selection) {
      setLoading(false);
      return;
    }

    const existingRecoveryKey =
      idempotencyKeyRef.current ??
      getStoredGuestCategoryBookingIdempotencyKey(categoryId, selection);
    const availCheck = existingRecoveryKey
      ? validateAvailabilityInput({ ...selection, allowPastCheckIn: true })
      : validateGuestAvailabilityInput(selection);
    if (!availCheck.ok) {
      setLoading(false);
      setLoadError(availCheck.error);
      return;
    }

    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoading(true);
    setLoadError(null);

    try {
      const detail = await fetchPublicCategoryDetail(
        categoryId,
        {
          is_ac: selection.isAc,
          booking_type: selection.bookingType,
          check_in_at: availCheck.checkInIso,
          check_out_at: availCheck.checkOutIso,
          guest_count: availCheck.guestCount,
        },
        controller.signal
      );
      if (controller.signal.aborted || !isMountedRef.current) return;
      const matched =
        detail.variants.find((v) => v.is_ac === selection.isAc) ??
        detail.variants[0] ??
        null;
      setCategory(detail.category);
      setSelectedOption(matched);
    } catch (err) {
      if (controller.signal.aborted || !isMountedRef.current) return;
      setLoadError(formatGuestBookingApiError(err, "Could not load category booking details."));
    } finally {
      if (!controller.signal.aborted && isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [categoryId, selection]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void loadCategoryForBooking();
  }, [loadCategoryForBooking, reloadNonce]);

  const handleGuestFieldChange = useCallback(
    <K extends keyof GuestBookingDetailsInput>(field: K, value: string) => {
      setGuestForm((prev) => {
        const nextForm = { ...prev, [field]: value };
        if (expectedPayloadFingerprintRef.current && selectedOption && selection) {
          const matches = doGuestCategoryBookingPayloadFingerprintsMatch(
            expectedPayloadFingerprintRef.current,
            { option: selectedOption, schedule: selection, guest: nextForm }
          );
          setHasEditedUncertainDetails(!matches);
          if (matches) setIdempotencyMismatch(false);
        }
        return nextForm;
      });
      setFieldErrors((prev) => {
        if (!prev[field as keyof GuestBookingFieldErrors]) return prev;
        return { ...prev, [field]: undefined };
      });
      setSubmitError(null);
    },
    [selectedOption, selection]
  );

  const handleProceedToReview = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const res = validateGuestBookingDetails(guestForm);
    if (!res.ok) {
      setFieldErrors(res.fieldErrors);
      setSubmitError("Please correct the highlighted guest details.");
      return;
    }
    setFieldErrors({});
    setSubmitError(null);
    setStep("review");
  };

  const handleStartNewAttempt = useCallback(() => {
    if (categoryId !== null && selection) {
      removeStoredGuestCategoryBookingIdempotencyKey(categoryId, selection);
    }
    idempotencyKeyRef.current = null;
    expectedPayloadFingerprintRef.current = null;
    setIsRecoveryMode(false);
    setHasEditedUncertainDetails(false);
    setIdempotencyMismatch(false);
    setSubmitError(null);
  }, [categoryId, selection]);

  const handleConfirmBooking = useCallback(() => {
    void executeCategoryBookingSubmission({
      categoryId,
      selection,
      selectedOption,
      guestForm,
      allowRecoveryReplay: isRecoveryMode,
      submittingRef,
      isMountedRef,
      abortRef: submitAbortRef,
      idempotencyKeyRef,
      expectedPayloadFingerprintRef,
      hasEditedUncertainDetails,
      idempotencyMismatch,
      onSubmittingChange: setSubmitting,
      onSubmitErrorChange: setSubmitError,
      onFieldErrorsChange: setFieldErrors,
      onRecoveryModeChange: setIsRecoveryMode,
      onIdempotencyMismatchChange: setIdempotencyMismatch,
      onSubmitted: () => {},
      onNavigateConfirmation: (booking, tokenSaveResult) => {
        const ref = encodeURIComponent(booking.booking_reference);
        const targetPath =
          booking.payment_status === "paid"
            ? `/bookings/${ref}/confirmation`
            : `/bookings/${ref}/payment`;
        navigate(targetPath, {
          replace: true,
          state: {
            booking,
            tokenSaved: tokenSaveResult.persistedToSessionStorage,
            tokenRetainedInMemory: tokenSaveResult.retainedInMemory,
          },
        });
      },
    });
  }, [
    categoryId,
    guestForm,
    hasEditedUncertainDetails,
    idempotencyMismatch,
    isRecoveryMode,
    navigate,
    selectedOption,
    selection,
  ]);

  const categoryDetailsUrl =
    categoryId !== null
      ? buildCategoryDetailsUrl(categoryId, {
          isAc: selection?.isAc ?? null,
          bookingType: selection?.bookingType,
          checkInLocal: selection?.checkInLocal,
          checkOutLocal: selection?.checkOutLocal,
          guestCountInput: selection?.guestCountInput,
        })
      : "/categories";
  const backToCategoriesUrl =
    routeState?.backTo && routeState.backTo.startsWith("/categories")
      ? routeState.backTo
      : category?.branch_id
        ? `/categories?branch_id=${category.branch_id}`
        : "/categories";

  const availabilityValidation = selection
    ? validateAvailabilityInput({
        ...selection,
        minBookingHours: isRecoveryMode ? 1 : (selectedOption?.min_booking_hours ?? 1),
        maxOccupancy: selectedOption?.max_occupancy,
        allowPastCheckIn: isRecoveryMode,
      })
    : null;

  return (
    <CategoryGuestBookingPageView
      categoryId={categoryId}
      categoryDetailsUrl={categoryDetailsUrl}
      backToCategoriesUrl={backToCategoriesUrl}
      loading={loading}
      loadError={loadError}
      onRetryLoad={() => setReloadNonce((n) => n + 1)}
      selection={selection}
      availabilityValidation={availabilityValidation}
      category={category}
      selectedOption={selectedOption}
      step={step}
      guestForm={guestForm}
      fieldErrors={fieldErrors}
      checkInExpiredError={checkInExpiredError}
      isRecoveryMode={isRecoveryMode}
      hasEditedUncertainDetails={hasEditedUncertainDetails}
      idempotencyMismatch={idempotencyMismatch}
      onStartNewBookingAttempt={handleStartNewAttempt}
      submitError={submitError}
      submitting={submitting}
      onGuestFieldChange={handleGuestFieldChange}
      onProceedToReview={handleProceedToReview}
      onBackToDetails={() => setStep("details")}
      onConfirmBooking={handleConfirmBooking}
    />
  );
}
