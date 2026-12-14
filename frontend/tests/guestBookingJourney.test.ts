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
import type {
  GuestBooking,
  PublicAvailableRoom,
  PublicRoom,
} from "../src/types/api";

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
    if (url.startsWith("file:") && /\.(jpg|jpeg|png|webp|svg)$/i.test(url)) {
      return {
        format: "module",
        shortCircuit: true,
        source: 'export default "/mock-asset.jpg";',
      };
    }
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

const { ApiError, clearStoredTokens, setStoredTokens } = await import("../src/services/api.ts");
const { createPublicGuestBooking } = await import("../src/services/publicApi.ts");
const {
  ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE,
  isPublicRoomOperationallyBookable,
  validateGuestAvailabilityInput,
  validateGuestCheckInLocal,
} = await import("../src/utils/availability.ts");
const {
  formatNextPropertyMinuteLocal,
  subscribePropertyMinuteRollover,
} = await import("../src/utils/propertyTime.ts");
const {
  GUEST_BOOKING_IDEMPOTENCY_KEY_PREFIX,
  buildCreatePublicBookingPayload,
  buildGuestBookingIdempotencyStorageKey,
  buildGuestBookingPayloadFingerprint,
  buildGuestBookingProceedState,
  buildGuestBookingStepUrl,
  buildRoomDetailsReturnState,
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
} = await import("../src/utils/guestBooking.ts");
const { clearInMemoryGuestBookingTokens, getGuestBookingToken } = await import(
  "../src/utils/guestTokenStorage.ts"
);
const {
  GuestBookingPageView,
  executeGuestBookingLoad,
  executeGuestBookingSubmission,
  getGuestBookingConfirmationNavigation,
} = await import("../src/pages/GuestBookingPage.tsx");
const {
  RoomDetailsAvailabilityCard,
  RoomDetailsPricingGrid,
  computeRoomDetailsMinuteRolloverState,
} = await import("../src/pages/RoomDetailsPage.tsx");
const { RoomCard } = await import("../src/components/common/RoomCard.tsx");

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

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
  });
}

const SAMPLE_ROOM: PublicRoom = {
  id: 101,
  branch_id: 1,
  category_id: 2,
  room_number: "101",
  floor: 1,
  is_ac: true,
  amenities: ["Wi-Fi", "Work Desk"],
  effective_hourly_rate: 750,
  effective_full_day_rate: 4500,
  effective_min_booking_hours: 2,
  effective_max_occupancy: 2,
  category: {
    id: 2,
    name: "Deluxe",
    description: "Spacious Deluxe suite",
    max_occupancy: 2,
    min_booking_hours: 2,
    base_hourly_rate: 750,
    base_full_day_rate: 4500,
  },
  branch: {
    id: 1,
    name: "HotelHGrand Vanasthalipuram",
    city: "Hyderabad",
  },
};

function buildAvailableRoom(overrides: Partial<PublicAvailableRoom> = {}): PublicAvailableRoom {
  return {
    ...SAMPLE_ROOM,
    booking_type: "hourly",
    duration_units: 3,
    unit_rate: 750,
    estimated_total: 2250,
    ...overrides,
  };
}

const SAMPLE_SCHEDULE = {
  bookingType: "hourly" as const,
  checkInLocal: "2027-01-15T10:00",
  checkOutLocal: "2027-01-15T13:00",
  guestCountInput: "2",
};

const SAMPLE_AVAIL_VALIDATION = validateGuestAvailabilityInput({
  ...SAMPLE_SCHEDULE,
  minBookingHours: 2,
  maxOccupancy: 2,
});

function renderView(overrides: Partial<Parameters<typeof GuestBookingPageView>[0]> = {}): string {
  const props: Parameters<typeof GuestBookingPageView>[0] = {
    roomId: 101,
    roomDetailsUrl: "/rooms/101",
    backToRoomsUrl: "/rooms",
    loading: false,
    loadError: null,
    selection: SAMPLE_SCHEDULE,
    availabilityValidation: SAMPLE_AVAIL_VALIDATION,
    room: SAMPLE_ROOM,
    matchedAvailableRoom: buildAvailableRoom(),
    step: "details",
    guestForm: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "Extra pillows",
    },
    fieldErrors: {},
    submitError: null,
    submitting: false,
    submittedResult: null,
    onGuestFieldChange: () => {},
    onProceedToReview: (e) => e.preventDefault(),
    onBackToDetails: () => {},
    onConfirmBooking: () => {},
    ...overrides,
  };

  return renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(GuestBookingPageView, props))
  );
}

function buildFreshAvailabilityResponse(
  rooms: PublicAvailableRoom[] = [buildAvailableRoom()]
) {
  return {
    check_in_at: "2026-12-15T04:30:00.000Z",
    check_out_at: "2026-12-15T07:30:00.000Z",
    branch_id: 1,
    booking_type: "hourly" as const,
    available_count: rooms.length,
    available_rooms: rooms,
  };
}

test("Guest details validation enforces required fields and optional special requests rules", () => {
  const missingResult = validateGuestBookingDetails({
    fullName: "",
    email: "invalid-email",
    phone: "12",
    specialRequests: "a".repeat(1001),
  });
  assert.equal(missingResult.ok, false);
  if (!missingResult.ok) {
    assert.ok(missingResult.fieldErrors.fullName);
    assert.ok(missingResult.fieldErrors.email);
    assert.ok(missingResult.fieldErrors.phone);
    assert.ok(missingResult.fieldErrors.specialRequests);
  }

  const validOptionalBlank = validateGuestBookingDetails({
    fullName: "  Asha Rao  ",
    email: "  Asha@Example.COM ",
    phone: " +91 9876543210 ",
    specialRequests: "   ",
  });
  assert.deepEqual(validOptionalBlank, {
    ok: true,
    value: {
      full_name: "Asha Rao",
      email: "asha@example.com",
      phone: "+919876543210",
      raw_phone: "+91 9876543210",
      special_requests: null,
    },
  });

  const html = renderView({
    step: "details",
    fieldErrors: {
      fullName: "Full name is required.",
      email: "Please provide a valid email address.",
      phone: "Please provide a valid phone number.",
    },
  });
  assert.match(html, /Enter Guest Details/);
  assert.match(html, /Full name is required\./);
  assert.match(html, /Please provide a valid email address\./);
  assert.match(html, /Please provide a valid phone number\./);
  assert.match(html, /No registration or password required/);
  assert.equal(html.includes("/owner/login"), false);
  assert.equal(html.includes("/manager/login"), false);
});

test("Booking review renders selected room, branch, schedule, guest details, rate, and estimated total", () => {
  const html = renderView({
    step: "review",
  });
  assert.match(html, /Booking Review/);
  assert.match(html, /HotelHGrand Vanasthalipuram/);
  assert.match(html, /Hyderabad/);
  assert.match(html, /Room 101/);
  assert.match(html, /Deluxe/);
  assert.match(html, /Air Conditioned \(AC\)/);
  assert.match(html, /Floor 1/);
  assert.match(html, /Hourly/);
  assert.match(html, /3 hrs/);
  assert.match(html, /15 Jan 2027/);
  assert.match(html, /Asha Rao/);
  assert.match(html, /\+919876543210/);
  assert.match(html, /asha@example\.com/);
  assert.match(html, /Extra pillows/);
  assert.match(html, /750/);
  assert.match(html, /2,250/);
  assert.match(html, /Automatic Booking Confirmation/);
  assert.match(html, /No online payment is collected during this step/);
  assert.equal(html.includes("Razorpay"), false);
  assert.equal(html.includes("/payment"), false);
  assert.match(html, /Edit Guest Details/);
  assert.match(html, /Change Availability/);
  assert.match(html, /Confirm Booking/);
});

test("Unconfigured, zero, and negative pricing block submission and never show ₹0 fallback", async () => {
  const unpricedRoom = buildAvailableRoom({
    effective_hourly_rate: null,
    category: {
      id: 2,
      name: "Deluxe",
      description: null,
      max_occupancy: 2,
      min_booking_hours: 2,
      base_hourly_rate: null,
      base_full_day_rate: null,
    },
    unit_rate: undefined,
    estimated_total: undefined,
  });

  const zeroRoom = buildAvailableRoom({
    effective_hourly_rate: 0,
    category: {
      id: 2,
      name: "Deluxe",
      description: null,
      max_occupancy: 2,
      min_booking_hours: 2,
      base_hourly_rate: 0,
      base_full_day_rate: 0,
    },
    unit_rate: 0,
    estimated_total: 0,
  });

  const negRoom = buildAvailableRoom({
    effective_hourly_rate: -500,
    unit_rate: -500,
    estimated_total: -1500,
  });

  for (const blockedRoom of [unpricedRoom, zeroRoom, negRoom]) {
    const html = renderView({
      step: "review",
      matchedAvailableRoom: blockedRoom,
    });
    assert.match(html, /Pricing not configured for this stay option/);
    assert.match(html, /Price not configured/);
    assert.equal(html.includes("₹0"), false);
    assert.match(html, /disabled=""[^>]*>Confirm Booking/);

    let apiCalled = false;
    let recordedErr: string | null = null;
    const inFlightRef = { current: false };
    const submitted = await executeGuestBookingSubmission({
      inFlightRef,
      availableRoom: blockedRoom,
      schedule: SAMPLE_SCHEDULE,
      guest: {
        fullName: "Asha Rao",
        email: "asha@example.com",
        phone: "+91 9876543210",
      },
      submitFn: async () => {
        apiCalled = true;
        throw new Error("Should not call API when pricing is invalid");
      },
      onSubmittingChange: () => {},
      onFieldErrors: () => {},
      onError: (msg) => {
        recordedErr = msg;
      },
      onSuccess: () => {},
    });

    assert.equal(submitted, false);
    assert.equal(apiCalled, false);
    assert.ok(recordedErr && recordedErr.includes("Pricing is not configured"));
  }
});

test("Duplicate submission lock prevents concurrent calls across availability refresh and booking POST", async () => {
  installMockStorage();
  clearInMemoryGuestBookingTokens();
  let availCallCount = 0;
  let submitCallCount = 0;
  let releaseAvail!: () => void;
  const availGate = new Promise<void>((resolve) => {
    releaseAvail = resolve;
  });

  const inFlightRef = { current: false };
  const bookingPayload: GuestBooking = {
    id: 1,
    booking_reference: "HGR-LOCKTEST1",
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
    paid_amount: 0,
    refunded_amount: 0,
    outstanding_balance: 2250,
    special_requests: null,
    cancellation_reason: null,
    created_at: null,
    updated_at: null,
    guest: {
      full_name: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
    },
  };

  const mockCheckAvail = async () => {
    availCallCount += 1;
    await availGate;
    return buildFreshAvailabilityResponse();
  };

  const mockSubmit = async () => {
    submitCallCount += 1;
    return {
      message: "Booking confirmed successfully.",
      booking: bookingPayload,
      guest_token: "super-secret-guest-token",
      guest_token_expires_at: "2099-01-01T00:00:00Z",
    };
  };

  const firstAttempt = executeGuestBookingSubmission({
    inFlightRef,
    availableRoom: buildAvailableRoom(),
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
    },
    checkAvailabilityFn: mockCheckAvail,
    submitFn: mockSubmit,
    onSubmittingChange: () => {},
    onFieldErrors: () => {},
    onError: () => {},
    onSuccess: () => {},
  });

  // Duplicate click during availability refresh phase is blocked
  const secondAttempt = await executeGuestBookingSubmission({
    inFlightRef,
    availableRoom: buildAvailableRoom(),
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
    },
    checkAvailabilityFn: mockCheckAvail,
    submitFn: mockSubmit,
    onSubmittingChange: () => {},
    onFieldErrors: () => {},
    onError: () => {},
    onSuccess: () => {},
  });

  assert.equal(secondAttempt, false);
  releaseAvail();
  assert.equal(await firstAttempt, true);
  assert.equal(availCallCount, 1);
  assert.equal(submitCallCount, 1);
  assert.equal(inFlightRef.current, false);
  clearInMemoryGuestBookingTokens();

  const submittingHtml = renderView({
    step: "review",
    submitting: true,
  });
  assert.match(submittingHtml, /Confirming Booking\.\.\./);
  assert.match(submittingHtml, /disabled=""[^>]*>Change Availability/);
  assert.match(submittingHtml, /disabled=""[^>]*>Edit Guest Details/);
  assert.equal(submittingHtml.includes('href="/rooms/101"'), false);
});

