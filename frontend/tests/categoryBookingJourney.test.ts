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
  PublicCategoryDetail,
  PublicCategoryOption,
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

const { ApiError } = await import("../src/services/api.ts");
const { fetchPublicCategories, fetchPublicCategoryDetail } = await import(
  "../src/services/publicApi.ts"
);
const { CategoryCard } = await import("../src/components/common/CategoryCard.tsx");
const { BranchCard } = await import("../src/components/common/BranchCard.tsx");
const { CategoryAvailabilityCard } = await import("../src/pages/CategoryDetailsPage.tsx");
const {
  CategoryGuestBookingPageView,
  executeCategoryBookingSubmission,
} = await import("../src/pages/CategoryGuestBookingPage.tsx");
const { GuestConfirmationPageView } = await import("../src/pages/GuestConfirmationPage.tsx");
const {
  GUEST_BOOKING_IDEMPOTENCY_KEY_PREFIX,
  buildCategoryBookingStepUrl,
  buildCategoryDetailsUrl,
  buildCreatePublicCategoryBookingPayload,
  getStoredGuestCategoryBookingIdempotencyKey,
  parseCategoryBookingSearchParams,
} = await import("../src/utils/guestBooking.ts");
const { clearInMemoryGuestBookingTokens, getGuestBookingToken } = await import(
  "../src/utils/guestTokenStorage.ts"
);
const { addPropertyHoursLocal } = await import("../src/utils/propertyTime.ts");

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

function buildCategoryOption(overrides: Partial<PublicCategoryOption> = {}): PublicCategoryOption {
  return {
    option_key: "5:ac",
    category_id: 5,
    branch_id: 1,
    name: "Standard",
    description: "Refined standard accommodation",
    is_ac: true,
    ac_label: "AC",
    hourly_rate: 600,
    full_day_rate: 3600,
    min_booking_hours: 2,
    max_occupancy: 2,
    amenities: ["Wi-Fi", "TV"],
    is_price_configured: true,
    price_status: "configured",
    available_rooms_count: 14,
    bookable_rooms_count: 14,
    is_bookable: true,
    meets_occupancy: true,
    meets_min_duration: true,
    booking_type: "hourly",
    duration_units: 3,
    unit_rate: 600,
    estimated_total: 1800,
    branch: {
      id: 1,
      name: "HotelHGrand Vanasthalipuram",
      code: "HGR-HYD-01",
      city: "Hyderabad",
    },
    ...overrides,
  };
}

function buildCategoryDetail(overrides: Partial<PublicCategoryDetail> = {}): PublicCategoryDetail {
  return {
    id: 5,
    branch_id: 1,
    name: "Standard",
    description: "Refined standard accommodation",
    max_occupancy: 2,
    min_booking_hours: 2,
    base_hourly_rate: 600,
    base_full_day_rate: 3600,
    branch: {
      id: 1,
      name: "HotelHGrand Vanasthalipuram",
      code: "HGR-HYD-01",
      address: "Plot 12, Vanasthalipuram",
      city: "Hyderabad",
      state: "Telangana",
      country: "India",
      postal_code: "500070",
      phone: "+91-40-40001001",
      email: "hyd@hotelhgrand.in",
    },
    ...overrides,
  };
}

