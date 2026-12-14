import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import ts from "typescript";
import type { GuestBooking } from "../src/types/api";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(TEST_DIR, "../src");

function resolveTsFilePath(baseFilePath: string): string | null {
  const candidates = [
    baseFilePath,
    `${baseFilePath}.tsx`,
    `${baseFilePath}.ts`,
    path.join(baseFilePath, "index.tsx"),
    path.join(baseFilePath, "index.ts"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentPath = fileURLToPath(context.parentURL);
      if (parentPath.startsWith(SRC_ROOT) || parentPath.startsWith(TEST_DIR)) {
        const targetBase = path.resolve(path.dirname(parentPath), specifier);
        const resolvedFile = resolveTsFilePath(targetBase);
        if (resolvedFile && (resolvedFile.endsWith(".ts") || resolvedFile.endsWith(".tsx"))) {
          return {
            url: pathToFileURL(resolvedFile).href,
            shortCircuit: true,
          };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".tsx") || url.endsWith(".ts"))) {
      const filePath = fileURLToPath(url);
      if (filePath.startsWith(SRC_ROOT)) {
        const source = fs.readFileSync(filePath, "utf8");
        const transpiled = ts.transpileModule(source, {
          fileName: filePath,
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
            esModuleInterop: true,
          },
        });
        return {
          format: "module",
          shortCircuit: true,
          source: transpiled.outputText,
        };
      }
    }
    return nextLoad(url, context);
  },
});

const { clearStoredTokens, setStoredTokens } = await import("../src/services/api.ts");
const { fetchPublicGuestBooking } = await import("../src/services/publicApi.ts");
const {
  clearInMemoryGuestBookingTokens,
  saveGuestBookingToken,
} = await import("../src/utils/guestTokenStorage.ts");
const {
  GuestConfirmationPageView,
  executeGuestConfirmationLoad,
  scrubConfirmationTokenQueryParams,
} = await import("../src/pages/GuestConfirmationPage.tsx");

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function installMockStorage() {
  const local = createMemoryStorage();
  const session = createMemoryStorage();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: local,
    sessionStorage: session,
  };
  return { local, session };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function buildBooking(overrides: Partial<GuestBooking> = {}): GuestBooking {
  return {
    id: 55,
    booking_reference: "HGR-CONF55",
    branch_id: 1,
    room_id: 101,
    booking_type: "hourly",
    booking_source: "online",
    status: "confirmed",
    check_in_at: "2026-12-15T04:30:00+00:00",
    check_out_at: "2026-12-15T07:30:00+00:00",
    actual_check_in_at: null,
    actual_check_out_at: null,
    guest_count: 2,
    duration_units: 3,
    unit_rate: 750,
    total_amount: 2250,
    currency: "INR",
    payment_status: "unpaid",
    late_payment_review: false,
    paid_amount: 0,
    refunded_amount: 0,
    outstanding_balance: 2250,
    special_requests: "High floor near elevator",
    cancellation_reason: null,
    created_at: "2026-12-12T12:00:00+00:00",
    updated_at: "2026-12-12T12:00:00+00:00",
    guest: {
      full_name: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
    },
    branch: {
      id: 1,
      name: "HotelHGrand Vanasthalipuram",
      code: "VNP",
      city: "Hyderabad",
      address: "Plot 12, Vanasthalipuram",
      state: "Telangana",
      country: "India",
      postal_code: "500070",
      phone: "+91 40 2400 0001",
      email: "vnp@hotelhgrand.com",
    },
    room: {
      id: 101,
      room_number: "101",
      floor: 1,
      is_ac: true,
      amenities: ["Wi-Fi", "TV"],
      category_id: 2,
      category_name: "Deluxe Executive",
    },
    ...overrides,
  };
}

function renderConfirmationView(
  overrides: Partial<Parameters<typeof GuestConfirmationPageView>[0]> = {}
): string {
  const props: Parameters<typeof GuestConfirmationPageView>[0] = {
    bookingReference: "HGR-CONF55",
    loading: false,
    loadError: null,
    tokenMissing: false,
    booking: buildBooking(),
    tokenSaved: true,
    tokenRetainedInMemory: true,
    onRetryLoad: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(GuestConfirmationPageView, props))
  );
}

