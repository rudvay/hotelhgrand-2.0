import { ApiError } from "../services/api.ts";
import type {
  BookingType,
  CreateGuestBookingPayload,
  PublicAvailableRoom,
  PublicCategoryOption,
  PublicRoom,
} from "../types/api";
import {
  normalizePhoneCountryCode,
  validateContactEmail,
  validateContactFullName,
  validateContactPhone,
} from "./authValidation.ts";
import {
  getConfiguredCategoryRateForBookingType,
  getConfiguredRateForBookingType,
  isCategoryOptionInPackageMode,
  isPublicCategoryOptionBookableWithPricing,
  isPublicRoomBookableWithPricing,
  validateAvailabilityInput,
  validateGuestAvailabilityInput,
  type AvailabilityValidationInput,
} from "./availability.ts";
import { MAX_SPECIAL_REQUESTS_LENGTH, validateSpecialRequests } from "./operations.ts";

export type GuestBookingStep = "details" | "review" | "submitted";

export const GUEST_BOOKING_IDEMPOTENCY_KEY_PREFIX = "hotelhgrand:guest-booking-idempotency:";
const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getSafeIdempotencySessionStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) {
      return null;
    }
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Generate a cryptographically secure RFC 4122 UUID v4 string without Math.random(). */
export function generateGuestBookingIdempotencyKey(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID().toLowerCase();
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }
  throw new Error("Cryptographically secure random UUID generation is unavailable in this environment.");
}

/** Build a non-PII sessionStorage key scoped to room ID and URL schedule parameters. */
export function buildGuestBookingIdempotencyStorageKey(
  roomId: number | null,
  selection: GuestBookingScheduleSelection | null
): string | null {
  if (
    typeof roomId !== "number" ||
    !Number.isInteger(roomId) ||
    roomId < 1 ||
    !selection ||
    !selection.checkInLocal.trim() ||
    !selection.checkOutLocal.trim()
  ) {
    return null;
  }
  const guests = selection.guestCountInput.trim() || "1";
  return `${GUEST_BOOKING_IDEMPOTENCY_KEY_PREFIX}room:${roomId}:type:${selection.bookingType}:in:${selection.checkInLocal.trim()}:out:${selection.checkOutLocal.trim()}:guests:${guests}`;
}

/** Read and validate a persisted UUID v4 idempotency key from sessionStorage (never stores PII). */
function readStoredIdempotencyKeyByStorageKey(storageKey: string | null): string | null {
  const storage = getSafeIdempotencySessionStorage();
  if (!storageKey || !storage) {
    return null;
  }
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) {
      return null;
    }
    const cleaned = raw.trim().toLowerCase();
    if (!UUID_V4_PATTERN.test(cleaned)) {
      storage.removeItem(storageKey);
      return null;
    }
    return cleaned;
  } catch {
    return null;
  }
}

function writeStoredIdempotencyKeyByStorageKey(
  storageKey: string | null,
  idempotencyKey: string
): boolean {
  const storage = getSafeIdempotencySessionStorage();
  const cleaned = typeof idempotencyKey === "string" ? idempotencyKey.trim().toLowerCase() : "";
  if (!storageKey || !storage || !UUID_V4_PATTERN.test(cleaned)) {
    return false;
  }
  try {
    storage.setItem(storageKey, cleaned);
    return true;
  } catch {
    return false;
  }
}

function deleteStoredIdempotencyKeyByStorageKey(storageKey: string | null): void {
  const storage = getSafeIdempotencySessionStorage();
  if (!storageKey || !storage) {
    return;
  }
  try {
    storage.removeItem(storageKey);
  } catch {
    // Ignore storage access errors cleanly.
  }
}

/** Read and validate a persisted UUID v4 idempotency key from sessionStorage (never stores PII). */
export function getStoredGuestBookingIdempotencyKey(
  roomId: number | null,
  selection: GuestBookingScheduleSelection | null
): string | null {
  return readStoredIdempotencyKeyByStorageKey(
    buildGuestBookingIdempotencyStorageKey(roomId, selection)
  );
}

/** Persist ONLY the raw UUID v4 idempotency key in sessionStorage for same-tab refresh recovery. */
export function saveStoredGuestBookingIdempotencyKey(
  roomId: number | null,
  selection: GuestBookingScheduleSelection | null,
  idempotencyKey: string
): boolean {
  return writeStoredIdempotencyKeyByStorageKey(
    buildGuestBookingIdempotencyStorageKey(roomId, selection),
    idempotencyKey
  );
}

