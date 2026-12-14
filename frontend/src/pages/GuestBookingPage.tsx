import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Layers,
  MapPin,
  ShieldCheck,
  Snowflake,
  UserCheck,
  Users,
  Wind,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { Button, ButtonLink } from "../components/common/Button.tsx";
import { Card, CardBody } from "../components/common/Card.tsx";
import { PhoneNumberField } from "../components/common/PhoneNumberField.tsx";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback.tsx";
import { ApiError } from "../services/api.ts";
import {
  createPublicGuestBooking,
  fetchPublicAvailability,
  fetchPublicRoom,
} from "../services/publicApi.ts";
import type {
  BookingType,
  GuestBooking,
  PublicAvailabilityResponse,
  PublicAvailableRoom,
  PublicRoom,
} from "../types/api";
import {
  ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE,
  getConfiguredRateForBookingType,
  isPublicRoomBookableWithPricing,
  isPublicRoomOperationallyBookable,
  validateAvailabilityInput,
  validateGuestAvailabilityInput,
  validateGuestCheckInLocal,
  type AvailabilityValidationInput,
  type AvailabilityValidationResult,
} from "../utils/availability.ts";
import { formatInr } from "../utils/format.ts";
import {
  DEFAULT_PHONE_COUNTRY,
  validateContactPhone,
} from "../utils/authValidation.ts";
import {
  MAX_SPECIAL_REQUESTS_LENGTH,
  buildCreatePublicBookingPayload,
  buildGuestBookingPayloadFingerprint,
  buildRoomDetailsReturnState,
  doGuestBookingPayloadFingerprintsMatch,
  formatGuestBookingApiError,
  generateGuestBookingIdempotencyKey,
  getStoredGuestBookingIdempotencyKey,
  isAmbiguousBookingSubmissionError,
  isRouteStateForRoom,
  parseGuestBookingSearchParams,
  removeStoredGuestBookingIdempotencyKey,
  sanitizeDraftGuestForm,
  saveStoredGuestBookingIdempotencyKey,
  shouldPreserveBookingIdempotencyKeyOnError,
  validateGuestBookingDetails,
  type GuestBookingDetailsInput,
  type GuestBookingDraftRouteState,
  type GuestBookingFieldErrors,
  type GuestBookingScheduleSelection,
  type GuestBookingStep,
} from "../utils/guestBooking.ts";
import { subscribePropertyMinuteRollover } from "../utils/propertyTime.ts";
import {
  saveGuestBookingTokenWithResult,
  type GuestTokenSaveResult,
} from "../utils/guestTokenStorage.ts";
import {
  formatBookingDateTime,
  formatBookingDuration,
  getBookingStatusBadgeClass,
  getBookingStatusLabel,
  getBookingTypeLabel,
} from "../utils/operations.ts";

export interface GuestBookingSubmissionResult {
  booking: GuestBooking;
  tokenSaved: boolean;
  tokenRetainedInMemory: boolean;
}

/** Build the post-booking navigation target strictly toward booking confirmation without exposing tokens in URLs. */
export function getGuestBookingConfirmationNavigation(result: GuestBookingSubmissionResult) {
  return {
    to: `/bookings/${encodeURIComponent(result.booking.booking_reference)}/confirmation`,
    options: {
      replace: true as const,
      state: {
        booking: result.booking,
        tokenSaved: result.tokenSaved,
        tokenRetainedInMemory: result.tokenRetainedInMemory,
      },
    },
  };
}

export interface ExecuteGuestBookingSubmissionOptions {
  inFlightRef: { current: boolean };
  availableRoom: PublicAvailableRoom | null | undefined;
  room?: PublicRoom | null;
  schedule: AvailabilityValidationInput;
  guest: GuestBookingDetailsInput;
  idempotencyKey?: string | null;
  isRecoveryAttempt?: boolean;
  abortSignal?: AbortSignal;
  isActiveFn?: () => boolean;
  checkAvailabilityFn?: typeof fetchPublicAvailability;
  submitFn?: typeof createPublicGuestBooking;
  saveTokenFn?: (
    bookingReference: string,
    token: string,
    expiresAt: string
  ) => boolean | GuestTokenSaveResult;
  onBeforeDispatchPost?: (idempotencyKey: string, payloadFingerprint: string | null) => void;
  onUncertainSubmission?: (
    idempotencyKey: string,
    payloadFingerprint: string | null,
    errorMessage: string
  ) => void;
  onDefinitiveRejection?: (errorCode: string | null, shouldClearStoredKey: boolean) => void;
  onAvailabilityRefreshed?: (room: PublicAvailableRoom | null) => void;
  onSubmittingChange: (submitting: boolean) => void;
  onFieldErrors: (errors: GuestBookingFieldErrors) => void;
  onError: (message: string | null) => void;
  onSuccess: (result: GuestBookingSubmissionResult) => void;
}

function normalizeTokenSaveOutcome(
  rawOutcome: boolean | GuestTokenSaveResult
): GuestTokenSaveResult {
  if (typeof rawOutcome === "boolean") {
    return {
      retainedInMemory: rawOutcome,
      persistedToSessionStorage: rawOutcome,
    };
  }
  return rawOutcome;
}

async function fetchMatchedFreshRoom(
  checkAvailabilityFn: typeof fetchPublicAvailability,
  targetRoom: PublicAvailableRoom,
  schedule: AvailabilityValidationInput,
  availabilityCheck: Extract<AvailabilityValidationResult, { ok: true }>,
  signal?: AbortSignal
): Promise<{ ok: true; room: PublicAvailableRoom | null } | { ok: false; error: unknown; aborted?: boolean }> {
  try {
    const response: PublicAvailabilityResponse = await checkAvailabilityFn(
      {
        room_id: targetRoom.id,
        branch_id: targetRoom.branch_id,
        booking_type: schedule.bookingType,
        check_in_at: availabilityCheck.checkInIso,
        check_out_at: availabilityCheck.checkOutIso,
        guest_count: availabilityCheck.guestCount,
      },
      signal
    );
    if (!response || !Array.isArray(response.available_rooms)) {
      return {
        ok: false,
        error: new Error("Invalid availability response payload."),
      };
    }
    const matched =
      response.available_rooms.find(
        (candidate) =>
          candidate &&
          candidate.id === targetRoom.id &&
          candidate.branch_id === targetRoom.branch_id
      ) ?? null;
    return { ok: true, room: matched };
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      return { ok: false, error: err, aborted: true };
    }
    return { ok: false, error: err };
  }
}

export interface ExecuteGuestBookingLoadOptions {
  roomId: number | null;
  selection: GuestBookingScheduleSelection | null;
  allowRecoveryMode?: boolean;
  requestSeqRef: { current: number };
  abortRef: { current: AbortController | null };
  fetchRoomFn?: typeof fetchPublicRoom;
  fetchAvailabilityFn?: typeof fetchPublicAvailability;
  onRoomChange: (room: PublicRoom | null) => void;
  onMatchedAvailableRoomChange: (room: PublicAvailableRoom | null) => void;
  onAvailabilityValidationChange: (validation: AvailabilityValidationResult | null) => void;
  onLoadingChange: (loading: boolean) => void;
  onLoadErrorChange: (error: string | null) => void;
}

/**
 * Load room metadata and live availability for the active route selection with AbortController
 * cancellation and sequence guards so stale responses never overwrite newer route state.
 */