test("Successful submission verifies live availability before POST and stores guest token without exposing token or staff JWTs", async () => {
  installMockStorage();
  clearInMemoryGuestBookingTokens();
  setStoredTokens({
    access_token: "staff-jwt-must-not-be-sent",
    refresh_token: "staff-refresh-jwt",
  });

  const secretGuestToken = "secret-guest-token-xyz-999";
  const requestSequence: string[] = [];
  const authHeadersSeen: Array<string | null> = [];
  let seenBody = "";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    requestSequence.push(`${method} ${new URL(url).pathname}`);
    authHeadersSeen.push(new Headers(init?.headers).get("Authorization"));

    if (url.includes("/public/availability")) {
      return jsonResponse(buildFreshAvailabilityResponse(), 200);
    }

    seenBody = typeof init?.body === "string" ? init.body : "";
    return jsonResponse(
      {
        message: "Booking confirmed successfully.",
        booking: {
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
          paid_amount: 0,
          refunded_amount: 0,
          outstanding_balance: 2250,
          special_requests: "Window view",
          cancellation_reason: null,
          created_at: null,
          updated_at: null,
          guest: {
            full_name: "Asha Rao",
            email: "asha@example.com",
            phone: "+91 9876543210",
          },
          branch: SAMPLE_ROOM.branch,
          room: {
            id: 101,
            room_number: "101",
            floor: 1,
            is_ac: true,
            amenities: ["Wi-Fi"],
            category_id: 2,
            category_name: "Deluxe",
          },
        },
        guest_token: secretGuestToken,
        guest_token_expires_at: "2099-12-20T00:00:00Z",
      },
      201
    );
  }) as typeof fetch;

  try {
    const inFlightRef = { current: false };
    let capturedSuccess: Parameters<typeof GuestBookingPageView>[0]["submittedResult"] = null;
    const futureExpiryMs = Date.parse("2026-12-15T00:00:00Z");

    const ok = await executeGuestBookingSubmission({
      inFlightRef,
      availableRoom: buildAvailableRoom(),
      schedule: SAMPLE_SCHEDULE,
      guest: {
        fullName: "Asha Rao",
        email: "asha@example.com",
        phone: "+91 9876543210",
        specialRequests: "Window view",
      },
      submitFn: createPublicGuestBooking,
      onSubmittingChange: () => {},
      onFieldErrors: () => {},
      onError: () => {},
      onSuccess: (res) => {
        capturedSuccess = res;
      },
    });

    assert.equal(ok, true);
    assert.deepEqual(requestSequence, [
      "GET /api/public/availability",
      "POST /api/public/bookings",
    ]);
    assert.deepEqual(authHeadersSeen, [null, null]);
    assert.match(seenBody, /"booking_source":"online"/);
    assert.ok(capturedSuccess !== null);
    assert.equal(capturedSuccess!.booking.booking_reference, "HGR-CONF55");
    assert.equal(capturedSuccess!.tokenSaved, true);
    assert.equal(capturedSuccess!.tokenRetainedInMemory, true);

    assert.deepEqual(getGuestBookingToken("HGR-CONF55", futureExpiryMs), {
      token: secretGuestToken,
      expiresAt: "2099-12-20T00:00:00Z",
    });

    const stepUrl = buildGuestBookingStepUrl(101, SAMPLE_SCHEDULE);
    assert.equal(stepUrl.includes(secretGuestToken), false);
    assert.equal(stepUrl.includes("guest_token"), false);
    assert.deepEqual(parseGuestBookingSearchParams(stepUrl.split("?")[1] ?? ""), SAMPLE_SCHEDULE);

    const submittedHtml = renderView({
      step: "submitted",
      submittedResult: capturedSuccess,
    });
    assert.match(submittedHtml, /HGR-CONF55/);
    assert.match(submittedHtml, /Booking Confirmed/);
    assert.match(submittedHtml, /3\. Booking Confirmation/);
    assert.match(submittedHtml, /Window view/);
    assert.match(submittedHtml, /2,250/);
    assert.match(submittedHtml, /session storage/);
    assert.match(submittedHtml, /View Booking Confirmation/);
    assert.match(submittedHtml, /href="\/bookings\/HGR-CONF55\/confirmation"/);
    assert.equal(submittedHtml.includes("/payment"), false);
    assert.equal(submittedHtml.includes("Proceed to Payment"), false);
    assert.equal(submittedHtml.includes("Razorpay"), false);
    assert.equal(submittedHtml.includes("Complete 100% Online Payment"), false);
    assert.equal(submittedHtml.includes(secretGuestToken), false);

    const navTarget = getGuestBookingConfirmationNavigation(capturedSuccess!);
    assert.equal(navTarget.to, "/bookings/HGR-CONF55/confirmation");
    assert.equal(navTarget.options.replace, true);
    assert.equal(navTarget.to.includes("/payment"), false);
    assert.equal(navTarget.to.includes(secretGuestToken), false);
    assert.equal(JSON.stringify(navTarget.options.state).includes(secretGuestToken), false);

    const guestBookingSource = fs.readFileSync(
      path.join(SRC_ROOT, "pages/GuestBookingPage.tsx"),
      "utf8"
    );
    assert.match(guestBookingSource, /getGuestBookingConfirmationNavigation/);
    assert.match(
      guestBookingSource,
      /\/bookings\/\$\{encodeURIComponent\(result\.booking\.booking_reference\)\}\/confirmation/
    );
    assert.equal(guestBookingSource.includes("/payment"), false);
    assert.equal(guestBookingSource.includes("Razorpay"), false);
    assert.equal(guestBookingSource.includes("Proceed to Payment"), false);
    assert.equal(guestBookingSource.includes("Complete Payment"), false);
  } finally {
    globalThis.fetch = originalFetch;
    clearStoredTokens();
    clearInMemoryGuestBookingTokens();
  }
});

test("Pre-POST availability refresh blocks unavailable room, invalid pricing, failed refresh, and updated rates", async () => {
  installMockStorage();
  clearInMemoryGuestBookingTokens();

  const guestDetails = {
    fullName: "Asha Rao",
    email: "asha@example.com",
    phone: "+91 9876543210",
    specialRequests: "Keep details safe",
  };

  // 1) Room became unavailable -> no POST, guest details preserved
  {
    let postCalled = false;
    let refreshedRoom: PublicAvailableRoom | null | undefined = buildAvailableRoom();
    let errorMsg: string | null = null;
    const ok = await executeGuestBookingSubmission({
      inFlightRef: { current: false },
      availableRoom: buildAvailableRoom(),
      schedule: SAMPLE_SCHEDULE,
      guest: guestDetails,
      checkAvailabilityFn: async () => buildFreshAvailabilityResponse([]),
      submitFn: async () => {
        postCalled = true;
        throw new Error("Should not POST when room unavailable");
      },
      onAvailabilityRefreshed: (r) => {
        refreshedRoom = r;
      },
      onSubmittingChange: () => {},
      onFieldErrors: () => {},
      onError: (msg) => {
        errorMsg = msg;
      },
      onSuccess: () => {},
    });
    assert.equal(ok, false);
    assert.equal(postCalled, false);
    assert.equal(refreshedRoom, null);
    assert.match(errorMsg ?? "", /no longer available/);

    const reviewUnavailableHtml = renderView({
      step: "review",
      matchedAvailableRoom: null,
      submitError: errorMsg,
      guestForm: guestDetails,
    });
    assert.match(reviewUnavailableHtml, /Asha Rao/);
    assert.match(reviewUnavailableHtml, /Edit Guest Details/);
    assert.match(reviewUnavailableHtml, /disabled=""[^>]*>Confirm Booking/);
  }

  // 2) Newly unconfigured, zero, or negative pricing -> no POST
  for (const badPricingRoom of [
    buildAvailableRoom({ effective_hourly_rate: null, unit_rate: undefined, estimated_total: undefined }),
    buildAvailableRoom({ effective_hourly_rate: 0, unit_rate: 0, estimated_total: 0 }),
    buildAvailableRoom({ effective_hourly_rate: -300, unit_rate: -300, estimated_total: -900 }),
  ]) {
    let postCalled = false;
    let errorMsg: string | null = null;
    const ok = await executeGuestBookingSubmission({
      inFlightRef: { current: false },
      availableRoom: buildAvailableRoom(),
      schedule: SAMPLE_SCHEDULE,
      guest: guestDetails,
      checkAvailabilityFn: async () => buildFreshAvailabilityResponse([badPricingRoom]),
      submitFn: async () => {
        postCalled = true;
        throw new Error("Should not POST with invalid fresh price");
      },
      onSubmittingChange: () => {},
      onFieldErrors: () => {},
      onError: (msg) => {
        errorMsg = msg;
      },
      onSuccess: () => {},
    });
    assert.equal(ok, false);
    assert.equal(postCalled, false);
    assert.match(errorMsg ?? "", /Pricing is not configured or is invalid/);
  }

  // 3) Changed rate/estimate updates review and requires explicit reconfirmation before POST
  {
    const updatedRoom = buildAvailableRoom({
      effective_hourly_rate: 900,
      unit_rate: 900,
      estimated_total: 2700,
    });
    let postCalls = 0;
    let currentDisplayedRoom: PublicAvailableRoom | null = buildAvailableRoom();
    let errorMsg: string | null = null;
    let successTotal: number | null = null;

    const firstAttemptOk = await executeGuestBookingSubmission({
      inFlightRef: { current: false },
      availableRoom: currentDisplayedRoom,
      schedule: SAMPLE_SCHEDULE,
      guest: guestDetails,
      checkAvailabilityFn: async () => buildFreshAvailabilityResponse([updatedRoom]),
      submitFn: async () => {
        postCalls += 1;
        throw new Error("Must not silently submit changed price");
      },
      onAvailabilityRefreshed: (r) => {
        currentDisplayedRoom = r;
      },
      onSubmittingChange: () => {},
      onFieldErrors: () => {},
      onError: (msg) => {
        errorMsg = msg;
      },
      onSuccess: () => {},
    });

    assert.equal(firstAttemptOk, false);
    assert.equal(postCalls, 0);
    assert.equal(currentDisplayedRoom?.estimated_total, 2700);
    assert.match(errorMsg ?? "", /updated to .*2,700/i);

    // Guest explicitly confirms again at the refreshed price
    const secondAttemptOk = await executeGuestBookingSubmission({
      inFlightRef: { current: false },
      availableRoom: currentDisplayedRoom,
      schedule: SAMPLE_SCHEDULE,
      guest: guestDetails,
      checkAvailabilityFn: async () => buildFreshAvailabilityResponse([updatedRoom]),
      submitFn: async () => {
        postCalls += 1;
        return {
          message: "Booking confirmed successfully.",
          booking: {
            id: 77,
            booking_reference: "HGR-RECONFIRM",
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
            unit_rate: 900,
            total_amount: 2700,
            currency: "INR",
            payment_status: "unpaid",
            paid_amount: 0,
            refunded_amount: 0,
            outstanding_balance: 2700,
            special_requests: "Keep details safe",
            cancellation_reason: null,
            created_at: null,
            updated_at: null,
            guest: {
              full_name: "Asha Rao",
              email: "asha@example.com",
              phone: "+91 9876543210",
            },
          },
          guest_token: "reconfirm-token",
          guest_token_expires_at: "2099-01-01T00:00:00Z",
        };
      },
      onSubmittingChange: () => {},
      onFieldErrors: () => {},
      onError: () => {},
      onSuccess: (res) => {
        successTotal = res.booking.total_amount;
      },
    });
    assert.equal(secondAttemptOk, true);
    assert.equal(postCalls, 1);
    assert.equal(successTotal, 2700);
  }

  // 4) Availability check failure fails closed without POST
  {
    let postCalled = false;
    let errorMsg: string | null = null;
    const ok = await executeGuestBookingSubmission({
      inFlightRef: { current: false },
      availableRoom: buildAvailableRoom(),
      schedule: SAMPLE_SCHEDULE,
      guest: guestDetails,
      checkAvailabilityFn: async () => {
        throw new ApiError(503, "network_error", "Service offline");
      },
      submitFn: async () => {
        postCalled = true;
        throw new Error("Should not POST on failed availability refresh");
      },
      onSubmittingChange: () => {},
      onFieldErrors: () => {},
      onError: (msg) => {
        errorMsg = msg;
      },
      onSuccess: () => {},
    });
    assert.equal(ok, false);
    assert.equal(postCalled, false);
    assert.match(errorMsg ?? "", /Unable to reach the reservation service/);
  }
  clearInMemoryGuestBookingTokens();
});

