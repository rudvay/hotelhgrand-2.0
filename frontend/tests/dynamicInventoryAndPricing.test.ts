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
  PublicPricingPackage,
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

const PKG_4H: PublicPricingPackage = {
  id: 101,
  duration_hours: 4,
  package_price: 1300,
  included_occupancy: 2,
  max_occupancy: 3,
  extra_person_fee: 250,
  extra_person_count: 1,
  extra_person_fee_total: 250,
  calculated_total: 1550,
  weekday: 0,
  is_special: true,
  special_name: "Monday Welcome Offer",
  special_inclusions: "Complimentary evening tea",
  valid_from: null,
  valid_until: null,
};

const PKG_OPTION: PublicCategoryOption = {
  option_key: "1:ac",
  category_id: 1,
  branch_id: 1,
  name: "Standard",
  description: "Comfortable AC accommodation.",
  is_ac: true,
  ac_label: "AC",
  pricing_mode: "package",
  pricing_packages: [
    {
      ...PKG_4H,
      id: 100,
      duration_hours: 2,
      package_price: 800,
      is_special: false,
      special_name: null,
      special_inclusions: null,
      extra_person_count: 0,
      extra_person_fee_total: 0,
      calculated_total: 800,
    },
    PKG_4H,
  ],
  matched_package: PKG_4H,
  hourly_rate: null,
  full_day_rate: null,
  min_booking_hours: 2,
  max_occupancy: 3,
  amenities: ["WiFi", "Air Conditioning"],
  is_price_configured: true,
  price_status: "configured",
  available_rooms_count: 5,
  bookable_rooms_count: 5,
  is_bookable: true,
  meets_occupancy: true,
  meets_min_duration: true,
  booking_type: "hourly",
  duration_units: 4,
  unit_rate: 1300,
  estimated_total: 1550,
  branch: { id: 1, name: "Hastinapuram", code: "HGR-HST", city: "Hyderabad" },
};

test("Phase 2D.4: package helper calculates non-multiplied fixed package total + extra person fee", async () => {
  const {
    computePackageBreakdownPreview,
    isPublicCategoryOptionBookableWithPricing,
  } = await import("../src/utils/availability.ts");

  assert.equal(isPublicCategoryOptionBookableWithPricing(PKG_OPTION, "hourly"), true);

  const twoGuests = computePackageBreakdownPreview(PKG_4H, 2);
  assert.deepEqual(twoGuests, {
    basePackagePrice: 1300,
    extraPersonCount: 0,
    extraPersonFeeTotal: 0,
    totalAmount: 1300,
  });

  const threeGuests = computePackageBreakdownPreview(PKG_4H, 3);
  assert.deepEqual(threeGuests, {
    basePackagePrice: 1300,
    extraPersonCount: 1,
    extraPersonFeeTotal: 250,
    totalAmount: 1550,
  });

  const unpricedOption: PublicCategoryOption = {
    ...PKG_OPTION,
    is_price_configured: false,
    is_bookable: false,
    pricing_packages: [],
    matched_package: null,
    unit_rate: null,
    estimated_total: null,
  };
  assert.equal(isPublicCategoryOptionBookableWithPricing(unpricedOption, "hourly"), false);
});

test("Phase 2D.4: CategoryCard & CategoryDetailsPricingGrid show duration packages without hourly multiplication or room numbers", async () => {
  const { CategoryCard } = await import("../src/components/common/CategoryCard.tsx");
  const { CategoryDetailsPricingGrid } = await import("../src/pages/CategoryDetailsPage.tsx");

  const cardHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CategoryCard, {
        option: PKG_OPTION,
        availabilityChecked: true,
        bookingType: "hourly",
      })
    )
  );
  assert.match(cardHtml, /4h/);
  assert.match(cardHtml, /1,300/);
  assert.match(cardHtml, /1,550/);
  assert.match(cardHtml, /Monday Welcome Offer/);
  assert.doesNotMatch(cardHtml, /room_number|Room 101/i);

  const detailCat: PublicCategoryDetail = {
    id: 1,
    branch_id: 1,
    name: "Standard",
    description: null,
    max_occupancy: 3,
    min_booking_hours: 2,
    base_hourly_rate: null,
    base_full_day_rate: null,
  };
  const gridHtml = renderToStaticMarkup(
    React.createElement(CategoryDetailsPricingGrid, {
      category: detailCat,
      option: PKG_OPTION,
    })
  );
  assert.match(gridHtml, /4 Hours Package/);
  assert.match(gridHtml, /Complimentary evening tea/);
  assert.match(gridHtml, /Extra person:/);
});