/** Remove the scoped UUID idempotency key from sessionStorage. */
export function removeStoredGuestBookingIdempotencyKey(
  roomId: number | null,
  selection: GuestBookingScheduleSelection | null
): void {
  deleteStoredIdempotencyKeyByStorageKey(
    buildGuestBookingIdempotencyStorageKey(roomId, selection)
  );
}

export interface GuestBookingScheduleSelection {
  bookingType: BookingType;
  checkInLocal: string;
  checkOutLocal: string;
  guestCountInput: string;
}

export interface GuestCategoryBookingScheduleSelection extends GuestBookingScheduleSelection {
  isAc: boolean | null;
}

/** Build a non-PII sessionStorage key scoped to category ID, AC option, and schedule. */
export function buildGuestCategoryBookingIdempotencyStorageKey(
  categoryId: number | null,
  selection: GuestCategoryBookingScheduleSelection | null
): string | null {
  if (
    typeof categoryId !== "number" ||
    !Number.isInteger(categoryId) ||
    categoryId < 1 ||
    !selection ||
    !selection.checkInLocal.trim() ||
    !selection.checkOutLocal.trim()
  ) {
    return null;
  }
  const acTag = selection.isAc === true ? "ac" : selection.isAc === false ? "non_ac" : "any";
  const guests = selection.guestCountInput.trim() || "1";
  return `${GUEST_BOOKING_IDEMPOTENCY_KEY_PREFIX}cat:${categoryId}:ac:${acTag}:type:${selection.bookingType}:in:${selection.checkInLocal.trim()}:out:${selection.checkOutLocal.trim()}:guests:${guests}`;
}

export function getStoredGuestCategoryBookingIdempotencyKey(
  categoryId: number | null,
  selection: GuestCategoryBookingScheduleSelection | null
): string | null {
  return readStoredIdempotencyKeyByStorageKey(
    buildGuestCategoryBookingIdempotencyStorageKey(categoryId, selection)
  );
}

export function saveStoredGuestCategoryBookingIdempotencyKey(
  categoryId: number | null,
  selection: GuestCategoryBookingScheduleSelection | null,
  idempotencyKey: string
): boolean {
  return writeStoredIdempotencyKeyByStorageKey(
    buildGuestCategoryBookingIdempotencyStorageKey(categoryId, selection),
    idempotencyKey
  );
}

export function removeStoredGuestCategoryBookingIdempotencyKey(
  categoryId: number | null,
  selection: GuestCategoryBookingScheduleSelection | null
): void {
  deleteStoredIdempotencyKeyByStorageKey(
    buildGuestCategoryBookingIdempotencyStorageKey(categoryId, selection)
  );
}

/** Build /categories/:categoryId URL preserving optional schedule and AC filter query params. */
export function buildCategoryDetailsUrl(
  categoryId: number,
  options?: {
    isAc?: boolean | null;
    bookingType?: BookingType;
    checkInLocal?: string;
    checkOutLocal?: string;
    guestCountInput?: string;
  }
): string {
  const params = new URLSearchParams();
  if (typeof options?.isAc === "boolean") {
    params.set("is_ac", options.isAc ? "true" : "false");
  }
  if (options?.bookingType) {
    params.set("booking_type", options.bookingType);
  }
  if (options?.checkInLocal?.trim()) {
    params.set("check_in", options.checkInLocal.trim());
  }
  if (options?.checkOutLocal?.trim()) {
    params.set("check_out", options.checkOutLocal.trim());
  }
  if (options?.guestCountInput?.trim()) {
    params.set("guests", options.guestCountInput.trim());
  }
  const qs = params.toString();
  return `/categories/${categoryId}${qs ? `?${qs}` : ""}`;
}

/** Build /categories/:categoryId/book path carrying schedule and AC selection without PII. */
export function buildCategoryBookingStepUrl(
  categoryId: number,
  selection: GuestCategoryBookingScheduleSelection
): string {
  const search = new URLSearchParams({
    booking_type: selection.bookingType,
    check_in: selection.checkInLocal.trim(),
    check_out: selection.checkOutLocal.trim(),
    guests: selection.guestCountInput.trim() || "1",
  });
  if (typeof selection.isAc === "boolean") {
    search.set("is_ac", selection.isAc ? "true" : "false");
  }
  return `/categories/${categoryId}/book?${search.toString()}`;
}

/** Parse schedule and optional AC query parameters for category detail & booking routes. */
export function parseCategoryBookingSearchParams(
  search: string
): GuestCategoryBookingScheduleSelection | null {
  const base = parseGuestBookingSearchParams(search);
  const params = new URLSearchParams(search);
  const rawAc = params.get("is_ac")?.trim().toLowerCase();
  const isAc = rawAc === "true" ? true : rawAc === "false" ? false : null;
  if (!base) {
    return null;
  }
  return {
    ...base,
    isAc,
  };
}