test("Confirmation page loads via public booking and payment-status endpoints with X-Guest-Token and zero staff JWT", async () => {
  installMockStorage();
  clearInMemoryGuestBookingTokens();
  setStoredTokens({
    access_token: "staff-jwt-must-not-be-sent",
    refresh_token: "staff-refresh-jwt",
  });

  const secretGuestToken = "guest-tok-confirm-123";
  saveGuestBookingToken("HGR-CONF55", secretGuestToken, "2099-12-20T00:00:00Z");

  const calls: Array<{ url: string; guestToken: string | null; authHeader: string | null }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      guestToken: headers.get("X-Guest-Token"),
      authHeader: headers.get("Authorization"),
    });
    if (url.includes("/payments/status")) {
      return jsonResponse(
        {
          booking_id: 55,
          booking_reference: "HGR-CONF55",
          booking_status: "confirmed",
          payment_status: "paid",
          late_payment_review: false,
          reconciliation_pending: false,
          booking_total: 2250,
          paid_amount: 2250,
          refunded_amount: 0,
          outstanding_balance: 0,
          currency: "INR",
          latest_attempt: null,
          attempts: [],
          retry_policy: {
            configured: true,
            unlimited_retries: true,
            failed_attempts_count: 0,
            max_retry_count: null,
            retry_deadline_minutes: 30,
            retry_deadline_at: "2099-12-15T05:00:00Z",
          },
        },
        200
      );
    }
    return jsonResponse({ booking: buildBooking() }, 200);
  }) as typeof fetch;

  try {
    let loadedBooking: GuestBooking | null = null;
    let isLoading = false;
    let errorMsg: string | null = "stale error";
    let tokenMissing = true;
    const requestIdRef = { current: 0 };
    const abortRef: { current: AbortController | null } = { current: null };

    const result = await executeGuestConfirmationLoad({
      bookingReference: "HGR-CONF55",
      requestIdRef,
      abortRef,
      fetchBookingFn: fetchPublicGuestBooking,
      onBookingChange: (b) => {
        loadedBooking = b;
      },
      onLoadingChange: (l) => {
        isLoading = l;
      },
      onLoadErrorChange: (e) => {
        errorMsg = e;
      },
      onTokenMissingChange: (m) => {
        tokenMissing = m;
      },
    });

    assert.ok(result);
    assert.ok(loadedBooking);
    assert.equal(result.payment_status, "paid");
    assert.equal(isLoading, false);
    assert.equal(errorMsg, null);
    assert.equal(tokenMissing, false);
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /\/api\/public\/bookings\/HGR-CONF55$/);
    assert.match(calls[1].url, /\/api\/public\/bookings\/HGR-CONF55\/payments\/status\?reconcile=true$/);
    for (const c of calls) {
      assert.equal(c.url.includes(secretGuestToken), false);
      assert.equal(c.guestToken, secretGuestToken);
      assert.equal(c.authHeader, null);
    }
  } finally {
    globalThis.fetch = originalFetch;
    clearStoredTokens();
    clearInMemoryGuestBookingTokens();
  }
});

test("Confirmation page displays confirmed & paid when verified paid, and payment prompt when unpaid", () => {
  const paidHtml = renderConfirmationView({
    booking: buildBooking({
      payment_status: "paid",
      paid_amount: 2250,
      outstanding_balance: 0,
    }),
  });

  assert.match(paidHtml, /3\. Booking Confirmation/);
  assert.match(paidHtml, /Booking Confirmed &amp; Paid/);
  assert.match(paidHtml, /HGR-CONF55/);
  assert.match(paidHtml, /Confirmed/);
  assert.match(paidHtml, /Payment: Paid/);
  assert.match(paidHtml, /HotelHGrand Vanasthalipuram/);
  assert.doesNotMatch(paidHtml, /Room 101/);
  assert.match(paidHtml, /Deluxe Executive/);
  assert.match(paidHtml, /Air Conditioned \(AC\)/);
  assert.doesNotMatch(paidHtml, /Floor 1/);
  assert.match(paidHtml, /Hourly/);
  assert.match(paidHtml, /3 hrs/);
  assert.match(paidHtml, /2 guests/);
  assert.match(paidHtml, /15 Dec 2026/);
  assert.match(paidHtml, /Asha Rao/);
  assert.match(paidHtml, /asha@example\.com/);
  assert.match(paidHtml, /\+91 9876543210/);
  assert.match(paidHtml, /High floor near elevator/);
  assert.match(paidHtml, /Booking Total:.*2,250/);
  assert.match(paidHtml, /Rate:.*750.*\/ hr/);
  assert.equal(paidHtml.includes("Complete Payment"), false);
  assert.equal(paidHtml.includes("Cancel Booking"), false);

  const unpaidHtml = renderConfirmationView({
    booking: buildBooking({
      payment_status: "unpaid",
      paid_amount: 0,
      outstanding_balance: 2250,
    }),
  });
  assert.match(unpaidHtml, /Payment Required to Complete Booking/);
  assert.match(unpaidHtml, /Complete Payment/);
  assert.match(unpaidHtml, /\/bookings\/HGR-CONF55\/payment/);
  assert.equal(unpaidHtml.includes("Booking Confirmed &amp; Paid"), false);

  const withoutRequestsHtml = renderConfirmationView({
    booking: buildBooking({
      payment_status: "paid",
      paid_amount: 2250,
      outstanding_balance: 0,
      special_requests: null,
    }),
  });
  assert.match(withoutRequestsHtml, /None provided/);
});

