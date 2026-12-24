import { ApiError, apiGet, apiPatch, apiPost } from "./api.ts";
import type {
  BookingType,
  CancelGuestBookingPayload,
  CancelGuestBookingResponse,
  CreateGuestBookingPayload,
  CreateGuestBookingResponse,
  CreateGuestPaymentOrderResponse,
  GuestBooking,
  GuestBookingDetailResponse,
  GuestPaymentStatusResponse,
  PublicAvailabilityResponse,
  PublicBranch,
  PublicCategoriesResponse,
  PublicCategoryDetailResponse,
  PublicGuestFeedbackStateResponse,
  PublicRoom,
  RetrieveGuestBookingPayload,
  RetrieveGuestBookingResponse,
  SubmitGuestFeedbackPayload,
  SubmitGuestFeedbackResponse,
  VerifyGuestPaymentPayload,
  VerifyGuestPaymentResponse,
} from "../types/api";

export interface PublicRoomsFilters {
  branch_id?: number | null;
  category_id?: number | null;
  is_ac?: boolean | null;
}

export interface PublicCategoriesFilters {
  branch_id?: number | null;
  category_id?: number | null;
  is_ac?: boolean | null;
  booking_type?: BookingType | null;
  check_in_at?: string | null;
  check_out_at?: string | null;
  guest_count?: number | null;
}

export interface PublicCategoryDetailParams {
  is_ac?: boolean | null;
  booking_type?: BookingType | null;
  check_in_at?: string | null;
  check_out_at?: string | null;
  guest_count?: number | null;
}

export interface PublicAvailabilityParams {
  check_in_at: string;
  check_out_at: string;
  branch_id?: number | null;
  category_id?: number | null;
  room_id?: number | null;
  booking_type?: BookingType | null;
  guest_count?: number | null;
  is_ac?: boolean | null;
}

export async function fetchPublicBranches(signal?: AbortSignal): Promise<PublicBranch[]> {
  const data = await apiGet<{ branches: PublicBranch[] }>("/public/branches", { signal });
  return data.branches;
}

export async function fetchPublicBranch(
  branchId: number,
  signal?: AbortSignal
): Promise<PublicBranch> {
  const data = await apiGet<{ branch: PublicBranch }>(`/public/branches/${branchId}`, {
    signal,
  });
  return data.branch;
}

export async function fetchPublicRooms(
  filters?: PublicRoomsFilters,
  signal?: AbortSignal
): Promise<PublicRoom[]> {
  const data = await apiGet<{ rooms: PublicRoom[] }>("/public/rooms", {
    params: {
      branch_id: filters?.branch_id,
      category_id: filters?.category_id,
      is_ac: filters?.is_ac,
    },
    signal,
  });
  return data.rooms;
}

export async function fetchPublicRoom(
  roomId: number,
  signal?: AbortSignal
): Promise<PublicRoom> {
  const data = await apiGet<{ room: PublicRoom }>(`/public/rooms/${roomId}`, { signal });
  return data.room;
}

export async function fetchPublicCategories(
  filters?: PublicCategoriesFilters,
  signal?: AbortSignal
): Promise<PublicCategoriesResponse> {
  return apiGet<PublicCategoriesResponse>("/public/categories", {
    params: {
      branch_id: filters?.branch_id,
      category_id: filters?.category_id,
      is_ac: filters?.is_ac,
      booking_type: filters?.booking_type,
      check_in_at: filters?.check_in_at,
      check_out_at: filters?.check_out_at,
      guest_count: filters?.guest_count,
    },
    signal,
  });
}

export async function fetchPublicCategoryDetail(
  categoryId: number,
  params?: PublicCategoryDetailParams,
  signal?: AbortSignal
): Promise<PublicCategoryDetailResponse> {
  return apiGet<PublicCategoryDetailResponse>(`/public/categories/${categoryId}`, {
    params: {
      is_ac: params?.is_ac,
      booking_type: params?.booking_type,
      check_in_at: params?.check_in_at,
      check_out_at: params?.check_out_at,
      guest_count: params?.guest_count,
    },
    signal,
  });
}

