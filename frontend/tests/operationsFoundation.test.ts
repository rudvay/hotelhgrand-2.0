import assert from "node:assert/strict";
import test from "node:test";
import { ApiError, clearStoredTokens, setStoredTokens } from "../src/services/api.ts";
import {
  cancelBooking,
  checkInBooking,
  checkOutBooking,
  confirmBooking,
  createBooking,
  createPayment,
  createWalkInCustomer,
  extendBooking,
  fetchBooking,
  fetchBookingHistory,
  fetchBookingPayments,
  fetchBookings,
  fetchPayment,
  fetchPayments,
  fetchPaymentSummary,
  markBookingNoShow,
  refundPayment,
  searchCustomers,
  updateBooking,
  updatePaymentStatus,
} from "../src/services/operationsApi.ts";
import type {
  AuthUser,
  BookingFinancialSummary,
  CustomerSummary,
  PaginationMeta,
  PaymentRecord,
  PaymentSummaryResponse,
  StaffBooking,
} from "../src/types/api.ts";
import {
  evaluateRouteAccess,
  isStaffRole,
  resolvePostLoginPath,
  STAFF_ROLES,
} from "../src/utils/access.ts";

const OWNER_USER: AuthUser = {
  id: 1,
  full_name: "Srikanth",
  email: "owner@hotelhgrand.in",
  phone: null,
  role: "owner",
  branch_id: null,
  is_active: true,
  created_at: null,
};

const MANAGER_USER: AuthUser = {
  id: 2,
  full_name: "HYD Manager",
  email: "hyd@hotelhgrand.in",
  phone: "+91-9000000001",
  role: "branch_manager",
  branch_id: 1,
  is_active: true,
  created_at: null,
};

const CUSTOMER_USER: AuthUser = {
  id: 3,
  full_name: "Guest User",
  email: "guest@example.com",
  phone: "+91-9888877777",
  role: "customer",
  branch_id: null,
  is_active: true,
  created_at: null,
};

const SAMPLE_PAGINATION: PaginationMeta = {
  page: 1,
  limit: 20,
  total: 1,
  total_pages: 1,
  has_next: false,
  has_prev: false,
};

const SAMPLE_CUSTOMER: CustomerSummary = {
  id: 10,
  full_name: "Walkin Vikram",
  email: "vikram@example.com",
  phone: "+91-9811122233",
  is_active: true,
  created_at: "2026-12-03T01:00:00+00:00",
};

const SAMPLE_BOOKING: StaffBooking = {
  id: 25,
  booking_reference: "HGR-ABC123DEF456",
  branch_id: 1,
  room_id: 4,
  user_id: 10,
  booking_type: "hourly",
  booking_source: "walk_in",
  status: "checked_in",
  check_in_at: "2026-12-03T10:00:00+00:00",
  check_out_at: "2026-12-03T14:00:00+00:00",
  actual_check_in_at: "2026-12-03T10:02:00+00:00",
  actual_check_out_at: null,
  guest_count: 2,
  duration_units: 4,
  unit_rate: 800,
  total_amount: 3200,
  special_requests: null,
  cancellation_reason: null,
  created_at: "2026-12-03T09:50:00+00:00",
  updated_at: "2026-12-03T10:05:00+00:00",
  room: {
    id: 4,
    room_number: "101",
    floor: 1,
    status: "occupied",
    is_ac: true,
    category_id: 2,
    category_name: "Deluxe",
  },
  customer: {
    id: 10,
    full_name: "Walkin Vikram",
    email: "vikram@example.com",
    phone: "+91-9811122233",
  },
};

const SAMPLE_SUMMARY: BookingFinancialSummary = {
  booking_id: 25,
  booking_reference: "HGR-ABC123DEF456",
  booking_status: "checked_in",
  currency: "INR",
  booking_total: 3200,
  paid_amount: 1600,
  refunded_amount: 0,
  outstanding_balance: 1600,
};

const SAMPLE_PAYMENT: PaymentRecord = {
  id: 7,
  booking_id: 25,
  branch_id: 1,
  user_id: 10,
  amount: 1600,
  currency: "INR",
  payment_method: "upi",
  status: "completed",
  transaction_reference: "UPI-2026-0007",
  paid_at: "2026-12-03T10:03:00+00:00",
  notes: "Front desk UPI payment",
  refunded_amount: 0,
  net_paid_amount: 1600,
  refundable_amount: 1600,
  refunded_at: null,
  refund_reason: null,
  created_at: "2026-12-03T10:03:00+00:00",
  updated_at: "2026-12-03T10:03:00+00:00",
};

