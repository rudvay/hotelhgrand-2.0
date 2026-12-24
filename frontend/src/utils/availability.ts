import type {
  BookingType,
  PublicAvailableRoom,
  PublicCategoryOption,
  PublicPricingPackage,
  PublicRoom,
} from "../types/api";
import {
  getNextPropertyMinuteDate,
  getPropertyWeekday,
  parsePropertyDateTimeLocalToDate,
} from "./propertyTime.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const PAST_CHECKIN_GRACE_MS = 0;
export const PAST_CHECKIN_ERROR_MESSAGE =
  "Check-in date and time cannot be a minute that has already started in Asia/Kolkata (IST).";
export const ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE =
  "This room is currently unavailable for online booking.";
export const CATEGORY_UNAVAILABLE_NOTICE =
  "No rooms in this category are currently available for the selected time window.";

/**
 * Strip stale development placeholder text from public room category descriptions.
 */
export function sanitizePublicCategoryDescription(
  description: string | null | undefined
): string | null {
  if (typeof description !== "string") {
    return null;
  }
  const cleaned = description.trim();
  if (!cleaned) {
    return null;
  }
  const lowered = cleaned.toLowerCase();
  if (
    lowered.startsWith("temporary development room category") ||
    lowered.includes("pricing not configured")
  ) {
    return null;
  }
  return cleaned;
}

/**
 * Return false when the room record is missing or marked operationally unbookable by the backend.
 * Treats undefined as bookable for backwards compatibility with minimal test fixtures.
 */
export function isPublicRoomOperationallyBookable(
  room: Pick<PublicRoom, "is_operationally_bookable"> | null | undefined
): boolean {
  if (!room || typeof room !== "object") {
    return false;
  }
  return room.is_operationally_bookable !== false;
}

/**
 * Validate a guest check-in datetime-local string against the next full minute in Asia/Kolkata (IST).
 * Returns null when empty (until submit) or valid (>= next full minute), or an inline error string otherwise.
 */
export function validateGuestCheckInLocal(
  checkInLocal: string,
  referenceNowMs: number = Date.now()
): string | null {
  if (typeof checkInLocal !== "string" || !checkInLocal.trim()) {
    return null;
  }
  const checkInIso = toIsoUtc(checkInLocal);
  if (!checkInIso) {
    return "Please enter a valid check-in date and time (Asia/Kolkata IST).";
  }
  const checkInMs = new Date(checkInIso).getTime();
  const minSelectableMs = getNextPropertyMinuteDate(referenceNowMs).getTime();
  if (checkInMs < minSelectableMs - PAST_CHECKIN_GRACE_MS) {
    return PAST_CHECKIN_ERROR_MESSAGE;
  }
  return null;
}

export interface AvailabilityValidationInput {
  bookingType: BookingType;
  checkInLocal: string;
  checkOutLocal: string;
  guestCountInput: string;
  minBookingHours?: number;
  maxOccupancy?: number;
  referenceNowMs?: number;
  allowPastCheckIn?: boolean;
}