test("Blocked sessionStorage still retains guest token in memory and renders accurate current-session warning", async () => {
  clearInMemoryGuestBookingTokens();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: createMemoryStorage(),
    get sessionStorage() {
      throw new DOMException("Storage blocked", "SecurityError");
    },
  };

  const secretToken = "memory-only-secret-token-42";
  let result: Parameters<typeof GuestBookingPageView>[0]["submittedResult"] = null;
  const ok = await executeGuestBookingSubmission({
    inFlightRef: { current: false },
    availableRoom: buildAvailableRoom(),
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Fallback Guest",
      email: "fallback@example.com",
      phone: "+91 9876543210",
    },
    checkAvailabilityFn: async () => buildFreshAvailabilityResponse(),
    submitFn: async () => ({
      message: "Booking confirmed successfully.",
      booking: {
        id: 88,
        booking_reference: "HGR-MEM88",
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
        paid_amount: 0,
        refunded_amount: 0,
        outstanding_balance: 2250,
        special_requests: null,
        cancellation_reason: null,
        created_at: null,
        updated_at: null,
        guest: {
          full_name: "Fallback Guest",
          email: "fallback@example.com",
          phone: "+91 9876543210",
        },
      },
      guest_token: secretToken,
      guest_token_expires_at: "2099-01-01T00:00:00Z",
    }),
    onSubmittingChange: () => {},
    onFieldErrors: () => {},
    onError: () => {},
    onSuccess: (res) => {
      result = res;
    },
  });

  assert.equal(ok, true);
  assert.ok(result !== null);
  assert.equal(result!.tokenSaved, false);
  assert.equal(result!.tokenRetainedInMemory, true);

  // Token retrievable from memory fallback and isolated from other references
  assert.deepEqual(getGuestBookingToken("HGR-MEM88", Date.parse("2026-12-15T00:00:00Z")), {
    token: secretToken,
    expiresAt: "2099-01-01T00:00:00Z",
  });
  assert.equal(getGuestBookingToken("HGR-OTHER99", Date.parse("2026-12-15T00:00:00Z")), null);

  const submittedHtml = renderView({
    step: "submitted",
    submittedResult: result,
  });
  assert.match(submittedHtml, /held in memory only for the current browser page session/);
  assert.match(submittedHtml, /will not survive a page refresh, tab close/);
  assert.equal(submittedHtml.includes(secretToken), false);
  clearInMemoryGuestBookingTokens();
});

test("Recoverable POST conflict, HTTP 429 rate-limit, and network errors never auto-retry and preserve guest inputs", async () => {
  installMockStorage();
  clearInMemoryGuestBookingTokens();
  const originalFetch = globalThis.fetch;

  const errorScenarios: Array<{
    name: string;
    postResponse: () => Promise<Response>;
    pattern: RegExp;
    expectRefreshOnConflict?: boolean;
  }> = [
    {
      name: "409 conflict",
      postResponse: async () =>
        jsonResponse(
          {
            error: "booking_conflict",
            message: "Room is not available for the requested time slot.",
          },
          409
        ),
      pattern: /no longer available for the selected dates and times/,
      expectRefreshOnConflict: true,
    },
    {
      name: "429 rate limit",
      postResponse: async () =>
        jsonResponse(
          {
            error: "rate_limit_exceeded",
            message: "Too many booking attempts.",
          },
          429,
          { "Retry-After": "90" }
        ),
      pattern: /2 minutes/,
    },
    {
      name: "network failure",
      postResponse: async () => {
        throw new TypeError("Failed to fetch");
      },
      pattern: /Unable to reach the reservation service/,
    },
  ];

  try {
    for (const scenario of errorScenarios) {
      let postCallCount = 0;
      let availCalls = 0;
      let refreshedAfterConflict: PublicAvailableRoom | null | undefined = buildAvailableRoom();

      globalThis.fetch = (async (input: string | URL | Request) => {
        if (String(input).includes("/public/availability")) {
          availCalls += 1;
          if (availCalls === 1) {
            return jsonResponse(buildFreshAvailabilityResponse(), 200);
          }
          // Post-409 display refresh reflects room no longer available
          return jsonResponse(buildFreshAvailabilityResponse([]), 200);
        }
        postCallCount += 1;
        return scenario.postResponse();
      }) as typeof fetch;

      const inFlightRef = { current: false };
      let errorMessage: string | null = null;

      const ok = await executeGuestBookingSubmission({
        inFlightRef,
        availableRoom: buildAvailableRoom(),
        schedule: SAMPLE_SCHEDULE,
        guest: {
          fullName: "Preserved Guest",
          email: "preserved@example.com",
          phone: "+91 9876543210",
          specialRequests: "Keep my details",
        },
        submitFn: createPublicGuestBooking,
        onAvailabilityRefreshed: (r) => {
          refreshedAfterConflict = r;
        },
        onSubmittingChange: () => {},
        onFieldErrors: () => {},
        onError: (msg) => {
          errorMessage = msg;
        },
        onSuccess: () => {
          assert.fail("Should not call onSuccess on failure");
        },
      });

      assert.equal(ok, false);
      assert.equal(postCallCount, 1, `POST must execute at most once (${scenario.name})`);
      assert.ok(errorMessage && scenario.pattern.test(errorMessage), `Got: ${errorMessage}`);
      if (scenario.expectRefreshOnConflict) {
        assert.equal(refreshedAfterConflict, null);
      }

      const reviewWithErrorHtml = renderView({
        step: "review",
        submitError: errorMessage,
        matchedAvailableRoom: scenario.expectRefreshOnConflict ? null : buildAvailableRoom(),
        guestForm: {
          fullName: "Preserved Guest",
          email: "preserved@example.com",
          phone: "+91 9876543210",
          specialRequests: "Keep my details",
        },
      });
      assert.match(reviewWithErrorHtml, /Preserved Guest/);
      assert.match(reviewWithErrorHtml, /preserved@example\.com/);
      assert.match(reviewWithErrorHtml, /Keep my details/);
      assert.match(reviewWithErrorHtml, scenario.pattern);
    }
  } finally {
    globalThis.fetch = originalFetch;
    clearInMemoryGuestBookingTokens();
  }
});

test("Stage 5B.2D Phase 2B: guest details and schedule survive Change Availability without leaking PII into URLs", async () => {
  const draft = {
    fullName: "Asha Rao",
    email: "asha@example.com",
    phone: "+91 9876543210",
    specialRequests: "Late check-in arrival",
  };
  const returnState = buildRoomDetailsReturnState({
    backTo: "/rooms?branch_id=1",
    guestForm: draft,
    schedule: SAMPLE_SCHEDULE,
  });
  assert.equal(returnState.backTo, "/rooms?branch_id=1");
  assert.deepEqual(returnState.draftGuestForm, draft);
  assert.deepEqual(returnState.schedule, SAMPLE_SCHEDULE);

  // Returning back to /rooms/:roomId/book preserves draftGuestForm without exposing PII in query URL
  const proceedState = buildGuestBookingProceedState({
    backTo: returnState.backTo,
    draftGuestForm: returnState.draftGuestForm,
  });
  assert.deepEqual(proceedState.draftGuestForm, draft);

  const stepUrl = buildGuestBookingStepUrl(101, SAMPLE_SCHEDULE);
  assert.equal(stepUrl.includes("Asha"), false);
  assert.equal(stepUrl.includes("asha@example.com"), false);
  assert.equal(stepUrl.includes("9876543210"), false);
  assert.equal(stepUrl.includes("Late check-in"), false);

  // Empty/non-string drafts sanitize to undefined so blank state stays clean
  assert.equal(
    sanitizeDraftGuestForm({ fullName: "", email: "", phone: "", specialRequests: "" }),
    undefined
  );

  // Past check-in blocks guest booking submission before availability or POST is even invoked
  let fetchCalled = false;
  let pastError: string | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    return jsonResponse({});
  }) as typeof fetch;

  try {
    const ok = await executeGuestBookingSubmission({
      inFlightRef: { current: false },
      availableRoom: buildAvailableRoom(),
      schedule: {
        bookingType: "hourly",
        checkInLocal: "2024-01-10T10:00",
        checkOutLocal: "2024-01-10T13:00",
        guestCountInput: "2",
      },
      guest: draft,
      onSubmittingChange: () => {},
      onFieldErrors: () => {},
      onError: (msg) => {
        pastError = msg;
      },
      onSuccess: () => {
        assert.fail("Past booking must not succeed");
      },
    });
    assert.equal(ok, false);
    assert.equal(fetchCalled, false);
    assert.match(pastError ?? "", /minute that has already started in Asia\/Kolkata/i);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Verify RoomDetailsPage and GuestBookingPage pass preserved state and past-date min attributes
  const roomDetailsSrc = fs.readFileSync(
    path.join(SRC_ROOT, "pages/RoomDetailsPage.tsx"),
    "utf8"
  );
  assert.match(roomDetailsSrc, /buildGuestBookingProceedState/);
  assert.match(roomDetailsSrc, /formatNextPropertyMinuteLocal/);
  assert.match(roomDetailsSrc, /subscribePropertyMinuteRollover/);
  assert.match(roomDetailsSrc, /min=\{minPropertyDateTimeLocal\}/);
  assert.match(roomDetailsSrc, /validateGuestCheckInLocal/);
  assert.match(roomDetailsSrc, /id="check-in-error"/);
  assert.match(roomDetailsSrc, /disabled=\{checkingAvail \|\| Boolean\(checkInInlineError\)\}/);

  const guestBookingSrc = fs.readFileSync(
    path.join(SRC_ROOT, "pages/GuestBookingPage.tsx"),
    "utf8"
  );
  assert.match(guestBookingSrc, /buildRoomDetailsReturnState/);
  assert.match(guestBookingSrc, /sanitizeDraftGuestForm/);
});