test("Phase 2D.4: Confirmation view displays fixed package + extra person breakdown cleanly", async () => {
  const { GuestConfirmationPageView } = await import("../src/pages/GuestConfirmationPage.tsx");

  const booking: GuestBooking = {
    id: 10,
    booking_reference: "HGR-PKG123456",
    branch_id: 1,
    room_id: 1,
    booking_type: "hourly",
    booking_source: "online",
    status: "confirmed",
    check_in_at: "2027-01-11T05:30:00+00:00",
    check_out_at: "2027-01-11T09:30:00+00:00",
    actual_check_in_at: null,
    actual_check_out_at: null,
    guest_count: 3,
    duration_units: 4,
    unit_rate: 1300,
    total_amount: 1550,
    pricing_mode: "package",
    base_package_price: 1300,
    extra_person_count: 1,
    extra_person_fee_total: 250,
    pricing_snapshot: { special_name: "Monday Welcome Offer" },
    currency: "INR",
    payment_status: "unpaid",
    paid_amount: 0,
    refunded_amount: 0,
    outstanding_balance: 1550,
    special_requests: null,
    cancellation_reason: null,
    created_at: "2027-01-01T00:00:00+00:00",
    updated_at: "2027-01-01T00:00:00+00:00",
    guest: { full_name: "Asha Rao", email: "asha@example.com", phone: "+919876543211" },
    branch: {
      id: 1,
      name: "Hastinapuram",
      code: "HGR-HST",
      address: null,
      city: "Hyderabad",
      state: null,
      country: "India",
      postal_code: null,
      phone: "8328441629",
      whatsapp: "8328441629",
      google_maps_url: null,
      email: null,
    },
    room: {
      id: 1,
      room_number: "H101",
      floor: 1,
      is_ac: true,
      amenities: ["WiFi"],
      category_id: 1,
      category_name: "Standard",
    },
  };

  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(GuestConfirmationPageView, {
        bookingReference: booking.booking_reference,
        loading: false,
        loadError: null,
        tokenMissing: false,
        booking,
        tokenSaved: true,
        onRetryLoad: () => {},
      })
    )
  );
  assert.match(html, /1,550/);
  assert.match(html, /Package \(4 hrs\):/);
  assert.match(html, /Extra guests \(1\):/);
  assert.doesNotMatch(html, /\/ hr/);
  assert.doesNotMatch(html, /H101/);
});

test("Phase 2D.4: Staff pricing management permissions and weekday labels", async () => {
  const {
    canManageBranchPricing,
    formatPricingWeekdayLabel,
  } = await import("../src/components/inventory/BranchPricingSection.tsx");

  assert.equal(canManageBranchPricing("owner"), true);
  assert.equal(canManageBranchPricing("branch_manager"), false);
  assert.equal(canManageBranchPricing("customer"), false);
  assert.equal(formatPricingWeekdayLabel(0), "Monday");
  assert.equal(formatPricingWeekdayLabel(3), "Thursday");
  assert.equal(formatPricingWeekdayLabel(null), "All Days");

  const roomMgmtSource = fs.readFileSync(
    path.resolve(SRC_ROOT, "pages/RoomManagementPage.tsx"),
    "utf8"
  );
  assert.match(roomMgmtSource, /fetchRoomInventorySummary/);
  assert.match(roomMgmtSource, /BranchPricingSection/);
  assert.doesNotMatch(roomMgmtSource, /20 AC|20 Non-AC/);
});