export async function executeGuestBookingLoad({
  roomId,
  selection,
  allowRecoveryMode = false,
  requestSeqRef,
  abortRef,
  fetchRoomFn = fetchPublicRoom,
  fetchAvailabilityFn = fetchPublicAvailability,
  onRoomChange,
  onMatchedAvailableRoomChange,
  onAvailabilityValidationChange,
  onLoadingChange,
  onLoadErrorChange,
}: ExecuteGuestBookingLoadOptions): Promise<boolean> {
  abortRef.current?.abort();
  const reqSeq = ++requestSeqRef.current;

  if (roomId === null || !selection) {
    abortRef.current = null;
    onRoomChange(null);
    onMatchedAvailableRoomChange(null);
    onAvailabilityValidationChange(null);
    onLoadErrorChange(null);
    onLoadingChange(false);
    return false;
  }

  const controller = new AbortController();
  abortRef.current = controller;

  onRoomChange(null);
  onMatchedAvailableRoomChange(null);
  onAvailabilityValidationChange(null);
  onLoadErrorChange(null);
  onLoadingChange(true);

  const isCurrent = () => !controller.signal.aborted && requestSeqRef.current === reqSeq;

  try {
    const fetchedRoom = await fetchRoomFn(roomId, controller.signal);
    if (!isCurrent()) {
      return false;
    }

    const validationInput: AvailabilityValidationInput = {
      bookingType: selection.bookingType,
      checkInLocal: selection.checkInLocal,
      checkOutLocal: selection.checkOutLocal,
      guestCountInput: selection.guestCountInput,
      minBookingHours:
        fetchedRoom.effective_min_booking_hours ?? fetchedRoom.category?.min_booking_hours ?? 1,
      maxOccupancy:
        fetchedRoom.effective_max_occupancy ?? fetchedRoom.category?.max_occupancy ?? undefined,
    };

    const validation = allowRecoveryMode
      ? validateAvailabilityInput({ ...validationInput, allowPastCheckIn: true })
      : validateGuestAvailabilityInput(validationInput);

    onRoomChange(fetchedRoom);
    onAvailabilityValidationChange(validation);

    if (!validation.ok) {
      onMatchedAvailableRoomChange(null);
      return false;
    }

    if (allowRecoveryMode || !isPublicRoomOperationallyBookable(fetchedRoom)) {
      onMatchedAvailableRoomChange(null);
      return true;
    }

    const avail = await fetchAvailabilityFn(
      {
        room_id: fetchedRoom.id,
        booking_type: selection.bookingType,
        check_in_at: validation.checkInIso,
        check_out_at: validation.checkOutIso,
        guest_count: validation.guestCount,
      },
      controller.signal
    );
    if (!isCurrent()) {
      return false;
    }
    const matched = avail.available_rooms.find((r) => r.id === fetchedRoom.id) ?? null;
    onMatchedAvailableRoomChange(matched);
    return true;
  } catch (err) {
    if (!isCurrent() || (err instanceof DOMException && err.name === "AbortError")) {
      return false;
    }
    onLoadErrorChange(formatGuestBookingApiError(err, "Unable to load room booking details."));
    return false;
  } finally {
    if (isCurrent()) {
      onLoadingChange(false);
    }
  }
}

/**
 * Shared duplicate-safe submission helper for Stage 5B.2C.3 & 5B.2D Phase 2C.2 booking creation.
 * Generates or reuses a UUID v4 Idempotency-Key header, skips the pre-POST availability GET when
 * replaying an uncertain submission, preserves inputs and keys on ambiguous errors, and suppresses
 * UI/navigation callbacks if the caller unmounted or switched routes.
 */