test("Confirmation page handles confirmed, cancelled, checked_in, checked_out, no_show, and pending booking statuses", () => {
  const checkedInHtml = renderConfirmationView({
    booking: buildBooking({
      status: "checked_in",
      actual_check_in_at: "2026-12-15T04:35:00+00:00",
    }),
  });
  assert.match(checkedInHtml, /Checked In/);
  assert.match(checkedInHtml, /Actual check-in:/);

  const checkedOutHtml = renderConfirmationView({
    booking: buildBooking({
      status: "checked_out",
      actual_check_in_at: "2026-12-15T04:35:00+00:00",
      actual_check_out_at: "2026-12-15T07:32:00+00:00",
    }),
  });
  assert.match(checkedOutHtml, /Stay Completed — Checked Out/);
  assert.match(checkedOutHtml, /Checked Out/);
  assert.match(checkedOutHtml, /Actual check-out:/);

  const cancelledHtml = renderConfirmationView({
    booking: buildBooking({
      status: "cancelled",
      cancellation_reason: "Guest requested front-desk cancellation",
    }),
  });
  assert.match(cancelledHtml, /Booking Cancelled/);
  assert.match(cancelledHtml, /Guest requested front-desk cancellation/);
  assert.equal(cancelledHtml.includes("Reservation Reference &amp; Arrival Details"), false);

  const noShowHtml = renderConfirmationView({
    booking: buildBooking({
      status: "no_show",
    }),
  });
  assert.match(noShowHtml, /Marked as No-Show/);
  assert.match(noShowHtml, /No-Show/);
  assert.equal(noShowHtml.includes("Reservation Reference &amp; Arrival Details"), false);

  const pendingHtml = renderConfirmationView({
    booking: buildBooking({
      status: "pending",
    }),
  });
  assert.match(pendingHtml, /Reservation Pending/);
});

test("Confirmation page handles missing reference, missing guest token, loading state, and error states without stale data leaks", async () => {
  installMockStorage();
  clearInMemoryGuestBookingTokens();

  const emptyRefHtml = renderConfirmationView({ bookingReference: "", booking: null });
  assert.match(emptyRefHtml, /Booking reference required/);

  const missingTokenHtml = renderConfirmationView({ tokenMissing: true, booking: buildBooking() });
  assert.match(missingTokenHtml, /Guest confirmation session unavailable/);
  assert.equal(missingTokenHtml.includes("Asha Rao"), false);

  const loadingHtml = renderConfirmationView({ loading: true, booking: buildBooking() });
  assert.match(loadingHtml, /Loading authoritative booking confirmation/);
  assert.equal(loadingHtml.includes("Asha Rao"), false);

  const errorHtml = renderConfirmationView({
    loading: false,
    loadError: "Booking authorization expired.",
    booking: buildBooking(),
  });
  assert.match(errorHtml, /Unable to verify booking confirmation/);
  assert.match(errorHtml, /Booking authorization expired\./);
  assert.match(errorHtml, /Try again/);
  assert.equal(errorHtml.includes("Asha Rao"), false);

  // Missing guest token in storage triggers tokenMissing=true and clears booking without network call
  let fetchCalled = false;
  let clearedBooking: GuestBooking | null = buildBooking();
  let tokenMissingFlag = false;
  await executeGuestConfirmationLoad({
    bookingReference: "HGR-NOTOKEN",
    requestIdRef: { current: 0 },
    abortRef: { current: null },
    fetchBookingFn: async () => {
      fetchCalled = true;
      return buildBooking();
    },
    onBookingChange: (b) => {
      clearedBooking = b;
    },
    onLoadingChange: () => {},
    onLoadErrorChange: () => {},
    onTokenMissingChange: (m) => {
      tokenMissingFlag = m;
    },
  });
  assert.equal(fetchCalled, false);
  assert.equal(tokenMissingFlag, true);
  assert.equal(clearedBooking, null);

  // Invalid / expired guest token HTTP 401 clears booking, records safe error, and finishes loading
  const badSecretToken = "invalid-token-secret-401";
  saveGuestBookingToken("HGR-INVALID", badSecretToken, "2099-12-20T00:00:00Z");
  const loadingTransitions: boolean[] = [];
  let apiErrorBooking: GuestBooking | null = buildBooking();
  let apiLoadError: string | null = null;
  let apiTokenMissing = false;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    jsonResponse(
      {
        error: "guest_token_invalid",
        message: "Guest access token is invalid or expired.",
      },
      401
    )) as typeof fetch;

  try {
    const failedResult = await executeGuestConfirmationLoad({
      bookingReference: "HGR-INVALID",
      requestIdRef: { current: 0 },
      abortRef: { current: null },
      fetchBookingFn: fetchPublicGuestBooking,
      onBookingChange: (b) => {
        apiErrorBooking = b;
      },
      onLoadingChange: (l) => {
        loadingTransitions.push(l);
      },
      onLoadErrorChange: (e) => {
        apiLoadError = e;
      },
      onTokenMissingChange: (m) => {
        apiTokenMissing = m;
      },
    });
    assert.equal(failedResult, null);
    assert.equal(apiErrorBooking, null);
    assert.equal(apiTokenMissing, false);
    assert.deepEqual(loadingTransitions, [true, false]);
    assert.match(apiLoadError ?? "", /cannot be verified|invalid|expired/i);
    assert.equal((apiLoadError ?? "").includes(badSecretToken), false);
  } finally {
    globalThis.fetch = originalFetch;
    clearInMemoryGuestBookingTokens();
  }
});