test("Phase 2D.5: IST weekday offer selection and Standard vs Offer display across UI views", async () => {
  const {
    findMatchingPricingPackage,
    computePackageBreakdownPreview,
    validateAvailabilityInput,
  } = await import("../src/utils/availability.ts");
  const { getPropertyWeekday } = await import("../src/utils/propertyTime.ts");
  const { CategoryDetailsPricingGrid } = await import("../src/pages/CategoryDetailsPage.tsx");
  const { GuestConfirmationPageView } = await import("../src/pages/GuestConfirmationPage.tsx");

  // Occupancy <= 4 allowed, 5 rejected cleanly on frontend as well
  const occValid4 = validateAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2027-01-14T14:00",
    checkOutLocal: "2027-01-14T16:00",
    guestCountInput: "4",
    maxOccupancy: 4,
  });
  assert.equal(occValid4.ok, true);
  const occInvalid5 = validateAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2027-01-14T14:00",
    checkOutLocal: "2027-01-14T16:00",
    guestCountInput: "5",
    maxOccupancy: 4,
  });
  assert.equal(occInvalid5.ok, false);

  // 2027-01-10T18:30:00Z is 2027-01-11 00:00 IST (Monday = 0); 18:29Z is Sunday (6).
  assert.equal(getPropertyWeekday("2027-01-10T18:30:00Z"), 0);
  assert.equal(getPropertyWeekday("2027-01-10T18:29:00Z"), 6);

  const nonAcOption: PublicCategoryOption = {
    option_key: "5:non_ac",
    category_id: 5,
    branch_id: 1,
    name: "Standard",
    description: null,
    is_ac: false,
    ac_label: "Non-AC",
    pricing_mode: "package",
    pricing_packages: [
      {
        id: 1,
        duration_hours: 1,
        package_price: 999,
        standard_package_price: 999,
        discount_amount: 0,
        included_occupancy: 2,
        max_occupancy: null,
        extra_person_fee: 300,
        extra_person_count: 0,
        extra_person_fee_total: 0,
        calculated_total: 999,
        weekday: null,
        is_special: false,
        special_name: null,
        special_inclusions: null,
        valid_from: null,
        valid_until: null,
      },
      {
        id: 2,
        duration_hours: 2,
        package_price: 599,
        standard_package_price: 599,
        discount_amount: 0,
        included_occupancy: 2,
        max_occupancy: null,
        extra_person_fee: 300,
        extra_person_count: 0,
        extra_person_fee_total: 0,
        calculated_total: 599,
        weekday: null,
        is_special: false,
        special_name: null,
        special_inclusions: null,
        valid_from: null,
        valid_until: null,
      },
    ],
    weekday_offers: [
      {
        id: 7,
        duration_hours: 1,
        package_price: 99,
        standard_package_price: 999,
        discount_amount: 900,
        included_occupancy: 2,
        max_occupancy: null,
        extra_person_fee: 300,
        extra_person_count: 0,
        extra_person_fee_total: 0,
        calculated_total: 99,
        weekday: 0,
        is_special: true,
        special_name: "Monday 1-Hour Non-AC Offer",
        special_inclusions: null,
        valid_from: null,
        valid_until: null,
      },
      {
        id: 8,
        duration_hours: 2,
        package_price: 299,
        standard_package_price: 599,
        discount_amount: 300,
        included_occupancy: 2,
        max_occupancy: null,
        extra_person_fee: 300,
        extra_person_count: 0,
        extra_person_fee_total: 0,
        calculated_total: 299,
        weekday: 3,
        is_special: true,
        special_name: "Thursday 2-Hour Non-AC Offer",
        special_inclusions: "Includes chicken biryani and a cool drink",
        valid_from: null,
        valid_until: null,
      },
    ],
    matched_package: null,
    hourly_rate: null,
    full_day_rate: null,
    min_booking_hours: 1,
    max_occupancy: 2,
    amenities: [],
    is_price_configured: true,
    price_status: "configured",
    available_rooms_count: 20,
    bookable_rooms_count: 20,
    is_bookable: true,
    meets_occupancy: true,
    meets_min_duration: true,
    booking_type: null,
    duration_units: null,
    unit_rate: 599,
    estimated_total: null,
  };

  // Monday IST 1h -> ₹99 offer; Tuesday IST 1h -> Standard ₹999
  const monPkg = findMatchingPricingPackage(nonAcOption, 1, "2027-01-11T10:00");
  assert.equal(monPkg?.package_price, 99);
  assert.equal(monPkg?.standard_package_price, 999);
  const tuePkg = findMatchingPricingPackage(nonAcOption, 1, "2027-01-12T10:00");
  assert.equal(tuePkg?.package_price, 999);

  // Thursday IST 2h -> ₹299 + chicken biryani + cool drink; with 3 guests -> +₹300 = ₹599 total
  const thuPkg = findMatchingPricingPackage(nonAcOption, 2, "2027-01-14T14:00");
  assert.equal(thuPkg?.package_price, 299);
  assert.equal(computePackageBreakdownPreview(thuPkg, 3)?.totalAmount, 599);

  const detailCat: PublicCategoryDetail = {
    id: 5,
    branch_id: 1,
    name: "Standard",
    description: null,
    max_occupancy: 2,
    min_booking_hours: 1,
    base_hourly_rate: null,
    base_full_day_rate: null,
  };
  const gridHtml = renderToStaticMarkup(
    React.createElement(CategoryDetailsPricingGrid, {
      category: detailCat,
      option: nonAcOption,
    })
  );
  assert.match(gridHtml, /Weekday Specials \(Non-AC Only/);
  assert.match(gridHtml, /Includes chicken biryani and a cool drink/);
  assert.match(gridHtml, /Extra person:/);

  const booking: GuestBooking = {
    id: 22,
    booking_reference: "HGR-THU299123",
    branch_id: 1,
    room_id: 1,
    booking_type: "hourly",
    booking_source: "online",
    status: "confirmed",
    check_in_at: "2027-01-14T08:30:00+00:00",
    check_out_at: "2027-01-14T10:30:00+00:00",
    actual_check_in_at: null,
    actual_check_out_at: null,
    guest_count: 3,
    duration_units: 2,
    unit_rate: 299,
    total_amount: 599,
    pricing_mode: "package",
    base_package_price: 299,
    extra_person_count: 1,
    extra_person_fee_total: 300,
    pricing_snapshot: {
      standard_package_price: 599,
      package_price: 299,
      is_special: true,
      special_name: "Thursday 2-Hour Non-AC Offer",
      special_inclusions: "Includes chicken biryani and a cool drink",
    },
    currency: "INR",
    payment_status: "unpaid",
    paid_amount: 0,
    refunded_amount: 0,
    outstanding_balance: 599,
    special_requests: null,
    cancellation_reason: null,
    created_at: "2027-01-01T00:00:00+00:00",
    updated_at: "2027-01-01T00:00:00+00:00",
    guest: { full_name: "Ravi Kumar", email: "ravi@example.com", phone: "+919876543210" },
  };
  const confHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(GuestConfirmationPageView, {
        bookingReference: booking.booking_reference,
        loading: false,
        loadError: null,
        tokenMissing: false,
        booking,
        tokenSaved: true,
        onRetryLoad: () => {},
      })
    )
  );
  assert.match(confHtml, /Standard:.*599/);
  assert.match(confHtml, /Thursday 2-Hour Non-AC Offer:.*299/);
  assert.match(confHtml, /Extra guests \(1\):.*300/);
  assert.match(confHtml, /Includes chicken biryani and a cool drink/);

  // Recovery mode payload builder works cleanly in package pricing mode when hourly_rate is null
  const { buildCreatePublicCategoryBookingPayload } = await import("../src/utils/guestBooking.ts");
  const recoveryPayload = buildCreatePublicCategoryBookingPayload({
    option: {
      ...nonAcOption,
      available_rooms_count: 0,
      bookable_rooms_count: 0,
      is_bookable: false,
      estimated_total: null,
      matched_package: nonAcOption.weekday_offers?.[1] ?? null,
    },
    schedule: {
      bookingType: "hourly",
      checkInLocal: "2027-01-14T14:00",
      checkOutLocal: "2027-01-14T16:00",
      guestCountInput: "2",
    },
    guest: {
      fullName: "Recovery Guest",
      email: "recovery@example.test",
      phone: "9876543210",
      phoneCountry: "IN",
      specialRequests: "",
    },
    allowRecoveryWithoutEstimate: true,
  });
  assert.equal(recoveryPayload.ok, true);
});