export async function executeGuestBookingSubmission({
  inFlightRef,
  availableRoom,
  room = null,
  schedule,
  guest,
  idempotencyKey = null,
  isRecoveryAttempt = false,
  abortSignal,
  isActiveFn = () => true,
  checkAvailabilityFn = fetchPublicAvailability,
  submitFn = createPublicGuestBooking,
  saveTokenFn = saveGuestBookingTokenWithResult,
  onBeforeDispatchPost,
  onUncertainSubmission,
  onDefinitiveRejection,
  onAvailabilityRefreshed,
  onSubmittingChange,
  onFieldErrors,
  onError,
  onSuccess,
}: ExecuteGuestBookingSubmissionOptions): Promise<boolean> {
  if (inFlightRef.current || abortSignal?.aborted || !isActiveFn()) {
    return false;
  }

  const operationalTarget = room ?? availableRoom;
  if (!isRecoveryAttempt && operationalTarget && !isPublicRoomOperationallyBookable(operationalTarget)) {
    if (isActiveFn()) {
      onError(ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE);
    }
    return false;
  }

  const targetRoomForInitialBuild = isRecoveryAttempt ? (availableRoom ?? room) : availableRoom;
  const initialBuild = buildCreatePublicBookingPayload({
    room: targetRoomForInitialBuild,
    schedule,
    guest,
    allowRecoveryWithoutEstimate: isRecoveryAttempt,
  });

  if (!initialBuild.ok || !targetRoomForInitialBuild) {
    if (isActiveFn()) {
      onFieldErrors((!initialBuild.ok && initialBuild.fieldErrors) || {});
      onError(
        !initialBuild.ok
          ? initialBuild.error
          : "Room selection is missing. Please verify availability first."
      );
    }
    return false;
  }

  const availabilityCheck = isRecoveryAttempt
    ? validateAvailabilityInput({ ...schedule, allowPastCheckIn: true })
    : validateGuestAvailabilityInput(schedule);
  if (!availabilityCheck.ok) {
    if (isActiveFn()) {
      onError(availabilityCheck.error);
    }
    return false;
  }

  const effectiveIdempotencyKey =
    typeof idempotencyKey === "string" && idempotencyKey.trim()
      ? idempotencyKey.trim().toLowerCase()
      : generateGuestBookingIdempotencyKey();

  inFlightRef.current = true;
  if (isActiveFn()) {
    onSubmittingChange(true);
    onError(null);
    onFieldErrors({});
  }

  let resolvedBuild = initialBuild;
  let dispatchedFingerprint: string | null = buildGuestBookingPayloadFingerprint({
    room: targetRoomForInitialBuild,
    schedule,
    guest,
  });
  let postDispatched = false;

  try {
    if (!isRecoveryAttempt && availableRoom) {
      // 1) Immediately re-verify availability, constraints, and pricing before booking POST (safe GET to abort).
      const refreshResult = await fetchMatchedFreshRoom(
        checkAvailabilityFn,
        availableRoom,
        schedule,
        availabilityCheck,
        abortSignal
      );
      if (
        abortSignal?.aborted ||
        !isActiveFn() ||
        ("aborted" in refreshResult && refreshResult.aborted)
      ) {
        return false;
      }
      if (!refreshResult.ok) {
        onError(
          formatGuestBookingApiError(
            refreshResult.error,
            "Unable to verify live room availability right now. Please try again."
          )
        );
        return false;
      }

      const freshRoom = refreshResult.room;
      if (!freshRoom) {
        onAvailabilityRefreshed?.(null);
        onError(
          "This room is no longer available for the selected dates and times. Your guest details have been preserved — please select another time slot or room."
        );
        return false;
      }

      const freshMinHours =
        freshRoom.effective_min_booking_hours ?? freshRoom.category?.min_booking_hours ?? 1;
      const freshMaxOcc =
        freshRoom.effective_max_occupancy ?? freshRoom.category?.max_occupancy ?? null;
      const freshScheduleCheck = validateGuestAvailabilityInput({
        ...schedule,
        minBookingHours: freshMinHours,
        maxOccupancy: freshMaxOcc ?? undefined,
      });
      if (!freshScheduleCheck.ok) {
        onAvailabilityRefreshed?.(freshRoom);
        onError(freshScheduleCheck.error);
        return false;
      }

      if (!isPublicRoomBookableWithPricing(freshRoom, schedule.bookingType)) {
        onAvailabilityRefreshed?.(freshRoom);
        onError(
          "Pricing is not configured or is invalid for this room and stay option. Online booking cannot proceed."
        );
        return false;
      }

      const prevRate = getConfiguredRateForBookingType(availableRoom, schedule.bookingType);
      const freshRate = getConfiguredRateForBookingType(freshRoom, schedule.bookingType);
      if (
        prevRate !== freshRate ||
        availableRoom.unit_rate !== freshRoom.unit_rate ||
        availableRoom.estimated_total !== freshRoom.estimated_total
      ) {
        onAvailabilityRefreshed?.(freshRoom);
        const rateSuffix = schedule.bookingType === "hourly" ? "/ hr" : "/ day";
        onError(
          `Room pricing updated to ${formatInr(freshRoom.estimated_total!)} (${formatInr(freshRate!)} ${rateSuffix}). Please review the updated total and confirm again to proceed.`
        );
        return false;
      }

      const freshBuild = buildCreatePublicBookingPayload({
        room: freshRoom,
        schedule: {
          ...schedule,
          minBookingHours: freshMinHours,
          maxOccupancy: freshMaxOcc ?? undefined,
        },
        guest,
      });
      if (!freshBuild.ok) {
        onFieldErrors(freshBuild.fieldErrors ?? {});
        onError(freshBuild.error);
        return false;
      }
      resolvedBuild = freshBuild;
      dispatchedFingerprint = buildGuestBookingPayloadFingerprint({
        room: freshRoom,
        schedule: {
          ...schedule,
          minBookingHours: freshMinHours,
          maxOccupancy: freshMaxOcc ?? undefined,
        },
        guest,
      });
    }

    if (abortSignal?.aborted || !isActiveFn()) {
      return false;
    }

    // 2) Persist only the UUID Idempotency-Key before dispatching POST (never abort POST or auto-retry).
    postDispatched = true;
    onBeforeDispatchPost?.(effectiveIdempotencyKey, dispatchedFingerprint);
    const response = await submitFn(resolvedBuild.payload, {
      idempotencyKey: effectiveIdempotencyKey,
    });
    const saveOutcome = normalizeTokenSaveOutcome(
      saveTokenFn(
        response.booking.booking_reference,
        response.guest_token,
        response.guest_token_expires_at
      )
    );
    if (!isActiveFn()) {
      return false;
    }
    onSuccess({
      booking: response.booking,
      tokenSaved: saveOutcome.persistedToSessionStorage,
      tokenRetainedInMemory: saveOutcome.retainedInMemory,
    });
    return true;
  } catch (err) {
    if (!isActiveFn()) {
      return false;
    }
    const isAbortErr = err instanceof DOMException && err.name === "AbortError";
    const formattedMsg = isAbortErr
      ? "Your submission connection was interrupted before confirmation was received. Please retry safely without creating duplicate bookings."
      : formatGuestBookingApiError(err);

    if (postDispatched && isAmbiguousBookingSubmissionError(err, postDispatched)) {
      onUncertainSubmission?.(effectiveIdempotencyKey, dispatchedFingerprint, formattedMsg);
      onError(formattedMsg);
      return false;
    }

    const errCode = err instanceof ApiError ? err.code : null;
    const preserveKey = shouldPreserveBookingIdempotencyKeyOnError(err, postDispatched);
    const shouldClearStoredKey = !preserveKey;

    let refreshedRoomForDefinitiveError: PublicAvailableRoom | null | undefined;
    let shouldNotifyAvailabilityRefresh = false;

    const targetRoomForRefresh = availableRoom ?? (room ? ({ ...room } as PublicAvailableRoom) : null);
    if (
      targetRoomForRefresh &&
      err instanceof ApiError &&
      ((!isRecoveryAttempt &&
        availableRoom &&
        (err.status === 409 ||
          err.code === "booking_conflict" ||
          err.code === "room_unavailable" ||
          err.code === "pricing_not_configured")) ||
        (isRecoveryAttempt && shouldClearStoredKey && errCode !== "check_in_in_past"))
    ) {
      const freshAvailabilitySchedule = validateGuestAvailabilityInput({
        ...schedule,
        minBookingHours:
          targetRoomForRefresh.effective_min_booking_hours ??
          targetRoomForRefresh.category?.min_booking_hours ??
          schedule.minBookingHours,
        maxOccupancy:
          targetRoomForRefresh.effective_max_occupancy ??
          targetRoomForRefresh.category?.max_occupancy ??
          schedule.maxOccupancy,
      });
      if (freshAvailabilitySchedule.ok) {
        const postConflictRefresh = await fetchMatchedFreshRoom(
          checkAvailabilityFn,
          targetRoomForRefresh,
          schedule,
          freshAvailabilitySchedule,
          abortSignal
        );
        if (!abortSignal?.aborted && isActiveFn() && postConflictRefresh.ok) {
          refreshedRoomForDefinitiveError = postConflictRefresh.room;
          shouldNotifyAvailabilityRefresh = true;
        }
      }
    }

    if (!isActiveFn()) {
      return false;
    }

    if (postDispatched) {
      onDefinitiveRejection?.(errCode, shouldClearStoredKey);
    }
    if (shouldNotifyAvailabilityRefresh) {
      onAvailabilityRefreshed?.(refreshedRoomForDefinitiveError ?? null);
    }
    onError(formattedMsg);
    return false;
  } finally {
    inFlightRef.current = false;
    if (isActiveFn()) {
      onSubmittingChange(false);
    }
  }
}

export interface GuestBookingPageViewProps {
  roomId: number | null;
  roomDetailsUrl: string;
  backToRoomsUrl: string;
  loading: boolean;
  loadError: string | null;
  onRetryLoad?: () => void;
  selection: GuestBookingScheduleSelection | null;
  availabilityValidation: AvailabilityValidationResult | null;
  room: PublicRoom | null;
  matchedAvailableRoom: PublicAvailableRoom | null;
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
  submittedResult: GuestBookingSubmissionResult | null;
  onGuestFieldChange: <K extends keyof GuestBookingDetailsInput>(
    field: K,
    value: string
  ) => void;
  onProceedToReview: (event: FormEvent<HTMLFormElement>) => void;
  onBackToDetails: () => void;
  onConfirmBooking: () => void;
}

function getRateSuffix(bookingType: BookingType): string {
  return bookingType === "hourly" ? "/ hr" : "/ day";
}