/**
 * Build the /rooms/:roomId/book navigation path carrying strictly schedule selection query
 * parameters (never guest tokens or guest PII).
 */
export function buildGuestBookingStepUrl(
  roomId: number,
  selection: GuestBookingScheduleSelection
): string {
  const search = new URLSearchParams({
    booking_type: selection.bookingType,
    check_in: selection.checkInLocal.trim(),
    check_out: selection.checkOutLocal.trim(),
    guests: selection.guestCountInput.trim() || "1",
  });
  return `/rooms/${roomId}/book?${search.toString()}`;
}

/** Parse schedule query parameters for /rooms/:roomId/book without exposing tokens in URLs. */
export function parseGuestBookingSearchParams(
  search: string
): GuestBookingScheduleSelection | null {
  const params = new URLSearchParams(search);
  const rawType = params.get("booking_type")?.trim();
  const bookingType: BookingType | null =
    rawType === "hourly" || rawType === "full_day" ? rawType : null;
  const checkInLocal = params.get("check_in")?.trim() ?? "";
  const checkOutLocal = params.get("check_out")?.trim() ?? "";
  const guestCountInput = params.get("guests")?.trim() || "1";

  if (!bookingType || !checkInLocal || !checkOutLocal) {
    return null;
  }

  return {
    bookingType,
    checkInLocal,
    checkOutLocal,
    guestCountInput,
  };
}

export {
  MAX_SPECIAL_REQUESTS_LENGTH,
  validateContactEmail,
  validateContactFullName,
  validateContactPhone,
  validateSpecialRequests,
};

export interface GuestBookingDetailsInput {
  fullName: string;
  email: string;
  phone: string;
  phoneCountry?: string;
  specialRequests?: string | null;
}

export interface GuestBookingDraftRouteState {
  roomId?: number;
  categoryId?: number;
  backTo?: string;
  draftGuestForm?: GuestBookingDetailsInput;
  schedule?: GuestBookingScheduleSelection | GuestCategoryBookingScheduleSelection;
}

/** Normalize optional draft guest contact inputs passed across React Router navigation state. */
export function sanitizeDraftGuestForm(
  raw: Partial<GuestBookingDetailsInput> | null | undefined
): GuestBookingDetailsInput | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const fullName = typeof raw.fullName === "string" ? raw.fullName : "";
  const email = typeof raw.email === "string" ? raw.email : "";
  const phone = typeof raw.phone === "string" ? raw.phone : "";
  const phoneCountry = normalizePhoneCountryCode(raw.phoneCountry) ?? undefined;
  const specialRequests = typeof raw.specialRequests === "string" ? raw.specialRequests : "";
  if (!fullName && !email && !phone && !specialRequests) {
    return undefined;
  }
  return {
    fullName,
    email,
    phone,
    ...(phoneCountry ? { phoneCountry } : {}),
    specialRequests,
  };
}

/** Check whether React Router route state belongs to the target room (and optional schedule). */
export function isRouteStateForRoom(
  routeState: GuestBookingDraftRouteState | null | undefined,
  targetRoomId: number | null,
  targetSchedule?: GuestBookingScheduleSelection | null
): boolean {
  if (!routeState || targetRoomId === null) {
    return false;
  }
  if (routeState.roomId !== undefined && routeState.roomId !== targetRoomId) {
    return false;
  }
  if (targetSchedule && routeState.schedule) {
    return (
      routeState.schedule.bookingType === targetSchedule.bookingType &&
      routeState.schedule.checkInLocal === targetSchedule.checkInLocal &&
      routeState.schedule.checkOutLocal === targetSchedule.checkOutLocal &&
      (routeState.schedule.guestCountInput || "1") === (targetSchedule.guestCountInput || "1")
    );
  }
  return true;
}

/** Build navigation state when returning from GuestBookingPage to RoomDetailsPage without exposing PII in URLs. */
export function buildRoomDetailsReturnState(input: {
  roomId?: number;
  backTo?: string;
  guestForm?: GuestBookingDetailsInput;
  schedule?: GuestBookingScheduleSelection;
}): GuestBookingDraftRouteState {
  const draftGuestForm = sanitizeDraftGuestForm(input.guestForm);
  const state: GuestBookingDraftRouteState = {};
  if (typeof input.roomId === "number" && Number.isInteger(input.roomId) && input.roomId >= 1) {
    state.roomId = input.roomId;
  }
  if (input.backTo && input.backTo.startsWith("/rooms")) {
    state.backTo = input.backTo;
  }
  if (draftGuestForm) {
    state.draftGuestForm = draftGuestForm;
  }
  if (input.schedule) {
    state.schedule = input.schedule;
  }
  return state;
}