test("Confirmation loader aborts prior request on route change and ignores stale out-of-order responses", async () => {
  installMockStorage();
  clearInMemoryGuestBookingTokens();
  saveGuestBookingToken("HGR-FIRST", "tok-first", "2099-12-20T00:00:00Z");
  saveGuestBookingToken("HGR-SECOND", "tok-second", "2099-12-20T00:00:00Z");

  let firstAbortSignal: AbortSignal | undefined;
  let resolveFirst!: (b: GuestBooking) => void;
  let currentBooking: GuestBooking | null = null;
  let loadError: string | null = null;
  const requestIdRef = { current: 0 };
  const abortRef: { current: AbortController | null } = { current: null };

  const fetchMock = (ref: string, _token: string, signal?: AbortSignal): Promise<GuestBooking> => {
    if (ref === "HGR-FIRST") {
      firstAbortSignal = signal;
      return new Promise((resolve) => {
        resolveFirst = resolve;
      });
    }
    return Promise.resolve(
      buildBooking({ booking_reference: "HGR-SECOND", guest: { full_name: "Second Guest", email: "b@example.com", phone: "+91 9999999999" } })
    );
  };

  const firstPromise = executeGuestConfirmationLoad({
    bookingReference: "HGR-FIRST",
    requestIdRef,
    abortRef,
    fetchBookingFn: fetchMock,
    onBookingChange: (b) => {
      currentBooking = b;
    },
    onLoadingChange: () => {},
    onLoadErrorChange: (e) => {
      loadError = e;
    },
    onTokenMissingChange: () => {},
  });

  // Switch route to HGR-SECOND before HGR-FIRST completes
  await executeGuestConfirmationLoad({
    bookingReference: "HGR-SECOND",
    requestIdRef,
    abortRef,
    fetchBookingFn: fetchMock,
    onBookingChange: (b) => {
      currentBooking = b;
    },
    onLoadingChange: () => {},
    onLoadErrorChange: (e) => {
      loadError = e;
    },
    onTokenMissingChange: () => {},
  });

  assert.equal(firstAbortSignal?.aborted, true);
  assert.equal(currentBooking?.booking_reference, "HGR-SECOND");

  // Resolve stale first response late -> must be ignored
  resolveFirst(buildBooking({ booking_reference: "HGR-FIRST" }));
  await firstPromise;

  assert.equal(currentBooking?.booking_reference, "HGR-SECOND");
  assert.equal(loadError, null);

  // Simulate component unmount while a confirmation request is still in flight
  let unmountBookingUpdated = false;
  let unmountErrorUpdated = false;
  const unmountLoadingEvents: boolean[] = [];
  let resolveOnUnmount!: (b: GuestBooking) => void;
  let unmountAbortSignal: AbortSignal | undefined;
  const unmountReqRef = { current: 0 };
  const unmountAbortRef: { current: AbortController | null } = { current: null };

  saveGuestBookingToken("HGR-UNMOUNT", "tok-unmount", "2099-12-20T00:00:00Z");
  const pendingUnmountLoad = executeGuestConfirmationLoad({
    bookingReference: "HGR-UNMOUNT",
    requestIdRef: unmountReqRef,
    abortRef: unmountAbortRef,
    fetchBookingFn: (_ref, _tok, signal) => {
      unmountAbortSignal = signal;
      return new Promise((resolve) => {
        resolveOnUnmount = resolve;
      });
    },
    onBookingChange: () => {
      unmountBookingUpdated = true;
    },
    onLoadingChange: (loadingState) => {
      unmountLoadingEvents.push(loadingState);
    },
    onLoadErrorChange: (err) => {
      if (err !== null) {
        unmountErrorUpdated = true;
      }
    },
    onTokenMissingChange: () => {},
  });

  // React unmount effect increments requestIdRef and aborts controller before resolving
  unmountReqRef.current += 1;
  unmountAbortRef.current?.abort();
  assert.equal(unmountAbortSignal?.aborted, true);

  resolveOnUnmount(buildBooking({ booking_reference: "HGR-UNMOUNT" }));
  await pendingUnmountLoad;
  assert.equal(unmountBookingUpdated, false);
  assert.equal(unmountErrorUpdated, false);
  assert.deepEqual(unmountLoadingEvents, [true]);

  // Source guards verify React component enforces AbortController, unmount cleanup, and payment verification
  const confSrc = fs.readFileSync(
    path.join(SRC_ROOT, "pages/GuestConfirmationPage.tsx"),
    "utf8"
  );
  assert.match(confSrc, /loadAbortRef\.current\?\.abort\(\)/);
  assert.match(confSrc, /activeRequestIdRef\.current/);
  assert.match(confSrc, /}, \[bookingReference\]\);/);
  assert.match(confSrc, /fetchPublicGuestPaymentStatus/);
  assert.equal(confSrc.includes("cancelPublicGuestBooking"), false);

  const roomDetailsSrc = fs.readFileSync(
    path.join(SRC_ROOT, "pages/RoomDetailsPage.tsx"),
    "utf8"
  );
  assert.equal(roomDetailsSrc.includes("/payment"), false);
  assert.equal(roomDetailsSrc.includes("Proceed to Payment"), false);
  assert.equal(roomDetailsSrc.includes("Razorpay"), false);

  clearInMemoryGuestBookingTokens();
});