export function GuestBookingPageView({
  roomId,
  roomDetailsUrl,
  backToRoomsUrl,
  loading,
  loadError,
  onRetryLoad,
  selection,
  availabilityValidation,
  room,
  matchedAvailableRoom,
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
  submittedResult,
  onGuestFieldChange,
  onProceedToReview,
  onBackToDetails,
  onConfirmBooking,
}: GuestBookingPageViewProps) {
  const roomDetailsReturnState =
    roomId !== null && selection !== null
      ? buildRoomDetailsReturnState({
          roomId,
          backTo: backToRoomsUrl,
          guestForm,
          schedule: selection,
        })
      : undefined;

  if (roomId === null || !selection) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <div className="detail-back-row">
            <ButtonLink to={roomId !== null ? roomDetailsUrl : backToRoomsUrl} variant="ghost" size="sm">
              <ArrowLeft size={16} aria-hidden="true" />
              Back to room details
            </ButtonLink>
          </div>
          <EmptyState
            icon={<CalendarClock size={24} />}
            title="Stay dates and availability required"
            message="Please select your stay option, check-in/check-out date and time, and verify live availability on the room details page first."
            action={
              <ButtonLink to={roomId !== null ? roomDetailsUrl : backToRoomsUrl} variant="primary">
                Check Room Availability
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
          <LoadingState label="Verifying live room availability and pricing..." />
        </div>
      </section>
    );
  }

  if (loadError || !room) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <div className="detail-back-row">
            <ButtonLink
              to={roomDetailsUrl}
              state={roomDetailsReturnState}
              variant="ghost"
              size="sm"
            >
              <ArrowLeft size={16} aria-hidden="true" />
              Back to room details
            </ButtonLink>
          </div>
          <ErrorState
            title="Unable to prepare guest booking"
            message={loadError ?? "The requested room could not be found."}
            onRetry={onRetryLoad}
          />
        </div>
      </section>
    );
  }

  if (step !== "submitted" && !isRecoveryMode && !isPublicRoomOperationallyBookable(room)) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <div className="detail-back-row">
            <ButtonLink
              to={roomDetailsUrl}
              state={roomDetailsReturnState}
              variant="ghost"
              size="sm"
            >
              <ArrowLeft size={16} aria-hidden="true" />
              Back to room details
            </ButtonLink>
          </div>
          <div className="avail-banner avail-banner-warning" role="status">
            <div className="avail-banner-title">
              <XCircle size={18} aria-hidden="true" />
              {ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE}
            </div>
            <p>
              Room {room.room_number} cannot be booked online right now. Please choose another
              available room.
            </p>
            <div className="booking-actions-row">
              <ButtonLink to={backToRoomsUrl} variant="primary" size="sm">
                Browse Available Rooms
              </ButtonLink>
              <ButtonLink
                to={roomDetailsUrl}
                state={roomDetailsReturnState}
                variant="ghost"
                size="sm"
              >
                Back to Room {room.room_number}
              </ButtonLink>
            </div>
          </div>
        </div>
      </section>
    );
  }

  if (!availabilityValidation || !availabilityValidation.ok) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <div className="detail-back-row">
            <ButtonLink
              to={roomDetailsUrl}
              state={roomDetailsReturnState}
              variant="ghost"
              size="sm"
            >
              <ArrowLeft size={16} aria-hidden="true" />
              Back to room details
            </ButtonLink>
          </div>
          <ErrorState
            title="Invalid stay window"
            message={
              availabilityValidation && !availabilityValidation.ok
                ? availabilityValidation.error
                : "Please return to the room page and choose a valid stay schedule."
            }
          />
        </div>
      </section>
    );
  }

  if (step === "submitted" && submittedResult) {
    const { booking, tokenSaved, tokenRetainedInMemory } = submittedResult;
    const bookingBranch = booking.branch ?? room.branch;
    const bookingRoom = booking.room;

    return (
      <section className="section">
        <div className="container booking-flow-container">
          <div className="booking-stepper" aria-label="Booking progress">
            <span className="booking-step-pill booking-step-done">1. Guest Details</span>
            <span className="booking-step-pill booking-step-done">2. Review Booking</span>
            <span className="booking-step-pill booking-step-active">3. Booking Confirmation</span>
          </div>

          <Card>
            <CardBody className="detail-card-body">
              <div className="avail-banner avail-banner-success" role="status">
                <div className="avail-banner-title">
                  <CheckCircle2 size={20} aria-hidden="true" />
                  Booking Confirmed
                </div>
                <p style={{ color: "var(--color-text)" }}>
                  Your reservation has been confirmed automatically and the branch desk has been
                  notified in the HotelHGrand dashboard.
                </p>
              </div>

              <div className="booking-ref-panel">
                <div>
                  <div className="field-label">Booking Reference</div>
                  <div className="booking-ref-value">{booking.booking_reference}</div>
                </div>
                <div className="detail-badges-row">
                  <span className={`badge ${getBookingStatusBadgeClass(booking.status)}`}>
                    {getBookingStatusLabel(booking.status)}
                  </span>
                </div>
              </div>

              <div className="booking-review-grid">
                <div className="booking-review-item">
                  <span className="field-label">Property &amp; Room</span>
                  <strong>
                    Room {bookingRoom?.room_number ?? room.room_number}
                    {bookingRoom?.category_name
                      ? ` (${bookingRoom.category_name})`
                      : room.category
                        ? ` (${room.category.name})`
                        : ""}
                  </strong>
                  {bookingBranch ? (
                    <span className="rate-subtext">
                      {bookingBranch.name}, {bookingBranch.city}
                    </span>
                  ) : null}
                </div>

                <div className="booking-review-item">
                  <span className="field-label">Stay Schedule (IST · Asia/Kolkata)</span>
                  <strong>
                    {getBookingTypeLabel(booking.booking_type)} &middot;{" "}
                    {formatBookingDuration(booking.booking_type, booking.duration_units)} &middot;{" "}
                    {booking.guest_count} guest{booking.guest_count === 1 ? "" : "s"}
                  </strong>
                  <span className="rate-subtext">
                    {formatBookingDateTime(booking.check_in_at)} &rarr;{" "}
                    {formatBookingDateTime(booking.check_out_at)}
                  </span>
                </div>

                <div className="booking-review-item">
                  <span className="field-label">Guest Contact</span>
                  <strong>{booking.guest.full_name ?? guestForm.fullName}</strong>
                  <span className="rate-subtext">
                    {booking.guest.email ?? guestForm.email} &middot;{" "}
                    {booking.guest.phone ?? guestForm.phone}
                  </span>
                </div>

                <div className="booking-review-item">
                  <span className="field-label">Special Requests</span>
                  <strong>
                    {booking.special_requests && booking.special_requests.trim()
                      ? booking.special_requests.trim()
                      : "None provided"}
                  </strong>
                </div>

                <div className="booking-review-item">
                  <span className="field-label">Authoritative Booking Total ({booking.currency})</span>
                  <strong>{formatInr(booking.total_amount)}</strong>
                  <span className="rate-subtext">
                    Rate: {formatInr(booking.unit_rate)} {getRateSuffix(booking.booking_type)}
                  </span>
                </div>
              </div>

              <div className="avail-banner avail-banner-warning" role="note">
                <div className="avail-banner-title">
                  <ShieldCheck size={18} aria-hidden="true" />
                  Booking Reference &amp; Check-in Information
                </div>
                <p style={{ fontSize: "0.875rem", color: "var(--color-text)" }}>
                  Please keep your booking reference{" "}
                  <strong>{booking.booking_reference}</strong> handy when checking in at the hotel.
                </p>
                <p className="rate-subtext">
                  {tokenSaved
                    ? "Session booking access credentials have been stored securely in this browser tab's session storage for viewing your booking confirmation."
                    : tokenRetainedInMemory
                      ? "Browser session storage is unavailable; your booking access token is held in memory only for the current browser page session and will not survive a page refresh, tab close, browser restart, or device switch. Please note your booking reference above."
                      : "Booking access credentials could not be stored in this browser; please note your booking reference above."}
                </p>
              </div>

              <div className="booking-actions-row">
                <ButtonLink
                  to={`/bookings/${encodeURIComponent(booking.booking_reference)}/confirmation`}
                  variant="gold"
                >
                  View Booking Confirmation
                  <ArrowRight size={15} aria-hidden="true" />
                </ButtonLink>
                <ButtonLink to="/rooms" variant="secondary">
                  Browse More Rooms
                </ButtonLink>
              </div>
            </CardBody>
          </Card>
        </div>
      </section>
    );
  }

  const category = room.category;
  const branch = room.branch;
  const bookingType = selection.bookingType;
  const pricingSourceRoom: PublicAvailableRoom | PublicRoom | null =
    matchedAvailableRoom ?? (isRecoveryMode ? room : null);
  const configuredRate = getConfiguredRateForBookingType(pricingSourceRoom, bookingType);
  const pricingValid = isRecoveryMode
    ? configuredRate !== null
    : isPublicRoomBookableWithPricing(matchedAvailableRoom, bookingType);
  const effectiveCheckInExpiredError = isRecoveryMode ? null : checkInExpiredError;
  const submissionBlockedByMismatch = Boolean(hasEditedUncertainDetails || idempotencyMismatch);
  const specialRequestsLength = (guestForm.specialRequests ?? "").length;

  if (!matchedAvailableRoom && !isRecoveryMode && step === "details" && !submitError) {
    return (
      <section className="section">
        <div className="container detail-main-col">
          <div className="detail-back-row">
            <ButtonLink
              to={roomDetailsUrl}
              state={roomDetailsReturnState}
              variant="ghost"
              size="sm"
            >
              <ArrowLeft size={16} aria-hidden="true" />
              Back to room details
            </ButtonLink>
          </div>
          <div className="avail-banner avail-banner-warning" role="status">
            <div className="avail-banner-title">
              <XCircle size={18} aria-hidden="true" />
              Room is no longer available for this time window
            </div>
            <p>
              Room {room.room_number} is not available from{" "}
              {formatBookingDateTime(availabilityValidation.checkInIso)} to{" "}
              {formatBookingDateTime(availabilityValidation.checkOutIso)} (IST). Please choose a
              different schedule or room.
            </p>
            <div className="booking-actions-row">
              <ButtonLink
                to={roomDetailsUrl}
                state={roomDetailsReturnState}
                variant="primary"
                size="sm"
              >
                Change Dates or Stay Option
              </ButtonLink>
              <ButtonLink to={backToRoomsUrl} variant="secondary" size="sm">
                Browse Rooms
              </ButtonLink>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="section">
      <div className="container booking-flow-container">
        <div className="detail-back-row">
          {submitting ? (
            <Button type="button" variant="ghost" size="sm" disabled>
              <ArrowLeft size={16} aria-hidden="true" />
              Back to Room {room.room_number}
            </Button>
          ) : (
            <ButtonLink
              to={roomDetailsUrl}
              state={roomDetailsReturnState}
              variant="ghost"
              size="sm"
            >
              <ArrowLeft size={16} aria-hidden="true" />
              Back to Room {room.room_number}
            </ButtonLink>
          )}
        </div>

        <div className="section-header" style={{ marginBottom: "24px" }}>
          <span className="eyebrow">Guest Reservation</span>
          <h1>{step === "details" ? "Enter Guest Details" : "Review & Confirm Booking"}</h1>
          <p style={{ maxWidth: "66ch" }}>
            {step === "details"
              ? "Complete your contact details below to reserve this room without creating an account or password."
              : "Verify every stay, rate, and contact detail below before submitting your reservation."}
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
              A previous booking submission for this schedule did not receive a final confirmation.
              Submit the exact same guest details to safely recover or complete your reservation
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
              Restore the original guest details to recover that reservation, or start a new booking
              attempt before submitting changes.
            </p>
            {onStartNewBookingAttempt && !submitting ? (
              <div className="avail-cta-row">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={onStartNewBookingAttempt}
                >
                  Start New Booking Attempt
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {effectiveCheckInExpiredError ? null : !matchedAvailableRoom && !isRecoveryMode ? (
          <div
            className="avail-banner avail-banner-warning"
            role="alert"
            style={{ marginBottom: "20px" }}
          >
            <div className="avail-banner-title">
              <XCircle size={18} aria-hidden="true" />
              Room is no longer available for this time window
            </div>
            <p>
              Room {room.room_number} is not available from{" "}
              {formatBookingDateTime(availabilityValidation.checkInIso)} to{" "}
              {formatBookingDateTime(availabilityValidation.checkOutIso)} (IST). Your guest
              details are preserved below so you can edit them or choose another schedule.
            </p>
          </div>
        ) : !pricingValid ? (
          <div
            className="avail-banner avail-banner-warning"
            role="alert"
            style={{ marginBottom: "20px" }}
          >
            <div className="avail-banner-title">
              <XCircle size={18} aria-hidden="true" />
              Pricing not configured for this stay option
            </div>
            <p>
              Online booking cannot proceed because a valid rate and estimated total are not
              configured for this room&apos;s {getBookingTypeLabel(bookingType).toLowerCase()} stay
              option. Please return to the room catalog or check another stay option.
            </p>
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
            <p>
              {effectiveCheckInExpiredError} Please return to room details to select an updated time slot and
              verify live availability again.
            </p>
            {!submitting ? (
              <div className="avail-cta-row">
                <ButtonLink
                  to={roomDetailsUrl}
                  state={roomDetailsReturnState}
                  variant="primary"
                  size="sm"
                >
                  Change Availability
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
                        aria-describedby={fieldErrors.fullName ? "guest-full-name-error" : undefined}
                        required
                      />
                      {fieldErrors.fullName ? (
                        <p id="guest-full-name-error" className="booking-field-error" role="alert">
                          {fieldErrors.fullName}
                        </p>
                      ) : null}
                    </div>

                    <div className="booking-two-col-fields">
                      <div className="field-group">
                        <label htmlFor="guest-phone" className="field-label">
                          Phone number
                        </label>
                        <PhoneNumberField
                          id="guest-phone"
                          name="phone"
                          autoComplete="tel"
                          phone={guestForm.phone}
                          phoneCountry={guestForm.phoneCountry ?? DEFAULT_PHONE_COUNTRY}
                          error={fieldErrors.phone}
                          errorId="guest-phone-error"
                          required
                          onPhoneChange={(val) => onGuestFieldChange("phone", val)}
                          onCountryChange={(country) => onGuestFieldChange("phoneCountry", country)}
                        />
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
                          placeholder="guest@example.com"
                          value={guestForm.email}
                          onChange={(e) => onGuestFieldChange("email", e.target.value)}
                          aria-invalid={Boolean(fieldErrors.email)}
                          aria-describedby={fieldErrors.email ? "guest-email-error" : undefined}
                          required
                        />
                        {fieldErrors.email ? (
                          <p id="guest-email-error" className="booking-field-error" role="alert">
                            {fieldErrors.email}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <div className="field-group">
                      <label htmlFor="guest-special-requests" className="field-label">
                        Special requests (optional)
                      </label>
                      <textarea
                        id="guest-special-requests"
                        name="specialRequests"
                        rows={3}
                        maxLength={MAX_SPECIAL_REQUESTS_LENGTH}
                        className="input booking-textarea"
                        placeholder="Optional arrival notes or room preferences (up to 1,000 characters)"
                        value={guestForm.specialRequests ?? ""}
                        onChange={(e) => onGuestFieldChange("specialRequests", e.target.value)}
                        aria-invalid={Boolean(fieldErrors.specialRequests)}
                        aria-describedby={
                          fieldErrors.specialRequests
                            ? "guest-special-requests-error"
                            : "guest-special-requests-hint"
                        }
                      />
                      <p id="guest-special-requests-hint" className="field-hint">
                        {specialRequestsLength}/{MAX_SPECIAL_REQUESTS_LENGTH} characters
                      </p>
                      {fieldErrors.specialRequests ? (
                        <p
                          id="guest-special-requests-error"
                          className="booking-field-error"
                          role="alert"
                        >
                          {fieldErrors.specialRequests}
                        </p>
                      ) : null}
                    </div>

                    <div className="booking-actions-row">
                      {submitting ? (
                        <Button type="button" variant="ghost" disabled>
                          Change Availability
                        </Button>
                      ) : (
                        <ButtonLink
                          to={roomDetailsUrl}
                          state={roomDetailsReturnState}
                          variant="ghost"
                        >
                          Change Availability
                        </ButtonLink>
                      )}
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={
                          submitting ||
                          (!matchedAvailableRoom && !isRecoveryMode) ||
                          !pricingValid ||
                          Boolean(effectiveCheckInExpiredError) ||
                          submissionBlockedByMismatch
                        }
                      >
                        Review Booking
                        <ArrowRight size={15} aria-hidden="true" />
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
                    <h2>Booking Review</h2>
                  </div>

                  {submitError ? (
                    <div className="avail-banner avail-banner-error" role="alert">
                      {submitError}
                    </div>
                  ) : null}

                  <div className="booking-review-grid">
                    <div className="booking-review-item">
                      <span className="field-label">Branch &amp; Location</span>
                      <strong>{branch ? branch.name : `Branch #${room.branch_id}`}</strong>
                      {branch ? <span className="rate-subtext">{branch.city}</span> : null}
                    </div>

                    <div className="booking-review-item">
                      <span className="field-label">Room &amp; Category</span>
                      <strong>
                        Room {room.room_number}
                        {category ? ` · ${category.name}` : ""}
                      </strong>
                      <div className="detail-badges-row" style={{ marginTop: "4px" }}>
                        <span className={`badge ${room.is_ac ? "badge-ac" : "badge-non-ac"}`}>
                          {room.is_ac ? (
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
                        {room.floor !== null ? (
                          <span className="badge badge-navy">
                            <Layers size={12} aria-hidden="true" />
                            Floor {room.floor}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="booking-review-item">
                      <span className="field-label">Booking Type &amp; Duration</span>
                      <strong>{getBookingTypeLabel(bookingType)}</strong>
                      <span className="rate-subtext">
                        {formatBookingDuration(bookingType, availabilityValidation.durationUnits)} ·{" "}
                        {availabilityValidation.guestCount} guest
                        {availabilityValidation.guestCount === 1 ? "" : "s"}
                      </span>
                    </div>

                    <div className="booking-review-item">
                      <span className="field-label">Check-in &amp; Check-out (IST · Asia/Kolkata)</span>
                      <strong>{formatBookingDateTime(availabilityValidation.checkInIso)}</strong>
                      <span className="rate-subtext">
                        Check-out: {formatBookingDateTime(availabilityValidation.checkOutIso)}
                      </span>
                    </div>

                    <div className="booking-review-item">
                      <span className="field-label">Guest Details</span>
                      <strong>{guestForm.fullName.trim()}</strong>
                      <span className="rate-subtext">
                        {(validateContactPhone(
                          guestForm.phone,
                          guestForm.phoneCountry ?? DEFAULT_PHONE_COUNTRY
                        ).e164 ?? guestForm.phone.trim())}{" "}
                        &middot; {guestForm.email.trim().toLowerCase()}
                      </span>
                    </div>

                    <div className="booking-review-item">
                      <span className="field-label">Special Requests</span>
                      <strong>
                        {guestForm.specialRequests && guestForm.specialRequests.trim()
                          ? guestForm.specialRequests.trim()
                          : "None provided"}
                      </strong>
                    </div>

                    <div className="booking-review-item">
                      <span className="field-label">Configured Rate</span>
                      <strong>
                        {pricingValid && configuredRate !== null
                          ? `${formatInr(configuredRate)} ${getRateSuffix(bookingType)}`
                          : "Price not configured"}
                      </strong>
                    </div>

                    <div className="booking-review-item">
                      <span className="field-label">Estimated Total</span>
                      <strong>
                        {pricingValid && matchedAvailableRoom?.estimated_total !== undefined
                          ? formatInr(matchedAvailableRoom.estimated_total)
                          : isRecoveryMode && pricingValid && configuredRate !== null
                            ? "Pending recovery verification"
                            : "Price not configured"}
                      </strong>
                      <span className="rate-subtext">
                        {isRecoveryMode && !matchedAvailableRoom
                          ? "Backend recovery will restore your original authoritative booking total."
                          : "Server-side availability estimate; final total is calculated by the backend on confirmation."}
                      </span>
                    </div>
                  </div>

                  <div className="avail-banner avail-banner-warning" role="note">
                    <div className="avail-banner-title">
                      <ShieldCheck size={18} aria-hidden="true" />
                      Automatic Booking Confirmation
                    </div>
                    <p style={{ fontSize: "0.875rem", color: "var(--color-text)" }}>
                      Available reservations are confirmed immediately upon submission without waiting
                      for manual approval. No online payment is collected during this step; please
                      keep your booking reference for check-in at the hotel.
                    </p>
                  </div>

                  <div className="booking-actions-row">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={onBackToDetails}
                      disabled={submitting}
                    >
                      Edit Guest Details
                    </Button>
                    {submitting ? (
                      <Button type="button" variant="ghost" disabled>
                        Change Availability
                      </Button>
                    ) : (
                      <ButtonLink
                        to={roomDetailsUrl}
                        state={roomDetailsReturnState}
                        variant="ghost"
                      >
                        Change Availability
                      </ButtonLink>
                    )}
                    <Button
                      type="button"
                      variant="gold"
                      onClick={onConfirmBooking}
                      disabled={
                        submitting ||
                        (!matchedAvailableRoom && !isRecoveryMode) ||
                        !pricingValid ||
                        Boolean(effectiveCheckInExpiredError) ||
                        submissionBlockedByMismatch
                      }
                    >
                      {submitting
                        ? "Confirming Booking..."
                        : isRecoveryMode
                          ? "Retry & Confirm Booking"
                          : "Confirm Booking"}
                    </Button>
                  </div>
                </CardBody>
              </Card>
            )}
          </div>

          <Card className="avail-card">
            <CardBody className="detail-card-body">
              <div className="avail-header">
                <CalendarClock size={20} className="avail-header-icon" aria-hidden="true" />
                <h2>Stay Summary</h2>
              </div>

              <div>
                <div className="detail-badges-row" style={{ marginBottom: "8px" }}>
                  {category ? <span className="badge badge-gold">{category.name}</span> : null}
                  <span className={`badge ${room.is_ac ? "badge-ac" : "badge-non-ac"}`}>
                    {room.is_ac ? "AC" : "Non-AC"}
                  </span>
                </div>
                <h3>Room {room.room_number}</h3>
                {branch ? (
                  submitting ? (
                    <span className="detail-branch-link">
                      <MapPin size={15} aria-hidden="true" />
                      <span>
                        {branch.name}, {branch.city}
                      </span>
                    </span>
                  ) : (
                    <Link to={`/rooms?branch_id=${room.branch_id}`} className="detail-branch-link">
                      <MapPin size={15} aria-hidden="true" />
                      <span>
                        {branch.name}, {branch.city}
                      </span>
                    </Link>
                  )
                ) : null}
              </div>

              <div className="meta-list">
                <div className="meta-item">
                  <CalendarClock size={16} aria-hidden="true" />
                  <div>
                    <div>
                      <strong>{getBookingTypeLabel(bookingType)}</strong> (
                      {formatBookingDuration(bookingType, availabilityValidation.durationUnits)})
                    </div>
                    <div className="rate-subtext">
                      {formatBookingDateTime(availabilityValidation.checkInIso)} &rarr;{" "}
                      {formatBookingDateTime(availabilityValidation.checkOutIso)} (IST)
                    </div>
                  </div>
                </div>
                <div className="meta-item">
                  <Users size={16} aria-hidden="true" />
                  <span>
                    {availabilityValidation.guestCount} guest
                    {availabilityValidation.guestCount === 1 ? "" : "s"}
                  </span>
                </div>
              </div>

              <div className="pricing-tile">
                <div className="field-label">Estimated Total</div>
                {pricingValid && matchedAvailableRoom?.estimated_total !== undefined ? (
                  <>
                    <div className="price-figure">
                      {formatInr(matchedAvailableRoom.estimated_total)}
                    </div>
                    <div className="rate-subtext">
                      {configuredRate !== null
                        ? `${formatInr(configuredRate)} ${getRateSuffix(bookingType)} · server estimate`
                        : "Server estimate"}
                    </div>
                  </>
                ) : isRecoveryMode && pricingValid && configuredRate !== null ? (
                  <>
                    <div className="price-figure">Pending recovery verification</div>
                    <div className="rate-subtext">
                      {`${formatInr(configuredRate)} ${getRateSuffix(bookingType)} · restored on confirmation`}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="price-figure">Price not configured</div>
                    <div className="rate-subtext">Online booking blocked until rates are set</div>
                  </>
                )}
              </div>
            </CardBody>
          </Card>
        </div>
      </div>
    </section>
  );
}

const EMPTY_GUEST_FORM: GuestBookingDetailsInput = {
  fullName: "",
  email: "",
  phone: "",
  phoneCountry: DEFAULT_PHONE_COUNTRY,
  specialRequests: "",
};

/**
 * Resolve and normalize a route-state guest draft for the active room/schedule,
 * defaulting missing or invalid phoneCountry to DEFAULT_PHONE_COUNTRY so visible
 * country selection and validation rules always agree.
 */
export function resolveRestoredGuestDraft(
  routeState: GuestBookingDraftRouteState | null | undefined,
  roomId: number | null,
  selection: GuestBookingScheduleSelection | null
): GuestBookingDetailsInput | undefined {
  if (!isRouteStateForRoom(routeState, roomId, selection)) {
    return undefined;
  }
  const sanitized = sanitizeDraftGuestForm(routeState?.draftGuestForm);
  if (!sanitized) {
    return undefined;
  }
  return {
    ...sanitized,
    phoneCountry: sanitized.phoneCountry ?? DEFAULT_PHONE_COUNTRY,
  };
}

export function GuestBookingPage() {
  const { roomId: rawRoomId } = useParams<{ roomId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const parsedId = Number(rawRoomId);
  const roomId = Number.isInteger(parsedId) && parsedId >= 1 ? parsedId : null;
  const selection = parseGuestBookingSearchParams(location.search);

  const routeState = (location.state as GuestBookingDraftRouteState | null) ?? null;
  const routeStateApplies = isRouteStateForRoom(routeState, roomId, selection);
  const restoredDraftGuest = resolveRestoredGuestDraft(routeState, roomId, selection);
  const roomDetailsUrl = roomId !== null ? `/rooms/${roomId}` : "/rooms";
  const backToRoomsUrl =
    routeStateApplies && routeState?.backTo && routeState.backTo.startsWith("/rooms")
      ? routeState.backTo
      : "/rooms";

  const routeKey = `${roomId ?? "invalid"}|${selection?.bookingType ?? ""}|${selection?.checkInLocal ?? ""}|${selection?.checkOutLocal ?? ""}|${selection?.guestCountInput ?? ""}`;

  const [room, setRoom] = useState<PublicRoom | null>(null);
  const [matchedAvailableRoom, setMatchedAvailableRoom] = useState<PublicAvailableRoom | null>(
    null
  );
  const [availabilityValidation, setAvailabilityValidation] =
    useState<AvailabilityValidationResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [step, setStep] = useState<GuestBookingStep>("details");
  const [guestForm, setGuestForm] = useState<GuestBookingDetailsInput>(
    () => restoredDraftGuest ?? EMPTY_GUEST_FORM
  );
  const [fieldErrors, setFieldErrors] = useState<GuestBookingFieldErrors>({});
  const [checkInExpiredError, setCheckInExpiredError] = useState<string | null>(() =>
    selection?.checkInLocal ? validateGuestCheckInLocal(selection.checkInLocal) : null
  );
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(() =>
    getStoredGuestBookingIdempotencyKey(roomId, selection)
  );
  const [hasPendingRecovery, setHasPendingRecovery] = useState<boolean>(() =>
    Boolean(getStoredGuestBookingIdempotencyKey(roomId, selection))
  );
  const [uncertainPayloadFingerprint, setUncertainPayloadFingerprint] = useState<string | null>(
    null
  );
  const [idempotencyMismatch, setIdempotencyMismatch] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submittedResult, setSubmittedResult] = useState<GuestBookingSubmissionResult | null>(null);

  const inFlightSubmitRef = useRef(false);
  const isMountedRef = useRef(true);
  const routeSeqRef = useRef(0);
  const prevRouteKeyRef = useRef(routeKey);
  const loadRequestSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const submitAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      routeSeqRef.current += 1;
      loadRequestSeqRef.current += 1;
      loadAbortRef.current?.abort();
      submitAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (prevRouteKeyRef.current === routeKey) {
      if (restoredDraftGuest) {
        setGuestForm(restoredDraftGuest);
      }
      return;
    }

    prevRouteKeyRef.current = routeKey;
    routeSeqRef.current += 1;
    submitAbortRef.current?.abort();
    submitAbortRef.current = null;

    const currentSelection =
      selection?.bookingType && selection.checkInLocal && selection.checkOutLocal
        ? {
            bookingType: selection.bookingType,
            checkInLocal: selection.checkInLocal,
            checkOutLocal: selection.checkOutLocal,
            guestCountInput: selection.guestCountInput,
          }
        : null;
    const restoredKey = getStoredGuestBookingIdempotencyKey(roomId, currentSelection);

    setStep("details");
    setFieldErrors({});
    setSubmitError(null);
    setSubmittedResult(null);
    setSubmitting(false);
    setRoom(null);
    setMatchedAvailableRoom(null);
    setAvailabilityValidation(null);
    setLoadError(null);
    setIdempotencyKey(restoredKey);
    setHasPendingRecovery(Boolean(restoredKey));
    setUncertainPayloadFingerprint(null);
    setIdempotencyMismatch(false);
    setCheckInExpiredError(
      selection?.checkInLocal ? validateGuestCheckInLocal(selection.checkInLocal) : null
    );
    setGuestForm(restoredDraftGuest ?? EMPTY_GUEST_FORM);
  }, [
    routeKey,
    roomId,
    restoredDraftGuest?.fullName,
    restoredDraftGuest?.email,
    restoredDraftGuest?.phone,
    restoredDraftGuest?.phoneCountry,
    restoredDraftGuest?.specialRequests,
    selection?.bookingType,
    selection?.checkInLocal,
    selection?.checkOutLocal,
    selection?.guestCountInput,
  ]);

  useEffect(() => {
    const checkInLocal = selection?.checkInLocal;
    if (!checkInLocal || step === "submitted") {
      setCheckInExpiredError(null);
      return;
    }
    setCheckInExpiredError(validateGuestCheckInLocal(checkInLocal));
    return subscribePropertyMinuteRollover({
      onMinuteChange: (_nextMin, nowMs) => {
        setCheckInExpiredError(validateGuestCheckInLocal(checkInLocal, nowMs));
      },
    });
  }, [selection?.checkInLocal, step]);

  const reloadData = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const currentSelection =
      selection?.bookingType && selection.checkInLocal && selection.checkOutLocal
        ? {
            bookingType: selection.bookingType,
            checkInLocal: selection.checkInLocal,
            checkOutLocal: selection.checkOutLocal,
            guestCountInput: selection.guestCountInput,
          }
        : null;
    const storedKeyOnLoad = getStoredGuestBookingIdempotencyKey(roomId, currentSelection);

    void executeGuestBookingLoad({
      roomId,
      selection: currentSelection,
      allowRecoveryMode: Boolean(storedKeyOnLoad),
      requestSeqRef: loadRequestSeqRef,
      abortRef: loadAbortRef,
      onRoomChange: setRoom,
      onMatchedAvailableRoomChange: setMatchedAvailableRoom,
      onAvailabilityValidationChange: setAvailabilityValidation,
      onLoadingChange: setLoading,
      onLoadErrorChange: setLoadError,
    });

    return () => {
      loadRequestSeqRef.current += 1;
      loadAbortRef.current?.abort();
    };
  }, [
    roomId,
    selection?.bookingType,
    selection?.checkInLocal,
    selection?.checkOutLocal,
    selection?.guestCountInput,
    reloadNonce,
  ]);

  const activeScheduleInput: AvailabilityValidationInput | null =
    selection && room
      ? {
          bookingType: selection.bookingType,
          checkInLocal: selection.checkInLocal,
          checkOutLocal: selection.checkOutLocal,
          guestCountInput: selection.guestCountInput,
          minBookingHours: room.effective_min_booking_hours ?? room.category?.min_booking_hours ?? 1,
          maxOccupancy: room.effective_max_occupancy ?? room.category?.max_occupancy ?? undefined,
        }
      : null;
  const hasEditedUncertainDetails = Boolean(
    uncertainPayloadFingerprint &&
      activeScheduleInput &&
      room &&
      !doGuestBookingPayloadFingerprintsMatch(uncertainPayloadFingerprint, {
        room: matchedAvailableRoom ?? room,
        schedule: activeScheduleInput,
        guest: guestForm,
      })
  );

  const handleStartNewBookingAttempt = useCallback(() => {
    if (roomId !== null && selection) {
      removeStoredGuestBookingIdempotencyKey(roomId, selection);
    }
    setIdempotencyKey(generateGuestBookingIdempotencyKey());
    setHasPendingRecovery(false);
    setUncertainPayloadFingerprint(null);
    setIdempotencyMismatch(false);
    setSubmitError(null);
    setFieldErrors({});
    setStep("details");
    reloadData();
  }, [reloadData, roomId, selection]);

  const handleGuestFieldChange = useCallback(
    <K extends keyof GuestBookingDetailsInput>(field: K, value: string) => {
      setGuestForm((prev) => ({ ...prev, [field]: value }));
      setFieldErrors((prev) => {
        const errorKey = (field === "phoneCountry" ? "phone" : field) as keyof GuestBookingFieldErrors;
        if (!prev[errorKey]) {
          return prev;
        }
        const next = { ...prev };
        delete next[errorKey];
        return next;
      });
      setIdempotencyMismatch(false);
      setSubmitError(null);
    },
    []
  );

  const handleProceedToReview = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!hasPendingRecovery && room && !isPublicRoomOperationallyBookable(room)) {
        setSubmitError(ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE);
        return;
      }
      if (!hasPendingRecovery && checkInExpiredError) {
        setSubmitError(checkInExpiredError);
        return;
      }
      if (hasEditedUncertainDetails || idempotencyMismatch) {
        setSubmitError(
          "Edited details do not match your previous pending attempt. Restore your original details or click 'Start New Booking Attempt'."
        );
        return;
      }
      const pricingCandidate = matchedAvailableRoom ?? (hasPendingRecovery ? room : null);
      const canBookPricing = hasPendingRecovery
        ? Boolean(
            pricingCandidate &&
              selection &&
              getConfiguredRateForBookingType(pricingCandidate, selection.bookingType) !== null
          )
        : Boolean(
            matchedAvailableRoom &&
              selection &&
              isPublicRoomBookableWithPricing(matchedAvailableRoom, selection.bookingType)
          );
      if (!selection || !canBookPricing) {
        setSubmitError(
          "Pricing is not configured for this room and stay option yet. Online booking is unavailable until rates are set."
        );
        return;
      }
      const validation = validateGuestBookingDetails(guestForm);
      if (!validation.ok) {
        setFieldErrors(validation.fieldErrors);
        setSubmitError("Please fix the highlighted guest details before reviewing your booking.");
        return;
      }
      setFieldErrors({});
      setSubmitError(null);
      setStep("review");
    },
    [
      checkInExpiredError,
      guestForm,
      hasEditedUncertainDetails,
      hasPendingRecovery,
      idempotencyMismatch,
      matchedAvailableRoom,
      room,
      selection,
    ]
  );

  const handleConfirmBooking = useCallback(() => {
    if (!room || !selection) {
      return;
    }
    if (!hasPendingRecovery && !isPublicRoomOperationallyBookable(room)) {
      setSubmitError(ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE);
      return;
    }
    if (!hasPendingRecovery && checkInExpiredError) {
      setSubmitError(checkInExpiredError);
      return;
    }
    if (hasEditedUncertainDetails || idempotencyMismatch) {
      setSubmitError(
        "Edited details do not match your previous pending attempt. Restore your original details or click 'Start New Booking Attempt'."
      );
      return;
    }

    submitAbortRef.current?.abort();
    const controller = new AbortController();
    submitAbortRef.current = controller;
    const capturedRouteSeq = routeSeqRef.current;

    void executeGuestBookingSubmission({
      inFlightRef: inFlightSubmitRef,
      availableRoom: matchedAvailableRoom,
      room,
      schedule: {
        bookingType: selection.bookingType,
        checkInLocal: selection.checkInLocal,
        checkOutLocal: selection.checkOutLocal,
        guestCountInput: selection.guestCountInput,
        minBookingHours: room.effective_min_booking_hours ?? room.category?.min_booking_hours ?? 1,
        maxOccupancy: room.effective_max_occupancy ?? room.category?.max_occupancy ?? undefined,
      },
      guest: guestForm,
      idempotencyKey,
      isRecoveryAttempt: hasPendingRecovery,
      abortSignal: controller.signal,
      isActiveFn: () => isMountedRef.current && routeSeqRef.current === capturedRouteSeq,
      onBeforeDispatchPost: (dispatchedKey) => {
        setIdempotencyKey(dispatchedKey);
        saveStoredGuestBookingIdempotencyKey(roomId, selection, dispatchedKey);
      },
      onUncertainSubmission: (retainedKey, fingerprint) => {
        setIdempotencyKey(retainedKey);
        saveStoredGuestBookingIdempotencyKey(roomId, selection, retainedKey);
        setHasPendingRecovery(true);
        if (fingerprint) {
          setUncertainPayloadFingerprint(fingerprint);
        }
      },
      onDefinitiveRejection: (errCode, shouldClearStoredKey) => {
        if (errCode === "idempotency_payload_mismatch") {
          setIdempotencyMismatch(true);
          return;
        }
        if (shouldClearStoredKey) {
          removeStoredGuestBookingIdempotencyKey(roomId, selection);
          setIdempotencyKey(null);
          setHasPendingRecovery(false);
          setUncertainPayloadFingerprint(null);
          setIdempotencyMismatch(false);
        }
      },
      onAvailabilityRefreshed: (refreshedRoom) => {
        setMatchedAvailableRoom(refreshedRoom);
        if (refreshedRoom) {
          setRoom(refreshedRoom);
          setAvailabilityValidation(
            validateGuestAvailabilityInput({
              bookingType: selection.bookingType,
              checkInLocal: selection.checkInLocal,
              checkOutLocal: selection.checkOutLocal,
              guestCountInput: selection.guestCountInput,
              minBookingHours:
                refreshedRoom.effective_min_booking_hours ??
                refreshedRoom.category?.min_booking_hours ??
                1,
              maxOccupancy:
                refreshedRoom.effective_max_occupancy ??
                refreshedRoom.category?.max_occupancy ??
                undefined,
            })
          );
        }
      },
      onSubmittingChange: setSubmitting,
      onFieldErrors: (errors) => {
        setFieldErrors(errors);
        if (Object.keys(errors).length > 0) {
          setStep("details");
        }
      },
      onError: setSubmitError,
      onSuccess: (result) => {
        removeStoredGuestBookingIdempotencyKey(roomId, selection);
        setIdempotencyKey(null);
        setHasPendingRecovery(false);
        setUncertainPayloadFingerprint(null);
        setIdempotencyMismatch(false);
        setSubmittedResult(result);
        setStep("submitted");
        const target = getGuestBookingConfirmationNavigation(result);
        navigate(target.to, target.options);
      },
    });
  }, [
    checkInExpiredError,
    guestForm,
    hasEditedUncertainDetails,
    hasPendingRecovery,
    idempotencyKey,
    idempotencyMismatch,
    matchedAvailableRoom,
    navigate,
    room,
    roomId,
    selection,
  ]);

  return (
    <GuestBookingPageView
      roomId={roomId}
      roomDetailsUrl={roomDetailsUrl}
      backToRoomsUrl={backToRoomsUrl}
      loading={loading}
      loadError={loadError}
      onRetryLoad={reloadData}
      selection={selection}
      availabilityValidation={availabilityValidation}
      room={room}
      matchedAvailableRoom={matchedAvailableRoom}
      step={step}
      guestForm={guestForm}
      fieldErrors={fieldErrors}
      checkInExpiredError={checkInExpiredError}
      isRecoveryMode={hasPendingRecovery}
      hasEditedUncertainDetails={hasEditedUncertainDetails}
      idempotencyMismatch={idempotencyMismatch}
      onStartNewBookingAttempt={handleStartNewBookingAttempt}
      submitError={submitError}
      submitting={submitting}
      submittedResult={submittedResult}
      onGuestFieldChange={handleGuestFieldChange}
      onProceedToReview={handleProceedToReview}
      onBackToDetails={() => {
        setSubmitError(null);
        setStep("details");
      }}
      onConfirmBooking={handleConfirmBooking}
    />
  );
}