/** Build navigation state when continuing from RoomDetailsPage back to GuestBookingPage. */
export function buildGuestBookingProceedState(input: {
  roomId?: number;
  backTo?: string;
  draftGuestForm?: GuestBookingDetailsInput;
  schedule?: GuestBookingScheduleSelection;
}): GuestBookingDraftRouteState {
  const draftGuestForm = sanitizeDraftGuestForm(input.draftGuestForm);
  const state: GuestBookingDraftRouteState = {};
  if (typeof input.roomId === "number" && Number.isInteger(input.roomId) && input.roomId >= 1) {
    state.roomId = input.roomId;
  }
  if (input.backTo && input.backTo.startsWith("/rooms")) {
    state.backTo = input.backTo;
  }
  if (draftGuestForm) {
    state.draftGuestForm = draftGuestForm;
  }
  if (input.schedule) {
    state.schedule = input.schedule;
  }
  return state;
}

/** Check whether React Router route state belongs to the target category (and optional schedule). */
export function isRouteStateForCategory(
  routeState: GuestBookingDraftRouteState | null | undefined,
  targetCategoryId: number | null,
  targetSchedule?: GuestCategoryBookingScheduleSelection | null
): boolean {
  if (!routeState || targetCategoryId === null) {
    return false;
  }
  if (routeState.categoryId !== undefined && routeState.categoryId !== targetCategoryId) {
    return false;
  }
  if (targetSchedule && routeState.schedule) {
    const stateAc = "isAc" in routeState.schedule ? routeState.schedule.isAc : null;
    return (
      stateAc === targetSchedule.isAc &&
      routeState.schedule.bookingType === targetSchedule.bookingType &&
      routeState.schedule.checkInLocal === targetSchedule.checkInLocal &&
      routeState.schedule.checkOutLocal === targetSchedule.checkOutLocal &&
      (routeState.schedule.guestCountInput || "1") === (targetSchedule.guestCountInput || "1")
    );
  }
  return true;
}

function buildCategoryRouteDraftState(input: {
  categoryId?: number;
  backTo?: string;
  draftGuestForm?: GuestBookingDetailsInput;
  schedule?: GuestCategoryBookingScheduleSelection;
}): GuestBookingDraftRouteState {
  const sanitized = sanitizeDraftGuestForm(input.draftGuestForm);
  const state: GuestBookingDraftRouteState = {};
  if (
    typeof input.categoryId === "number" &&
    Number.isInteger(input.categoryId) &&
    input.categoryId >= 1
  ) {
    state.categoryId = input.categoryId;
  }
  if (
    input.backTo &&
    (input.backTo.startsWith("/categories") || input.backTo.startsWith("/rooms"))
  ) {
    state.backTo = input.backTo;
  }
  if (sanitized) {
    state.draftGuestForm = sanitized;
  }
  if (input.schedule) {
    state.schedule = input.schedule;
  }
  return state;
}

export function buildCategoryDetailsReturnState(input: {
  categoryId?: number;
  backTo?: string;
  guestForm?: GuestBookingDetailsInput;
  schedule?: GuestCategoryBookingScheduleSelection;
}): GuestBookingDraftRouteState {
  return buildCategoryRouteDraftState({
    categoryId: input.categoryId,
    backTo: input.backTo,
    draftGuestForm: input.guestForm,
    schedule: input.schedule,
  });
}

export function buildGuestCategoryBookingProceedState(input: {
  categoryId?: number;
  backTo?: string;
  draftGuestForm?: GuestBookingDetailsInput;
  schedule?: GuestCategoryBookingScheduleSelection;
}): GuestBookingDraftRouteState {
  return buildCategoryRouteDraftState(input);
}

export interface GuestBookingFieldErrors {
  fullName?: string;
  email?: string;
  phone?: string;
  specialRequests?: string;
}

export interface ValidatedGuestBookingDetails {
  full_name: string;
  email: string;
  phone: string;
  raw_phone: string;
  phone_country?: string;
  special_requests: string | null;
}

export type GuestBookingDetailsValidationResult =
  | { ok: true; value: ValidatedGuestBookingDetails }
  | { ok: false; fieldErrors: GuestBookingFieldErrors };