test("Phase 2D.3: BranchCard and CategoryCard route to category experience with zero room numbers", () => {
  const realBranch = {
    ...buildCategoryDetail().branch!,
    name: "Hastinapuram",
    address: null,
    postal_code: null,
    phone: "8328441629",
    whatsapp: "8328441629",
    email: null,
    google_maps_url: "https://www.google.com/maps/place/HOTEL+H+GRAND/@17.3257908,78.5574845,17z/",
  };
  const branchHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(BranchCard, {
        branch: realBranch,
      })
    )
  );
  assert.match(branchHtml, /Hastinapuram/);
  assert.match(branchHtml, /href="tel:8328441629"/);
  assert.match(branchHtml, /href="https:\/\/wa\.me\/918328441629"/);
  assert.match(branchHtml, /href="https:\/\/www\.google\.com\/maps\/place\/HOTEL\+H\+GRAND\/@17\.3257908,78\.5574845,17z\/"/);
  assert.match(branchHtml, /Get Directions/);
  assert.match(branchHtml, /href="\/categories\?branch_id=1"/);
  assert.doesNotMatch(branchHtml, /Temporary Dev Property/);
  assert.doesNotMatch(branchHtml, /mailto:/);
  assert.doesNotMatch(branchHtml, /Explore rooms/);

  const pricedOption = buildCategoryOption();
  const cardHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CategoryCard, {
        option: pricedOption,
        availabilityChecked: true,
        bookingType: "hourly",
        checkInLocal: "2027-01-10T10:00",
        checkOutLocal: "2027-01-10T13:00",
        guestCountInput: "2",
      })
    )
  );
  assert.match(cardHtml, /Standard · AC/);
  assert.match(cardHtml, />Standard</);
  assert.match(cardHtml, />AC</);
  assert.doesNotMatch(cardHtml, /rooms? available/i);
  assert.doesNotMatch(cardHtml, /badge-success/);
  assert.doesNotMatch(cardHtml, /badge-warning/);
  assert.match(cardHtml, /600/);
  assert.match(cardHtml, /Min 2 hrs/);
  assert.match(cardHtml, /Calculated Total \(3 hrs\)/);
  assert.match(cardHtml, /1,800/);
  assert.match(cardHtml, /Book Now/);
  assert.match(cardHtml, /href="\/categories\/5\?is_ac=true/);
  assert.doesNotMatch(cardHtml, /Room 10\d/);

  // Deluxe Non-AC card keeps category and Non-AC badges without availability count badge
  const deluxeNonAcHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CategoryCard, {
        option: buildCategoryOption({
          option_key: "8:non_ac",
          category_id: 8,
          name: "Deluxe",
          is_ac: false,
          ac_label: "Non-AC",
          available_rooms_count: 20,
          bookable_rooms_count: 20,
        }),
      })
    )
  );
  assert.match(deluxeNonAcHtml, /Deluxe · Non-AC/);
  assert.match(deluxeNonAcHtml, />Deluxe</);
  assert.match(deluxeNonAcHtml, />Non-AC</);
  assert.match(deluxeNonAcHtml, /Book Now/);
  assert.doesNotMatch(deluxeNonAcHtml, /20 rooms available/i);
  assert.doesNotMatch(deluxeNonAcHtml, /rooms? available/i);
  assert.doesNotMatch(deluxeNonAcHtml, /badge-success/);
  assert.doesNotMatch(deluxeNonAcHtml, /badge-warning/);

  // Unpriced category shows "Price not configured" and disables booking
  const unpricedCardHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CategoryCard, {
        option: buildCategoryOption({
          option_key: "6:ac",
          category_id: 6,
          name: "Pending Category",
          hourly_rate: null,
          full_day_rate: null,
          unit_rate: null,
          estimated_total: null,
          is_price_configured: false,
          price_status: "not_configured",
          is_bookable: false,
        }),
      })
    )
  );
  assert.match(unpricedCardHtml, /Price not configured/);
  assert.match(unpricedCardHtml, /disabled=""/);
  assert.doesNotMatch(unpricedCardHtml, /Book Now/);
});