test("Stage 5B.2D Phase 2B.1: RoomDetailsAvailabilityCard enforces next-minute min, invalidates rolled-over selection, preserves fields, and clears on valid choice", () => {
  let fakeNowMs = Date.parse("2026-12-13T17:30:15.000+05:30");
  let minCheckIn = formatNextPropertyMinuteLocal(fakeNowMs);
  assert.equal(minCheckIn, "2026-12-13T17:31");

  const bookingType = "hourly" as const;
  let selectedCheckIn = "2026-12-13T17:31";
  const selectedCheckOut = "2026-12-13T20:31";
  const selectedGuests = "2";
  let inlineError = validateGuestCheckInLocal(selectedCheckIn, fakeNowMs);
  assert.equal(inlineError, null);

  const renderCard = () =>
    renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(RoomDetailsAvailabilityCard, {
          roomId: 101,
          roomNumber: "101",
          bookingType,
          minHours: 2,
          maxOccupancy: 3,
          minPropertyDateTimeLocal: minCheckIn,
          checkInLocal: selectedCheckIn,
          checkOutLocal: selectedCheckOut,
          guestCount: selectedGuests,
          checkInInlineError: inlineError,
          checkingAvail: false,
          availError: null,
          availResult: null,
          backToRoomsUrl: "/rooms",
          onBookingTypeChange: () => {},
          onCheckInChange: () => {},
          onCheckOutChange: () => {},
          onGuestCountChange: () => {},
          onSubmit: (e) => e.preventDefault(),
        })
      )
    );

  // At 17:30:15: min="2026-12-13T17:31", selected 17:31 is valid and submit button is enabled
  const initialHtml = renderCard();
  assert.match(initialHtml, /id="check-in"[^>]*min="2026-12-13T17:31"/);
  assert.equal(initialHtml.includes('id="check-in-error"'), false);
  assert.equal(initialHtml.includes('disabled=""'), false);

  // Wire fake-timer rollover while page remains open
  let scheduledCb: (() => void) | null = null;
  let cleared = false;
  const cleanup = subscribePropertyMinuteRollover({
    nowFn: () => fakeNowMs,
    setTimeoutFn: (cb) => {
      scheduledCb = cb;
      return 77 as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: () => {
      cleared = true;
      scheduledCb = null;
    },
    onMinuteChange: (nextMin, nowMs) => {
      minCheckIn = nextMin;
      inlineError = validateGuestCheckInLocal(selectedCheckIn, nowMs);
    },
  });

  // Clock advances to 17:31:00 -> min updates to 17:32, previously selected 17:31 becomes invalid
  fakeNowMs = Date.parse("2026-12-13T17:31:00.000+05:30");
  assert.ok(scheduledCb);
  scheduledCb!();

  assert.equal(minCheckIn, "2026-12-13T17:32");
  assert.ok(inlineError);

  const expiredHtml = renderCard();
  assert.match(expiredHtml, /id="check-in"[^>]*min="2026-12-13T17:32"/);
  assert.match(expiredHtml, /id="check-in-error"/);
  assert.match(expiredHtml, /disabled=""[^>]*>Check Time-Slot Availability/);
  // Other form fields remain preserved
  assert.match(expiredHtml, /value="2026-12-13T20:31"/);
  assert.match(expiredHtml, /value="2"/);
  assert.match(expiredHtml, /value="hourly" selected=""/);

  // Selecting valid future time 17:32 clears inline error and re-enables availability check
  selectedCheckIn = "2026-12-13T17:32";
  inlineError = validateGuestCheckInLocal(selectedCheckIn, fakeNowMs);
  assert.equal(inlineError, null);
  const validHtml = renderCard();
  assert.equal(validHtml.includes('id="check-in-error"'), false);
  assert.equal(validHtml.includes('disabled=""'), false);

  // Unmount stops scheduled timer cleanly
  cleanup();
  assert.equal(cleared, true);
  assert.equal(scheduledCb, null);
});

test("Stage 5B.2D Phase 2C.1: minute rollover clears stale RoomDetailsPage availability result and hides Continue CTA", () => {
  let fakeNowMs = Date.parse("2026-12-13T17:30:15.000+05:30");
  let minCheckIn = formatNextPropertyMinuteLocal(fakeNowMs);
  const selectedCheckIn = "2026-12-13T17:31";
  const selectedCheckOut = "2026-12-13T20:31";
  const selectedGuests = "2";
  let inlineError = validateGuestCheckInLocal(selectedCheckIn, fakeNowMs);
  let availResult: ReturnType<typeof buildFreshAvailabilityResponse> | null =
    buildFreshAvailabilityResponse();
  let availError: string | null = null;

  const renderCard = () =>
    renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(RoomDetailsAvailabilityCard, {
          roomId: 101,
          roomNumber: "101",
          bookingType: "hourly",
          minHours: 2,
          maxOccupancy: 3,
          minPropertyDateTimeLocal: minCheckIn,
          checkInLocal: selectedCheckIn,
          checkOutLocal: selectedCheckOut,
          guestCount: selectedGuests,
          checkInInlineError: inlineError,
          checkingAvail: false,
          availError,
          availResult,
          backToRoomsUrl: "/rooms",
          onBookingTypeChange: () => {},
          onCheckInChange: () => {},
          onCheckOutChange: () => {},
          onGuestCountChange: () => {},
          onSubmit: (e) => e.preventDefault(),
        })
      )
    );

  // Before rollover: green availability banner and Continue CTA are displayed
  const initialHtml = renderCard();
  assert.match(initialHtml, /Available for selected time slot/);
  assert.match(initialHtml, /Continue to Guest Details/);

  // Wire minute rollover using RoomDetailsPage's rollover state computation
  let scheduledCb: (() => void) | null = null;
  const cleanup = subscribePropertyMinuteRollover({
    nowFn: () => fakeNowMs,
    setTimeoutFn: (cb) => {
      scheduledCb = cb;
      return 91 as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: () => {
      scheduledCb = null;
    },
    onMinuteChange: (nextMin, nowMs) => {
      const next = computeRoomDetailsMinuteRolloverState(selectedCheckIn, nowMs, nextMin);
      minCheckIn = next.minPropertyDateTimeLocal;
      inlineError = next.checkInInlineError;
      if (next.shouldClearAvailability) {
        availResult = null;
        availError = null;
      }
    },
  });

  // Roll over to 17:31:00 -> selected 17:31 becomes invalid, availability result clears, Continue disappears
  fakeNowMs = Date.parse("2026-12-13T17:31:00.000+05:30");
  assert.ok(scheduledCb);
  scheduledCb!();

  assert.equal(minCheckIn, "2026-12-13T17:32");
  assert.ok(inlineError);
  assert.equal(availResult, null);

  const expiredHtml = renderCard();
  assert.match(expiredHtml, /id="check-in-error"/);
  assert.equal(expiredHtml.includes("Available for selected time slot"), false);
  assert.equal(expiredHtml.includes("Continue to Guest Details"), false);
  // Unrelated form fields remain preserved
  assert.match(expiredHtml, /value="2026-12-13T20:31"/);
  assert.match(expiredHtml, /value="2"/);
  assert.match(expiredHtml, /value="hourly" selected=""/);

  // Defense-in-depth: even if a stale availResult object remained, inlineError still hides the CTA banner
  availResult = buildFreshAvailabilityResponse();
  const guardedHtml = renderCard();
  assert.equal(guardedHtml.includes("Available for selected time slot"), false);
  assert.equal(guardedHtml.includes("Continue to Guest Details"), false);

  cleanup();
});

test("Stage 5B.2D Phase 2C.1: GuestBookingPage route/selection load cancels stale requests, resets state, and prevents post-unmount navigation", async () => {
  installMockStorage();
  clearInMemoryGuestBookingTokens();

  // 1) Out-of-order route changes: stale route 101 response must never overwrite route 102
  const requestSeqRef = { current: 0 };
  const abortRef: { current: AbortController | null } = { current: null };
  let firstRoomAbortSignal: AbortSignal | undefined;
  let resolveFirstRoom!: (room: PublicRoom) => void;
  let currentRoom: PublicRoom | null = null;
  let currentAvailable: PublicAvailableRoom | null = null;
  let loadError: string | null = "stale error";

  const room102: PublicRoom = { ...SAMPLE_ROOM, id: 102, room_number: "102" };
  const avail102: PublicAvailableRoom = { ...buildAvailableRoom(), id: 102, room_number: "102" };

  const slowFirstPromise = executeGuestBookingLoad({
    roomId: 101,
    selection: SAMPLE_SCHEDULE,
    requestSeqRef,
    abortRef,
    fetchRoomFn: (_id, signal) => {
      firstRoomAbortSignal = signal;
      return new Promise((resolve) => {
        resolveFirstRoom = resolve;
      });
    },
    fetchAvailabilityFn: async () => buildFreshAvailabilityResponse(),
    onRoomChange: (r) => {
      currentRoom = r;
    },
    onMatchedAvailableRoomChange: (r) => {
      currentAvailable = r;
    },
    onAvailabilityValidationChange: () => {},
    onLoadingChange: () => {},
    onLoadErrorChange: (e) => {
      loadError = e;
    },
  });

  // Switch route to room 102 before room 101 completes
  const secondOk = await executeGuestBookingLoad({
    roomId: 102,
    selection: SAMPLE_SCHEDULE,
    requestSeqRef,
    abortRef,
    fetchRoomFn: async () => room102,
    fetchAvailabilityFn: async () => buildFreshAvailabilityResponse([avail102]),
    onRoomChange: (r) => {
      currentRoom = r;
    },
    onMatchedAvailableRoomChange: (r) => {
      currentAvailable = r;
    },
    onAvailabilityValidationChange: () => {},
    onLoadingChange: () => {},
    onLoadErrorChange: (e) => {
      loadError = e;
    },
  });

  assert.equal(secondOk, true);
  assert.equal(firstRoomAbortSignal?.aborted, true);
  assert.equal(currentRoom?.id, 102);
  assert.equal(currentAvailable?.id, 102);
  assert.equal(loadError, null);

  // Late resolution of room 101 must be ignored completely
  resolveFirstRoom(SAMPLE_ROOM);
  const firstOk = await slowFirstPromise;
  assert.equal(firstOk, false);
  assert.equal(currentRoom?.id, 102);
  assert.equal(currentAvailable?.id, 102);

  // 2) Unmount while pre-POST availability GET is in flight: abort GET, do NOT call POST or navigate
  const getAbortController = new AbortController();
  let getAbortSignal: AbortSignal | undefined;
  let resolveSlowPrePostGet!: (res: ReturnType<typeof buildFreshAvailabilityResponse>) => void;
  let postCalledAfterGetAbort = false;
  let navigatedAfterGetAbort = false;
  const getInFlightRef = { current: false };

  const abortedPrePostPromise = executeGuestBookingSubmission({
    inFlightRef: getInFlightRef,
    availableRoom: buildAvailableRoom(),
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "",
    },
    abortSignal: getAbortController.signal,
    isActiveFn: () => !getAbortController.signal.aborted,
    checkAvailabilityFn: (_params, signal) => {
      getAbortSignal = signal;
      return new Promise((resolve) => {
        resolveSlowPrePostGet = resolve;
      });
    },
    submitFn: async () => {
      postCalledAfterGetAbort = true;
      throw new Error("Should not POST after unmount");
    },
    onSubmittingChange: () => {},
    onFieldErrors: () => {},
    onError: () => {},
    onSuccess: () => {
      navigatedAfterGetAbort = true;
    },
  });

  getAbortController.abort();
  assert.equal(getAbortSignal?.aborted, true);
  resolveSlowPrePostGet(buildFreshAvailabilityResponse());
  const prePostOk = await abortedPrePostPromise;
  assert.equal(prePostOk, false);
  assert.equal(postCalledAfterGetAbort, false);
  assert.equal(navigatedAfterGetAbort, false);
  assert.equal(getInFlightRef.current, false);

  // 3) Unmount while POST /api/public/bookings is in flight: do NOT abort POST, retain token, suppress navigation
  let mounted = true;
  let markPostStarted!: () => void;
  const postStartedPromise = new Promise<void>((resolve) => {
    markPostStarted = resolve;
  });
  let resolvePost!: (res: Awaited<ReturnType<typeof createPublicGuestBooking>>) => void;
  let navigatedAfterUnmount = false;
  let submittingChangedAfterUnmount = false;
  const postInFlightRef = { current: false };

  const inFlightPostPromise = executeGuestBookingSubmission({
    inFlightRef: postInFlightRef,
    availableRoom: buildAvailableRoom(),
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "",
    },
    isActiveFn: () => mounted,
    checkAvailabilityFn: async () => buildFreshAvailabilityResponse(),
    submitFn: async () =>
      new Promise((resolve) => {
        resolvePost = resolve;
        markPostStarted();
      }),
    onSubmittingChange: (val) => {
      if (!mounted) {
        submittingChangedAfterUnmount = val;
      }
    },
    onFieldErrors: () => {},
    onError: () => {},
    onSuccess: () => {
      navigatedAfterUnmount = true;
    },
  });

  // Wait until POST /api/public/bookings is actually in flight, then simulate unmount
  await postStartedPromise;
  mounted = false;

  resolvePost({
    message: "Booking confirmed successfully.",
    booking: {
      id: 77,
      booking_reference: "HGR-UNMOUNT-POST",
      branch_id: 1,
      room_id: 101,
      booking_type: "hourly",
      booking_source: "online",
      status: "confirmed",
      check_in_at: "2027-01-15T04:30:00+00:00",
      check_out_at: "2027-01-15T07:30:00+00:00",
      actual_check_in_at: null,
      actual_check_out_at: null,
      guest_count: 2,
      duration_units: 3,
      unit_rate: 750,
      total_amount: 2250,
      currency: "INR",
      payment_status: "unpaid",
      paid_amount: 0,
      refunded_amount: 0,
      outstanding_balance: 2250,
      special_requests: null,
      cancellation_reason: null,
      created_at: null,
      updated_at: null,
      guest: {
        full_name: "Asha Rao",
        email: "asha@example.com",
        phone: "+91 9876543210",
      },
      branch: {
        id: 1,
        name: "HotelHGrand Vanasthalipuram",
        code: "VNP",
        address: "Plot 12, Vanasthalipuram",
        city: "Hyderabad",
        state: "Telangana",
        country: "India",
        postal_code: "500070",
        phone: null,
        email: null,
      },
      room: {
        id: 101,
        room_number: "101",
        floor: 1,
        is_ac: true,
        amenities: ["Wi-Fi"],
        category_id: 2,
        category_name: "Deluxe",
      },
    },
    guest_token: "tok-unmount-safe",
    guest_token_expires_at: "2099-12-20T00:00:00Z",
  });
  const postResult = await inFlightPostPromise;
  assert.equal(postResult, false);
  assert.equal(navigatedAfterUnmount, false);
  assert.equal(submittingChangedAfterUnmount, false);
  assert.equal(postInFlightRef.current, false);
  assert.equal(getGuestBookingToken("HGR-UNMOUNT-POST")?.token, "tok-unmount-safe");

  // Source guards verifying GuestBookingPage resets step/errors/result on routeKey change
  const guestBookingSrc = fs.readFileSync(
    path.join(SRC_ROOT, "pages/GuestBookingPage.tsx"),
    "utf8"
  );
  assert.match(guestBookingSrc, /prevRouteKeyRef/);
  assert.match(guestBookingSrc, /setStep\("details"\)/);
  assert.match(guestBookingSrc, /setSubmitError\(null\)/);
  assert.match(guestBookingSrc, /setSubmittedResult\(null\)/);
  assert.match(guestBookingSrc, /setFieldErrors\(\{\}\)/);
  assert.match(guestBookingSrc, /isRouteStateForRoom/);
  clearInMemoryGuestBookingTokens();
});