test("Stage 5B.2D Phase 2C.1: confirmation URL cleanup strips guest_token and token query params via replaceState without reading them", () => {
  const replaceCalls: Array<{ state: unknown; url: string }> = [];
  const fakeHistory = {
    state: { usr: { bookingRef: "HGR-CONF55" } },
    replaceState(data: unknown, _unused: string, url?: string | URL | null) {
      replaceCalls.push({ state: data, url: String(url ?? "") });
    },
  };

  // Strips guest_token and token while preserving unrelated query params, hash, pathname, and state
  const scrubbed = scrubConfirmationTokenQueryParams(
    {
      pathname: "/bookings/HGR-CONF55/confirmation",
      search: "?guest_token=secret-url-tok&source=email&token=alt-secret",
      hash: "#summary",
    },
    fakeHistory
  );
  assert.equal(scrubbed, true);
  assert.equal(replaceCalls.length, 1);
  assert.deepEqual(replaceCalls[0], {
    state: { usr: { bookingRef: "HGR-CONF55" } },
    url: "/bookings/HGR-CONF55/confirmation?source=email#summary",
  });

  // Clean URL without token params triggers no replaceState
  const skipped = scrubConfirmationTokenQueryParams(
    {
      pathname: "/bookings/HGR-CONF55/confirmation",
      search: "?source=email",
      hash: "",
    },
    fakeHistory
  );
  assert.equal(skipped, false);
  assert.equal(replaceCalls.length, 1);

  const confSrc = fs.readFileSync(
    path.join(SRC_ROOT, "pages/GuestConfirmationPage.tsx"),
    "utf8"
  );
  assert.match(confSrc, /scrubConfirmationTokenQueryParams\(\)/);
  assert.equal(confSrc.includes('params.get("guest_token")'), false);
  assert.equal(confSrc.includes('params.get("token")'), false);
});