test("Phase 2D.3: CategoryDetailsPage shows hourly price, AC/Non-AC options, calculated total, and disables unpriced booking", () => {
  const pricedHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CategoryAvailabilityCard, {
        categoryId: 5,
        categoryName: "Standard",
        variants: [
          buildCategoryOption({ option_key: "5:ac", is_ac: true, ac_label: "AC" }),
          buildCategoryOption({ option_key: "5:non_ac", is_ac: false, ac_label: "Non-AC" }),
        ],
        selectedOption: buildCategoryOption(),
        onSelectAc: () => undefined,
        bookingType: "hourly",
        minPropertyDateTimeLocal: "2027-01-10T09:00",
        checkInLocal: "2027-01-10T10:00",
        durationInput: "3",
        guestCount: "2",
        checkInInlineError: null,
        checkingAvail: false,
        availError: null,
        verifiedOption: buildCategoryOption(),
        backToCategoriesUrl: "/categories?branch_id=1",
        onBookingTypeChange: () => undefined,
        onCheckInChange: () => undefined,
        onDurationChange: () => undefined,
        onGuestCountChange: () => undefined,
        onSubmit: () => undefined,
      })
    )
  );
  assert.match(pricedHtml, /Room classification/);
  assert.match(pricedHtml, /14 rooms available for selected slot/);
  assert.match(pricedHtml, /1,800/);
  assert.match(pricedHtml, /Continue to Guest Details/);
  assert.match(pricedHtml, /href="\/categories\/5\/book\?/);

  const unpricedHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CategoryAvailabilityCard, {
        categoryId: 6,
        categoryName: "Unpriced Suite",
        variants: [
          buildCategoryOption({
            category_id: 6,
            hourly_rate: null,
            full_day_rate: null,
            is_price_configured: false,
            is_bookable: false,
          }),
        ],
        selectedOption: buildCategoryOption({
          category_id: 6,
          hourly_rate: null,
          full_day_rate: null,
          is_price_configured: false,
          is_bookable: false,
        }),
        onSelectAc: () => undefined,
        bookingType: "hourly",
        minPropertyDateTimeLocal: "2027-01-10T09:00",
        checkInLocal: "2027-01-10T10:00",
        durationInput: "2",
        guestCount: "1",
        checkInInlineError: null,
        checkingAvail: false,
        availError: null,
        verifiedOption: null,
        backToCategoriesUrl: "/categories?branch_id=1",
        onBookingTypeChange: () => undefined,
        onCheckInChange: () => undefined,
        onDurationChange: () => undefined,
        onGuestCountChange: () => undefined,
        onSubmit: () => undefined,
      })
    )
  );
  assert.match(unpricedHtml, /Price not configured/);
  assert.doesNotMatch(unpricedHtml, /Continue to Guest Details/);
});

test("Phase 2D.3: buildCreatePublicCategoryBookingPayload submits category_id + is_ac without room_id and validates IST + E.164 phone", () => {
  const futureDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const yyyy = futureDate.getUTCFullYear();
  const mm = String(futureDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(futureDate.getUTCDate()).padStart(2, "0");
  const checkInLocal = `${yyyy}-${mm}-${dd}T10:00`;
  const checkOutLocal = addPropertyHoursLocal(checkInLocal, 3);
  assert.equal(checkOutLocal, `${yyyy}-${mm}-${dd}T13:00`);

  const built = buildCreatePublicCategoryBookingPayload({
    option: buildCategoryOption(),
    schedule: {
      bookingType: "hourly",
      checkInLocal,
      checkOutLocal,
      guestCountInput: "2",
      minBookingHours: 2,
      maxOccupancy: 2,
    },
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "9876543210",
      phoneCountry: "IN",
      specialRequests: "Late afternoon arrival",
    },
  });
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.equal(built.payload.branch_id, 1);
    assert.equal(built.payload.category_id, 5);
    assert.equal(built.payload.is_ac, true);
    assert.equal(built.payload.room_id, undefined);
    assert.equal(built.payload.phone, "+919876543210");
  }

  // Ambiguous 091 rejected
  const bad091 = buildCreatePublicCategoryBookingPayload({
    option: buildCategoryOption(),
    schedule: {
      bookingType: "hourly",
      checkInLocal,
      checkOutLocal,
      guestCountInput: "1",
    },
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "091 98765 43210",
      phoneCountry: "IN",
    },
  });
  assert.equal(bad091.ok, false);

  // Unpriced rejected
  const unpriced = buildCreatePublicCategoryBookingPayload({
    option: buildCategoryOption({
      hourly_rate: null,
      unit_rate: null,
      estimated_total: null,
      is_price_configured: false,
      is_bookable: false,
    }),
    schedule: {
      bookingType: "hourly",
      checkInLocal,
      checkOutLocal,
      guestCountInput: "1",
    },
    guest: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "9876543210",
      phoneCountry: "IN",
    },
  });
  assert.equal(unpriced.ok, false);

  // URL roundtrip helper
  const url = buildCategoryBookingStepUrl(5, {
    isAc: false,
    bookingType: "hourly",
    checkInLocal,
    checkOutLocal,
    guestCountInput: "2",
  });
  assert.match(url, /^\/categories\/5\/book\?/);
  const parsed = parseCategoryBookingSearchParams(url.split("?")[1] ?? "");
  assert.equal(parsed?.isAc, false);
  assert.equal(buildCategoryDetailsUrl(5, { isAc: true }), "/categories/5?is_ac=true");
});