test("Stage 5B.2D Phase 2C.1: return state scopes to roomId, preserves error-screen return state, and review blocks on minute rollover", () => {
  // 1) Room-scoped draft/return state check prevents cross-room leakage
  const stateFor101 = buildRoomDetailsReturnState({
    roomId: 101,
    backTo: "/rooms?branch_id=1",
    guestForm: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "Near lift",
    },
    schedule: SAMPLE_SCHEDULE,
  });
  assert.equal(isRouteStateForRoom(stateFor101, 101, SAMPLE_SCHEDULE), true);
  assert.equal(isRouteStateForRoom(stateFor101, 102, SAMPLE_SCHEDULE), false);
  assert.equal(
    isRouteStateForRoom(stateFor101, 101, {
      ...SAMPLE_SCHEDULE,
      checkInLocal: "2099-12-16T10:00",
    }),
    false
  );

  // 2) Error screens pass roomDetailsReturnState when selection exists
  const loadErrHtml = renderView({
    loading: false,
    room: null,
    loadError: "Temporary error",
  });
  assert.match(loadErrHtml, /Unable to prepare guest booking/);
  assert.match(loadErrHtml, /href="\/rooms\/101"/);

  const invalidWindowHtml = renderView({
    availabilityValidation: { ok: false, error: "Check-in time expired." },
  });
  assert.match(invalidWindowHtml, /Invalid stay window/);
  assert.match(invalidWindowHtml, /href="\/rooms\/101"/);

  // Verify GuestBookingPageView wires state={roomDetailsReturnState} on both error screens
  const guestBookingSrc = fs.readFileSync(
    path.join(SRC_ROOT, "pages/GuestBookingPage.tsx"),
    "utf8"
  );
  const backLinkMatches = guestBookingSrc.match(/state=\{roomDetailsReturnState\}/g) ?? [];
  assert.ok(backLinkMatches.length >= 6);

  // 3) Minute rollover on review step blocks submission deterministically via fake timer
  let fakeNowMs = Date.parse("2026-12-13T17:30:15.000+05:30");
  const reviewCheckIn = "2026-12-13T17:31";
  let reviewRolloverErr = validateGuestCheckInLocal(reviewCheckIn, fakeNowMs);
  assert.equal(reviewRolloverErr, null);

  let scheduledCb: (() => void) | null = null;
  let cleanedUp = false;
  const cleanup = subscribePropertyMinuteRollover({
    nowFn: () => fakeNowMs,
    setTimeoutFn: (cb) => {
      scheduledCb = cb;
      return 55 as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: () => {
      cleanedUp = true;
      scheduledCb = null;
    },
    onMinuteChange: (_nextMin, nowMs) => {
      reviewRolloverErr = validateGuestCheckInLocal(reviewCheckIn, nowMs);
    },
  });

  // Before rollover: Confirm Booking is enabled
  const reviewValidHtml = renderView({
    step: "review",
    checkInExpiredError: reviewRolloverErr,
    guestForm: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "",
    },
  });
  assert.equal(reviewValidHtml.includes('id="check-in-rollover-error"'), false);
  assert.match(reviewValidHtml, /<button[^>]*>Confirm Booking<\/button>/);

  // Clock crosses 17:31:00 -> rollover error banner renders and Confirm Booking is disabled
  fakeNowMs = Date.parse("2026-12-13T17:31:00.000+05:30");
  assert.ok(scheduledCb);
  scheduledCb!();
  assert.ok(reviewRolloverErr);

  const reviewExpiredHtml = renderView({
    step: "review",
    checkInExpiredError: reviewRolloverErr,
    guestForm: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "",
    },
  });
  assert.match(reviewExpiredHtml, /id="check-in-rollover-error"/);
  assert.match(reviewExpiredHtml, /Selected check-in time is no longer valid/);
  assert.match(reviewExpiredHtml, /disabled=""[^>]*>Confirm Booking<\/button>/);
  assert.match(reviewExpiredHtml, /Change Availability/);

  cleanup();
  assert.equal(cleanedUp, true);
});

test("Stage 5B.2D Phase 2C.1: zero and null rates display Price not configured across RoomCard and RoomDetailsPricingGrid without ₹0", () => {
  const zeroBothRoom: PublicRoom = {
    ...SAMPLE_ROOM,
    effective_hourly_rate: 0,
    effective_full_day_rate: 0,
    category: {
      ...SAMPLE_ROOM.category!,
      base_hourly_rate: 0,
      base_full_day_rate: 0,
    },
  };
  const zeroHourlyValidFullDayRoom: PublicRoom = {
    ...SAMPLE_ROOM,
    effective_hourly_rate: 0,
    effective_full_day_rate: 4500,
    category: {
      ...SAMPLE_ROOM.category!,
      base_hourly_rate: 0,
      base_full_day_rate: 4500,
    },
  };
  const nullBothRoom: PublicRoom = {
    ...SAMPLE_ROOM,
    effective_hourly_rate: null,
    effective_full_day_rate: null,
    category: {
      ...SAMPLE_ROOM.category!,
      base_hourly_rate: null,
      base_full_day_rate: null,
    },
  };

  for (const roomCase of [zeroBothRoom, zeroHourlyValidFullDayRoom, nullBothRoom]) {
    const cardHtml = renderToStaticMarkup(
      React.createElement(MemoryRouter, null, React.createElement(RoomCard, { room: roomCase }))
    );
    assert.match(cardHtml, /Price not configured/);
    assert.doesNotMatch(cardHtml, /₹0(?:\.00)?(?!\d)/);

    const detailGridHtml = renderToStaticMarkup(
      React.createElement(RoomDetailsPricingGrid, { room: roomCase })
    );
    assert.match(detailGridHtml, /Price not configured/);
    assert.doesNotMatch(detailGridHtml, /₹0(?:\.00)?(?!\d)/);
  }

  // Configured positive rate remains preserved alongside unconfigured rate
  const mixedCardHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(RoomCard, { room: zeroHourlyValidFullDayRoom })
    )
  );
  assert.match(mixedCardHtml, /4,500/);
  assert.match(mixedCardHtml, /Price not configured/);
});

test("Stage 5B.2D Phase 2C.2: idempotency keys use CSPRNG UUID v4, avoid Math.random, and send Idempotency-Key header", async () => {
  const originalMathRandom = Math.random;
  let mathRandomCalled = false;
  Math.random = () => {
    mathRandomCalled = true;
    return 0.123456;
  };

  try {
    const key1 = generateGuestBookingIdempotencyKey();
    const key2 = generateGuestBookingIdempotencyKey();
    assert.equal(mathRandomCalled, false);
    assert.match(
      key1,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
    assert.notEqual(key1, key2);
  } finally {
    Math.random = originalMathRandom;
  }

  // Test getRandomValues fallback when crypto.randomUUID is absent
  const origCrypto = globalThis.crypto;
  const fallbackCrypto = {
    getRandomValues(arr: Uint8Array) {
      for (let i = 0; i < arr.length; i += 1) {
        arr[i] = (i * 17 + 5) % 256;
      }
      return arr;
    },
  };
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: fallbackCrypto,
  });
  try {
    const fallbackKey = generateGuestBookingIdempotencyKey();
    assert.match(
      fallbackKey,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
  } finally {
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: origCrypto,
    });
  }

  // Verify createPublicGuestBooking sends Idempotency-Key header without auth/token leakage
  const origFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  const testUuid = "11111111-2222-4333-8444-555555555555";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    const hdrs = new Headers(init?.headers as HeadersInit);
    hdrs.forEach((v, k) => {
      capturedHeaders[k.toLowerCase()] = v;
    });
    return new Response(
      JSON.stringify({
        message: "Booking confirmed successfully.",
        idempotent_replay: false,
        booking: {
          id: 91,
          booking_reference: "HGR-HDR-91",
          branch_id: 1,
          room_id: 101,
          booking_type: "hourly",
          booking_source: "online",
          status: "confirmed",
          check_in_at: "2099-12-15T04:30:00+00:00",
          check_out_at: "2099-12-15T07:30:00+00:00",
          actual_check_in_at: null,
          actual_check_out_at: null,
          guest_count: 2,
          duration_units: 3,
          unit_rate: 750,
          total_amount: 2250,
          currency: "INR",
          payment_status: "unpaid",
          paid_amount: 0,
          refunded_amount: 0,
          outstanding_balance: 2250,
          special_requests: null,
          cancellation_reason: null,
          created_at: null,
          updated_at: null,
          guest: {
            full_name: "Asha Rao",
            email: "asha@example.com",
            phone: "+91 9876543210",
          },
          branch: null,
          room: null,
        },
        guest_token: "tok-hdr-91",
        guest_token_expires_at: "2099-12-20T00:00:00Z",
      }),
      { status: 201, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const res = await createPublicGuestBooking(
      {
        branch_id: 1,
        room_id: 101,
        booking_type: "hourly",
        check_in_at: "2099-12-15T10:00:00+05:30",
        check_out_at: "2099-12-15T13:00:00+05:30",
        guest_count: 2,
        full_name: "Asha Rao",
        email: "asha@example.com",
        phone: "+91 9876543210",
        special_requests: null,
      },
      { idempotencyKey: testUuid }
    );
    assert.equal(res.booking.booking_reference, "HGR-HDR-91");
    assert.equal(capturedHeaders["idempotency-key"], testUuid);
    assert.equal("authorization" in capturedHeaders, false);
    assert.equal(capturedUrl.includes("idempotency"), false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Stage 5B.2D Phase 2C.2: sessionStorage scopes idempotency UUID per room & schedule with zero PII or tokens", () => {
  const session = globalThis.window.sessionStorage;
  session.clear();

  const uuid1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const otherSchedule = { ...SAMPLE_SCHEDULE, checkInLocal: "2099-12-16T10:00" };
  const keyA = buildGuestBookingIdempotencyStorageKey(101, SAMPLE_SCHEDULE);
  const keyB = buildGuestBookingIdempotencyStorageKey(102, SAMPLE_SCHEDULE);
  const keyC = buildGuestBookingIdempotencyStorageKey(101, otherSchedule);
  assert.ok(keyA && keyB && keyC);
  assert.notEqual(keyA, keyB);
  assert.notEqual(keyA, keyC);
  assert.equal(keyA.startsWith(GUEST_BOOKING_IDEMPOTENCY_KEY_PREFIX), true);

  // Reject malformed non-UUID v4 values
  assert.equal(saveStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE, "not-a-uuid"), false);
  assert.equal(getStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE), null);

  // Persist valid UUID v4 and verify ONLY the raw UUID string sits in sessionStorage (zero PII / token)
  assert.equal(saveStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE, uuid1), true);
  assert.equal(getStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE), uuid1);
  assert.equal(getStoredGuestBookingIdempotencyKey(102, SAMPLE_SCHEDULE), null);
  assert.equal(session.getItem(keyA), uuid1);
  assert.equal(session.getItem(keyA)?.includes("Asha"), false);
  assert.equal(session.getItem(keyA)?.includes("asha@example.com"), false);
  assert.equal(session.getItem(keyA)?.includes("guest_token"), false);

  removeStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE);
  assert.equal(getStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE), null);
  session.clear();
});