test("route access enforces Owner and Branch Manager roles for /manage/operations", () => {
  assert.equal(evaluateRouteAccess(null, true, STAFF_ROLES), "loading");
  assert.equal(evaluateRouteAccess(null, false, STAFF_ROLES), "unauthenticated");
  assert.equal(evaluateRouteAccess(CUSTOMER_USER, false, STAFF_ROLES), "forbidden");
  assert.equal(evaluateRouteAccess(OWNER_USER, false, STAFF_ROLES), "authorized");
  assert.equal(evaluateRouteAccess(MANAGER_USER, false, STAFF_ROLES), "authorized");

  assert.equal(isStaffRole(OWNER_USER), true);
  assert.equal(isStaffRole(MANAGER_USER), true);
  assert.equal(isStaffRole(CUSTOMER_USER), false);
  assert.equal(isStaffRole(null), false);

  assert.equal(resolvePostLoginPath(OWNER_USER, "/manage/operations"), "/manage/operations");
  assert.equal(resolvePostLoginPath(MANAGER_USER, "/manage/operations"), "/manage/operations");
  assert.equal(resolvePostLoginPath(MANAGER_USER, "/rooms"), "/manage/rooms");
  assert.equal(resolvePostLoginPath(CUSTOMER_USER, "/manage/operations"), "/rooms");
});