export async function fetchPublicAvailability(
  params: PublicAvailabilityParams,
  signal?: AbortSignal
): Promise<PublicAvailabilityResponse> {
  return apiGet<PublicAvailabilityResponse>("/public/availability", {
    params: {
      check_in_at: params.check_in_at,
      check_out_at: params.check_out_at,
      branch_id: params.branch_id,
      category_id: params.category_id,
      room_id: params.room_id,
      booking_type: params.booking_type,
      guest_count: params.guest_count,
      is_ac: params.is_ac,
    },
    signal,
  });
}

function normalizeRequiredGuestReferenceAndToken(
  bookingReference: string,
  guestToken: string
): { normalizedRef: string; cleanedToken: string } {
  const normalizedRef = typeof bookingReference === "string" ? bookingReference.trim().toUpperCase() : "";
  if (!normalizedRef) {
    throw new ApiError(400, "validation_error", "Booking reference is required.");
  }
  const cleanedToken = typeof guestToken === "string" ? guestToken.trim() : "";
  if (!cleanedToken) {
    throw new ApiError(401, "guest_token_required", "A valid guest booking access token is required.");
  }
  return { normalizedRef, cleanedToken };
}

/** Create and auto-confirm a public guest booking without customer login. */
export async function createPublicGuestBooking(
  payload: CreateGuestBookingPayload,
  signalOrOptions?:
    | AbortSignal
    | {
        signal?: AbortSignal;
        idempotencyKey?: string;
      }
): Promise<CreateGuestBookingResponse> {
  const signal =
    signalOrOptions && typeof (signalOrOptions as AbortSignal).aborted === "boolean"
      ? (signalOrOptions as AbortSignal)
      : (signalOrOptions as { signal?: AbortSignal } | undefined)?.signal;
  const rawIdempotencyKey =
    signalOrOptions && typeof (signalOrOptions as AbortSignal).aborted !== "boolean"
      ? (signalOrOptions as { idempotencyKey?: string }).idempotencyKey
      : undefined;
  const cleanedKey =
    typeof rawIdempotencyKey === "string" && rawIdempotencyKey.trim()
      ? rawIdempotencyKey.trim()
      : undefined;

  return apiPost<CreateGuestBookingResponse>("/public/bookings", payload, {
    auth: false,
    ...(cleanedKey ? { headers: { "Idempotency-Key": cleanedKey } } : {}),
    signal,
  });
}

/** Fetch a guest booking using strictly the X-Guest-Token request header. */
export async function fetchPublicGuestBooking(
  bookingReference: string,
  guestToken: string,
  signal?: AbortSignal
): Promise<GuestBooking> {
  const { normalizedRef, cleanedToken } = normalizeRequiredGuestReferenceAndToken(
    bookingReference,
    guestToken
  );
  const data = await apiGet<GuestBookingDetailResponse>(
    `/public/bookings/${encodeURIComponent(normalizedRef)}`,
    {
      auth: false,
      headers: {
        "X-Guest-Token": cleanedToken,
      },
      signal,
    }
  );
  return data.booking;
}

/** Cancel an unpaid guest booking using strictly the X-Guest-Token request header. */
export async function cancelPublicGuestBooking(
  bookingReference: string,
  guestToken: string,
  payload?: CancelGuestBookingPayload,
  signal?: AbortSignal
): Promise<CancelGuestBookingResponse> {
  const { normalizedRef, cleanedToken } = normalizeRequiredGuestReferenceAndToken(
    bookingReference,
    guestToken
  );
  return apiPatch<CancelGuestBookingResponse>(
    `/public/bookings/${encodeURIComponent(normalizedRef)}/cancel`,
    payload ?? {},
    {
      auth: false,
      headers: {
        "X-Guest-Token": cleanedToken,
      },
      signal,
    }
  );
}

