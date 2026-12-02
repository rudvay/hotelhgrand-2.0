import type { BookingType } from "../types/api";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export interface AvailabilityValidationInput {
  bookingType: BookingType;
  checkInLocal: string;
  checkOutLocal: string;
  guestCountInput: string;
  minBookingHours?: number;
  maxOccupancy?: number;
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
 * Convert a local datetime-local string to an ISO-8601 UTC timestamp, or null if invalid.
 */
export function toIsoUtc(localDatetime: string): string | null {
  const trimmed = localDatetime.trim();
  if (!trimmed) {
    return null;
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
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