test("Phase 2D.3: CategoryGuestBookingPageView & executeCategoryBookingSubmission handle review, idempotent recovery, and zero public room numbers", async () => {
  const { session } = installMockStorage();
  clearInMemoryGuestBookingTokens();

  const futureDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const yyyy = futureDate.getUTCFullYear();
  const mm = String(futureDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(futureDate.getUTCDate()).padStart(2, "0");
  const checkInLocal = `${yyyy}-${mm}-${dd}T10:00`;
  const checkOutLocal = `${yyyy}-${mm}-${dd}T13:00`;

  const selection = {
    isAc: true,
    bookingType: "hourly" as const,
    checkInLocal,
    checkOutLocal,
    guestCountInput: "2",
  };
  const option = buildCategoryOption();
  const detail = buildCategoryDetail();

  const reviewHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CategoryGuestBookingPageView, {
        categoryId: 5,
        categoryDetailsUrl: "/categories/5?is_ac=true",
        backToCategoriesUrl: "/categories?branch_id=1",
        loading: false,
        loadError: null,
        selection,
        availabilityValidation: {
          ok: true,
          checkInIso: `${yyyy}-${mm}-${dd}T04:30:00.000Z`,
          checkOutIso: `${yyyy}-${mm}-${dd}T07:30:00.000Z`,
          guestCount: 2,
          durationUnits: 3,
        },
        category: detail,
        selectedOption: option,
        step: "review",
        guestForm: {
          fullName: "Asha Rao",
          email: "asha@example.com",
          phone: "9876543210",
          phoneCountry: "IN",
          specialRequests: "Early check-in if ready",
        },
        fieldErrors: {},
        submitError: null,
        submitting: false,
        onGuestFieldChange: () => undefined,
        onProceedToReview: () => undefined,
        onBackToDetails: () => undefined,
        onConfirmBooking: () => undefined,
      })
    )
  );
  assert.match(reviewHtml, /Review Reservation Summary/);
  assert.match(reviewHtml, /Standard · AC/);
  assert.match(reviewHtml, /Automatic room allocation within category/);
  assert.match(reviewHtml, /1,800/);
  assert.doesNotMatch(reviewHtml, /Room 10\d/);

  // Submit -> network drop preserves non-PII UUID idempotency key -> replay succeeds -> navigates confirmation
  const submittingRef = { current: false };
  const abortRef = { current: null as AbortController | null };
  const idempotencyKeyRef = { current: null as string | null };
  const expectedFpRef = { current: null as string | null };
  let recoveryMode = false;
  let navigatedUrl = "";
  let calls = 0;

  const mockGuestBooking: GuestBooking = {
    id: 91,
    booking_reference: "HGR-CAT91",
    branch_id: 1,
    room_id: 101,
    booking_type: "hourly",
    booking_source: "online",
    status: "confirmed",
    check_in_at: `${yyyy}-${mm}-${dd}T04:30:00+00:00`,
    check_out_at: `${yyyy}-${mm}-${dd}T07:30:00+00:00`,
    actual_check_in_at: null,
    actual_check_out_at: null,
    guest_count: 2,
    duration_units: 3,
    unit_rate: 600,
    total_amount: 1800,
    currency: "INR",
    payment_status: "unpaid",
    paid_amount: 0,
    refunded_amount: 0,
    outstanding_balance: 1800,
    special_requests: "Early check-in if ready",
    cancellation_reason: null,
    created_at: null,
    updated_at: null,
    guest: {
      full_name: "Asha Rao",
      email: "asha@example.com",
      phone: "+919876543210",
    },
    branch: detail.branch!,
    room: {
      id: 101,
      room_number: "101",
      floor: 1,
      is_ac: true,
      amenities: ["Wi-Fi"],
      category_id: 5,
      category_name: "Standard",
    },
  };

  await executeCategoryBookingSubmission({
    categoryId: 5,
    selection,
    selectedOption: option,
    guestForm: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "9876543210",
      phoneCountry: "IN",
      specialRequests: "Early check-in if ready",
    },
    submittingRef,
    abortRef,
    idempotencyKeyRef,
    expectedPayloadFingerprintRef: expectedFpRef,
    onSubmittingChange: () => undefined,
    onSubmitErrorChange: () => undefined,
    onFieldErrorsChange: () => undefined,
    onRecoveryModeChange: (v) => {
      recoveryMode = v;
    },
    onSubmitted: () => undefined,
    createBookingFn: async () => {
      calls += 1;
      throw new ApiError(0, "network_error", "Connection dropped");
    },
  });

  assert.equal(recoveryMode, true);
  const persistedKey = getStoredGuestCategoryBookingIdempotencyKey(5, selection);
  assert.ok(persistedKey);
  const dumpedSession = Array.from({ length: session.length }, (_, i) => {
    const k = session.key(i)!;
    return `${k}=${session.getItem(k)}`;
  }).join("\n");
  assert.match(dumpedSession, new RegExp(GUEST_BOOKING_IDEMPOTENCY_KEY_PREFIX));
  assert.equal(dumpedSession.includes("Asha Rao"), false);
  assert.equal(dumpedSession.includes("9876543210"), false);

  await executeCategoryBookingSubmission({
    categoryId: 5,
    selection,
    selectedOption: option,
    guestForm: {
      fullName: "Asha Rao",
      email: "asha@example.com",
      phone: "9876543210",
      phoneCountry: "IN",
      specialRequests: "Early check-in if ready",
    },
    allowRecoveryReplay: true,
    submittingRef,
    abortRef,
    idempotencyKeyRef,
    expectedPayloadFingerprintRef: expectedFpRef,
    onSubmittingChange: () => undefined,
    onSubmitErrorChange: () => undefined,
    onFieldErrorsChange: () => undefined,
    onRecoveryModeChange: (v) => {
      recoveryMode = v;
    },
    onSubmitted: () => undefined,
    onNavigateConfirmation: (booking) => {
      const targetSegment = booking.payment_status === "paid" ? "confirmation" : "payment";
      navigatedUrl = `/bookings/${booking.booking_reference}/${targetSegment}`;
    },
    createBookingFn: async (_payload, opts) => {
      calls += 1;
      assert.equal(
        opts && "idempotencyKey" in opts ? opts.idempotencyKey : undefined,
        persistedKey
      );
      return {
        message: "Booking confirmed successfully.",
        booking: mockGuestBooking,
        guest_token: "tok-cat91",
        guest_token_expires_at: "2028-01-01T00:00:00+00:00",
        idempotent_replay: true,
      };
    },
  });

  assert.equal(calls, 2);
  assert.equal(navigatedUrl, "/bookings/HGR-CAT91/payment");
  assert.equal(recoveryMode, false);
  assert.equal(getStoredGuestCategoryBookingIdempotencyKey(5, selection), null);
  assert.equal(getGuestBookingToken("HGR-CAT91")?.token, "tok-cat91");

  // Confirmation view renders category + AC/Non-AC without physical room number 101 once paid
  const confHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(GuestConfirmationPageView, {
        bookingReference: "HGR-CAT91",
        loading: false,
        loadError: null,
        tokenMissing: false,
        booking: {
          ...mockGuestBooking,
          payment_status: "paid",
          paid_amount: 1800,
          outstanding_balance: 0,
        },
        onRetryLoad: () => undefined,
      })
    )
  );
  assert.match(confHtml, /HGR-CAT91/);
  assert.match(confHtml, /Booking Confirmed &amp; Paid/);
  assert.match(confHtml, /Standard/);
  assert.match(confHtml, /Air Conditioned \(AC\)/);
  assert.doesNotMatch(confHtml, /Room 101/);

  clearInMemoryGuestBookingTokens();
});