/** Create or resume a 100%-INR Razorpay payment order for a confirmed unpaid guest booking. */
export async function createPublicGuestPaymentOrder(
  bookingReference: string,
  guestToken: string,
  signal?: AbortSignal
): Promise<CreateGuestPaymentOrderResponse> {
  const { normalizedRef, cleanedToken } = normalizeRequiredGuestReferenceAndToken(
    bookingReference,
    guestToken
  );
  return apiPost<CreateGuestPaymentOrderResponse>(
    `/public/bookings/${encodeURIComponent(normalizedRef)}/payments/order`,
    {},
    {
      auth: false,
      headers: {
        "X-Guest-Token": cleanedToken,
      },
      signal,
    }
  );
}

/** Verify a Razorpay Checkout response signature + authoritative server capture status. */
export async function verifyPublicGuestPayment(
  bookingReference: string,
  guestToken: string,
  payload: VerifyGuestPaymentPayload,
  signal?: AbortSignal
): Promise<VerifyGuestPaymentResponse> {
  const { normalizedRef, cleanedToken } = normalizeRequiredGuestReferenceAndToken(
    bookingReference,
    guestToken
  );
  return apiPost<VerifyGuestPaymentResponse>(
    `/public/bookings/${encodeURIComponent(normalizedRef)}/payments/verify`,
    {
      razorpay_order_id: payload.razorpay_order_id,
      razorpay_payment_id: payload.razorpay_payment_id,
      razorpay_signature: payload.razorpay_signature,
      ...(payload.attempt_reference ? { attempt_reference: payload.attempt_reference } : {}),
    },
    {
      auth: false,
      headers: {
        "X-Guest-Token": cleanedToken,
      },
      signal,
    }
  );
}

/** Retrieve authoritative payment balance, attempt state, and retry policy using X-Guest-Token. */
export async function fetchPublicGuestPaymentStatus(
  bookingReference: string,
  guestToken: string,
  options?: {
    reconcile?: boolean;
    signal?: AbortSignal;
  }
): Promise<GuestPaymentStatusResponse> {
  const { normalizedRef, cleanedToken } = normalizeRequiredGuestReferenceAndToken(
    bookingReference,
    guestToken
  );
  return apiGet<GuestPaymentStatusResponse>(
    `/public/bookings/${encodeURIComponent(normalizedRef)}/payments/status`,
    {
      auth: false,
      params: options?.reconcile ? { reconcile: true } : undefined,
      headers: {
        "X-Guest-Token": cleanedToken,
      },
      signal: options?.signal,
    }
  );
}

/** Retrieve feedback eligibility & existing booking-linked feedback using X-Guest-Token. */
export async function fetchPublicGuestFeedback(
  bookingReference: string,
  guestToken: string,
  signal?: AbortSignal
): Promise<PublicGuestFeedbackStateResponse> {
  const { normalizedRef, cleanedToken } = normalizeRequiredGuestReferenceAndToken(
    bookingReference,
    guestToken
  );
  return apiGet<PublicGuestFeedbackStateResponse>(
    `/public/bookings/${encodeURIComponent(normalizedRef)}/feedback`,
    {
      auth: false,
      headers: {
        "X-Guest-Token": cleanedToken,
      },
      signal,
    }
  );
}

/** Submit single booking-linked feedback for a completed stay using X-Guest-Token. */
export async function submitPublicGuestFeedback(
  bookingReference: string,
  guestToken: string,
  payload: SubmitGuestFeedbackPayload,
  signal?: AbortSignal
): Promise<SubmitGuestFeedbackResponse> {
  const { normalizedRef, cleanedToken } = normalizeRequiredGuestReferenceAndToken(
    bookingReference,
    guestToken
  );
  return apiPost<SubmitGuestFeedbackResponse>(
    `/public/bookings/${encodeURIComponent(normalizedRef)}/feedback`,
    payload,
    {
      auth: false,
      headers: {
        "X-Guest-Token": cleanedToken,
      },
      signal,
    }
  );
}

/** Retrieve a booking and scoped guest token after matching booking reference, email, and phone. */
export async function retrievePublicGuestBooking(
  payload: RetrieveGuestBookingPayload,
  signal?: AbortSignal
): Promise<RetrieveGuestBookingResponse> {
  return apiPost<RetrieveGuestBookingResponse>("/public/bookings/retrieve", payload, {
    auth: false,
    signal,
  });
}