/** Validate guest contact details and optional special requests against backend E.164 rules. */
export function validateGuestBookingDetails(
  input: GuestBookingDetailsInput
): GuestBookingDetailsValidationResult {
  const fieldErrors: GuestBookingFieldErrors = {};

  const fullNameResult = validateContactFullName(input.fullName);
  if (fullNameResult.error) {
    fieldErrors.fullName = fullNameResult.error;
  }

  const emailResult = validateContactEmail(input.email);
  if (emailResult.error) {
    fieldErrors.email = emailResult.error;
  }

  const normalizedCountry = normalizePhoneCountryCode(input.phoneCountry);
  const phoneResult = validateContactPhone(
    input.phone,
    typeof input.phoneCountry === "string" && input.phoneCountry.trim()
      ? input.phoneCountry
      : undefined
  );
  if (phoneResult.error) {
    fieldErrors.phone = phoneResult.error;
  }

  const specialRequestsResult = validateSpecialRequests(input.specialRequests);
  if (!specialRequestsResult.valid && specialRequestsResult.error) {
    fieldErrors.specialRequests = specialRequestsResult.error;
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    value: {
      full_name: fullNameResult.value,
      email: emailResult.value,
      phone: phoneResult.value,
      raw_phone: phoneResult.rawTrimmed,
      ...(normalizedCountry ? { phone_country: normalizedCountry } : {}),
      special_requests: specialRequestsResult.value,
    },
  };
}

export type GuestBookingPayloadBuildResult =
  | { ok: true; payload: CreateGuestBookingPayload }
  | {
      ok: false;
      error: string;
      fieldErrors?: GuestBookingFieldErrors;
    };

function serializeFingerprintPayload(input: {
  room: Pick<PublicRoom, "id" | "branch_id">;
  bookingType: BookingType;
  checkInIso: string;
  checkOutIso: string;
  guestCount: number;
  fullName: string;
  email: string;
  phone: string;
  specialRequests: string | null;
}): string {
  return JSON.stringify({
    branch_id: input.room.branch_id,
    room_id: input.room.id,
    booking_type: input.bookingType,
    booking_source: "online",
    check_in_at: input.checkInIso,
    check_out_at: input.checkOutIso,
    guest_count: input.guestCount,
    full_name: input.fullName,
    email: input.email,
    phone: input.phone,
    special_requests: input.specialRequests,
  });
}

/**
 * Compute an in-memory-only canonical fingerprint (using normalized E.164 phone) so edits
 * after an uncertain submission never silently reuse the old Idempotency-Key.
 */
export function buildGuestBookingPayloadFingerprint(input: {
  room: Pick<PublicRoom, "id" | "branch_id"> | null | undefined;
  schedule: AvailabilityValidationInput;
  guest: GuestBookingDetailsInput;
}): string | null {
  const { room, schedule, guest } = input;
  if (!room) {
    return null;
  }
  const availCheck = validateAvailabilityInput({
    ...schedule,
    allowPastCheckIn: true,
  });
  const guestCheck = validateGuestBookingDetails(guest);
  if (!availCheck.ok || !guestCheck.ok) {
    return null;
  }
  return serializeFingerprintPayload({
    room,
    bookingType: schedule.bookingType,
    checkInIso: availCheck.checkInIso,
    checkOutIso: availCheck.checkOutIso,
    guestCount: availCheck.guestCount,
    fullName: guestCheck.value.full_name,
    email: guestCheck.value.email,
    phone: guestCheck.value.phone,
    specialRequests: guestCheck.value.special_requests,
  });
}

/**
 * Compute a legacy pre-2C.4 fingerprint over raw trimmed phone input for recovery verification.
 */
export function buildLegacyRawGuestBookingPayloadFingerprint(input: {
  room: Pick<PublicRoom, "id" | "branch_id"> | null | undefined;
  schedule: AvailabilityValidationInput;
  guest: GuestBookingDetailsInput;
}): string | null {
  const { room, schedule, guest } = input;
  if (!room) {
    return null;
  }
  const availCheck = validateAvailabilityInput({
    ...schedule,
    allowPastCheckIn: true,
  });
  const guestCheck = validateGuestBookingDetails(guest);
  if (!availCheck.ok || !guestCheck.ok) {
    return null;
  }
  return serializeFingerprintPayload({
    room,
    bookingType: schedule.bookingType,
    checkInIso: availCheck.checkInIso,
    checkOutIso: availCheck.checkOutIso,
    guestCount: availCheck.guestCount,
    fullName: guestCheck.value.full_name,
    email: guestCheck.value.email,
    phone: guestCheck.value.raw_phone,
    specialRequests: guestCheck.value.special_requests,
  });
}

/**
 * Compare a previously captured recovery fingerprint against current form/schedule inputs,
 * accepting exact canonical matches as well as legacy raw-phone v1 fingerprints for the
 * same logical phone number while still flagging any genuine detail change.
 */