test("Stage 5B.2D Phase 2C.2: uncertain network/5xx errors retain key and recover across retries and same-tab refresh", async () => {
  const session = globalThis.window.sessionStorage;
  session.clear();
  clearInMemoryGuestBookingTokens();

  const activeKey = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const sentKeys: Array<string | undefined> = [];
  let postCallCount = 0;
  let uncertainCount = 0;
  let definitiveCount = 0;
  let availabilityCalls = 0;

  assert.equal(isAmbiguousBookingSubmissionError(new ApiError(503, "network_error", "Connection lost")), true);
  assert.equal(isAmbiguousBookingSubmissionError(new ApiError(504, "gateway_timeout", "Timed out")), true);
  assert.equal(isAmbiguousBookingSubmissionError(new ApiError(408, "request_timeout", "Request timeout")), true);
  assert.equal(isAmbiguousBookingSubmissionError(new DOMException("Aborted", "AbortError"), true), true);
  assert.equal(isAmbiguousBookingSubmissionError(new DOMException("Aborted", "AbortError"), false), false);
  assert.equal(isAmbiguousBookingSubmissionError(new ApiError(409, "room_unavailable", "Conflict")), false);
  assert.equal(isAmbiguousBookingSubmissionError(new ApiError(409, "idempotency_payload_mismatch", "Mismatch")), false);
  assert.equal(isAmbiguousBookingSubmissionError(new ApiError(410, "idempotency_recovery_expired", "Expired")), false);
  assert.equal(isAmbiguousBookingSubmissionError(new ApiError(429, "rate_limit_exceeded", "Slow down")), false);

  assert.equal(shouldPreserveBookingIdempotencyKeyOnError(new ApiError(429, "rate_limit_exceeded", "Slow down"), true), true);
  assert.equal(shouldPreserveBookingIdempotencyKeyOnError(new ApiError(408, "request_timeout", "Timeout"), true), true);
  assert.equal(shouldPreserveBookingIdempotencyKeyOnError(new DOMException("Aborted", "AbortError"), true), true);
  assert.equal(shouldPreserveBookingIdempotencyKeyOnError(new ApiError(409, "idempotency_payload_mismatch", "Mismatch"), true), true);
  assert.equal(shouldPreserveBookingIdempotencyKeyOnError(new ApiError(410, "idempotency_recovery_expired", "Expired"), true), false);
  assert.equal(shouldPreserveBookingIdempotencyKeyOnError(new ApiError(409, "guest_contact_unavailable", "Contact mismatch"), true), false);
  assert.equal(shouldPreserveBookingIdempotencyKeyOnError(new ApiError(409, "booking_conflict", "Conflict"), true), false);

  const guestInput = {
    fullName: "Asha Rao",
    email: "asha@example.com",
    phone: "+91 9876543210",
    specialRequests: "Quiet room",
  };
  const inFlightRef = { current: false };
  let lastError: string | null = null;
  let successNavRef: string | null = null;

  const submitOnce = async (opts: { isRecoveryAttempt: boolean; availableRoom: PublicAvailableRoom | null }) =>
    executeGuestBookingSubmission({
      inFlightRef,
      availableRoom: opts.availableRoom,
      room: SAMPLE_ROOM,
      schedule: SAMPLE_SCHEDULE,
      guest: guestInput,
      idempotencyKey: activeKey,
      isRecoveryAttempt: opts.isRecoveryAttempt,
      isActiveFn: () => true,
      checkAvailabilityFn: async () => {
        availabilityCalls += 1;
        return buildFreshAvailabilityResponse();
      },
      submitFn: async (_payload, submitOpts) => {
        postCallCount += 1;
        sentKeys.push(submitOpts?.idempotencyKey);
        if (postCallCount === 1) {
          throw new ApiError(503, "network_error", "Network connection dropped.");
        }
        return {
          message: "Booking confirmed successfully.",
          idempotent_replay: true,
          booking: {
            id: 120,
            booking_reference: "HGR-REC-120",
            branch_id: 1,
            room_id: 101,
            booking_type: "hourly",
            booking_source: "online",
            status: "confirmed",
            check_in_at: "2099-12-15T04:30:00+00:00",
            check_out_at: "2099-12-15T07:30:00+00:00",
            actual_check_in_at: null,
            actual_check_out_at: null,
            guest_count: 2,
            duration_units: 3,
            unit_rate: 750,
            total_amount: 2250,
            currency: "INR",
            payment_status: "unpaid",
            paid_amount: 0,
            refunded_amount: 0,
            outstanding_balance: 2250,
            special_requests: "Quiet room",
            cancellation_reason: null,
            created_at: null,
            updated_at: null,
            guest: {
              full_name: "Asha Rao",
              email: "asha@example.com",
              phone: "+91 9876543210",
            },
            branch: null,
            room: null,
          },
          guest_token: "tok-rec-120",
          guest_token_expires_at: "2099-12-20T00:00:00Z",
        };
      },
      onBeforeDispatchPost: () => {
        saveStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE, activeKey);
      },
      onUncertainSubmission: () => {
        uncertainCount += 1;
      },
      onDefinitiveRejection: () => {
        definitiveCount += 1;
        removeStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE);
      },
      onSubmittingChange: () => {},
      onFieldErrors: () => {},
      onError: (msg) => {
        lastError = msg;
      },
      onSuccess: (res) => {
        removeStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE);
        successNavRef = res.booking.booking_reference;
      },
    });

  // 1) Initial attempt: POST drops connection -> onUncertainSubmission fires, key stays in sessionStorage
  const firstOk = await submitOnce({ isRecoveryAttempt: false, availableRoom: buildAvailableRoom() });
  assert.equal(firstOk, false);
  assert.equal(availabilityCalls, 1);
  assert.equal(uncertainCount, 1);
  assert.equal(definitiveCount, 0);
  assert.equal(getStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE), activeKey);
  assert.match(lastError ?? "", /Unable to reach the reservation service right now/i);

  // 2) Simulate same-tab browser refresh where room is now occupied (matchedAvailableRoom === null)
  const loadSeqRef = { current: 0 };
  const loadAbortRef: { current: AbortController | null } = { current: null };
  let loadedRoom: PublicRoom | null = null;
  let loadedAvailRoom: PublicAvailableRoom | null = buildAvailableRoom();
  let loadedValidation: { ok: boolean; error?: string } | null = null;
  let loadErrorMsg: string | null = null;

  await executeGuestBookingLoad({
    roomId: 101,
    selection: SAMPLE_SCHEDULE,
    allowRecoveryMode: true,
    requestSeqRef: loadSeqRef,
    abortRef: loadAbortRef,
    fetchRoomFn: async () => SAMPLE_ROOM,
    fetchAvailabilityFn: async () => ({
      ...buildFreshAvailabilityResponse(),
      available_rooms: [],
    }),
    onRoomChange: (r) => {
      loadedRoom = r;
    },
    onMatchedAvailableRoomChange: (r) => {
      loadedAvailRoom = r;
    },
    onAvailabilityValidationChange: (v) => {
      loadedValidation = v;
    },
    onLoadingChange: () => {},
    onLoadErrorChange: (e) => {
      loadErrorMsg = e;
    },
  });

  assert.equal(loadedRoom?.id, 101);
  assert.equal(loadedAvailRoom, null);
  assert.equal(loadErrorMsg, null);
  assert.equal((loadedValidation as { ok: boolean } | null)?.ok, true);

  // Build payload in recovery mode works without estimate when matchedAvailableRoom is null
  const recoveryPayload = buildCreatePublicBookingPayload({
    room: SAMPLE_ROOM,
    schedule: SAMPLE_SCHEDULE,
    guest: guestInput,
    allowRecoveryWithoutEstimate: true,
  });
  assert.equal("payload" in recoveryPayload, true);
  assert.equal("error" in recoveryPayload, false);

  // 3) Retry & Confirm Booking after refresh bypasses availability GET, reuses identical UUID key, and recovers booking + token
  const secondOk = await submitOnce({ isRecoveryAttempt: true, availableRoom: null });
  assert.equal(secondOk, true);
  assert.equal(availabilityCalls, 1); // No pre-POST availability GET during recovery retry!
  assert.deepEqual(sentKeys, [activeKey, activeKey]);
  assert.equal(successNavRef, "HGR-REC-120");
  assert.equal(getGuestBookingToken("HGR-REC-120")?.token, "tok-rec-120");
  assert.equal(getStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE), null);
  clearInMemoryGuestBookingTokens();
  session.clear();
});

test("Stage 5B.2D Phase 2C.2: recovery UI warns on edited uncertain details / 409 mismatch and allows Start New Booking Attempt rotation", async () => {
  const session = globalThis.window.sessionStorage;
  session.clear();

  // 1) Pure recovery mode (unchanged details) renders booking-recovery-banner + Start New Booking Attempt
  const recoveryBannerHtml = renderView({
    isRecoveryMode: true,
    matchedAvailableRoom: null,
    onStartNewBookingAttempt: () => {},
    step: "details",
    guestForm: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "",
    },
  });
  assert.match(recoveryBannerHtml, /id="booking-recovery-banner"/);
  assert.match(recoveryBannerHtml, /Start New Booking Attempt/);

  // 2) Edited uncertain details disables Review/Retry buttons and shows mismatch banner
  const editedUncertainHtml = renderView({
    isRecoveryMode: true,
    matchedAvailableRoom: null,
    hasEditedUncertainDetails: true,
    onStartNewBookingAttempt: () => {},
    step: "review",
    guestForm: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "Edited note",
    },
  });
  assert.match(editedUncertainHtml, /id="booking-idempotency-mismatch-banner"/);
  assert.match(editedUncertainHtml, /Start New Booking Attempt/);
  assert.match(editedUncertainHtml, /disabled=""[^>]*>Retry &amp; Confirm Booking<\/button>/);

  // 3) Backend 409 mismatch shows mismatch banner and disables Retry & Confirm Booking
  const mismatchHtml = renderView({
    isRecoveryMode: true,
    matchedAvailableRoom: null,
    idempotencyMismatch: true,
    onStartNewBookingAttempt: () => {},
    step: "review",
    guestForm: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "",
    },
  });
  assert.match(mismatchHtml, /id="booking-idempotency-mismatch-banner"/);
  assert.match(mismatchHtml, /Start New Booking Attempt/);
  assert.match(mismatchHtml, /disabled=""[^>]*>Retry &amp; Confirm Booking<\/button>/);

  // Verify 409 idempotency_payload_mismatch preserves key until deliberate reset while 410 clears it
  const mismatchErr = formatGuestBookingApiError(
    new ApiError(409, "idempotency_payload_mismatch", "Mismatch")
  );
  assert.match(mismatchErr, /Start New Booking Attempt/);
  const expiredErr = formatGuestBookingApiError(
    new ApiError(410, "idempotency_recovery_expired", "Expired")
  );
  assert.match(expiredErr, /expired/i);

  // Build deterministic fingerprint normalizes outer whitespace & email casing cleanly
  const fp1 = buildGuestBookingPayloadFingerprint({
    room: SAMPLE_ROOM,
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "  Asha Rao ",
      email: "Asha@Example.COM",
      phone: "+91 9876543210",
      specialRequests: "Near lift",
    },
  });
  const fp2 = buildGuestBookingPayloadFingerprint({
    room: SAMPLE_ROOM,
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "Near lift",
    },
  });
  const fp3 = buildGuestBookingPayloadFingerprint({
    room: SAMPLE_ROOM,
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "Different note",
    },
  });
  assert.equal(fp1, fp2);
  assert.notEqual(fp1, fp3);

  // Verify 409 mismatch response triggers onDefinitiveRejection with payload_mismatch flag and keeps key until reset
  const keptKey = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  saveStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE, keptKey);
  let mismatchFlagFromRejection = false;
  await executeGuestBookingSubmission({
    inFlightRef: { current: false },
    availableRoom: null,
    room: SAMPLE_ROOM,
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "Changed",
    },
    idempotencyKey: keptKey,
    isRecoveryAttempt: true,
    isActiveFn: () => true,
    checkAvailabilityFn: async () => buildFreshAvailabilityResponse(),
    submitFn: async () => {
      throw new ApiError(409, "idempotency_payload_mismatch", "Mismatch");
    },
    onDefinitiveRejection: (errCode, shouldClearStoredKey) => {
      if (errCode === "idempotency_payload_mismatch") {
        mismatchFlagFromRejection = !shouldClearStoredKey;
      } else if (shouldClearStoredKey) {
        removeStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE);
      }
    },
    onSubmittingChange: () => {},
    onFieldErrors: () => {},
    onError: () => {},
    onSuccess: () => {},
  });
  assert.equal(mismatchFlagFromRejection, true);
  assert.equal(getStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE), keptKey);

  // Source guards verifying GuestBookingPage integrates recovery key lifecycle cleanly
  const guestBookingSrc = fs.readFileSync(
    path.join(SRC_ROOT, "pages/GuestBookingPage.tsx"),
    "utf8"
  );
  assert.match(guestBookingSrc, /handleStartNewBookingAttempt/);
  assert.match(guestBookingSrc, /generateGuestBookingIdempotencyKey/);
  assert.match(guestBookingSrc, /getStoredGuestBookingIdempotencyKey/);
  assert.match(guestBookingSrc, /saveStoredGuestBookingIdempotencyKey/);
  assert.match(guestBookingSrc, /removeStoredGuestBookingIdempotencyKey/);
  assert.doesNotMatch(guestBookingSrc, /Math\.random/);

  session.clear();
});

