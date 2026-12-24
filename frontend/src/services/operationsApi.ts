import { apiGet, apiGetBlob, apiPatch, apiPost, apiPut, type QueryParams } from "./api.ts";
import type {
  BookingDetailResponse,
  BookingMutationResponse,
  BookingPaymentsResponse,
  BookingSource,
  BookingsListResponse,
  BookingStatus,
  BookingType,
  CancellationInitiator,
  CreateBookingPayload,
  CreateCustomerPayload,
  CreateCustomerResponse,
  CreatePaymentPayload,
  CustomerPhoneLookupResponse,
  CustomersListResponse,
  CustomerSummary,
  DashboardNotificationRecord,
  DashboardNotificationsListResponse,
  DashboardNotificationType,
  NotificationMarkReadResponse,
  PaymentMethod,
  PaymentMutationResponse,
  PaymentRecord,
  PaymentResponse,
  PaymentsListResponse,
  PaymentStatus,
  PaymentSummaryResponse,
  RefundPaymentPayload,
  StaffBooking,
  UnreadNotificationCountResponse,
  UpdateBookingPayload,
  UpdatePaymentStatusPayload,
} from "../types/api";

export interface CustomerSearchParams {
  q?: string;
  page?: number;
  limit?: number;
}

export interface BookingsListFilters {
  branch_id?: number | null;
  room_id?: number | null;
  user_id?: number | null;
  booking_id?: number | null;
  booking_reference?: string;
  status?: BookingStatus | "";
  cancellation_initiator?: CancellationInitiator | "";
  booking_type?: BookingType | "";
  booking_source?: BookingSource | "";
  q?: string;
  check_in_from?: string;
  check_in_to?: string;
  check_out_from?: string;
  check_out_to?: string;
  cancelled_from?: string;
  cancelled_to?: string;
  page?: number;
  limit?: number;
}

export interface PaymentsListFilters {
  branch_id?: number | null;
  booking_id?: number | null;
  user_id?: number | null;
  status?: PaymentStatus | "";
  payment_method?: PaymentMethod | "";
}

export interface PaymentSummaryFilters {
  branch_id?: number | null;
  start_date?: string;
  end_date?: string;
}

function buildBookingsFilterParams(filters?: BookingsListFilters): QueryParams {
  return {
    branch_id: filters?.branch_id,
    room_id: filters?.room_id,
    user_id: filters?.user_id,
    booking_id: filters?.booking_id,
    booking_reference: filters?.booking_reference?.trim() || undefined,
    status: filters?.status || undefined,
    cancellation_initiator: filters?.cancellation_initiator || undefined,
    booking_type: filters?.booking_type || undefined,
    booking_source: filters?.booking_source || undefined,
    q: filters?.q?.trim() || undefined,
    check_in_from: filters?.check_in_from?.trim() || undefined,
    check_in_to: filters?.check_in_to?.trim() || undefined,
    check_out_from: filters?.check_out_from?.trim() || undefined,
    check_out_to: filters?.check_out_to?.trim() || undefined,
    cancelled_from: filters?.cancelled_from?.trim() || undefined,
    cancelled_to: filters?.cancelled_to?.trim() || undefined,
    page: filters?.page,
    limit: filters?.limit,
  };
}

async function transitionBooking(
  bookingId: number,
  action: "confirm" | "check-in" | "check-out" | "cancel" | "no-show",
  body?: unknown
): Promise<StaffBooking> {
  const data = await apiPatch<BookingMutationResponse>(
    `/bookings/${bookingId}/${action}`,
    body,
    { auth: true }
  );
  return data.booking;
}

/* -------------------------------------------------------------------------- */
/* Customer operations                                                        */
/* -------------------------------------------------------------------------- */

export async function searchCustomers(
  params?: CustomerSearchParams,
  signal?: AbortSignal
): Promise<CustomersListResponse> {
  return apiGet<CustomersListResponse>("/customers", {
    auth: true,
    params: {
      q: params?.q?.trim() || undefined,
      page: params?.page,
      limit: params?.limit,
    },
    signal,
  });
}

export async function createWalkInCustomer(
  payload: CreateCustomerPayload
): Promise<CustomerSummary> {
  const data = await apiPost<CreateCustomerResponse>("/customers", payload, {
    auth: true,
  });
  return data.customer;
}

export async function lookupCustomerByPhone(
  phone: string,
  phoneCountry = "IN",
  signal?: AbortSignal
): Promise<CustomerPhoneLookupResponse> {
  return apiGet<CustomerPhoneLookupResponse>("/customers/lookup-phone", {
    auth: true,
    params: {
      phone: phone.trim(),
      phone_country: phoneCountry,
    },
    signal,
  });
}

/* -------------------------------------------------------------------------- */
/* Booking operations                                                         */
/* -------------------------------------------------------------------------- */

export async function fetchBookings(
  filters?: BookingsListFilters,
  signal?: AbortSignal
): Promise<BookingsListResponse> {
  return apiGet<BookingsListResponse>("/bookings", {
    auth: true,
    params: buildBookingsFilterParams(filters),
    signal,
  });
}

export async function fetchBookingHistory(
  filters?: BookingsListFilters,
  signal?: AbortSignal
): Promise<BookingsListResponse> {
  return apiGet<BookingsListResponse>("/bookings/history", {
    auth: true,
    params: buildBookingsFilterParams(filters),
    signal,
  });
}

export async function fetchBooking(
  bookingId: number,
  signal?: AbortSignal
): Promise<StaffBooking> {
  const data = await apiGet<BookingDetailResponse>(`/bookings/${bookingId}`, {
    auth: true,
    signal,
  });
  return data.booking;
}