test("Phase 2D.3: publicApi calls /public/categories and /public/categories/:id and App keeps staff routes intact", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  globalThis.fetch = (async (input: URL | RequestInfo) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    requestedUrls.push(url);
    return new Response(
      JSON.stringify({
        branch_id: 1,
        booking_type: "hourly",
        check_in_at: null,
        check_out_at: null,
        availability_checked: false,
        categories: [buildCategoryOption()],
        category: buildCategoryDetail(),
        variants: [buildCategoryOption()],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    await fetchPublicCategories({ branch_id: 1, is_ac: true });
    await fetchPublicCategoryDetail(5, { is_ac: true, booking_type: "hourly", guest_count: 2 });
    assert.match(requestedUrls[0], /\/api\/public\/categories\?.*branch_id=1.*is_ac=true/);
    assert.match(requestedUrls[1], /\/api\/public\/categories\/5\?.*is_ac=true.*booking_type=hourly.*guest_count=2/);
  } finally {
    globalThis.fetch = originalFetch;
  }

  const appSrc = fs.readFileSync(path.join(SRC_ROOT, "App.tsx"), "utf8");
  assert.match(appSrc, /path="\/categories"/);
  assert.match(appSrc, /path="\/categories\/:categoryId"/);
  assert.match(appSrc, /path="\/categories\/:categoryId\/book"/);
  assert.match(appSrc, /path="\/manage\/operations"/);
  assert.match(appSrc, /path="\/manage\/rooms"/);
  assert.doesNotMatch(appSrc, /<RoomDetailsPage/);
  assert.doesNotMatch(appSrc, /<RoomsPage/);
});

test("CategoryCard strips placeholder dev description when package pricing is configured and shows Book Now", () => {
  const pkgOption = buildCategoryOption({
    option_key: "6:non_ac",
    category_id: 6,
    is_ac: false,
    ac_label: "Non-AC",
    description: "Temporary development room category (pricing not configured).",
    hourly_rate: null,
    full_day_rate: null,
    pricing_mode: "package",
    is_price_configured: true,
    pricing_packages: [
      {
        id: 101,
        branch_id: 2,
        category_id: 6,
        is_ac: false,
        duration_hours: 1,
        package_price: 999,
        included_occupancy: 2,
        max_occupancy: 4,
        extra_person_fee: 300,
        weekday: null,
        is_special: false,
        special_name: null,
        special_inclusions: null,
      },
      {
        id: 102,
        branch_id: 2,
        category_id: 6,
        is_ac: false,
        duration_hours: 2,
        package_price: 599,
        included_occupancy: 2,
        max_occupancy: 4,
        extra_person_fee: 300,
        weekday: null,
        is_special: false,
        special_name: null,
        special_inclusions: null,
      },
    ],
  });
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CategoryCard, { option: pkgOption })
    )
  );
  assert.doesNotMatch(html, /Temporary development room category/);
  assert.doesNotMatch(html, /pricing not configured/i);
  assert.match(html, /999/);
  assert.match(html, /599/);
  assert.match(html, /Book Now/);

  const globalCss = fs.readFileSync(path.join(SRC_ROOT, "styles/global.css"), "utf8");
  assert.match(globalCss, /\.card\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/s);
  assert.match(globalCss, /\.room-card-body\s*\{[^}]*flex:\s*1 1 auto;/s);
  assert.doesNotMatch(globalCss, /\.room-card-body\s*\{[^}]*height:\s*100%;/s);
  assert.match(globalCss, /\.branch-card-body\s*\{[^}]*flex:\s*1 1 auto;/s);
});