export type AvailabilityValidationResult =
  | {
      ok: true;
      checkInIso: string;
      checkOutIso: string;
      guestCount: number;
      durationUnits: number;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Convert an Asia/Kolkata datetime-local string (or timezone-aware ISO timestamp)
 * into an ISO-8601 UTC timestamp, or null if invalid.
 */
export function toIsoUtc(localDatetime: string): string | null {
  const parsed = parsePropertyDateTimeLocalToDate(localDatetime);
  return parsed ? parsed.toISOString() : null;
}

/**
 * Return the configured finite strictly positive rate for the selected stay option,
 * or null when pricing is unconfigured, zero, negative, or invalid. Never falls back to zero.
 */
export function getConfiguredRateForBookingType(
  room:
    | Pick<PublicRoom, "effective_hourly_rate" | "effective_full_day_rate" | "category">
    | null
    | undefined,
  bookingType: BookingType
): number | null {
  if (!room || typeof room !== "object") {
    return null;
  }
  const rawRate =
    bookingType === "hourly"
      ? (room.effective_hourly_rate ?? room.category?.base_hourly_rate ?? null)
      : (room.effective_full_day_rate ?? room.category?.base_full_day_rate ?? null);
  if (typeof rawRate !== "number" || !Number.isFinite(rawRate) || rawRate <= 0) {
    return null;
  }
  return rawRate;
}

/**
 * Verify that an available room has a strictly positive configured rate for the selected stay
 * option and a strictly positive finite server-returned estimated_total before checkout.
 */
export function isPublicRoomBookableWithPricing(
  room: PublicAvailableRoom | null | undefined,
  bookingType: BookingType
): boolean {
  if (!room || typeof room !== "object") {
    return false;
  }
  if (getConfiguredRateForBookingType(room, bookingType) === null) {
    return false;
  }
  if (
    room.unit_rate !== undefined &&
    (typeof room.unit_rate !== "number" || !Number.isFinite(room.unit_rate) || room.unit_rate <= 0)
  ) {
    return false;
  }
  return (
    typeof room.estimated_total === "number" &&
    Number.isFinite(room.estimated_total) &&
    room.estimated_total > 0
  );
}

/**
 * Return the configured strictly positive rate for a category option, or null if unconfigured.
 */
export function getConfiguredCategoryRateForBookingType(
  option: Pick<PublicCategoryOption, "hourly_rate" | "full_day_rate"> | null | undefined,
  bookingType: BookingType
): number | null {
  if (!option || typeof option !== "object") {
    return null;
  }
  const rawRate = bookingType === "hourly" ? option.hourly_rate : option.full_day_rate;
  if (typeof rawRate !== "number" || !Number.isFinite(rawRate) || rawRate <= 0) {
    return null;
  }
  return rawRate;
}

/**
 * Return true when a category option uses duration-based fixed pricing packages.
 */
export function isCategoryOptionInPackageMode(
  option: Pick<PublicCategoryOption, "pricing_mode" | "pricing_packages"> | null | undefined
): boolean {
  if (!option || typeof option !== "object") {
    return false;
  }
  return (
    option.pricing_mode === "package" ||
    (Array.isArray(option.pricing_packages) && option.pricing_packages.length > 0)
  );
}

/**
 * Find the active package matching the requested total hours (including IST weekday offer precedence), or null if unconfigured.
 */
export function findMatchingPricingPackage(
  option:
    | Pick<PublicCategoryOption, "pricing_packages" | "weekday_offers" | "matched_package">
    | null
    | undefined,
  durationHours: number,
  checkInLocalOrIso?: string
): PublicPricingPackage | null {
  if (!option || !Number.isInteger(durationHours) || durationHours < 1) {
    return null;
  }
  if (option.matched_package && option.matched_package.duration_hours === durationHours) {
    return option.matched_package;
  }
  const istWeekday = checkInLocalOrIso ? getPropertyWeekday(checkInLocalOrIso) : null;
  if (istWeekday !== null && Array.isArray(option.weekday_offers)) {
    const offer = option.weekday_offers.find(
      (o) => o.weekday === istWeekday && o.duration_hours === durationHours
    );
    if (offer) {
      return offer;
    }
  }
  const packages = option.pricing_packages ?? [];
  return packages.find((pkg) => pkg.duration_hours === durationHours) ?? null;
}

/**
 * Compute authoritative client preview breakdown for a fixed duration package with extra-person fees.
 */
export function computePackageBreakdownPreview(
  pkg: PublicPricingPackage | null | undefined,
  guestCount: number
): {
  basePackagePrice: number;
  extraPersonCount: number;
  extraPersonFeeTotal: number;
  totalAmount: number;
} | null {
  if (!pkg || !Number.isFinite(pkg.package_price) || pkg.package_price <= 0) {
    return null;
  }
  const safeGuests = Number.isInteger(guestCount) && guestCount >= 1 ? guestCount : 1;
  const extraCount = Math.max(0, safeGuests - pkg.included_occupancy);
  const extraUnit =
    typeof pkg.extra_person_fee === "number" && Number.isFinite(pkg.extra_person_fee)
      ? pkg.extra_person_fee
      : 0;
  const extraTotal = Math.round(extraCount * extraUnit * 100) / 100;
  const totalAmount = Math.round((pkg.package_price + extraTotal) * 100) / 100;
  return {
    basePackagePrice: pkg.package_price,
    extraPersonCount: extraCount,
    extraPersonFeeTotal: extraTotal,
    totalAmount,
  };
}

/**
 * Verify a category option has configured pricing, available rooms, and valid server estimated_total.
 */
export function isPublicCategoryOptionBookableWithPricing(
  option: PublicCategoryOption | null | undefined,
  bookingType: BookingType
): boolean {
  if (!option || typeof option !== "object") {
    return false;
  }
  if (!option.is_price_configured || !option.is_bookable || option.available_rooms_count < 1) {
    return false;
  }
  if (isCategoryOptionInPackageMode(option)) {
    const validPkgRate =
      Boolean(option.matched_package && option.matched_package.package_price > 0) ||
      (typeof option.unit_rate === "number" &&
        Number.isFinite(option.unit_rate) &&
        option.unit_rate > 0);
    if (!validPkgRate) {
      return false;
    }
    return (
      typeof option.estimated_total === "number" &&
      Number.isFinite(option.estimated_total) &&
      option.estimated_total > 0
    );
  }
  if (getConfiguredCategoryRateForBookingType(option, bookingType) === null) {
    return false;
  }
  if (
    option.unit_rate !== null &&
    (typeof option.unit_rate !== "number" || !Number.isFinite(option.unit_rate) || option.unit_rate <= 0)
  ) {
    return false;
  }
  return (
    typeof option.estimated_total === "number" &&
    Number.isFinite(option.estimated_total) &&
    option.estimated_total > 0
  );
}

/**
 * Validate time-slot and guest inputs against HotelHGrand booking rules before calling the API.
 */
export function validateAvailabilityInput({
  bookingType,
  checkInLocal,
  checkOutLocal,
  guestCountInput,
  minBookingHours = 1,
  maxOccupancy,
  referenceNowMs = Date.now(),
  allowPastCheckIn = true,
}: AvailabilityValidationInput): AvailabilityValidationResult {
  const checkInIso = toIsoUtc(checkInLocal);
  const checkOutIso = toIsoUtc(checkOutLocal);
  if (!checkInIso || !checkOutIso) {
    return {
      ok: false,
      error: "Please choose valid check-in and check-out date/time values.",
    };
  }

  const checkInMs = new Date(checkInIso).getTime();
  const checkOutMs = new Date(checkOutIso).getTime();
  const minSelectableMs = getNextPropertyMinuteDate(referenceNowMs).getTime();
  if (!allowPastCheckIn && checkInMs < minSelectableMs - PAST_CHECKIN_GRACE_MS) {
    return {
      ok: false,
      error: PAST_CHECKIN_ERROR_MESSAGE,
    };
  }
  if (checkOutMs <= checkInMs) {
    return {
      ok: false,
      error: "Check-out date and time must be later than check-in.",
    };
  }

  const deltaMs = checkOutMs - checkInMs;
  let durationUnits: number;

  if (bookingType === "hourly") {
    if (deltaMs % HOUR_MS !== 0) {
      return {
        ok: false,
        error: "Hourly stays must use whole-hour durations (for example, 10:00 to 13:00).",
      };
    }
    durationUnits = deltaMs / HOUR_MS;
    const effectiveMinHours = Math.max(1, minBookingHours);
    if (durationUnits < effectiveMinHours) {
      return {
        ok: false,
        error: `Hourly stays require at least ${effectiveMinHours} hour${effectiveMinHours === 1 ? "" : "s"}.`,
      };
    }
  } else {
    if (deltaMs % DAY_MS !== 0) {
      return {
        ok: false,
        error: "Full-day stays must use exact 24-hour day increments.",
      };
    }
    durationUnits = deltaMs / DAY_MS;
    if (durationUnits < 1) {
      return {
        ok: false,
        error: "Full-day stays require at least 1 full 24-hour day.",
      };
    }
  }

  const trimmedGuests = guestCountInput.trim();
  const parsedGuests = Number(trimmedGuests);
  if (!trimmedGuests || !Number.isInteger(parsedGuests) || parsedGuests < 1) {
    return {
      ok: false,
      error: "Guest count must be a whole number of at least 1.",
    };
  }

  if (maxOccupancy !== undefined && parsedGuests > maxOccupancy) {
    return {
      ok: false,
      error: `Guest count cannot exceed maximum occupancy (${maxOccupancy} guest${maxOccupancy === 1 ? "" : "s"}).`,
    };
  }

  return {
    ok: true,
    checkInIso,
    checkOutIso,
    guestCount: parsedGuests,
    durationUnits,
  };
}

/**
 * Validate guest-facing time-slot inputs, rejecting check-in timestamps in the past
 * beyond the clock-skew grace window in Asia/Kolkata (+05:30).
 */
export function validateGuestAvailabilityInput(
  input: AvailabilityValidationInput
): AvailabilityValidationResult {
  return validateAvailabilityInput({
    ...input,
    allowPastCheckIn: input.allowPastCheckIn ?? false,
  });
}