export async function createBooking(payload: CreateBookingPayload): Promise<StaffBooking> {
  const data = await apiPost<BookingMutationResponse>("/bookings", payload, {
    auth: true,
  });
  return data.booking;
}

export async function updateBooking(
  bookingId: number,
  payload: UpdateBookingPayload
): Promise<StaffBooking> {
  const data = await apiPut<BookingMutationResponse>(`/bookings/${bookingId}`, payload, {
    auth: true,
  });
  return data.booking;
}

export async function confirmBooking(bookingId: number): Promise<StaffBooking> {
  return transitionBooking(bookingId, "confirm");
}

export async function checkInBooking(bookingId: number): Promise<StaffBooking> {
  return transitionBooking(bookingId, "check-in");
}

export async function checkOutBooking(bookingId: number): Promise<StaffBooking> {
  return transitionBooking(bookingId, "check-out");
}

export async function cancelBooking(
  bookingId: number,
  cancellationReason?: string | null
): Promise<StaffBooking> {
  const body =
    cancellationReason !== undefined ? { cancellation_reason: cancellationReason } : undefined;
  return transitionBooking(bookingId, "cancel", body);
}

export async function markBookingNoShow(bookingId: number): Promise<StaffBooking> {
  return transitionBooking(bookingId, "no-show");
}

/* -------------------------------------------------------------------------- */
/* Payment operations                                                         */
/* -------------------------------------------------------------------------- */

export async function fetchPayments(
  filters?: PaymentsListFilters,
  signal?: AbortSignal
): Promise<PaymentRecord[]> {
  const data = await apiGet<PaymentsListResponse>("/payments", {
    auth: true,
    params: {
      branch_id: filters?.branch_id,
      booking_id: filters?.booking_id,
      user_id: filters?.user_id,
      status: filters?.status || undefined,
      payment_method: filters?.payment_method || undefined,
    },
    signal,
  });
  return data.payments;
}

export async function fetchPayment(
  paymentId: number,
  signal?: AbortSignal
): Promise<PaymentRecord> {
  const data = await apiGet<PaymentResponse>(`/payments/${paymentId}`, {
    auth: true,
    signal,
  });
  return data.payment;
}

export async function fetchPaymentSummary(
  filters?: PaymentSummaryFilters,
  signal?: AbortSignal
): Promise<PaymentSummaryResponse> {
  return apiGet<PaymentSummaryResponse>("/payments/summary", {
    auth: true,
    params: {
      branch_id: filters?.branch_id,
      start_date: filters?.start_date?.trim() || undefined,
      end_date: filters?.end_date?.trim() || undefined,
    },
    signal,
  });
}

export async function fetchBookingPayments(
  bookingId: number,
  signal?: AbortSignal
): Promise<BookingPaymentsResponse> {
  return apiGet<BookingPaymentsResponse>(`/bookings/${bookingId}/payments`, {
    auth: true,
    signal,
  });
}

export async function createPayment(payload: CreatePaymentPayload): Promise<PaymentRecord> {
  const data = await apiPost<PaymentMutationResponse>("/payments", payload, {
    auth: true,
  });
  return data.payment;
}

export async function updatePaymentStatus(
  paymentId: number,
  payload: UpdatePaymentStatusPayload
): Promise<PaymentRecord> {
  const data = await apiPatch<PaymentMutationResponse>(
    `/payments/${paymentId}/status`,
    payload,
    { auth: true }
  );
  return data.payment;
}

export async function refundPayment(
  paymentId: number,
  payload: RefundPaymentPayload
): Promise<PaymentRecord> {
  const data = await apiPost<PaymentMutationResponse>(
    `/payments/${paymentId}/refund`,
    payload,
    { auth: true }
  );
  return data.payment;
}

export interface NotificationListFilters {
  branch_id?: number | null;
  is_read?: boolean;
  notification_type?: DashboardNotificationType | "";
  page?: number;
  limit?: number;
}

export async function fetchNotifications(
  filters?: NotificationListFilters,
  signal?: AbortSignal
): Promise<DashboardNotificationsListResponse> {
  return apiGet<DashboardNotificationsListResponse>("/notifications", {
    auth: true,
    params: {
      branch_id: filters?.branch_id ?? undefined,
      is_read: filters?.is_read !== undefined ? filters.is_read : undefined,
      notification_type: filters?.notification_type || undefined,
      page: filters?.page,
      limit: filters?.limit,
    },
    signal,
  });
}

export async function fetchUnreadNotificationCount(
  branchId?: number | null,
  signal?: AbortSignal
): Promise<UnreadNotificationCountResponse> {
  return apiGet<UnreadNotificationCountResponse>("/notifications/unread-count", {
    auth: true,
    params: {
      branch_id: branchId ?? undefined,
    },
    signal,
  });
}

export async function markNotificationRead(
  notificationId: number
): Promise<DashboardNotificationRecord> {
  const data = await apiPatch<NotificationMarkReadResponse>(
    `/notifications/${notificationId}/read`,
    {},
    { auth: true }
  );
  return data.notification;
}

export async function markAllNotificationsRead(
  branchId?: number | null
): Promise<{ message: string; marked_count: number; unread_count: number }> {
  return apiPatch<{ message: string; marked_count: number; unread_count: number }>(
    "/notifications/read-all",
    {},
    {
      auth: true,
      params: {
        branch_id: branchId ?? undefined,
      },
    }
  );
}

/** Download Owner-only consolidated Excel (.xlsx) report of Customers & Bookings. */
export async function downloadCustomersExcelExport(branchId?: number | null): Promise<Blob> {
  return apiGetBlob("/customers/export", {
    auth: true,
    params: {
      branch_id: branchId ?? undefined,
    },
  });
}