export function doGuestBookingPayloadFingerprintsMatch(
  expectedFingerprint: string | null | undefined,
  currentInput: {
    room: Pick<PublicRoom, "id" | "branch_id"> | null | undefined;
    schedule: AvailabilityValidationInput;
    guest: GuestBookingDetailsInput;
  }
): boolean {
  if (!expectedFingerprint) {
    return true;
  }
  const canonicalFp = buildGuestBookingPayloadFingerprint(currentInput);
  if (!canonicalFp) {
    return false;
  }
  if (canonicalFp === expectedFingerprint) {
    return true;
  }
  const legacyFp = buildLegacyRawGuestBookingPayloadFingerprint(currentInput);
  if (legacyFp && legacyFp === expectedFingerprint) {
    return true;
  }
  try {
    const parsedExpected = JSON.parse(expectedFingerprint) as Record<string, unknown>;
    const parsedCanonical = JSON.parse(canonicalFp) as Record<string, unknown>;
    const keysToMatch = [
      "branch_id",
      "room_id",
      "booking_type",
      "booking_source",
      "check_in_at",
      "check_out_at",
      "guest_count",
      "full_name",
      "email",
      "special_requests",
    ];
    if (!keysToMatch.every((k) => parsedExpected[k] === parsedCanonical[k])) {
      return false;
    }
    const expectedPhone = typeof parsedExpected.phone === "string" ? parsedExpected.phone.trim() : "";
    if (!expectedPhone) {
      return false;
    }
    const explicitCountry = expectedPhone.startsWith("+")
      ? undefined
      : (normalizePhoneCountryCode(currentInput.guest.phoneCountry) ?? undefined);
    const parsedStoredPhone = validateContactPhone(expectedPhone, explicitCountry);
    return (
      parsedStoredPhone.error === null &&
      parsedStoredPhone.e164 === parsedCanonical.phone
    );
  } catch {
    return false;
  }
}

/**
 * Determine whether a POST submission failure has an uncertain server outcome
 * (network interruption, HTTP 408 timeout, 5xx error, non-API error, or post-dispatch AbortError)
 * and therefore qualifies for safe idempotent replay.
 */
export function isAmbiguousBookingSubmissionError(
  error: unknown,
  postDispatched = true
): boolean {
  if (error instanceof DOMException && error.name === "AbortError") {
    return postDispatched;
  }
  if (!(error instanceof ApiError)) {
    return true;
  }
  return (
    error.code === "network_error" ||
    error.status === 0 ||
    error.status === 408 ||
    error.status >= 500
  );
}

/**
 * Determine whether the current Idempotency-Key in sessionStorage must be preserved across a
 * submission failure: true for uncertain outcomes, HTTP 429 rate limits, HTTP 408 timeouts,
 * post-dispatch AbortErrors, and 409 idempotency_payload_mismatch (kept until user rotates key).
 */
export function shouldPreserveBookingIdempotencyKeyOnError(
  error: unknown,
  postDispatched = true
): boolean {
  if (!postDispatched) {
    return true;
  }
  if (isAmbiguousBookingSubmissionError(error, postDispatched)) {
    return true;
  }
  if (!(error instanceof ApiError)) {
    return true;
  }
  return (
    error.status === 429 ||
    error.status === 408 ||
    error.code === "rate_limit_exceeded" ||
    error.code === "idempotency_payload_mismatch"
  );
}

/**
 * Validate room pricing, IST schedule, and guest contact inputs before building a
 * POST /api/public/bookings payload. Never allows unpriced rooms through.
 */