test("Stage 5B.2D Phase 2C.2.2: transient 429, 408, and dispatched AbortError preserve recovery keys", async () => {
  const session = globalThis.window.sessionStorage;
  session.clear();

  const key429 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  saveStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE, key429);
  let clearedFlag429: boolean | null = null;
  let errorMsg429: string | null = null;
  await executeGuestBookingSubmission({
    inFlightRef: { current: false },
    availableRoom: null,
    room: SAMPLE_ROOM,
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "",
    },
    idempotencyKey: key429,
    isRecoveryAttempt: true,
    isActiveFn: () => true,
    checkAvailabilityFn: async () => buildFreshAvailabilityResponse(),
    submitFn: async () => {
      throw new ApiError(429, "rate_limit_exceeded", "Slow down", 45);
    },
    onDefinitiveRejection: (_errCode, shouldClearStoredKey) => {
      clearedFlag429 = shouldClearStoredKey;
      if (shouldClearStoredKey) {
        removeStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE);
      }
    },
    onSubmittingChange: () => {},
    onFieldErrors: () => {},
    onError: (msg) => {
      errorMsg429 = msg;
    },
    onSuccess: () => {},
  });
  assert.equal(clearedFlag429, false);
  assert.equal(getStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE), key429);
  assert.match(errorMsg429 ?? "", /wait 45 seconds/i);

  // HTTP 408 triggers onUncertainSubmission and preserves key
  const key408 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  let uncertain408Count = 0;
  await executeGuestBookingSubmission({
    inFlightRef: { current: false },
    availableRoom: buildAvailableRoom(),
    room: SAMPLE_ROOM,
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "",
    },
    idempotencyKey: key408,
    isRecoveryAttempt: false,
    isActiveFn: () => true,
    checkAvailabilityFn: async () => buildFreshAvailabilityResponse(),
    submitFn: async () => {
      throw new ApiError(408, "request_timeout", "Gateway timeout");
    },
    onBeforeDispatchPost: (dispatchedKey) => {
      saveStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE, dispatchedKey);
    },
    onUncertainSubmission: () => {
      uncertain408Count += 1;
    },
    onDefinitiveRejection: () => {
      removeStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE);
    },
    onSubmittingChange: () => {},
    onFieldErrors: () => {},
    onError: () => {},
    onSuccess: () => {},
  });
  assert.equal(uncertain408Count, 1);
  assert.equal(getStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE), key408);

  // Mounted post-dispatch AbortError preserves key & marks uncertain
  const keyAbort = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  let uncertainAbortCount = 0;
  let abortErrorMsg: string | null = null;
  await executeGuestBookingSubmission({
    inFlightRef: { current: false },
    availableRoom: buildAvailableRoom(),
    room: SAMPLE_ROOM,
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "",
    },
    idempotencyKey: keyAbort,
    isRecoveryAttempt: false,
    isActiveFn: () => true,
    checkAvailabilityFn: async () => buildFreshAvailabilityResponse(),
    submitFn: async () => {
      throw new DOMException("Aborted", "AbortError");
    },
    onBeforeDispatchPost: (dispatchedKey) => {
      saveStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE, dispatchedKey);
    },
    onUncertainSubmission: () => {
      uncertainAbortCount += 1;
    },
    onDefinitiveRejection: () => {
      removeStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE);
    },
    onSubmittingChange: () => {},
    onFieldErrors: () => {},
    onError: (msg) => {
      abortErrorMsg = msg;
    },
    onSuccess: () => {},
  });
  assert.equal(uncertainAbortCount, 1);
  assert.equal(getStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE), keyAbort);
  assert.match(abortErrorMsg ?? "", /interrupted before confirmation/i);

  session.clear();
});

test("Stage 5B.2D Phase 2C.2.2: recovery 410 & guest_contact_unavailable refresh live availability without false room-unavailable claim", async () => {
  const session = globalThis.window.sessionStorage;
  session.clear();

  for (const errCase of [
    new ApiError(410, "idempotency_recovery_expired", "Expired"),
    new ApiError(409, "guest_contact_unavailable", "Contact mismatch"),
  ]) {
    const staleKey = "12121212-3434-4567-8901-abcdefabcdef";
    saveStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE, staleKey);

    let cleared = false;
    let refreshedRoom: PublicAvailableRoom | null = null;
    let errText: string | null = null;

    await executeGuestBookingSubmission({
      inFlightRef: { current: false },
      availableRoom: null,
      room: SAMPLE_ROOM,
      schedule: SAMPLE_SCHEDULE,
      guest: {
        fullName: "Asha Rao",
        email: "asha@example.com",
        phone: "+91 9876543210",
        specialRequests: "",
      },
      idempotencyKey: staleKey,
      isRecoveryAttempt: true,
      isActiveFn: () => true,
      checkAvailabilityFn: async () => buildFreshAvailabilityResponse(),
      submitFn: async () => {
        throw errCase;
      },
      onDefinitiveRejection: (_code, shouldClearStoredKey) => {
        if (shouldClearStoredKey) {
          cleared = true;
          removeStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE);
        }
      },
      onAvailabilityRefreshed: (freshRoom) => {
        refreshedRoom = freshRoom;
      },
      onSubmittingChange: () => {},
      onFieldErrors: () => {},
      onError: (msg) => {
        errText = msg;
      },
      onSuccess: () => {},
    });

    assert.equal(cleared, true);
    assert.equal(getStoredGuestBookingIdempotencyKey(101, SAMPLE_SCHEDULE), null);
    assert.equal(refreshedRoom?.id, 101);
    assert.ok(errText && !/Room is no longer available/i.test(errText));
  }

  // When checkInExpiredError is present with null matchedAvailableRoom, render check-in error instead of false unavailable banner
  const expiredScheduleHtml = renderView({
    isRecoveryMode: false,
    matchedAvailableRoom: null,
    checkInExpiredError: "Check-in time has already passed.",
    step: "review",
    guestForm: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "",
    },
  });
  assert.match(expiredScheduleHtml, /id="check-in-rollover-error"/);
  assert.doesNotMatch(expiredScheduleHtml, /Room is no longer available for this time window/);

  session.clear();
});

test("Stage 5B.2D Phase 2C.3: operational bookability across listing, details, booking route, and schedule conflicts", async () => {
  const session = globalThis.window.sessionStorage;
  session.clear();

  // 1) Room listing renders backend-returned operationally bookable rooms (available & occupied) without extra frontend status filter
  const roomsPageSrc = fs.readFileSync(path.join(SRC_ROOT, "pages/RoomsPage.tsx"), "utf8");
  assert.equal(roomsPageSrc.includes("UNBOOKABLE_ROOM_STATUSES"), false);
  const occupiedRoom: PublicRoom = {
    ...SAMPLE_ROOM,
    id: 106,
    room_number: "106",
    is_operationally_bookable: true,
  };
  const listedCardHtml = renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(RoomCard, { room: occupiedRoom }))
  );
  assert.match(listedCardHtml, /Room 106/);
  assert.match(listedCardHtml, /View room details/);

  // 2) Helper distinguishes true/undefined from explicit false
  assert.equal(isPublicRoomOperationallyBookable({ is_operationally_bookable: true }), true);
  assert.equal(isPublicRoomOperationallyBookable({}), true);
  assert.equal(isPublicRoomOperationallyBookable({ is_operationally_bookable: false }), false);
  assert.equal(isPublicRoomOperationallyBookable(null), false);

  // 3) Direct room details shows clear unavailable notice + Browse Available Rooms CTA, hides availability form/alternate-date hint
  const unbookableDetailCardHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(RoomDetailsAvailabilityCard, {
        roomId: 103,
        roomNumber: "103",
        isOperationallyBookable: false,
        bookingType: "hourly",
        minHours: 2,
        maxOccupancy: 2,
        minPropertyDateTimeLocal: "2027-01-15T10:00",
        checkInLocal: SAMPLE_SCHEDULE.checkInLocal,
        checkOutLocal: SAMPLE_SCHEDULE.checkOutLocal,
        guestCount: "2",
        checkInInlineError: null,
        checkingAvail: false,
        availError: null,
        availResult: null,
        backToRoomsUrl: "/rooms?branch_id=1",
        onBookingTypeChange: () => {},
        onCheckInChange: () => {},
        onCheckOutChange: () => {},
        onGuestCountChange: () => {},
        onSubmit: (e) => e.preventDefault(),
      })
    )
  );
  assert.ok(unbookableDetailCardHtml.includes(ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE));
  assert.match(unbookableDetailCardHtml, /Browse Available Rooms/);
  assert.match(unbookableDetailCardHtml, /href="\/rooms\?branch_id=1"/);
  assert.doesNotMatch(unbookableDetailCardHtml, /Check Time-Slot Availability/);
  assert.doesNotMatch(unbookableDetailCardHtml, /Continue to Guest Details/);
  assert.doesNotMatch(unbookableDetailCardHtml, /Try an alternate date\/time/);

  // 4) Schedule conflict on operationally bookable room preserves schedule-specific message, NOT operational unavailable notice
  const scheduleConflictDetailHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(RoomDetailsAvailabilityCard, {
        roomId: 101,
        roomNumber: "101",
        isOperationallyBookable: true,
        bookingType: "hourly",
        minHours: 2,
        maxOccupancy: 2,
        minPropertyDateTimeLocal: "2027-01-15T10:00",
        checkInLocal: SAMPLE_SCHEDULE.checkInLocal,
        checkOutLocal: SAMPLE_SCHEDULE.checkOutLocal,
        guestCount: "2",
        checkInInlineError: null,
        checkingAvail: false,
        availError: null,
        availResult: {
          check_in_at: "2027-01-15T04:30:00+00:00",
          check_out_at: "2027-01-15T07:30:00+00:00",
          branch_id: 1,
          booking_type: "hourly",
          available_count: 0,
          available_rooms: [],
        },
        backToRoomsUrl: "/rooms",
        onBookingTypeChange: () => {},
        onCheckInChange: () => {},
        onCheckOutChange: () => {},
        onGuestCountChange: () => {},
        onSubmit: (e) => e.preventDefault(),
      })
    )
  );
  assert.match(scheduleConflictDetailHtml, /Not available for this selection/);
  assert.match(scheduleConflictDetailHtml, /Try an alternate date\/time/);
  assert.equal(scheduleConflictDetailHtml.includes(ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE), false);

  // 5) Direct booking URL for operationally unavailable room shows notice, Browse Available Rooms CTA, blocks form submit
  const unbookableRoom: PublicRoom = {
    ...SAMPLE_ROOM,
    id: 103,
    room_number: "103",
    is_operationally_bookable: false,
  };
  const directBookingUnavailableHtml = renderView({
    roomId: 103,
    room: unbookableRoom,
    matchedAvailableRoom: null,
    isRecoveryMode: false,
    step: "details",
  });
  assert.ok(directBookingUnavailableHtml.includes(ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE));
  assert.match(directBookingUnavailableHtml, /Browse Available Rooms/);
  assert.doesNotMatch(directBookingUnavailableHtml, /Review Booking/);
  assert.doesNotMatch(directBookingUnavailableHtml, /Confirm Booking/);
  assert.doesNotMatch(directBookingUnavailableHtml, /Room is no longer available for this time window/);

  // 6) Schedule conflict on GuestBookingPageView preserves schedule message without operational notice
  const scheduleConflictBookingHtml = renderView({
    room: { ...SAMPLE_ROOM, is_operationally_bookable: true },
    matchedAvailableRoom: null,
    isRecoveryMode: false,
    step: "details",
    submitError: null,
  });
  assert.match(scheduleConflictBookingHtml, /Room is no longer available for this time window/);
  assert.equal(scheduleConflictBookingHtml.includes(ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE), false);

  // 7) executeGuestBookingLoad skips unnecessary availability check for non-recovery unavailable room and executeGuestBookingSubmission blocks submit
  let loadAvailCalls = 0;
  let loadedRoom: PublicRoom | null = null;
  let loadedMatched: PublicAvailableRoom | null = buildAvailableRoom();
  await executeGuestBookingLoad({
    roomId: 103,
    selection: SAMPLE_SCHEDULE,
    allowRecoveryMode: false,
    requestSeqRef: { current: 0 },
    abortRef: { current: null },
    fetchRoomFn: async () => unbookableRoom,
    fetchAvailabilityFn: async () => {
      loadAvailCalls += 1;
      return buildFreshAvailabilityResponse();
    },
    onRoomChange: (r) => {
      loadedRoom = r;
    },
    onMatchedAvailableRoomChange: (r) => {
      loadedMatched = r;
    },
    onAvailabilityValidationChange: () => {},
    onLoadingChange: () => {},
    onLoadErrorChange: () => {},
  });
  assert.equal(loadedRoom?.id, 103);
  assert.equal(loadedMatched, null);
  assert.equal(loadAvailCalls, 0);

  let submitCalls = 0;
  let blockedMsg: string | null = null;
  const blockedSubmitOk = await executeGuestBookingSubmission({
    inFlightRef: { current: false },
    availableRoom: null,
    room: unbookableRoom,
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      specialRequests: "",
    },
    isRecoveryAttempt: false,
    isActiveFn: () => true,
    submitFn: async () => {
      submitCalls += 1;
      throw new Error("Should not submit");
    },
    onSubmittingChange: () => {},
    onFieldErrors: () => {},
    onError: (msg) => {
      blockedMsg = msg;
    },
    onSuccess: () => {},
  });
  assert.equal(blockedSubmitOk, false);
  assert.equal(submitCalls, 0);
  assert.equal(blockedMsg, ROOM_OPERATIONALLY_UNAVAILABLE_NOTICE);

  session.clear();
});