test("operationsApi calls verified backend endpoints with auth headers, filters, and payloads", async () => {
  interface CapturedCall {
    method: string;
    url: string;
    authHeader?: string;
    body?: unknown;
  }

  const calls: CapturedCall[] = [];
  const originalFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };

  setStoredTokens({ access_token: "ops-access-token", refresh_token: "ops-refresh-token" });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, authHeader: headers.Authorization, body });

    if (url.includes("/customers") && method === "GET") {
      return new Response(
        JSON.stringify({ customers: [SAMPLE_CUSTOMER], pagination: SAMPLE_PAGINATION }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/customers") && method === "POST") {
      return new Response(
        JSON.stringify({ message: "Customer created successfully.", customer: SAMPLE_CUSTOMER }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("/bookings/history") || (url.includes("/bookings?") && method === "GET")) {
      return new Response(
        JSON.stringify({ bookings: [SAMPLE_BOOKING], pagination: SAMPLE_PAGINATION }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/bookings/25/extend")) {
      return new Response(
        JSON.stringify({
          message: "Booking stay extended successfully.",
          booking: SAMPLE_BOOKING,
          financial_summary: SAMPLE_SUMMARY,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/bookings/25/payments")) {
      return new Response(
        JSON.stringify({ ...SAMPLE_SUMMARY, payments: [SAMPLE_PAYMENT] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/bookings/403/check-in") || url.endsWith("/bookings/403/check-out")) {
      return new Response(
        JSON.stringify({ error: "forbidden", message: "You do not have access to this branch." }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/bookings/409/check-in")) {
      return new Response(
        JSON.stringify({
          error: "room_unavailable",
          message: "Room cannot be checked in while status is 'cleaning'.",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/bookings/409/check-out")) {
      return new Response(
        JSON.stringify({
          error: "invalid_transition",
          message: "Cannot check out booking in status 'confirmed'.",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("/bookings/25") || (url.endsWith("/bookings") && method === "POST")) {
      return new Response(
        JSON.stringify({ message: "ok", booking: SAMPLE_BOOKING }),
        { status: method === "POST" ? 201 : 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("/payments/summary")) {
      const summary: PaymentSummaryResponse = {
        currency: "INR",
        branch_id: 1,
        filters: { start_date: "2026-12-01", end_date: "2026-12-31" },
        total_payments: 1,
        gross_collected_amount: 1600,
        total_refunded_amount: 0,
        net_collected_amount: 1600,
        counts_by_status: {
          pending: 0,
          completed: 1,
          failed: 0,
          refunded: 0,
          partially_refunded: 0,
        },
        counts_by_method: {
          card: 0,
          upi: 1,
          cash: 0,
          bank_transfer: 0,
          wallet: 0,
        },
        definitions: {
          gross_collected_amount: "Gross",
          total_refunded_amount: "Refunded",
          net_collected_amount: "Net",
        },
      };
      return new Response(JSON.stringify(summary), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/payments?") && method === "GET") {
      return new Response(JSON.stringify({ payments: [SAMPLE_PAYMENT] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/payments/999/status")) {
      return new Response(
        JSON.stringify({ error: "forbidden", message: "You do not have access to this branch." }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ message: "ok", payment: SAMPLE_PAYMENT }), {
      status: method === "POST" && url.endsWith("/payments") ? 201 : 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const custRes = await searchCustomers({ q: "  Vikram ", page: 1, limit: 20 });
    assert.equal(custRes.customers[0].id, 10);
    assert.equal(custRes.pagination.total, 1);

    const createdCust = await createWalkInCustomer({
      full_name: "Walkin Vikram",
      email: "vikram@example.com",
      phone: "+91-9811122233",
      password: "StrongPass123!",
    });
    assert.equal(createdCust.email, "vikram@example.com");

    const listRes = await fetchBookings({
      q: "Vikram",
      booking_source: "walk_in",
      status: "checked_in",
      check_in_from: "2026-12-01",
      check_in_to: "2026-12-10",
      page: 1,
      limit: 25,
    });
    assert.equal(listRes.bookings[0].booking_source, "walk_in");
    assert.equal(listRes.bookings[0].room?.status, "occupied");

    const histRes = await fetchBookingHistory({ status: "checked_out", page: 1, limit: 10 });
    assert.equal(histRes.bookings.length, 1);

    const detail = await fetchBooking(25);
    assert.equal(detail.id, 25);

    await createBooking({
      user_id: 10,
      room_id: 4,
      booking_type: "hourly",
      booking_source: "walk_in",
      check_in_at: "2026-12-03T10:00:00+00:00",
      check_out_at: "2026-12-03T12:00:00+00:00",
      guest_count: 2,
    });
    await updateBooking(25, { guest_count: 2 });
    await confirmBooking(25);
    await checkInBooking(25);
    await checkOutBooking(25);
    await cancelBooking(25);
    await cancelBooking(25, "Guest changed plans");
    await markBookingNoShow(25);

    const ext = await extendBooking(25, { extend_hours: 2 });
    assert.equal(ext.financial_summary.outstanding_balance, 1600);

    const payList = await fetchPayments({ booking_id: 25, payment_method: "upi" });
    assert.equal(payList[0].id, 7);
    const payOne = await fetchPayment(7);
    assert.equal(payOne.status, "completed");
    const paySummary = await fetchPaymentSummary({
      branch_id: 1,
      start_date: "2026-12-01",
      end_date: "2026-12-31",
    });
    assert.equal(paySummary.net_collected_amount, 1600);
    const bkPays = await fetchBookingPayments(25);
    assert.equal(bkPays.outstanding_balance, 1600);
    await createPayment({
      booking_id: 25,
      amount: 1600,
      payment_method: "cash",
      status: "completed",
    });
    await updatePaymentStatus(7, { status: "completed", transaction_reference: "TX-1" });
    await refundPayment(7, { refund_amount: 500, refund_reason: "Adjustment" });

    // Every request carried the stored bearer token and exact endpoint
    for (const c of calls) {
      assert.equal(c.authHeader, "Bearer ops-access-token");
    }
    assert.equal(calls[0].url, "http://127.0.0.1:5000/api/customers?q=Vikram&page=1&limit=20");
    assert.equal(calls[1].method, "POST");
    assert.equal(calls[1].url, "http://127.0.0.1:5000/api/customers");
    assert.equal(
      calls[2].url,
      "http://127.0.0.1:5000/api/bookings?status=checked_in&booking_source=walk_in&q=Vikram&check_in_from=2026-12-01&check_in_to=2026-12-10&page=1&limit=25"
    );
    assert.equal(
      calls[3].url,
      "http://127.0.0.1:5000/api/bookings/history?status=checked_out&page=1&limit=10"
    );
    assert.equal(calls[10].url, "http://127.0.0.1:5000/api/bookings/25/cancel");
    assert.equal(calls[10].body, undefined);
    assert.deepEqual(calls[11].body, { cancellation_reason: "Guest changed plans" });
    assert.equal(calls[13].method, "PATCH");
    assert.equal(calls[13].url, "http://127.0.0.1:5000/api/bookings/25/extend");
    assert.deepEqual(calls[13].body, { extend_hours: 2 });

    await assert.rejects(
      () => updatePaymentStatus(999, { status: "completed" }),
      (err: unknown) => err instanceof ApiError && err.status === 403 && err.code === "forbidden"
    );

    // Check-in and check-out propagate 403 and 409 errors cleanly
    await assert.rejects(
      () => checkInBooking(403),
      (err: unknown) => err instanceof ApiError && err.status === 403 && err.code === "forbidden"
    );
    await assert.rejects(
      () => checkInBooking(409),
      (err: unknown) =>
        err instanceof ApiError && err.status === 409 && err.code === "room_unavailable"
    );
    await assert.rejects(
      () => checkOutBooking(403),
      (err: unknown) => err instanceof ApiError && err.status === 403 && err.code === "forbidden"
    );
    await assert.rejects(
      () => checkOutBooking(409),
      (err: unknown) =>
        err instanceof ApiError && err.status === 409 && err.code === "invalid_transition"
    );
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});