export function buildCreatePublicBookingPayload(input: {
  room: PublicAvailableRoom | PublicRoom | null | undefined;
  schedule: AvailabilityValidationInput;
  guest: GuestBookingDetailsInput;
  allowRecoveryWithoutEstimate?: boolean;
}): GuestBookingPayloadBuildResult {
  const { room, schedule, guest, allowRecoveryWithoutEstimate = false } = input;
  const hasValidPricing = allowRecoveryWithoutEstimate
    ? Boolean(room && getConfiguredRateForBookingType(room, schedule.bookingType) !== null)
    : isPublicRoomBookableWithPricing(room as PublicAvailableRoom | null | undefined, schedule.bookingType);

  if (!room || !hasValidPricing) {
    return {
      ok: false,
      error:
        "Pricing is not configured for this room and stay option yet. Online booking is unavailable until rates are set.",
    };
  }

  const availabilityCheck = allowRecoveryWithoutEstimate
    ? validateAvailabilityInput({ ...schedule, allowPastCheckIn: true })
    : validateGuestAvailabilityInput(schedule);
  if (!availabilityCheck.ok) {
    return {
      ok: false,
      error: availabilityCheck.error,
    };
  }

  const guestCheck = validateGuestBookingDetails(guest);
  if (!guestCheck.ok) {
    return {
      ok: false,
      error: "Please correct the highlighted guest contact details before submitting.",
      fieldErrors: guestCheck.fieldErrors,
    };
  }

  return {
    ok: true,
    payload: {
      branch_id: room.branch_id,
      room_id: room.id,
      booking_type: schedule.bookingType as BookingType,
      booking_source: "online",
      check_in_at: availabilityCheck.checkInIso,
      check_out_at: availabilityCheck.checkOutIso,
      guest_count: availabilityCheck.guestCount,
      full_name: guestCheck.value.full_name,
      email: guestCheck.value.email,
      phone: guestCheck.value.phone,
      ...(guestCheck.value.phone_country
        ? { phone_country: guestCheck.value.phone_country }
        : {}),
      special_requests: guestCheck.value.special_requests,
    },
  };
}

function serializeCategoryFingerprintPayload(input: {
  option: Pick<PublicCategoryOption, "category_id" | "branch_id" | "is_ac">;
  bookingType: BookingType;
  checkInIso: string;
  checkOutIso: string;
  guestCount: number;
  fullName: string;
  email: string;
  phone: string;
  specialRequests: string | null;
}): string {
  return JSON.stringify({
    mode: "category",
    branch_id: input.option.branch_id,
    category_id: input.option.category_id,
    is_ac: typeof input.option.is_ac === "boolean" ? input.option.is_ac : null,
    booking_type: input.bookingType,
    booking_source: "online",
    check_in_at: input.checkInIso,
    check_out_at: input.checkOutIso,
    guest_count: input.guestCount,
    full_name: input.fullName,
    email: input.email,
    phone: input.phone,
    special_requests: input.specialRequests,
  });
}

export function buildGuestCategoryBookingPayloadFingerprint(input: {
  option: Pick<PublicCategoryOption, "category_id" | "branch_id" | "is_ac"> | null | undefined;
  schedule: AvailabilityValidationInput;
  guest: GuestBookingDetailsInput;
}): string | null {
  const { option, schedule, guest } = input;
  if (!option) {
    return null;
  }
  const availCheck = validateAvailabilityInput({
    ...schedule,
    allowPastCheckIn: true,
  });
  const guestCheck = validateGuestBookingDetails(guest);
  if (!availCheck.ok || !guestCheck.ok) {
    return null;
  }
  return serializeCategoryFingerprintPayload({
    option,
    bookingType: schedule.bookingType,
    checkInIso: availCheck.checkInIso,
    checkOutIso: availCheck.checkOutIso,
    guestCount: availCheck.guestCount,
    fullName: guestCheck.value.full_name,
    email: guestCheck.value.email,
    phone: guestCheck.value.phone,
    specialRequests: guestCheck.value.special_requests,
  });
}

export function doGuestCategoryBookingPayloadFingerprintsMatch(
  expectedFingerprint: string | null | undefined,
  currentInput: {
    option: Pick<PublicCategoryOption, "category_id" | "branch_id" | "is_ac"> | null | undefined;
    schedule: AvailabilityValidationInput;
    guest: GuestBookingDetailsInput;
  }
): boolean {
  if (!expectedFingerprint) {
    return true;
  }
  const canonicalFp = buildGuestCategoryBookingPayloadFingerprint(currentInput);
  if (!canonicalFp) {
    return false;
  }
  return canonicalFp === expectedFingerprint;
}

/**
 * Validate category pricing, IST schedule, and guest contact inputs before building a
 * category-allocation POST /api/public/bookings payload (without specifying a physical room_id).
 */