test("Stage 5B.2D Phase 2C.4: country selector default (+91), E.164 normalization, and legacy/canonical fingerprint compatibility", async () => {
  const {
    buildLegacyRawGuestBookingPayloadFingerprint,
    doGuestBookingPayloadFingerprintsMatch,
  } = await import("../src/utils/guestBooking.ts");
  const {
    AMBIGUOUS_091_PHONE_ERROR,
    DEFAULT_PHONE_COUNTRY,
    MISSING_PHONE_COUNTRY_ERROR,
    validateContactPhone,
  } = await import("../src/utils/authValidation.ts");

  assert.equal(DEFAULT_PHONE_COUNTRY, "IN");

  // 1) Guest form details renders visible country selector defaulted to India (+91)
  const detailsHtml = renderView({ step: "details" });
  assert.match(detailsHtml, /id="guest-phone-country"/);
  assert.match(detailsHtml, /India \(\+91\)/);

  // 2) Equivalent Indian formats normalize identically & pass validation
  for (const [phone, country] of [
    ["9876543210", "IN"],
    ["98765 43210", "IN"],
    ["+91 9876543210", "IN"],
    ["+919876543210", undefined],
    ["+91-98765-43210", "US"],
  ] as const) {
    const res = validateContactPhone(phone, country);
    assert.equal(res.error, null, `Expected valid for ${phone}`);
    assert.equal(res.e164, "+919876543210");
  }

  // 3) Ambiguous 091 (compact & formatted separators) & unprefixed without country rejected cleanly
  for (const ambiguousInput of [
    "0919876543210",
    "091 98765 43210",
    "091-98765-43210",
    "091 (98765) 43210",
  ] as const) {
    assert.equal(
      validateContactPhone(ambiguousInput, "IN").error,
      AMBIGUOUS_091_PHONE_ERROR,
      `Expected ambiguous 091 error with IN for ${ambiguousInput}`
    );
    assert.equal(
      validateContactPhone(ambiguousInput).error,
      AMBIGUOUS_091_PHONE_ERROR,
      `Expected ambiguous 091 error without country for ${ambiguousInput}`
    );
  }
  assert.equal(validateContactPhone("9876543210").error, MISSING_PHONE_COUNTRY_ERROR);

  // 4) International US & UK formatting validated cleanly (plus valid formatted +91)
  assert.equal(validateContactPhone("415 555 0100", "US").e164, "+14155550100");
  assert.equal(validateContactPhone("+44 20 7946 0018").e164, "+442079460018");
  assert.equal(validateContactPhone("020 7946 0958", "GB").e164, "+442079460958");
  assert.equal(validateContactPhone("+91 (98765) 43210").e164, "+919876543210");

  // 5) Canonical & legacy raw-phone v1 fingerprints match equivalent phone formatting cleanly,
  // while genuine phone/detail edits still trigger mismatch detection
  const baseInput = {
    room: SAMPLE_ROOM,
    schedule: SAMPLE_SCHEDULE,
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
      phoneCountry: "IN",
      specialRequests: "",
    },
  };
  const canonicalFp = buildGuestBookingPayloadFingerprint(baseInput);
  const legacyRawFp = buildLegacyRawGuestBookingPayloadFingerprint(baseInput);
  assert.ok(canonicalFp && legacyRawFp && canonicalFp !== legacyRawFp);

  const equivFormattedInput = {
    ...baseInput,
    guest: { ...baseInput.guest, phone: "9876543210", phoneCountry: "IN" },
  };
  assert.equal(doGuestBookingPayloadFingerprintsMatch(canonicalFp, equivFormattedInput), true);
  assert.equal(doGuestBookingPayloadFingerprintsMatch(legacyRawFp, baseInput), true);
  assert.equal(doGuestBookingPayloadFingerprintsMatch(legacyRawFp, equivFormattedInput), true);

  const editedPhoneInput = {
    ...baseInput,
    guest: { ...baseInput.guest, phone: "+91 9876543219", phoneCountry: "IN" },
  };
  assert.equal(doGuestBookingPayloadFingerprintsMatch(canonicalFp, editedPhoneInput), false);
  assert.equal(doGuestBookingPayloadFingerprintsMatch(legacyRawFp, editedPhoneInput), false);

  // 6) Generated booking payload includes explicit phone_country when supplied
  const builtPayload = buildCreatePublicBookingPayload({
    room: buildAvailableRoom(),
    schedule: SAMPLE_SCHEDULE,
    guest: equivFormattedInput.guest,
  });
  assert.equal(builtPayload.ok, true);
  if (builtPayload.ok) {
    assert.equal(builtPayload.payload.phone, "+919876543210");
    assert.equal(builtPayload.payload.phone_country, "IN");
  }
});

test("Stage 5B.2D Phase 2C.4.2: restored guest drafts default phoneCountry to India (+91) while preserving explicit international selection", async () => {
  const { resolveRestoredGuestDraft } = await import("../src/pages/GuestBookingPage.tsx");
  const { DEFAULT_PHONE_COUNTRY } = await import("../src/utils/authValidation.ts");

  // 1) Legacy draft with unprefixed Indian number and omitted/undefined phoneCountry defaults to IN
  const legacyInDraft = resolveRestoredGuestDraft(
    {
      roomId: 101,
      schedule: SAMPLE_SCHEDULE,
      draftGuestForm: {
        fullName: "Legacy Guest",
        email: "legacy@example.com",
        phone: "9876543210",
        specialRequests: "",
      },
    },
    101,
    SAMPLE_SCHEDULE
  );
  assert.ok(legacyInDraft);
  assert.equal(legacyInDraft.phoneCountry, DEFAULT_PHONE_COUNTRY);

  const legacyValidation = validateGuestBookingDetails(legacyInDraft);
  assert.equal(legacyValidation.ok, true);
  if (legacyValidation.ok) {
    assert.equal(legacyValidation.value.phone, "+919876543210");
    assert.equal(legacyValidation.value.phone_country, "IN");
  }

  // Visible country selector agrees with normalized default IN on rendered form
  const legacyRenderedHtml = renderView({ step: "details", guestForm: legacyInDraft });
  assert.match(legacyRenderedHtml, /<option value="IN" selected="">India \(\+91\)<\/option>/);

  // 2) Draft with explicit international country preserves US selection cleanly
  const intlUsDraft = resolveRestoredGuestDraft(
    {
      roomId: 101,
      schedule: SAMPLE_SCHEDULE,
      draftGuestForm: {
        fullName: "US Guest",
        email: "usguest@example.com",
        phone: "415 555 0100",
        phoneCountry: "US",
        specialRequests: "",
      },
    },
    101,
    SAMPLE_SCHEDULE
  );
  assert.ok(intlUsDraft);
  assert.equal(intlUsDraft.phoneCountry, "US");

  const intlValidation = validateGuestBookingDetails(intlUsDraft);
  assert.equal(intlValidation.ok, true);
  if (intlValidation.ok) {
    assert.equal(intlValidation.value.phone, "+14155550100");
    assert.equal(intlValidation.value.phone_country, "US");
  }

  const intlRenderedHtml = renderView({ step: "details", guestForm: intlUsDraft });
  assert.match(intlRenderedHtml, /<option value="US" selected="">United States \(\+1\)<\/option>/);

  // 3) Invalid phoneCountry on draft falls back safely to DEFAULT_PHONE_COUNTRY; mismatched route/schedule returns undefined
  const badCountryDraft = resolveRestoredGuestDraft(
    {
      roomId: 101,
      schedule: SAMPLE_SCHEDULE,
      draftGuestForm: {
        fullName: "Fallback Guest",
        email: "fallback@example.com",
        phone: "9876543210",
        phoneCountry: "ZZ",
      },
    },
    101,
    SAMPLE_SCHEDULE
  );
  assert.equal(badCountryDraft?.phoneCountry, "IN");

  assert.equal(
    resolveRestoredGuestDraft(
      {
        roomId: 101,
        schedule: SAMPLE_SCHEDULE,
        draftGuestForm: {
          fullName: "Wrong Room",
          email: "wrong@example.com",
          phone: "9876543210",
        },
      },
      102,
      SAMPLE_SCHEDULE
    ),
    undefined
  );

  assert.equal(
    resolveRestoredGuestDraft(
      {
        roomId: 101,
        schedule: { ...SAMPLE_SCHEDULE, checkOutLocal: "2027-01-15T14:00" },
        draftGuestForm: {
          fullName: "Wrong Schedule",
          email: "wrongsched@example.com",
          phone: "9876543210",
        },
      },
      101,
      SAMPLE_SCHEDULE
    ),
    undefined
  );
});
