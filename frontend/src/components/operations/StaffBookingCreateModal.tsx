import {
  AlertTriangle,
  BedDouble,
  CalendarPlus,
  CheckCircle2,
  Printer,
  RefreshCw,
  Search,
  UserCheck,
  UserPlus,
  Wallet,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import {
  fetchStaffAvailability,
  fetchStaffCategories,
  type StaffAvailabilityParams,
} from "../../services/inventoryApi.ts";
import {
  createWalkInCustomer,
  lookupCustomerByPhone,
  searchCustomers,
  type CustomerSearchParams,
} from "../../services/operationsApi.ts";
import type {
  AcFilterValue,
  AuthUser,
  BookingType,
  CreateBookingPayload,
  CreateCustomerPayload,
  CustomerPhoneLookupResponse,
  CustomersListResponse,
  CustomerSummary,
  PaymentMethod,
  PublicAvailabilityResponse,
  PublicAvailableRoom,
  PublicBranch,
  RoomCategory,
  StaffBooking,
} from "../../types/api";
import {
  MAX_CUSTOMER_SEARCH_LENGTH,
  MAX_SPECIAL_REQUESTS_LENGTH,
  PROPERTY_TIME_ZONE,
  STAFF_BOOKING_SOURCES,
  SUPPORTED_PAYMENT_METHODS,
  buildCreateStaffBookingPayload,
  extractSelectableAvailableRooms,
  formatAvailableRoomEstimateSummary,
  formatBookingDateTime,
  getBookingSourceLabel,
  getBookingTypeLabel,
  getPaymentMethodLabel,
  isAvailableRoomPricedForBookingType,
  isoToPropertyDateTimeLocal,
  propertyDateTimeLocalToIsoUtc,
  validateCustomerSearchQuery,
  validateSpecialRequests,
  validateStaffAvailabilitySearchInput,
  validateWalkInCustomerInput,
  type AvailableRoomEstimateSummary,
  type CreateStaffBookingBuildResult,
  type OperationsRoleScope,
  type StaffAvailabilitySearchValidationResult,
  type StaffBookingSource,
  type WalkInCustomerValidationResult,
} from "../../utils/operations.ts";
import { formatInr } from "../../utils/format.ts";
import { DEFAULT_PHONE_COUNTRY } from "../../utils/authValidation.ts";
import { Button } from "../common/Button.tsx";
import { PhoneNumberField } from "../common/PhoneNumberField.tsx";

export const STAFF_BOOKING_PENDING_DISCLOSURE =
  "New staff bookings are created in Pending status and do not collect payments automatically. Pending bookings do not block room slots until confirmed — confirm the reservation after creation to lock the slot, and collect payments separately in the Payments panel.";

export const STAFF_BOOKING_ESTIMATE_DISCLOSURE =
  "Server availability preview estimate shown. Final unit rate, duration, and total amount are calculated authoritatively on creation.";

export const STAFF_BOOKING_WALKIN_NO_PASSWORD_NOTE =
  "Walk-in guest profiles are created without a password and cannot sign in via customer password login.";

export interface StaffBookingCreateFormState {
  branchId: string;
  bookingSource: StaffBookingSource;
  bookingType: BookingType;
  checkInLocal: string;
  checkOutLocal: string;
  guestCount: string;
  categoryId: string;
  acFilter: AcFilterValue;
  selectedRoomId: number | null;
  specialRequests: string;
  confirmImmediately?: boolean;
  offlinePaymentMethod?: PaymentMethod | "";
  offlineAmountPaid?: string;
  offlinePaymentReference?: string;
  offlinePaymentNotes?: string;
}

export interface WalkInCustomerFormState {
  fullName: string;
  email: string;
  phone: string;
  phoneCountry?: string;
}

export interface StaffBookingCreateFieldErrors {
  customer?: string;
  branchId?: string;
  bookingSource?: string;
  bookingType?: string;
  checkInLocal?: string;
  checkOutLocal?: string;
  guestCount?: string;
  roomId?: string;
  specialRequests?: string;
  offlinePayment?: string;
}

export interface StaffBookingCreateEvaluation {
  resolvedBranchId: number | null;
  customerSearchError: string | null;
  walkInValidation: WalkInCustomerValidationResult;
  availabilityValidation: StaffAvailabilitySearchValidationResult;
  availabilityStale: boolean;
  availableRooms: PublicAvailableRoom[];
  selectedRoom: PublicAvailableRoom | null;
  estimateSummary: AvailableRoomEstimateSummary | null;
  specialRequestsError: string | null;
  buildResult: CreateStaffBookingBuildResult;
  fieldErrors: StaffBookingCreateFieldErrors;
  isReadyToSubmit: boolean;
}

export interface StaffBookingCreateModalProps {
  isOpen: boolean;
  scope: OperationsRoleScope;
  user?: AuthUser | null;
  branches?: readonly PublicBranch[];
  categories?: readonly RoomCategory[];
  isSubmitting?: boolean;
  serverError?: string | null;
  createdBookingReceipt?: StaffBooking | null;
  availabilityInvalidationKey?: number;
  onDismissServerError?: () => void;
  onClose: () => void;
  onDoneReceipt?: () => void;
  onSubmit: (payload: CreateBookingPayload) => void | Promise<void>;
  onLookupCustomerByPhone?: (
    phone: string,
    phoneCountry?: string,
    signal?: AbortSignal
  ) => Promise<CustomerPhoneLookupResponse>;
  onSearchCustomers?: (
    params?: CustomerSearchParams,
    signal?: AbortSignal
  ) => Promise<CustomersListResponse>;
  onCreateCustomer?: (payload: CreateCustomerPayload) => Promise<CustomerSummary>;
  onCheckAvailability?: (
    params: StaffAvailabilityParams,
    signal?: AbortSignal
  ) => Promise<PublicAvailabilityResponse>;
  onLoadCategories?: (branchId: number, signal?: AbortSignal) => Promise<RoomCategory[]>;
}

export interface StaffBookingCreateModalViewProps extends StaffBookingCreateModalProps {
  idPrefix?: string;
  form: StaffBookingCreateFormState;
  evaluation: StaffBookingCreateEvaluation;
  selectedCustomer: CustomerSummary | null;
  customerSearchQuery: string;
  customerResults: readonly CustomerSummary[];
  customerPaginationTotal: number | null;
  customerSearching: boolean;
  customerSearchApiError: string | null;
  walkInOpen: boolean;
  walkInForm: WalkInCustomerFormState;
  walkInShowValidation: boolean;
  walkInSubmitting: boolean;
  walkInError: string | null;
  availableCategories: readonly RoomCategory[];
  categoriesLoading: boolean;
  categoriesError: string | null;
  availabilityChecking: boolean;
  availabilityError: string | null;
  availabilityResult: PublicAvailabilityResponse | null;
  availabilityStale?: boolean;
  availabilityConflictInvalidated?: boolean;
  showValidationErrors: boolean;
  localSubmitting?: boolean;
  phoneLookupNotice?: string | null;
  onFieldChange: <K extends keyof StaffBookingCreateFormState>(
    field: K,
    value: StaffBookingCreateFormState[K]
  ) => void;
  onCustomerSearchQueryChange: (query: string) => void;
  onSearchCustomersTrigger: () => void;
  onSelectCustomer: (customer: CustomerSummary) => void;
  onClearCustomer: () => void;
  onToggleWalkIn: (open: boolean) => void;
  onWalkInFieldChange: <K extends keyof WalkInCustomerFormState>(
    field: K,
    value: WalkInCustomerFormState[K]
  ) => void;
  onSubmitWalkIn: () => void;
  onRefreshAvailability: () => void;
  onFormSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

const HOUR_MS = 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * HOUR_MS;

/**
 * Build default IST check-in (next whole IST hour) and check-out (+2 hours) datetime-local values.
 */
export function createDefaultStaffScheduleLocal(referenceNowMs: number = Date.now()): {
  checkInLocal: string;
  checkOutLocal: string;
} {
  const safeNow = Number.isFinite(referenceNowMs) ? referenceNowMs : Date.now();
  const nextIstHourUtcMs =
    Math.ceil((safeNow + IST_OFFSET_MS) / HOUR_MS) * HOUR_MS - IST_OFFSET_MS;
  const checkInLocal = isoToPropertyDateTimeLocal(new Date(nextIstHourUtcMs).toISOString());
  const checkOutLocal = isoToPropertyDateTimeLocal(
    new Date(nextIstHourUtcMs + 2 * HOUR_MS).toISOString()
  );
  return { checkInLocal, checkOutLocal };
}

export function createInitialWalkInFormState(): WalkInCustomerFormState {
  return {
    fullName: "",
    email: "",
    phone: "",
    phoneCountry: DEFAULT_PHONE_COUNTRY,
  };
}

export function createInitialStaffBookingCreateFormState(
  scope: OperationsRoleScope,
  branches: readonly PublicBranch[] = [],
  referenceNowMs: number = Date.now()
): StaffBookingCreateFormState {
  let defaultBranchId = "";
  if (scope.isBranchManager && scope.effectiveBranchId !== null) {
    defaultBranchId = String(scope.effectiveBranchId);
  } else if (scope.isOwner) {
    if (scope.effectiveBranchId !== null) {
      defaultBranchId = String(scope.effectiveBranchId);
    } else if (branches.length === 1) {
      defaultBranchId = String(branches[0].id);
    }
  }

  const defaultSchedule = createDefaultStaffScheduleLocal(referenceNowMs);
  return {
    branchId: defaultBranchId,
    bookingSource: "walk_in",
    bookingType: "hourly",
    checkInLocal: defaultSchedule.checkInLocal,
    checkOutLocal: defaultSchedule.checkOutLocal,
    guestCount: "1",
    categoryId: "",
    acFilter: "all",
    selectedRoomId: null,
    specialRequests: "",
  };
}

function snapCheckOutForBookingType(
  checkInLocal: string,
  nextType: BookingType
): string | null {
  const ciIso = propertyDateTimeLocalToIsoUtc(checkInLocal);
  if (!ciIso) {
    return null;
  }
  const ciMs = Date.parse(ciIso);
  if (!Number.isFinite(ciMs)) {
    return null;
  }
  const durationHours = nextType === "full_day" ? 24 : 2;
  return isoToPropertyDateTimeLocal(new Date(ciMs + durationHours * HOUR_MS).toISOString()) || null;
}

function parseBranchIdNumber(rawBranchId: string): number | null {
  const trimmed = rawBranchId.trim();
  if (!trimmed) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

function acFilterToApiParam(acFilter: AcFilterValue): boolean | null {
  if (acFilter === "ac") {
    return true;
  }
  if (acFilter === "non_ac") {
    return false;
  }
  return null;
}

const AVAILABILITY_CRITERION_FIELDS: ReadonlySet<keyof StaffBookingCreateFormState> = new Set([
  "branchId",
  "bookingType",
  "checkInLocal",
  "checkOutLocal",
  "guestCount",
  "categoryId",
  "acFilter",
]);

/**
 * Return true only when editing `field` alters room availability search criteria.
 */
export function isAvailabilityCriterionField(field: keyof StaffBookingCreateFormState): boolean {
  return AVAILABILITY_CRITERION_FIELDS.has(field);
}

/**
 * Resolve the effective branch ID for staff booking creation without letting branch managers override scope.
 */
export function resolveEffectiveStaffBookingBranchId(
  scope: OperationsRoleScope,
  rawBranchId: string
): number | null {
  return scope.isBranchManager
    ? scope.effectiveBranchId ?? null
    : parseBranchIdNumber(rawBranchId);
}

/**
 * Canonical cache/comparison key over only the fields that affect room availability and pricing.
 */
export function buildAvailabilityCriteriaKey(params: {
  resolvedBranchId: number | null;
  bookingType: BookingType;
  checkInLocal: string;
  checkOutLocal: string;
  guestCount: string;
  categoryId: string;
  acFilter: AcFilterValue;
}): string {
  return JSON.stringify([
    params.resolvedBranchId,
    params.bookingType,
    params.checkInLocal.trim(),
    params.checkOutLocal.trim(),
    params.guestCount.trim(),
    params.categoryId.trim(),
    params.acFilter,
  ]);
}

/**
 * Pure form transition helper that invalidates selectedRoomId only when availability criteria change.
 */
export function applyStaffBookingCreateFieldChange<K extends keyof StaffBookingCreateFormState>(
  prev: StaffBookingCreateFormState,
  field: K,
  value: StaffBookingCreateFormState[K]
): { nextForm: StaffBookingCreateFormState; availabilityInvalidated: boolean } {
  if (prev[field] === value) {
    return { nextForm: prev, availabilityInvalidated: false };
  }

  const next: StaffBookingCreateFormState = { ...prev, [field]: value };
  if (field === "branchId") {
    next.categoryId = "";
    next.selectedRoomId = null;
  } else if (field === "bookingType") {
    const snapped = snapCheckOutForBookingType(prev.checkInLocal, value as BookingType);
    if (snapped) {
      next.checkOutLocal = snapped;
    }
    next.selectedRoomId = null;
  } else if (isAvailabilityCriterionField(field)) {
    next.selectedRoomId = null;
  }

  return {
    nextForm: next,
    availabilityInvalidated: isAvailabilityCriterionField(field),
  };
}

/**
 * Pure form transition helper that clears selectedRoomId after a server availability conflict
 * while preserving the entered guest selection, branch, schedule, and booking details.
 */
export function invalidateStaffBookingAvailabilitySelection(
  prev: StaffBookingCreateFormState
): StaffBookingCreateFormState {
  return prev.selectedRoomId === null ? prev : { ...prev, selectedRoomId: null };
}

/**
 * Pure validation & derivation for StaffBookingCreateModal so controller and tests share one rule set.
 */
export function evaluateStaffBookingCreateForm(params: {
  scope: OperationsRoleScope;
  form: StaffBookingCreateFormState;
  selectedCustomer: CustomerSummary | null;
  customerSearchQuery: string;
  walkInForm: WalkInCustomerFormState;
  availabilityResult: PublicAvailabilityResponse | null;
  availabilityChecking: boolean;
  availabilityError: string | null;
  availabilityStale?: boolean;
  availabilityConflictInvalidated?: boolean;
  availabilityValidation?: StaffAvailabilitySearchValidationResult;
}): StaffBookingCreateEvaluation {
  const {
    scope,
    form,
    selectedCustomer,
    customerSearchQuery,
    walkInForm,
    availabilityResult,
    availabilityChecking,
    availabilityError,
    availabilityStale = false,
    availabilityConflictInvalidated = false,
  } = params;

  const resolvedBranchId = resolveEffectiveStaffBookingBranchId(scope, form.branchId);

  const searchValidation = validateCustomerSearchQuery(customerSearchQuery);
  const walkInValidation = validateWalkInCustomerInput({
    fullName: walkInForm.fullName,
    email: walkInForm.email,
    phone: walkInForm.phone,
    phoneCountry: walkInForm.phoneCountry,
  });

  const fieldErrors: StaffBookingCreateFieldErrors = {};

  if (!selectedCustomer) {
    fieldErrors.customer = "Select an existing customer or create a walk-in guest profile.";
  }

  if (scope.missingAssignedBranch || (!scope.isOwner && !scope.isBranchManager)) {
    fieldErrors.branchId = "Your account does not have an authorized branch scope.";
  } else if (resolvedBranchId === null) {
    fieldErrors.branchId = "Select a branch before searching available rooms.";
  }

  if (!STAFF_BOOKING_SOURCES.includes(form.bookingSource)) {
    fieldErrors.bookingSource = "Booking source must be Walk-In or Offline.";
  }

  if (form.bookingType !== "hourly" && form.bookingType !== "full_day") {
    fieldErrors.bookingType = "Booking type must be Hourly or Full-Day.";
  }

  const ciUtc = propertyDateTimeLocalToIsoUtc(form.checkInLocal);
  const coUtc = propertyDateTimeLocalToIsoUtc(form.checkOutLocal);
  if (!ciUtc) {
    fieldErrors.checkInLocal = "Enter a valid check-in date and time (Asia/Kolkata).";
  }
  if (!coUtc) {
    fieldErrors.checkOutLocal = "Enter a valid check-out date and time (Asia/Kolkata).";
  }

  const availabilityValidation =
    params.availabilityValidation ??
    validateStaffAvailabilitySearchInput({
      scope,
      branchId: resolvedBranchId,
      bookingType: form.bookingType,
      checkInLocal: form.checkInLocal,
      checkOutLocal: form.checkOutLocal,
      guestCountInput: form.guestCount,
      categoryId: form.categoryId || null,
      isAc: acFilterToApiParam(form.acFilter),
      requireBranchForOwner: true,
    });

  const effectiveAvailabilityStale = Boolean(availabilityStale);
  const effectiveAvailabilityInvalidated =
    effectiveAvailabilityStale || Boolean(availabilityConflictInvalidated);
  const availableRooms = effectiveAvailabilityInvalidated
    ? []
    : extractSelectableAvailableRooms(availabilityResult, {
        branchId: resolvedBranchId,
      });
  const selectedRoom =
    !effectiveAvailabilityInvalidated && form.selectedRoomId !== null
      ? availableRooms.find((room) => room.id === form.selectedRoomId) ?? null
      : null;

  const estimateSummary = selectedRoom
    ? formatAvailableRoomEstimateSummary(selectedRoom, form.bookingType)
    : null;

  const parsedGuestCount = Number(form.guestCount.trim());
  const effectiveMaxOccupancy = selectedRoom?.effective_max_occupancy ?? undefined;
  const effectiveMinHours = selectedRoom?.effective_min_booking_hours ?? undefined;

  if (!form.guestCount.trim() || !Number.isInteger(parsedGuestCount) || parsedGuestCount < 1) {
    fieldErrors.guestCount = "Guest count must be a whole number of at least 1.";
  } else if (effectiveMaxOccupancy !== undefined && parsedGuestCount > effectiveMaxOccupancy) {
    fieldErrors.guestCount = `Guest count cannot exceed room capacity (${effectiveMaxOccupancy} guest${effectiveMaxOccupancy === 1 ? "" : "s"}).`;
  }

  if (ciUtc && coUtc) {
    const ciMs = Date.parse(ciUtc);
    const coMs = Date.parse(coUtc);
    if (coMs <= ciMs) {
      fieldErrors.checkOutLocal = "Check-out date and time must be later than check-in.";
    } else if (form.bookingType === "hourly") {
      const diffMs = coMs - ciMs;
      if (diffMs % HOUR_MS !== 0) {
        fieldErrors.checkOutLocal = "Hourly bookings must use whole-hour durations.";
      } else if (effectiveMinHours !== undefined && diffMs / HOUR_MS < effectiveMinHours) {
        fieldErrors.checkOutLocal = `Selected room requires at least ${effectiveMinHours} hour(s).`;
      }
    } else if ((coMs - ciMs) % (24 * HOUR_MS) !== 0) {
      fieldErrors.checkOutLocal = "Full-day bookings must use whole 24-hour day increments.";
    }
  }

  if (!selectedRoom) {
    fieldErrors.roomId = availabilityConflictInvalidated
      ? "Previous availability snapshot expired after a conflict — refresh availability and select a room."
      : effectiveAvailabilityStale
        ? "Availability criteria changed — wait for updated rooms and select a room."
        : "Select an available room for the chosen stay window.";
  } else if (!isAvailableRoomPricedForBookingType(selectedRoom, form.bookingType)) {
    fieldErrors.roomId =
      "Pricing is not configured for this room and stay option. Configure a room or category rate before creating a booking.";
  }

  const specialReqValidation = validateSpecialRequests(form.specialRequests);
  if (!specialReqValidation.valid && specialReqValidation.error) {
    fieldErrors.specialRequests = specialReqValidation.error;
  }

  const confirmNow = Boolean(form.confirmImmediately);
  const chosenMethod = (form.offlinePaymentMethod ?? "") as PaymentMethod | "";
  const rawPaid = (form.offlineAmountPaid ?? "").trim();
  let parsedAmountPaid = 0;
  if (confirmNow && chosenMethod !== "") {
    if (rawPaid === "") {
      fieldErrors.offlinePayment = "Enter an amount paid (or select Pay Later).";
    } else {
      const n = Number(rawPaid);
      if (!Number.isFinite(n) || n < 0) {
        fieldErrors.offlinePayment = "Amount paid must be zero or a positive INR amount.";
      } else if (
        estimateSummary &&
        estimateSummary.estimatedTotal !== null &&
        n > estimateSummary.estimatedTotal
      ) {
        fieldErrors.offlinePayment = `Amount paid cannot exceed estimated booking total (${formatInr(
          estimateSummary.estimatedTotal
        )}).`;
      } else {
        parsedAmountPaid = Math.round(n * 100) / 100;
      }
    }
  }

  const buildResult = buildCreateStaffBookingPayload({
    scope,
    userId: selectedCustomer?.id ?? null,
    branchId: resolvedBranchId,
    roomId: selectedRoom?.id ?? null,
    categoryId: selectedRoom ? undefined : form.categoryId || undefined,
    isAc: selectedRoom ? undefined : acFilterToApiParam(form.acFilter),
    bookingType: form.bookingType,
    bookingSource: form.bookingSource,
    checkInLocal: form.checkInLocal,
    checkOutLocal: form.checkOutLocal,
    guestCount: form.guestCount,
    specialRequests: form.specialRequests,
    minBookingHours: effectiveMinHours,
    maxOccupancy: effectiveMaxOccupancy,
    confirm: confirmNow,
    initialPayment:
      confirmNow && chosenMethod !== "" && parsedAmountPaid > 0
        ? {
            paymentMethod: chosenMethod,
            amountPaid: parsedAmountPaid,
            transactionReference: form.offlinePaymentReference,
            notes: form.offlinePaymentNotes,
          }
        : null,
  });

  const isReadyToSubmit = Boolean(
    buildResult.valid &&
      buildResult.payload &&
      selectedCustomer &&
      selectedRoom &&
      availabilityResult !== null &&
      !effectiveAvailabilityInvalidated &&
      !availabilityChecking &&
      !availabilityError &&
      Object.keys(fieldErrors).length === 0
  );

  return {
    resolvedBranchId,
    customerSearchError: searchValidation.valid ? null : searchValidation.error,
    walkInValidation,
    availabilityValidation,
    availabilityStale: effectiveAvailabilityInvalidated,
    availableRooms,
    selectedRoom,
    estimateSummary,
    specialRequestsError: specialReqValidation.valid ? null : specialReqValidation.error,
    buildResult,
    fieldErrors,
    isReadyToSubmit,
  };
}

export function StaffBookingCreateModalView({
  idPrefix = "ops-staff-create-booking",
  isOpen,
  scope,
  user = null,
  branches = [],
  isSubmitting = false,
  serverError = null,
  createdBookingReceipt = null,
  onDismissServerError,
  onClose,
  onDoneReceipt,
  form,
  evaluation,
  selectedCustomer,
  customerSearchQuery,
  customerResults,
  customerPaginationTotal,
  customerSearching,
  customerSearchApiError,
  walkInOpen,
  walkInForm,
  walkInShowValidation,
  walkInSubmitting,
  walkInError,
  availableCategories,
  categoriesLoading,
  categoriesError,
  availabilityChecking,
  availabilityError,
  availabilityResult,
  availabilityConflictInvalidated = false,
  showValidationErrors,
  localSubmitting = false,
  phoneLookupNotice = null,
  onFieldChange,
  onCustomerSearchQueryChange,
  onSearchCustomersTrigger,
  onSelectCustomer,
  onClearCustomer,
  onToggleWalkIn,
  onWalkInFieldChange,
  onSubmitWalkIn,
  onRefreshAvailability,
  onFormSubmit,
}: StaffBookingCreateModalViewProps) {
  if (!isOpen) {
    return null;
  }

  const headingId = `${idPrefix}-heading`;
  const searchId = `${idPrefix}-customer-search`;
  const walkInNameId = `${idPrefix}-walkin-name`;
  const walkInEmailId = `${idPrefix}-walkin-email`;
  const walkInPhoneId = `${idPrefix}-walkin-phone`;
  const branchId = `${idPrefix}-branch`;
  const sourceId = `${idPrefix}-source`;
  const typeId = `${idPrefix}-type`;
  const checkInId = `${idPrefix}-check-in`;
  const checkOutId = `${idPrefix}-check-out`;
  const guestCountId = `${idPrefix}-guests`;
  const categoryId = `${idPrefix}-category`;
  const acId = `${idPrefix}-ac`;
  const specialReqId = `${idPrefix}-special-requests`;

  const isBusy = Boolean(isSubmitting) || Boolean(localSubmitting);
  const disableClose = isBusy || walkInSubmitting;
  const fieldErrors = evaluation.fieldErrors;

  const fixedBranch =
    scope.isBranchManager && evaluation.resolvedBranchId !== null
      ? branches.find((b) => b.id === evaluation.resolvedBranchId) ?? null
      : null;
  const selectedBranchObj =
    evaluation.resolvedBranchId !== null
      ? branches.find((b) => b.id === evaluation.resolvedBranchId) ?? null
      : null;

  const resolvedBranchLabel = scope.isBranchManager
    ? user?.branch
      ? `${user.branch.name} (${user.branch.code})`
      : fixedBranch
        ? `${fixedBranch.name} (${fixedBranch.code})`
        : evaluation.resolvedBranchId !== null
          ? `Branch #${evaluation.resolvedBranchId}`
          : "Missing Assigned Branch"
    : selectedBranchObj
      ? `${selectedBranchObj.name} (${selectedBranchObj.code})`
      : evaluation.resolvedBranchId !== null
        ? `Branch #${evaluation.resolvedBranchId}`
        : "Not selected";

  const showWalkInNameErr =
    (walkInShowValidation || walkInForm.fullName.length > 0) &&
    Boolean(evaluation.walkInValidation.errors.fullName);
  const showWalkInEmailErr =
    (walkInShowValidation || walkInForm.email.length > 0) &&
    Boolean(evaluation.walkInValidation.errors.email);
  const showWalkInPhoneErr =
    (walkInShowValidation || walkInForm.phone.length > 0) &&
    Boolean(evaluation.walkInValidation.errors.phone);

  const showBranchErr = showValidationErrors && Boolean(fieldErrors.branchId);
  const showCiErr = (showValidationErrors || form.checkInLocal.length > 0) && Boolean(fieldErrors.checkInLocal);
  const showCoErr = (showValidationErrors || form.checkOutLocal.length > 0) && Boolean(fieldErrors.checkOutLocal);
  const showGuestErr = (showValidationErrors || form.guestCount.length > 0) && Boolean(fieldErrors.guestCount);
  const showReqErr = Boolean(fieldErrors.specialRequests);

  const checkInIsoPreview = propertyDateTimeLocalToIsoUtc(form.checkInLocal);
  const checkOutIsoPreview = propertyDateTimeLocalToIsoUtc(form.checkOutLocal);

  if (createdBookingReceipt) {
    const receiptPaid = createdBookingReceipt.paid_amount ?? 0;
    const receiptBalance =
      createdBookingReceipt.outstanding_balance ??
      Math.max(0, createdBookingReceipt.total_amount - receiptPaid);
    return (
      <div
        className="modal-backdrop"
        role="presentation"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            (onDoneReceipt ?? onClose)();
          }
        }}
      >
        <div
          className="modal-dialog modal-dialog-md"
          role="dialog"
          aria-modal="true"
          aria-label="Printable Offline Booking Receipt"
        >
          <div className="modal-header">
            <div>
              <span className="eyebrow">Booking Created &amp; Receipt Ready</span>
              <h3 style={{ marginTop: "4px" }}>
                Reservation {createdBookingReceipt.booking_reference}
              </h3>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={onDoneReceipt ?? onClose}
              aria-label="Close booking receipt"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <div className="modal-body">
            <div className="avail-banner avail-banner-success" role="status">
              <div className="avail-banner-title">
                <CheckCircle2 size={16} aria-hidden="true" />
                <span>
                  {createdBookingReceipt.status === "confirmed"
                    ? "Reservation confirmed & room allocated"
                    : "Pending reservation created"}
                </span>
              </div>
            </div>

            <div className="ops-mobile-meta-grid">
              <div>
                <span className="ops-cell-secondary">Booking Reference</span>
                <div className="ops-cell-primary ops-cell-mono">
                  {createdBookingReceipt.booking_reference}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Branch</span>
                <div className="ops-cell-primary">
                  {createdBookingReceipt.branch?.name ?? `Branch #${createdBookingReceipt.branch_id}`}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Guest</span>
                <div className="ops-cell-primary">
                  {createdBookingReceipt.guest?.full_name ??
                    createdBookingReceipt.customer?.full_name ??
                    "Guest"}
                </div>
                <div className="ops-cell-secondary">
                  {createdBookingReceipt.guest?.phone ?? createdBookingReceipt.customer?.phone ?? ""}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Room &amp; Category</span>
                <div className="ops-cell-primary">
                  {createdBookingReceipt.room?.category_name ?? "Standard"} (
                  {createdBookingReceipt.room?.is_ac === false ? "Non-AC" : "AC"}) &middot; Room{" "}
                  {createdBookingReceipt.room?.room_number ?? createdBookingReceipt.room_id}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Check-In (IST)</span>
                <div className="ops-cell-primary">
                  {formatBookingDateTime(createdBookingReceipt.check_in_at)}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Check-Out (IST)</span>
                <div className="ops-cell-primary">
                  {formatBookingDateTime(createdBookingReceipt.check_out_at)}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Total Booking Amount</span>
                <div className="ops-cell-primary">
                  {formatInr(createdBookingReceipt.total_amount)}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Paid / Remaining Balance</span>
                <div className="ops-cell-primary">
                  Paid: {formatInr(receiptPaid)} &middot; Due: {formatInr(receiptBalance)}
                </div>
              </div>
            </div>

            <div className="modal-footer">
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  if (typeof window !== "undefined" && typeof window.print === "function") {
                    window.print();
                  }
                }}
              >
                <Printer size={15} aria-hidden="true" />
                Print Receipt
              </Button>
              <Button type="button" variant="primary" onClick={onDoneReceipt ?? onClose}>
                Done
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !disableClose) {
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
            <span className="eyebrow">Front-Desk Reservation</span>
            <h3 id={headingId} style={{ marginTop: "4px" }}>
              New Walk-In / Offline Booking
            </h3>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={disableClose}
            aria-label="Close new booking dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={onFormSubmit} className="modal-body" noValidate>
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
                    aria-label="Dismiss booking creation error"
                  >
                    Dismiss
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* 1. Customer Selection & Walk-In Onboarding */}
          <section className="override-card" style={{ padding: "14px" }} aria-label="Guest profile">
            <div className="override-card-top" style={{ marginBottom: "10px" }}>
              <span className="field-label" style={{ margin: 0 }}>
                1. Guest Profile
              </span>
              {selectedCustomer ? (
                <span className="badge badge-success">
                  <UserCheck size={13} aria-hidden="true" /> Guest Selected
                </span>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isBusy || walkInSubmitting}
                  onClick={() => onToggleWalkIn(!walkInOpen)}
                >
                  <UserPlus size={14} aria-hidden="true" />
                  {walkInOpen ? "Hide New Guest Form" : "New Walk-In Guest"}
                </Button>
              )}
            </div>

            {selectedCustomer ? (
              <div className="ops-choice-card ops-choice-card-selected" role="status">
                <div className="override-card-top">
                  <div>
                    <div className="ops-cell-primary">{selectedCustomer.full_name}</div>
                    <div className="ops-cell-secondary">
                      {selectedCustomer.email}
                      {selectedCustomer.phone ? ` · ${selectedCustomer.phone}` : ""}
                      {` · Customer #${selectedCustomer.id}`}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isBusy}
                    onClick={onClearCustomer}
                  >
                    Change Guest
                  </Button>
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                {phoneLookupNotice ? (
                  <div className="avail-banner avail-banner-success" role="status">
                    <span>{phoneLookupNotice}</span>
                  </div>
                ) : null}

                <div className="field-group">
                  <label htmlFor={searchId} className="field-label">
                    Search existing customer by phone number, name, or email
                  </label>
                  <div className="ops-search-row">
                    <input
                      id={searchId}
                      type="search"
                      maxLength={MAX_CUSTOMER_SEARCH_LENGTH}
                      className={`input${evaluation.customerSearchError ? " input-invalid" : ""}`}
                      placeholder="Search existing guests before creating a new profile..."
                      disabled={isBusy || walkInSubmitting}
                      value={customerSearchQuery}
                      aria-invalid={Boolean(evaluation.customerSearchError)}
                      onChange={(event) => onCustomerSearchQueryChange(event.target.value)}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={isBusy || customerSearching || Boolean(evaluation.customerSearchError)}
                      onClick={onSearchCustomersTrigger}
                    >
                      <Search size={14} aria-hidden="true" />
                      {customerSearching ? "Searching..." : "Search"}
                    </Button>
                  </div>
                  {evaluation.customerSearchError ? (
                    <span className="field-error" role="alert">
                      {evaluation.customerSearchError}
                    </span>
                  ) : (
                    <span className="field-hint">
                      Search existing customers first to prevent duplicate guest accounts.
                    </span>
                  )}
                </div>

                {customerSearchApiError ? (
                  <div className="avail-banner avail-banner-error" role="alert">
                    <span>{customerSearchApiError}</span>
                  </div>
                ) : null}

                {customerSearching ? (
                  <div className="ops-status-note">Searching active customer directory...</div>
                ) : customerResults.length > 0 ? (
                  <div>
                    <div className="ops-cell-secondary" style={{ marginBottom: "6px" }}>
                      Showing {customerResults.length}
                      {customerPaginationTotal !== null ? ` of ${customerPaginationTotal}` : ""} active
                      guest{customerResults.length === 1 ? "" : "s"}
                    </div>
                    <div className="ops-choice-list ops-choice-list-2" role="list" aria-label="Matching customers">
                      {customerResults.map((customer) => (
                        <button
                          key={customer.id}
                          type="button"
                          role="listitem"
                          className="ops-choice-card"
                          disabled={isBusy || walkInSubmitting}
                          onClick={() => onSelectCustomer(customer)}
                        >
                          <div className="override-card-top">
                            <span className="ops-cell-primary">{customer.full_name}</span>
                            <span className="badge badge-neutral">Select</span>
                          </div>
                          <span className="ops-cell-secondary">{customer.email}</span>
                          <span className="ops-cell-secondary">
                            {customer.phone ?? "No phone"} · #{customer.id}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : !customerSearchApiError && customerSearchQuery.trim() ? (
                  <div className="avail-banner" style={{ border: "1px solid var(--color-border)" }}>
                    <span>
                      No active customer found matching &ldquo;{customerSearchQuery.trim()}&rdquo;. You can
                      create a walk-in guest profile below.
                    </span>
                  </div>
                ) : null}

                {walkInOpen ? (
                  <div
                    className="override-field-card"
                    style={{ marginTop: "4px" }}
                    role="region"
                    aria-label="Create walk-in customer profile"
                  >
                    <div className="override-card-top">
                      <span className="field-label" style={{ margin: 0 }}>
                        New Walk-In Guest Profile (Passwordless)
                      </span>
                    </div>
                    <p className="field-hint">{STAFF_BOOKING_WALKIN_NO_PASSWORD_NOTE}</p>

                    {walkInError ? (
                      <div className="avail-banner avail-banner-error" role="alert">
                        <span>{walkInError}</span>
                      </div>
                    ) : null}

                    <div className="form-grid-2">
                      <div className="field-group">
                        <label htmlFor={walkInNameId} className="field-label">
                          Full name *
                        </label>
                        <input
                          id={walkInNameId}
                          type="text"
                          maxLength={120}
                          disabled={isBusy || walkInSubmitting}
                          className={`input${showWalkInNameErr ? " input-invalid" : ""}`}
                          value={walkInForm.fullName}
                          aria-invalid={showWalkInNameErr}
                          onChange={(event) => onWalkInFieldChange("fullName", event.target.value)}
                          placeholder="e.g. Vikram Mehta"
                        />
                        {showWalkInNameErr ? (
                          <span className="field-error" role="alert">
                            {evaluation.walkInValidation.errors.fullName}
                          </span>
                        ) : null}
                      </div>

                      <div className="field-group">
                        <label htmlFor={walkInPhoneId} className="field-label">
                          Phone number *
                        </label>
                        <PhoneNumberField
                          id={walkInPhoneId}
                          phone={walkInForm.phone}
                          phoneCountry={walkInForm.phoneCountry ?? DEFAULT_PHONE_COUNTRY}
                          disabled={isBusy || walkInSubmitting}
                          inputClassName={`input${showWalkInPhoneErr ? " input-invalid" : ""}`}
                          error={showWalkInPhoneErr ? evaluation.walkInValidation.errors.phone : undefined}
                          onPhoneChange={(val) => onWalkInFieldChange("phone", val)}
                          onCountryChange={(country) => onWalkInFieldChange("phoneCountry", country)}
                        />
                        {showWalkInPhoneErr ? (
                          <span className="field-error" role="alert">
                            {evaluation.walkInValidation.errors.phone}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="field-group">
                      <label htmlFor={walkInEmailId} className="field-label">
                        Email address *
                      </label>
                      <input
                        id={walkInEmailId}
                        type="email"
                        maxLength={255}
                        disabled={isBusy || walkInSubmitting}
                        className={`input${showWalkInEmailErr ? " input-invalid" : ""}`}
                        value={walkInForm.email}
                        aria-invalid={showWalkInEmailErr}
                        onChange={(event) => onWalkInFieldChange("email", event.target.value)}
                        placeholder="guest@example.com"
                      />
                      {showWalkInEmailErr ? (
                        <span className="field-error" role="alert">
                          {evaluation.walkInValidation.errors.email}
                        </span>
                      ) : null}
                    </div>

                    <div className="ops-inline-badges" style={{ justifyContent: "flex-end" }}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={walkInSubmitting || isBusy}
                        onClick={() => onToggleWalkIn(false)}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={walkInSubmitting || isBusy}
                        onClick={onSubmitWalkIn}
                      >
                        <UserPlus size={14} aria-hidden="true" />
                        {walkInSubmitting ? "Creating Guest..." : "Create Walk-In Guest"}
                      </Button>
                    </div>
                  </div>
                ) : null}

                {fieldErrors.customer ? (
                  showValidationErrors ? (
                    <span className="field-error" role="alert">
                      {fieldErrors.customer}
                    </span>
                  ) : (
                    <div className="avail-banner avail-banner-warning" role="note">
                      <span>{fieldErrors.customer}</span>
                    </div>
                  )
                ) : null}
              </div>
            )}
          </section>

          {/* 2. Branch, Booking Source & Schedule */}
          <section className="override-card" style={{ padding: "14px" }} aria-label="Stay and branch details">
            <span className="field-label" style={{ marginBottom: "10px", display: "block" }}>
              2. Branch, Source &amp; Stay Schedule ({PROPERTY_TIME_ZONE})
            </span>

            <div className="form-grid-2">
              <div className="field-group">
                <label htmlFor={branchId} className="field-label">
                  Branch
                </label>
                {scope.isBranchManager ? (
                  <input
                    id={branchId}
                    type="text"
                    readOnly
                    className="input input-readonly"
                    value={resolvedBranchLabel}
                    aria-describedby={`${branchId}-hint`}
                  />
                ) : (
                  <select
                    id={branchId}
                    className={`select${showBranchErr ? " input-invalid" : ""}`}
                    disabled={isBusy}
                    value={form.branchId}
                    aria-invalid={showBranchErr}
                    onChange={(event) => onFieldChange("branchId", event.target.value)}
                  >
                    <option value="">Select branch...</option>
                    {branches.map((branch) => (
                      <option key={branch.id} value={String(branch.id)}>
                        {branch.name} ({branch.code} · {branch.city})
                      </option>
                    ))}
                  </select>
                )}
                {fieldErrors.branchId ? (
                  <span
                    className={showBranchErr ? "field-error" : "field-hint"}
                    role={showBranchErr ? "alert" : undefined}
                  >
                    {fieldErrors.branchId}
                  </span>
                ) : (
                  <span id={`${branchId}-hint`} className="field-hint">
                    {scope.isBranchManager
                      ? "Locked to your assigned branch (enforced by server)."
                      : "Target branch for availability and reservation."}
                  </span>
                )}
              </div>

              <div className="field-group">
                <label htmlFor={sourceId} className="field-label">
                  Booking source
                </label>
                <select
                  id={sourceId}
                  className="select"
                  disabled={isBusy}
                  value={form.bookingSource}
                  onChange={(event) =>
                    onFieldChange("bookingSource", event.target.value as StaffBookingSource)
                  }
                >
                  {STAFF_BOOKING_SOURCES.map((sourceValue) => (
                    <option key={sourceValue} value={sourceValue}>
                      {getBookingSourceLabel(sourceValue)}
                    </option>
                  ))}
                </select>
                <span className="field-hint">
                  Use Walk-In for desk arrivals or Offline for phone/desk reservations.
                </span>
              </div>

              <div className="field-group">
                <label htmlFor={typeId} className="field-label">
                  Stay option
                </label>
                <select
                  id={typeId}
                  className="select"
                  disabled={isBusy}
                  value={form.bookingType}
                  onChange={(event) =>
                    onFieldChange("bookingType", event.target.value as BookingType)
                  }
                >
                  <option value="hourly">Hourly (whole hours)</option>
                  <option value="full_day">Full-Day (24h increments)</option>
                </select>
              </div>

              <div className="field-group">
                <label htmlFor={guestCountId} className="field-label">
                  Guests
                </label>
                <input
                  id={guestCountId}
                  type="number"
                  min={1}
                  max={evaluation.selectedRoom?.effective_max_occupancy ?? undefined}
                  step={1}
                  disabled={isBusy}
                  className={`input${showGuestErr ? " input-invalid" : ""}`}
                  value={form.guestCount}
                  aria-invalid={showGuestErr}
                  onChange={(event) => onFieldChange("guestCount", event.target.value)}
                />
                {showGuestErr ? (
                  <span className="field-error" role="alert">
                    {fieldErrors.guestCount}
                  </span>
                ) : (
                  <span className="field-hint">
                    {evaluation.selectedRoom?.effective_max_occupancy
                      ? `Selected room max occupancy: ${evaluation.selectedRoom.effective_max_occupancy} guests.`
                      : "Minimum 1 guest."}
                  </span>
                )}
              </div>

              <div className="field-group">
                <label htmlFor={checkInId} className="field-label">
                  Check-in ({PROPERTY_TIME_ZONE} IST)
                </label>
                <input
                  id={checkInId}
                  type="datetime-local"
                  disabled={isBusy}
                  className={`input${showCiErr ? " input-invalid" : ""}`}
                  value={form.checkInLocal}
                  aria-invalid={showCiErr}
                  onChange={(event) => onFieldChange("checkInLocal", event.target.value)}
                />
                {showCiErr ? (
                  <span className="field-error" role="alert">
                    {fieldErrors.checkInLocal}
                  </span>
                ) : null}
              </div>

              <div className="field-group">
                <label htmlFor={checkOutId} className="field-label">
                  Check-out ({PROPERTY_TIME_ZONE} IST)
                </label>
                <input
                  id={checkOutId}
                  type="datetime-local"
                  disabled={isBusy}
                  className={`input${showCoErr ? " input-invalid" : ""}`}
                  value={form.checkOutLocal}
                  aria-invalid={showCoErr}
                  onChange={(event) => onFieldChange("checkOutLocal", event.target.value)}
                />
                {showCoErr ? (
                  <span className="field-error" role="alert">
                    {fieldErrors.checkOutLocal}
                  </span>
                ) : null}
              </div>

              <div className="field-group" style={{ gridColumn: "1 / -1" }}>
                <span className="field-label">Quick package duration</span>
                <div className="ops-inline-badges">
                  {([1, 2, 4, 6, 12, 24] as const).map((hrs) => (
                    <button
                      key={hrs}
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={isBusy}
                      onClick={() => {
                        const ciIso = propertyDateTimeLocalToIsoUtc(form.checkInLocal);
                        if (!ciIso) return;
                        const ciMs = Date.parse(ciIso);
                        if (!Number.isFinite(ciMs)) return;
                        if (hrs === 24) {
                          onFieldChange("bookingType", "full_day");
                        } else if (form.bookingType !== "hourly") {
                          onFieldChange("bookingType", "hourly");
                        }
                        const coLocal = isoToPropertyDateTimeLocal(
                          new Date(ciMs + hrs * HOUR_MS).toISOString()
                        );
                        if (coLocal) {
                          onFieldChange("checkOutLocal", coLocal);
                        }
                      }}
                    >
                      {hrs === 24 ? "24h (Full Day)" : `${hrs}h`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field-group">
                <label htmlFor={categoryId} className="field-label">
                  Room category filter (optional)
                </label>
                <select
                  id={categoryId}
                  className="select"
                  disabled={isBusy || evaluation.resolvedBranchId === null || categoriesLoading}
                  value={form.categoryId}
                  onChange={(event) => onFieldChange("categoryId", event.target.value)}
                >
                  <option value="">All active categories</option>
                  {availableCategories.map((cat) => (
                    <option key={cat.id} value={String(cat.id)}>
                      {cat.name}
                    </option>
                  ))}
                </select>
                {categoriesError ? (
                  <span className="field-hint">{categoriesError}</span>
                ) : null}
              </div>

              <div className="field-group">
                <label htmlFor={acId} className="field-label">
                  AC preference (optional)
                </label>
                <select
                  id={acId}
                  className="select"
                  disabled={isBusy}
                  value={form.acFilter}
                  onChange={(event) => onFieldChange("acFilter", event.target.value as AcFilterValue)}
                >
                  <option value="all">All rooms (AC &amp; Non-AC)</option>
                  <option value="ac">AC only</option>
                  <option value="non_ac">Non-AC only</option>
                </select>
              </div>
            </div>
          </section>

          {/* 3. Available Rooms & Server Estimates */}
          <section className="override-card" style={{ padding: "14px" }} aria-label="Available rooms">
            <div className="override-card-top" style={{ marginBottom: "10px" }}>
              <span className="avail-banner-title">
                <BedDouble size={16} aria-hidden="true" />
                <span>3. Available Rooms</span>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isBusy || availabilityChecking || !evaluation.availabilityValidation.valid}
                onClick={onRefreshAvailability}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {availabilityChecking ? "Checking..." : "Refresh Availability"}
              </Button>
            </div>

            {!evaluation.availabilityValidation.valid ? (
              <div className="avail-banner" style={{ border: "1px solid var(--color-border)" }}>
                <span>
                  {evaluation.availabilityValidation.error ??
                    "Choose a branch and valid stay window to check room availability."}
                </span>
              </div>
            ) : availabilityChecking ? (
              <div className="avail-banner" style={{ border: "1px solid var(--color-border)" }}>
                <span>Loading available rooms and server rate estimates...</span>
              </div>
            ) : availabilityError ? (
              <div className="avail-banner avail-banner-error" role="alert">
                <div className="override-card-top">
                  <span>{availabilityError}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onRefreshAvailability}
                  >
                    Retry
                  </Button>
                </div>
              </div>
            ) : availabilityConflictInvalidated ? (
              <div className="avail-banner avail-banner-warning" role="status">
                <span>
                  Previous room availability was invalidated after a reservation conflict. Entered
                  guest and stay details are preserved — click &ldquo;Refresh Availability&rdquo; or
                  update stay criteria to load fresh rooms before retrying.
                </span>
              </div>
            ) : evaluation.availabilityStale ? (
              <div className="avail-banner avail-banner-warning" role="status">
                <span>
                  Stay criteria changed — checking updated room availability and server pricing. Outdated
                  room options and estimates have been cleared.
                </span>
              </div>
            ) : availabilityResult === null ? (
              <div className="avail-banner" style={{ border: "1px solid var(--color-border)" }}>
                <span>
                  Availability will update automatically for your selected criteria, or click &ldquo;Refresh
                  Availability&rdquo; to inspect bookable rooms now.
                </span>
              </div>
            ) : evaluation.availableRooms.length === 0 ? (
              <div className="avail-banner avail-banner-warning" role="status">
                <span>
                  No bookable rooms are available for the selected branch, filters, and dates. Rooms in
                  cleaning, maintenance, or out-of-service operational statuses and overlapping confirmed or
                  checked-in stays are excluded.
                </span>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                <div className="ops-cell-secondary">
                  {evaluation.availableRooms.length} bookable room
                  {evaluation.availableRooms.length === 1 ? "" : "s"} returned by server availability
                </div>

                <div className="ops-choice-list ops-choice-list-2" role="list" aria-label="Available rooms">
                  {evaluation.availableRooms.map((room) => {
                    const isSelected = evaluation.selectedRoom?.id === room.id;
                    const summary = formatAvailableRoomEstimateSummary(room, form.bookingType);
                    const hasConfiguredPrice = isAvailableRoomPricedForBookingType(
                      room,
                      form.bookingType
                    );
                    return (
                      <button
                        key={room.id}
                        type="button"
                        role="listitem"
                        aria-pressed={isSelected}
                        disabled={isBusy}
                        className={`ops-choice-card${isSelected ? " ops-choice-card-selected" : ""}`}
                        onClick={() => onFieldChange("selectedRoomId", room.id)}
                      >
                        <div className="override-card-top">
                          <span className="ops-cell-primary">
                            Room {room.room_number}
                            {room.category?.name ? ` · ${room.category.name}` : ""}
                          </span>
                          <span
                            className={`badge ${
                              isSelected
                                ? hasConfiguredPrice
                                  ? "badge-gold"
                                  : "badge-warning"
                                : hasConfiguredPrice
                                  ? "badge-success"
                                  : "badge-neutral"
                            }`}
                          >
                            {isSelected
                              ? hasConfiguredPrice
                                ? "Selected"
                                : "Selected · Unpriced"
                              : hasConfiguredPrice
                                ? summary?.estimatedTotalFormatted ?? "Available"
                                : "Price not configured"}
                          </span>
                        </div>
                        <div className="ops-cell-secondary">
                          {room.floor !== null ? `Floor ${room.floor} · ` : ""}
                          {room.is_ac ? "AC" : "Non-AC"}
                          {room.effective_max_occupancy
                            ? ` · Max ${room.effective_max_occupancy} guests`
                            : ""}
                          {form.bookingType === "hourly" && room.effective_min_booking_hours
                            ? ` · Min ${room.effective_min_booking_hours}h`
                            : ""}
                        </div>
                        {!hasConfiguredPrice ? (
                          <div className="ops-cell-secondary">
                            Price not configured — booking disabled until rate is set
                          </div>
                        ) : summary ? (
                          <div className="ops-cell-secondary">
                            Estimate: <strong>{summary.estimatedTotalFormatted}</strong> (
                            {summary.durationLabel} · {summary.unitRateFormatted})
                          </div>
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                <span className="field-hint">{STAFF_BOOKING_ESTIMATE_DISCLOSURE}</span>
              </div>
            )}

            {fieldErrors.roomId &&
            !availabilityChecking &&
            !availabilityError &&
            (evaluation.availabilityStale ||
              availabilityConflictInvalidated ||
              (availabilityResult !== null && evaluation.availableRooms.length > 0)) ? (
              <span
                className={showValidationErrors ? "field-error" : "field-hint"}
                role={showValidationErrors ? "alert" : undefined}
                style={{ marginTop: "6px" }}
              >
                {fieldErrors.roomId}
              </span>
            ) : null}
          </section>

          {/* 4. Special Requests */}
          <div className="field-group">
            <div className="override-card-top">
              <label htmlFor={specialReqId} className="field-label" style={{ margin: 0 }}>
                Special requests (optional)
              </label>
              <span className="field-hint">
                {form.specialRequests.length}/{MAX_SPECIAL_REQUESTS_LENGTH}
              </span>
            </div>
            <textarea
              id={specialReqId}
              className={`textarea${showReqErr ? " input-invalid" : ""}`}
              rows={2}
              maxLength={MAX_SPECIAL_REQUESTS_LENGTH}
              disabled={isBusy}
              value={form.specialRequests}
              aria-invalid={showReqErr}
              aria-describedby={showReqErr ? `${specialReqId}-error` : `${specialReqId}-hint`}
              placeholder="Optional room notes or guest preferences..."
              onChange={(event) => onFieldChange("specialRequests", event.target.value)}
            />
            {showReqErr ? (
              <span id={`${specialReqId}-error`} className="field-error" role="alert">
                {fieldErrors.specialRequests}
              </span>
            ) : (
              <span id={`${specialReqId}-hint`} className="field-hint">
                Maximum {MAX_SPECIAL_REQUESTS_LENGTH} characters. Whitespace-only input is omitted.
              </span>
            )}
          </div>

          {/* 4b. Optional Offline Payment & Confirmation */}
          <section className="override-card" style={{ padding: "14px" }} aria-label="Offline payment">
            <div className="override-card-top" style={{ marginBottom: "10px" }}>
              <span className="avail-banner-title">
                <Wallet size={16} aria-hidden="true" />
                <span>Offline Confirmation &amp; Payment (Optional)</span>
              </span>
              <span className="badge badge-neutral">
                {form.confirmImmediately ? "Confirm Stay Immediately" : "Pending Hold"}
              </span>
            </div>

            <div className="form-grid-2">
              <div className="field-group">
                <label htmlFor={`${idPrefix}-confirm-mode`} className="field-label">
                  Booking confirmation mode
                </label>
                <select
                  id={`${idPrefix}-confirm-mode`}
                  className="select"
                  disabled={isBusy}
                  value={form.confirmImmediately ? "confirm" : "pending"}
                  onChange={(event) => {
                    const confirmNow = event.target.value === "confirm";
                    onFieldChange("confirmImmediately", confirmNow);
                    if (!confirmNow) {
                      onFieldChange("offlinePaymentMethod", "");
                      onFieldChange("offlineAmountPaid", "");
                    }
                  }}
                >
                  <option value="pending">Create Pending Hold (collect payment later)</option>
                  <option value="confirm">Confirm Booking Now &amp; Optional Payment</option>
                </select>
              </div>

              {form.confirmImmediately ? (
                <div className="field-group">
                  <label htmlFor={`${idPrefix}-pay-method`} className="field-label">
                    Payment method
                  </label>
                  <select
                    id={`${idPrefix}-pay-method`}
                    className="select"
                    disabled={isBusy}
                    value={form.offlinePaymentMethod ?? ""}
                    onChange={(event) => {
                      const nextMethod = event.target.value as PaymentMethod | "";
                      onFieldChange("offlinePaymentMethod", nextMethod);
                      if (
                        nextMethod !== "" &&
                        (!form.offlineAmountPaid || form.offlineAmountPaid === "0") &&
                        evaluation.estimateSummary
                      ) {
                        onFieldChange(
                          "offlineAmountPaid",
                          String(evaluation.estimateSummary.estimatedTotal)
                        );
                      } else if (nextMethod === "") {
                        onFieldChange("offlineAmountPaid", "");
                      }
                    }}
                  >
                    <option value="">Pay Later (₹0 collected now)</option>
                    {SUPPORTED_PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {getPaymentMethodLabel(m)}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {form.confirmImmediately && (form.offlinePaymentMethod ?? "") !== "" ? (
                <>
                  <div className="field-group">
                    <label htmlFor={`${idPrefix}-pay-amount`} className="field-label">
                      Amount paid now (INR)
                    </label>
                    <input
                      id={`${idPrefix}-pay-amount`}
                      type="number"
                      min={0}
                      step="0.01"
                      max={evaluation.estimateSummary?.estimatedTotal ?? undefined}
                      disabled={isBusy}
                      className={`input${fieldErrors.offlinePayment ? " input-invalid" : ""}`}
                      value={form.offlineAmountPaid ?? ""}
                      onChange={(event) => onFieldChange("offlineAmountPaid", event.target.value)}
                      placeholder="0.00"
                    />
                    {fieldErrors.offlinePayment ? (
                      <span className="field-error" role="alert">
                        {fieldErrors.offlinePayment}
                      </span>
                    ) : evaluation.estimateSummary && evaluation.estimateSummary.estimatedTotal !== null ? (
                      <span className="field-hint">
                        Remaining balance:{" "}
                        <strong>
                          {formatInr(
                            Math.max(
                              0,
                              evaluation.estimateSummary.estimatedTotal -
                                (Number(form.offlineAmountPaid || 0) || 0)
                            )
                          )}
                        </strong>
                      </span>
                    ) : null}
                  </div>

                  <div className="field-group">
                    <label htmlFor={`${idPrefix}-pay-ref`} className="field-label">
                      Receipt / UTR reference (optional)
                    </label>
                    <input
                      id={`${idPrefix}-pay-ref`}
                      type="text"
                      maxLength={100}
                      disabled={isBusy}
                      className="input"
                      value={form.offlinePaymentReference ?? ""}
                      onChange={(event) =>
                        onFieldChange("offlinePaymentReference", event.target.value)
                      }
                      placeholder="UPI / POS / Cash voucher #"
                    />
                  </div>
                </>
              ) : null}
            </div>
          </section>

          {/* 5. Pre-Submission Confirmation Summary & Pending Disclosure */}
          <section className="override-card" style={{ padding: "14px" }} aria-label="Booking summary">
            <div className="override-card-top" style={{ marginBottom: "8px" }}>
              <span className="field-label" style={{ margin: 0 }}>
                4. Reservation Summary
              </span>
              <span className={`badge ${form.confirmImmediately ? "badge-success" : "badge-gold"}`}>
                {form.confirmImmediately ? "Initial Status: Confirmed" : "Initial Status: Pending"}
              </span>
            </div>

            <div className="ops-mobile-meta-grid">
              <div>
                <span className="ops-cell-secondary">Customer</span>
                <div className="ops-cell-primary">
                  {selectedCustomer
                    ? `${selectedCustomer.full_name} (#${selectedCustomer.id})`
                    : "Not selected"}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Branch</span>
                <div className="ops-cell-primary">{resolvedBranchLabel}</div>
              </div>
              <div>
                <span className="ops-cell-secondary">Selected Room</span>
                <div className="ops-cell-primary">
                  {evaluation.selectedRoom
                    ? `Room ${evaluation.selectedRoom.room_number}${
                        evaluation.selectedRoom.category?.name
                          ? ` · ${evaluation.selectedRoom.category.name}`
                          : ""
                      }`
                    : "Not selected"}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Source &amp; Option</span>
                <div className="ops-cell-primary">
                  {getBookingSourceLabel(form.bookingSource)} ·{" "}
                  {getBookingTypeLabel(form.bookingType)} ({form.guestCount || "1"} guest
                  {form.guestCount === "1" ? "" : "s"})
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Check-in &amp; Check-out (IST)</span>
                <div className="ops-cell-primary">
                  {checkInIsoPreview && checkOutIsoPreview
                    ? `${formatBookingDateTime(checkInIsoPreview)} → ${formatBookingDateTime(checkOutIsoPreview)}`
                    : "Invalid schedule"}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Server Estimated Amount</span>
                <div className="ops-cell-primary">
                  {evaluation.selectedRoom &&
                  !isAvailableRoomPricedForBookingType(evaluation.selectedRoom, form.bookingType)
                    ? "Price not configured"
                    : evaluation.estimateSummary
                      ? `${evaluation.estimateSummary.estimatedTotalFormatted} (${evaluation.estimateSummary.durationLabel})`
                      : evaluation.selectedRoom
                        ? "Check availability for estimate"
                        : "Select room for estimate"}
                </div>
              </div>
            </div>

            {form.specialRequests.trim() ? (
              <div style={{ marginTop: "8px", fontSize: "0.875rem" }}>
                <span className="ops-cell-secondary">Special Requests: </span>
                <span>{form.specialRequests.trim()}</span>
              </div>
            ) : null}
          </section>

          <div className="avail-banner avail-banner-warning" role="note">
            <div className="avail-banner-title">
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>Pending Booking &amp; Payment Rules</span>
            </div>
            <span>{STAFF_BOOKING_PENDING_DISCLOSURE}</span>
          </div>

          {!evaluation.isReadyToSubmit && !isBusy ? (
            <div className="field-hint" role="note">
              Required before creating:{" "}
              {[
                fieldErrors.customer ? "Guest profile" : null,
                fieldErrors.branchId ? "Branch" : null,
                fieldErrors.roomId ? "Available room" : null,
                fieldErrors.checkInLocal || fieldErrors.checkOutLocal ? "Valid IST schedule" : null,
                fieldErrors.guestCount ? "Valid guest count" : null,
                fieldErrors.specialRequests ? "Valid special requests" : null,
                availabilityChecking ? "Availability check in progress" : null,
              ]
                .filter((item): item is string => Boolean(item))
                .join(" · ")}
            </div>
          ) : null}

          <div className="modal-footer">
            <Button type="button" variant="ghost" onClick={onClose} disabled={disableClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={isBusy || !evaluation.isReadyToSubmit}>
              <CalendarPlus size={16} aria-hidden="true" />
              {isBusy
                ? "Creating Booking..."
                : form.confirmImmediately
                  ? "Confirm Offline Booking"
                  : "Create Pending Booking"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function StaffBookingCreateModal(props: StaffBookingCreateModalProps) {
  const {
    isOpen,
    scope,
    branches = [],
    categories: providedCategories,
    isSubmitting = false,
    availabilityInvalidationKey = 0,
    onDismissServerError,
    onClose,
    onSubmit,
    onSearchCustomers = searchCustomers,
    onCreateCustomer = createWalkInCustomer,
    onLookupCustomerByPhone = lookupCustomerByPhone,
    onCheckAvailability = fetchStaffAvailability,
    onLoadCategories,
  } = props;

  const idPrefix = useId();
  const [form, setForm] = useState<StaffBookingCreateFormState>(() =>
    createInitialStaffBookingCreateFormState(scope, branches)
  );
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerSummary | null>(null);
  const [phoneLookupNotice, setPhoneLookupNotice] = useState<string | null>(null);
  const [customerSearchQuery, setCustomerSearchQuery] = useState<string>("");
  const [customerResults, setCustomerResults] = useState<CustomerSummary[]>([]);
  const [customerPaginationTotal, setCustomerPaginationTotal] = useState<number | null>(null);
  const [customerSearching, setCustomerSearching] = useState<boolean>(false);
  const [customerSearchApiError, setCustomerSearchApiError] = useState<string | null>(null);

  const [walkInOpen, setWalkInOpen] = useState<boolean>(false);
  const [walkInForm, setWalkInForm] = useState<WalkInCustomerFormState>(() =>
    createInitialWalkInFormState()
  );
  const [walkInShowValidation, setWalkInShowValidation] = useState<boolean>(false);
  const [walkInSubmitting, setWalkInSubmitting] = useState<boolean>(false);
  const [walkInError, setWalkInError] = useState<string | null>(null);

  const [fetchedCategories, setFetchedCategories] = useState<RoomCategory[]>([]);
  const [categoriesLoading, setCategoriesLoading] = useState<boolean>(false);
  const [categoriesError, setCategoriesError] = useState<string | null>(null);

  const [availabilityChecking, setAvailabilityChecking] = useState<boolean>(false);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  const [availabilityConflictInvalidated, setAvailabilityConflictInvalidated] =
    useState<boolean>(false);
  const [availabilitySnapshot, setAvailabilitySnapshot] = useState<{
    criteriaKey: string;
    response: PublicAvailabilityResponse;
  } | null>(null);
  const [showValidationErrors, setShowValidationErrors] = useState<boolean>(false);
  const [localSubmitting, setLocalSubmitting] = useState<boolean>(false);

  const wasOpenRef = useRef<boolean>(false);
  const prevInvalidationKeyRef = useRef<number>(availabilityInvalidationKey);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef<number>(0);
  const walkInInFlightRef = useRef<boolean>(false);
  const categoryAbortRef = useRef<AbortController | null>(null);
  const categorySeqRef = useRef<number>(0);
  const availAbortRef = useRef<AbortController | null>(null);
  const availSeqRef = useRef<number>(0);
  const submitInFlightRef = useRef<boolean>(false);

  const resolvedBranchId = useMemo(
    () => resolveEffectiveStaffBookingBranchId(scope, form.branchId),
    [scope, form.branchId]
  );

  const availabilityCriteriaKey = useMemo(
    () =>
      buildAvailabilityCriteriaKey({
        resolvedBranchId,
        bookingType: form.bookingType,
        checkInLocal: form.checkInLocal,
        checkOutLocal: form.checkOutLocal,
        guestCount: form.guestCount,
        categoryId: form.categoryId,
        acFilter: form.acFilter,
      }),
    [
      resolvedBranchId,
      form.bookingType,
      form.checkInLocal,
      form.checkOutLocal,
      form.guestCount,
      form.categoryId,
      form.acFilter,
    ]
  );

  const latestCriteriaKeyRef = useRef<string>(availabilityCriteriaKey);
  latestCriteriaKeyRef.current = availabilityCriteriaKey;

  const availabilityValidation = useMemo(
    () =>
      validateStaffAvailabilitySearchInput({
        scope,
        branchId: resolvedBranchId,
        bookingType: form.bookingType,
        checkInLocal: form.checkInLocal,
        checkOutLocal: form.checkOutLocal,
        guestCountInput: form.guestCount,
        categoryId: form.categoryId || null,
        isAc: acFilterToApiParam(form.acFilter),
        requireBranchForOwner: true,
      }),
    [
      scope,
      resolvedBranchId,
      form.bookingType,
      form.checkInLocal,
      form.checkOutLocal,
      form.guestCount,
      form.categoryId,
      form.acFilter,
    ]
  );

  const availabilityStale = Boolean(
    availabilitySnapshot && availabilitySnapshot.criteriaKey !== availabilityCriteriaKey
  );
  const availabilityResult = availabilityStale ? null : availabilitySnapshot?.response ?? null;

  // Reset form ONLY when opening cleanly (false -> true) so failed booking creation retains inputs & created guest
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setForm(createInitialStaffBookingCreateFormState(scope, branches));
      setSelectedCustomer(null);
      setPhoneLookupNotice(null);
      setCustomerSearchQuery("");
      setCustomerResults([]);
      setCustomerPaginationTotal(null);
      setCustomerSearching(false);
      setCustomerSearchApiError(null);
      setWalkInOpen(false);
      setWalkInForm(createInitialWalkInFormState());
      setWalkInShowValidation(false);
      setWalkInSubmitting(false);
      setWalkInError(null);
      setAvailabilityChecking(false);
      setAvailabilityError(null);
      setAvailabilityConflictInvalidated(false);
      setAvailabilitySnapshot(null);
      setShowValidationErrors(false);
      setLocalSubmitting(false);
      submitInFlightRef.current = false;
      walkInInFlightRef.current = false;
    } else if (!isOpen) {
      searchAbortRef.current?.abort();
      categoryAbortRef.current?.abort();
      availAbortRef.current?.abort();
      availSeqRef.current += 1;
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, scope, branches]);

  // Immediately invalidate cached availability and clear selected room when server returns HTTP 409
  // without triggering an unnecessary availability fetch on mount or non-conflict renders
  useEffect(() => {
    if (prevInvalidationKeyRef.current === availabilityInvalidationKey) {
      return;
    }
    prevInvalidationKeyRef.current = availabilityInvalidationKey;
    if (!isOpen) {
      return;
    }
    availAbortRef.current?.abort();
    availSeqRef.current += 1;
    setAvailabilityChecking(false);
    setAvailabilityError(null);
    setAvailabilitySnapshot(null);
    setAvailabilityConflictInvalidated(true);
    setForm((prev) => invalidateStaffBookingAvailabilitySelection(prev));
  }, [availabilityInvalidationKey, isOpen]);

  // Escape key close guard
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isSubmitting && !localSubmitting && !walkInSubmitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isSubmitting, localSubmitting, walkInSubmitting, onClose]);

  const evaluation = useMemo(
    () =>
      evaluateStaffBookingCreateForm({
        scope,
        form,
        selectedCustomer,
        customerSearchQuery,
        walkInForm,
        availabilityResult,
        availabilityChecking,
        availabilityError,
        availabilityStale,
        availabilityConflictInvalidated,
        availabilityValidation,
      }),
    [
      scope,
      form,
      selectedCustomer,
      customerSearchQuery,
      walkInForm,
      availabilityResult,
      availabilityChecking,
      availabilityError,
      availabilityStale,
      availabilityConflictInvalidated,
      availabilityValidation,
    ]
  );

  const loadCategoriesForBranch = useCallback(
    (branchId: number) => {
      if (providedCategories) {
        setCategoriesLoading(false);
        setCategoriesError(null);
        return;
      }
      categoryAbortRef.current?.abort();
      const controller = new AbortController();
      categoryAbortRef.current = controller;
      const seq = ++categorySeqRef.current;

      setCategoriesLoading(true);
      setCategoriesError(null);

      const loader = onLoadCategories
        ? onLoadCategories(branchId, controller.signal)
        : fetchStaffCategories({ branch_id: branchId, is_active: true }, controller.signal);

      loader
        .then((cats) => {
          if (controller.signal.aborted || seq !== categorySeqRef.current) {
            return;
          }
          setFetchedCategories(cats.filter((cat) => cat.branch_id === branchId && cat.is_active));
          setCategoriesLoading(false);
        })
        .catch((err: unknown) => {
          if (
            controller.signal.aborted ||
            seq !== categorySeqRef.current ||
            (err instanceof DOMException && err.name === "AbortError")
          ) {
            return;
          }
          setFetchedCategories([]);
          setCategoriesError(
            err instanceof Error && err.message
              ? err.message
              : "Could not load room categories."
          );
          setCategoriesLoading(false);
        });
    },
    [providedCategories, onLoadCategories]
  );

  useEffect(() => {
    if (!isOpen || resolvedBranchId === null) {
      categoryAbortRef.current?.abort();
      setFetchedCategories([]);
      setCategoriesLoading(false);
      setCategoriesError(null);
      return;
    }
    loadCategoriesForBranch(resolvedBranchId);
    return () => {
      categoryAbortRef.current?.abort();
    };
  }, [isOpen, resolvedBranchId, loadCategoriesForBranch]);

  const availableCategories = useMemo(() => {
    if (resolvedBranchId === null) {
      return [];
    }
    const source = providedCategories ?? fetchedCategories;
    return source.filter((cat) => cat.branch_id === resolvedBranchId && cat.is_active);
  }, [providedCategories, fetchedCategories, resolvedBranchId]);

  const runCustomerSearch = useCallback(
    (rawQuery: string) => {
      const check = validateCustomerSearchQuery(rawQuery);
      if (!check.valid) {
        searchAbortRef.current?.abort();
        setCustomerSearching(false);
        setCustomerSearchApiError(check.error);
        return;
      }

      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      const seq = ++searchSeqRef.current;

      setCustomerSearching(true);
      setCustomerSearchApiError(null);

      onSearchCustomers({ q: check.value || undefined, page: 1, limit: 10 }, controller.signal)
        .then((res) => {
          if (controller.signal.aborted || seq !== searchSeqRef.current) {
            return;
          }
          setCustomerResults(res.customers);
          setCustomerPaginationTotal(res.pagination.total);
          setCustomerSearching(false);

          const cleanDigits = check.value.replace(/\D/g, "");
          if (cleanDigits.length >= 10 && res.customers.length === 1) {
            setSelectedCustomer(res.customers[0]);
            setPhoneLookupNotice(
              `Found existing customer ${res.customers[0].full_name} and auto-filled profile.`
            );
            setWalkInOpen(false);
          }
        })
        .catch((err: unknown) => {
          if (
            controller.signal.aborted ||
            seq !== searchSeqRef.current ||
            (err instanceof DOMException && err.name === "AbortError")
          ) {
            return;
          }
          setCustomerSearchApiError(
            err instanceof Error && err.message ? err.message : "Failed to search customers."
          );
          setCustomerSearching(false);
        });
    },
    [onSearchCustomers]
  );

  useEffect(() => {
    if (!isOpen || selectedCustomer) {
      return;
    }
    const check = validateCustomerSearchQuery(customerSearchQuery);
    if (!check.valid) {
      return;
    }
    const timer = setTimeout(() => {
      runCustomerSearch(customerSearchQuery);
    }, 260);

    return () => {
      clearTimeout(timer);
      searchAbortRef.current?.abort();
    };
  }, [isOpen, selectedCustomer, customerSearchQuery, runCustomerSearch]);

  const runAvailabilityLookup = useCallback(() => {
    if (!isOpen || !availabilityValidation.valid || !availabilityValidation.params) {
      availAbortRef.current?.abort();
      availSeqRef.current += 1;
      setAvailabilityChecking(false);
      setAvailabilityError(null);
      setAvailabilitySnapshot(null);
      return;
    }

    availAbortRef.current?.abort();
    const controller = new AbortController();
    availAbortRef.current = controller;
    const seq = ++availSeqRef.current;
    const targetBranchId = resolvedBranchId;
    const lookupCriteriaKey = availabilityCriteriaKey;

    setAvailabilityChecking(true);
    setAvailabilityError(null);
    setAvailabilityConflictInvalidated(false);

    onCheckAvailability(availabilityValidation.params, controller.signal)
      .then((res) => {
        if (
          controller.signal.aborted ||
          seq !== availSeqRef.current ||
          lookupCriteriaKey !== latestCriteriaKeyRef.current
        ) {
          return;
        }
        const selectableRooms = extractSelectableAvailableRooms(res, { branchId: targetBranchId });
        setAvailabilitySnapshot({ criteriaKey: lookupCriteriaKey, response: res });
        setAvailabilityChecking(false);
        setForm((prev) => {
          if (
            prev.selectedRoomId !== null &&
            !selectableRooms.some((room) => room.id === prev.selectedRoomId)
          ) {
            return { ...prev, selectedRoomId: null };
          }
          return prev;
        });
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          seq !== availSeqRef.current ||
          lookupCriteriaKey !== latestCriteriaKeyRef.current ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        setAvailabilitySnapshot(null);
        setAvailabilityError(
          err instanceof Error && err.message ? err.message : "Unable to load room availability."
        );
        setAvailabilityChecking(false);
      });
  }, [
    isOpen,
    availabilityValidation,
    resolvedBranchId,
    availabilityCriteriaKey,
    onCheckAvailability,
  ]);

  useEffect(() => {
    if (!isOpen || !availabilityValidation.valid) {
      availAbortRef.current?.abort();
      availSeqRef.current += 1;
      setAvailabilityChecking(false);
      setAvailabilityError(null);
      setAvailabilitySnapshot(null);
      return;
    }
    const timer = setTimeout(() => {
      runAvailabilityLookup();
    }, 260);
    return () => {
      clearTimeout(timer);
      availAbortRef.current?.abort();
    };
  }, [isOpen, availabilityCriteriaKey, availabilityValidation.valid, runAvailabilityLookup]);

  const handleFieldChange = useCallback(
    <K extends keyof StaffBookingCreateFormState>(
      field: K,
      value: StaffBookingCreateFormState[K]
    ) => {
      onDismissServerError?.();
      if (isAvailabilityCriterionField(field)) {
        availAbortRef.current?.abort();
        availSeqRef.current += 1;
        setAvailabilityError(null);
        setAvailabilityConflictInvalidated(false);
        setAvailabilitySnapshot(null);
      }
      setForm((prev) => applyStaffBookingCreateFieldChange(prev, field, value).nextForm);
    },
    [onDismissServerError]
  );

  const handleWalkInFieldChange = useCallback(
    <K extends keyof WalkInCustomerFormState>(field: K, value: WalkInCustomerFormState[K]) => {
      setWalkInError(null);
      setWalkInForm((prev) => ({ ...prev, [field]: value }));
    },
    []
  );

  const handleSubmitWalkIn = useCallback(async () => {
    if (walkInInFlightRef.current || walkInSubmitting || isSubmitting || localSubmitting) {
      return;
    }
    setWalkInShowValidation(true);
    setWalkInError(null);
    if (!evaluation.walkInValidation.valid || !evaluation.walkInValidation.payload) {
      return;
    }

    walkInInFlightRef.current = true;
    setWalkInSubmitting(true);
    try {
      // Check phone number first so duplicate customer profiles are never created accidentally
      try {
        const phoneLookup = await onLookupCustomerByPhone(
          evaluation.walkInValidation.payload.phone,
          evaluation.walkInValidation.payload.phone_country ?? undefined
        );
        if (phoneLookup.customer) {
          setSelectedCustomer(phoneLookup.customer);
          setPhoneLookupNotice(
            `Existing customer ${phoneLookup.customer.full_name} matched by phone and auto-filled.`
          );
          setWalkInOpen(false);
          setWalkInForm(createInitialWalkInFormState());
          setWalkInShowValidation(false);
          setWalkInError(null);
          onDismissServerError?.();
          return;
        }
      } catch {
        // Proceed cleanly to POST /customers if phone lookup is unavailable or unconfigured
      }

      const createdCustomer = await onCreateCustomer(evaluation.walkInValidation.payload);
      setSelectedCustomer(createdCustomer);
      setPhoneLookupNotice(null);
      setCustomerResults((prev) => [
        createdCustomer,
        ...prev.filter((item) => item.id !== createdCustomer.id),
      ]);
      setWalkInOpen(false);
      setWalkInForm(createInitialWalkInFormState());
      setWalkInShowValidation(false);
      setWalkInError(null);
      onDismissServerError?.();
    } catch (err: unknown) {
      setWalkInError(
        err instanceof Error && err.message
          ? err.message
          : "Unable to create walk-in guest profile."
      );
    } finally {
      walkInInFlightRef.current = false;
      setWalkInSubmitting(false);
    }
  }, [
    walkInSubmitting,
    isSubmitting,
    localSubmitting,
    evaluation.walkInValidation,
    onCreateCustomer,
    onDismissServerError,
  ]);

  const handleFormSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setShowValidationErrors(true);

      if (
        isSubmitting ||
        localSubmitting ||
        submitInFlightRef.current ||
        walkInSubmitting ||
        availabilityChecking ||
        !evaluation.isReadyToSubmit ||
        !evaluation.buildResult.payload
      ) {
        return;
      }

      submitInFlightRef.current = true;
      setLocalSubmitting(true);
      try {
        await onSubmit(evaluation.buildResult.payload);
      } finally {
        submitInFlightRef.current = false;
        setLocalSubmitting(false);
      }
    },
    [
      isSubmitting,
      localSubmitting,
      walkInSubmitting,
      availabilityChecking,
      evaluation.isReadyToSubmit,
      evaluation.buildResult.payload,
      onSubmit,
    ]
  );

  return (
    <StaffBookingCreateModalView
      {...props}
      idPrefix={idPrefix}
      form={form}
      evaluation={evaluation}
      selectedCustomer={selectedCustomer}
      customerSearchQuery={customerSearchQuery}
      customerResults={customerResults}
      customerPaginationTotal={customerPaginationTotal}
      customerSearching={customerSearching}
      customerSearchApiError={customerSearchApiError}
      walkInOpen={walkInOpen}
      walkInForm={walkInForm}
      walkInShowValidation={walkInShowValidation}
      walkInSubmitting={walkInSubmitting}
      walkInError={walkInError}
      availableCategories={availableCategories}
      categoriesLoading={categoriesLoading}
      categoriesError={categoriesError}
      availabilityChecking={availabilityChecking}
      availabilityError={availabilityError}
      availabilityResult={availabilityResult}
      availabilityStale={availabilityStale}
      availabilityConflictInvalidated={availabilityConflictInvalidated}
      showValidationErrors={showValidationErrors}
      localSubmitting={localSubmitting}
      phoneLookupNotice={phoneLookupNotice}
      onFieldChange={handleFieldChange}
      onCustomerSearchQueryChange={(q) => {
        setCustomerSearchApiError(null);
        setCustomerSearchQuery(q);
      }}
      onSearchCustomersTrigger={() => runCustomerSearch(customerSearchQuery)}
      onSelectCustomer={(customer) => {
        onDismissServerError?.();
        setSelectedCustomer(customer);
        setWalkInOpen(false);
        setWalkInError(null);
      }}
      onClearCustomer={() => {
        onDismissServerError?.();
        setSelectedCustomer(null);
        setPhoneLookupNotice(null);
      }}
      onToggleWalkIn={(open) => {
        setWalkInShowValidation(false);
        setWalkInError(null);
        setWalkInOpen(open);
      }}
      onWalkInFieldChange={handleWalkInFieldChange}
      onSubmitWalkIn={handleSubmitWalkIn}
      onRefreshAvailability={runAvailabilityLookup}
      onFormSubmit={handleFormSubmit}
    />
  );
}