export function buildCreatePublicCategoryBookingPayload(input: {
  option: PublicCategoryOption | null | undefined;
  schedule: AvailabilityValidationInput;
  guest: GuestBookingDetailsInput;
  allowRecoveryWithoutEstimate?: boolean;
}): GuestBookingPayloadBuildResult {
  const { option, schedule, guest, allowRecoveryWithoutEstimate = false } = input;
  const hasValidPricing = allowRecoveryWithoutEstimate
    ? Boolean(
        option &&
          (isCategoryOptionInPackageMode(option)
            ? option.is_price_configured &&
              (Boolean(option.matched_package) || (option.pricing_packages?.length ?? 0) > 0)
            : getConfiguredCategoryRateForBookingType(option, schedule.bookingType) !== null)
      )
    : isPublicCategoryOptionBookableWithPricing(option, schedule.bookingType);

  if (!option || !hasValidPricing) {
    return {
      ok: false,
      error:
        "Pricing is not configured for this category and stay option yet. Online booking is unavailable until rates are set.",
    };
  }

  const availabilityCheck = allowRecoveryWithoutEstimate
    ? validateAvailabilityInput({ ...schedule, allowPastCheckIn: true })
    : validateGuestAvailabilityInput(schedule);
  if (!availabilityCheck.ok) {
    return {
      ok: false,
      error: availabilityCheck.error,
    };
  }

  const guestCheck = validateGuestBookingDetails(guest);
  if (!guestCheck.ok) {
    return {
      ok: false,
      error: "Please correct the highlighted guest contact details before submitting.",
      fieldErrors: guestCheck.fieldErrors,
    };
  }

  return {
    ok: true,
    payload: {
      branch_id: option.branch_id,
      category_id: option.category_id,
      ...(typeof option.is_ac === "boolean" ? { is_ac: option.is_ac } : {}),
      booking_type: schedule.bookingType as BookingType,
      booking_source: "online",
      check_in_at: availabilityCheck.checkInIso,
      check_out_at: availabilityCheck.checkOutIso,
      guest_count: availabilityCheck.guestCount,
      full_name: guestCheck.value.full_name,
      email: guestCheck.value.email,
      phone: guestCheck.value.phone,
      ...(guestCheck.value.phone_country
        ? { phone_country: guestCheck.value.phone_country }
        : {}),
      special_requests: guestCheck.value.special_requests,
    },
  };
}

function formatRetryWaitPeriod(retryAfterSeconds: number): string {
  if (retryAfterSeconds < 60) {
    return `${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"}`;
  }
  const minutes = Math.ceil(retryAfterSeconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/**
 * Normalize backend guest booking API errors into safe, actionable user messages without
 * leaking tokens, internal server/exception details, account-existence details, or password hints.
 */
export function formatGuestBookingApiError(
  error: unknown,
  fallbackMessage = "Unable to process your booking request. Please try again."
): string {
  if (!(error instanceof ApiError)) {
    return fallbackMessage;
  }

  switch (error.code) {
    case "check_in_in_past":
      return (
        error.message ||
        "Check-in date and time cannot be in the past. Please select a current or future time in Asia/Kolkata (IST)."
      );
    case "pricing_not_configured":
      return "Pricing is not configured for this category and stay option yet. Online booking is unavailable until rates are set.";
    case "booking_conflict":
      return "The selected category is no longer available for the selected dates and times. Please choose another time slot or category.";
    case "room_unavailable":
      return error.message || "This room is currently unavailable for online booking.";
    case "guest_contact_unavailable":
      return "Unable to proceed with the provided contact details. Please verify your name, email address, and phone number or contact the hotel front desk.";
    case "rate_limit_exceeded": {
      if (typeof error.retryAfterSeconds === "number" && error.retryAfterSeconds > 0) {
        return `Too many booking attempts. Please wait ${formatRetryWaitPeriod(error.retryAfterSeconds)} and try again.`;
      }
      return "Too many booking attempts. Please wait a moment and try again.";
    }
    case "guest_token_required":
    case "invalid_guest_token":
    case "guest_token_expired":
    case "forbidden":
      if (error.status === 401 || error.status === 403 || error.code.includes("guest_token")) {
        return "This booking session cannot be verified in the current browser tab. Please open it from the tab where you created the reservation or contact the hotel front desk with your booking reference.";
      }
      return error.message || fallbackMessage;
    case "idempotency_payload_mismatch":
      return "Your previous pending booking attempt in this browser tab does not match these edited details. Restore the original guest details to recover your reservation, or click 'Start New Booking Attempt' to submit with new details.";
    case "idempotency_recovery_expired":
      return "The recovery window for this booking attempt has expired. Please contact the hotel front desk with your booking reference, or start a new booking attempt if needed.";
    case "payment_refund_required":
      return "Bookings with completed payments must be cancelled through the hotel front desk.";
    case "network_error":
    case "database_error":
      return "Unable to reach the reservation service right now. Please try again shortly.";
    default:
      if (error.status === 429) {
        if (typeof error.retryAfterSeconds === "number" && error.retryAfterSeconds > 0) {
          return `Too many booking attempts. Please wait ${formatRetryWaitPeriod(error.retryAfterSeconds)} and try again.`;
        }
        return "Too many booking attempts. Please wait a moment and try again.";
      }
      if (error.status >= 500) {
        return fallbackMessage;
      }
      return error.message || fallbackMessage;
  }
}
