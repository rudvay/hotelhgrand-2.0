import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type {
  AuthUser,
  CustomerSummary,
  PublicAvailabilityResponse,
  PublicAvailableRoom,
  PublicBranch,
  RoomCategory,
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

const {
  STAFF_BOOKING_ESTIMATE_DISCLOSURE,
  STAFF_BOOKING_PENDING_DISCLOSURE,
  STAFF_BOOKING_WALKIN_NO_PASSWORD_NOTE,
  StaffBookingCreateModalView,
  applyStaffBookingCreateFieldChange,
  buildAvailabilityCriteriaKey,
  createDefaultStaffScheduleLocal,
  createInitialStaffBookingCreateFormState,
  createInitialWalkInFormState,
  evaluateStaffBookingCreateForm,
  invalidateStaffBookingAvailabilitySelection,
  isAvailabilityCriterionField,
  resolveEffectiveStaffBookingBranchId,
} = await import("../src/components/operations/StaffBookingCreateModal.tsx");

function collectElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
  acc: Array<React.ReactElement<Record<string, unknown>>> = []
): Array<React.ReactElement<Record<string, unknown>>> {
  if (!node || typeof node === "boolean" || typeof node === "string" || typeof node === "number") {
    return acc;
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElements(child, predicate, acc);
    }
    return acc;
  }
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<Record<string, unknown>>;
    if (predicate(el)) {
      acc.push(el);
    }
    collectElements(el.props.children as React.ReactNode, predicate, acc);
  }
  return acc;
}

const SAMPLE_BRANCHES: PublicBranch[] = [
  {
    id: 1,
    name: "HotelHGrand Hyderabad",
    code: "HGR-HYD-01",
    address: "Banjara Hills",
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: "500034",
    phone: "+91-40-40001001",
    email: "hyd@hotelhgrand.in",
  },
  {
    id: 2,
    name: "HotelHGrand Bengaluru",
    code: "HGR-BLR-01",
    address: "Indiranagar",
    city: "Bengaluru",
    state: "Karnataka",
    country: "India",
    postal_code: "560038",
    phone: "+91-80-40002002",
    email: "blr@hotelhgrand.in",
  },
];

const SAMPLE_CATEGORIES: RoomCategory[] = [
  {
    id: 10,
    branch_id: 1,
    name: "Deluxe Suite",
    description: "Spacious suite",
    base_hourly_rate: 800,
    base_full_day_rate: 4500,
    max_occupancy: 3,
    min_booking_hours: 2,
    is_active: true,
    created_at: null,
    updated_at: null,
  },
];

const SAMPLE_CUSTOMER: CustomerSummary = {
  id: 42,
  full_name: "Ananya Sharma",
  email: "ananya@example.com",
  phone: "+91-9876500001",
  is_active: true,
  created_at: "2026-12-01T08:00:00Z",
};

const SAMPLE_AVAILABLE_ROOM: PublicAvailableRoom = {
  id: 105,
  branch_id: 1,
  category_id: 10,
  room_number: "105",
  floor: 1,
  is_ac: true,
  amenities: ["Wi-Fi", "Desk"],
  effective_hourly_rate: 800,
  effective_full_day_rate: 4500,
  effective_min_booking_hours: 2,
  effective_max_occupancy: 3,
  booking_type: "hourly",
  duration_units: 3,
  unit_rate: 800,
  estimated_total: 2400,
  category: {
    id: 10,
    name: "Deluxe Suite",
    description: "Spacious suite",
    max_occupancy: 3,
    min_booking_hours: 2,
    base_hourly_rate: 800,
    base_full_day_rate: 4500,
  },
};

const SAMPLE_AVAIL_RESPONSE: PublicAvailabilityResponse = {
  check_in_at: "2026-12-05T04:30:00Z",
  check_out_at: "2026-12-05T07:30:00Z",
  branch_id: 1,
  booking_type: "hourly",
  available_count: 1,
  available_rooms: [SAMPLE_AVAILABLE_ROOM],
};

const OWNER_SCOPE = {
  role: "owner" as const,
  isOwner: true,
  isBranchManager: false,
  canSelectBranch: true,
  effectiveBranchId: null as number | null,
  missingAssignedBranch: false,
};

const HYD_MANAGER_SCOPE = {
  role: "branch_manager" as const,
  isOwner: false,
  isBranchManager: true,
  canSelectBranch: false,
  effectiveBranchId: 1,
  missingAssignedBranch: false,
};

const HYD_MANAGER_USER: AuthUser = {
  id: 7,
  full_name: "HYD Front Desk Manager",
  email: "hyd.mgr@hotelhgrand.in",
  phone: null,
  role: "branch_manager",
  branch_id: 1,
  is_active: true,
  created_at: null,
  branch: {
    id: 1,
    code: "HGR-HYD-01",
    name: "HotelHGrand Hyderabad",
    city: "Hyderabad",
  },
};

test("createDefaultStaffScheduleLocal and createInitialStaffBookingCreateFormState enforce IST defaults and branch role scoping", () => {
  // 2026-12-05T04:10:00Z = 09:40 IST -> next hour = 10:00 IST, +2h = 12:00 IST
  const refMs = Date.parse("2026-12-05T04:10:00Z");
  const schedule = createDefaultStaffScheduleLocal(refMs);
  assert.equal(schedule.checkInLocal, "2026-12-05T10:00");
  assert.equal(schedule.checkOutLocal, "2026-12-05T12:00");

  const mgrInit = createInitialStaffBookingCreateFormState(HYD_MANAGER_SCOPE, SAMPLE_BRANCHES, refMs);
  assert.equal(mgrInit.branchId, "1");
  assert.equal(mgrInit.bookingSource, "walk_in");
  assert.equal(mgrInit.bookingType, "hourly");

  const ownerUnselectedInit = createInitialStaffBookingCreateFormState(
    OWNER_SCOPE,
    SAMPLE_BRANCHES,
    refMs
  );
  assert.equal(ownerUnselectedInit.branchId, "");

  const ownerScopedInit = createInitialStaffBookingCreateFormState(
    { ...OWNER_SCOPE, effectiveBranchId: 2 },
    SAMPLE_BRANCHES,
    refMs
  );
  assert.equal(ownerScopedInit.branchId, "2");
});

test("StaffBookingCreateModalView handles customer search results, passwordless walk-in onboarding, invalid customer input, and duplicate lock", () => {
  const baseForm = {
    ...createInitialStaffBookingCreateFormState(HYD_MANAGER_SCOPE, SAMPLE_BRANCHES),
    checkInLocal: "2026-12-05T10:00",
    checkOutLocal: "2026-12-05T13:00",
  };
  const badWalkIn = {
    fullName: "  ",
    email: "invalid-email",
    phone: "123",
  };

  const evalBad = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: baseForm,
    selectedCustomer: null,
    customerSearchQuery: "ananya",
    walkInForm: badWalkIn,
    availabilityResult: null,
    availabilityChecking: false,
    availabilityError: null,
  });

  const selectedIds: number[] = [];
  let walkInCreatedTriggered = false;

  const tree = StaffBookingCreateModalView({
    isOpen: true,
    scope: HYD_MANAGER_SCOPE,
    user: HYD_MANAGER_USER,
    branches: SAMPLE_BRANCHES,
    form: baseForm,
    evaluation: evalBad,
    selectedCustomer: null,
    customerSearchQuery: "ananya",
    customerResults: [SAMPLE_CUSTOMER],
    customerPaginationTotal: 1,
    customerSearching: false,
    customerSearchApiError: null,
    walkInOpen: true,
    walkInForm: badWalkIn,
    walkInShowValidation: true,
    walkInSubmitting: true,
    walkInError: "An account with this email already exists.",
    availableCategories: SAMPLE_CATEGORIES,
    categoriesLoading: false,
    categoriesError: null,
    availabilityChecking: false,
    availabilityError: null,
    availabilityResult: null,
    showValidationErrors: true,
    onClose: () => {},
    onSubmit: () => {},
    onFieldChange: () => {},
    onCustomerSearchQueryChange: () => {},
    onSearchCustomersTrigger: () => {},
    onSelectCustomer: (c) => selectedIds.push(c.id),
    onClearCustomer: () => {},
    onToggleWalkIn: () => {},
    onWalkInFieldChange: () => {},
    onSubmitWalkIn: () => {
      walkInCreatedTriggered = true;
    },
    onRefreshAvailability: () => {},
    onFormSubmit: () => {},
  });

  const html = renderToStaticMarkup(tree);
  assert.match(html, /Ananya Sharma/);
  assert.match(html, /ananya@example\.com/);
  assert.match(html, /\+91-9876500001/);
  assert.doesNotMatch(html, /password_hash/i);

  // Explicitly assert zero password inputs in walk-in customer creation form
  const passwordInputs = collectElements(
    tree,
    (el) => el.type === "input" && el.props.type === "password"
  );
  assert.equal(passwordInputs.length, 0);
  assert.match(
    html,
    new RegExp(STAFF_BOOKING_WALKIN_NO_PASSWORD_NOTE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  );

  // Validation and duplicate-submission lock on walk-in customer creation
  assert.match(html, /Full name is required/);
  assert.match(html, /Please provide a valid email address/);
  assert.match(html, /Please provide a valid phone number/);
  assert.match(html, /An account with this email already exists/);
  assert.match(html, /Creating Guest\.\.\./);

  // Trigger customer selection handler safely
  const custCard = collectElements(
    tree,
    (el) =>
      el.type === "button" &&
      typeof el.props.className === "string" &&
      el.props.className.includes("ops-choice-card")
  )[0];
  assert.ok(custCard);
  (custCard.props.onClick as () => void)();
  assert.deepEqual(selectedIds, [42]);
  assert.equal(walkInCreatedTriggered, false);
});

test("StaffBookingCreateModalView enforces Owner branch dropdown vs fixed Branch Manager scope and availability states", () => {
  const managerForm = createInitialStaffBookingCreateFormState(
    HYD_MANAGER_SCOPE,
    SAMPLE_BRANCHES
  );
  const managerEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: managerForm,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: null,
    availabilityChecking: true,
    availabilityError: null,
  });

  const mgrTree = StaffBookingCreateModalView({
    isOpen: true,
    scope: HYD_MANAGER_SCOPE,
    user: HYD_MANAGER_USER,
    branches: SAMPLE_BRANCHES,
    form: managerForm,
    evaluation: managerEval,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    customerResults: [],
    customerPaginationTotal: null,
    customerSearching: false,
    customerSearchApiError: null,
    walkInOpen: false,
    walkInForm: createInitialWalkInFormState(),
    walkInShowValidation: false,
    walkInSubmitting: false,
    walkInError: null,
    availableCategories: SAMPLE_CATEGORIES,
    categoriesLoading: false,
    categoriesError: null,
    availabilityChecking: true,
    availabilityError: null,
    availabilityResult: null,
    showValidationErrors: false,
    onClose: () => {},
    onSubmit: () => {},
    onFieldChange: () => {},
    onCustomerSearchQueryChange: () => {},
    onSearchCustomersTrigger: () => {},
    onSelectCustomer: () => {},
    onClearCustomer: () => {},
    onToggleWalkIn: () => {},
    onWalkInFieldChange: () => {},
    onSubmitWalkIn: () => {},
    onRefreshAvailability: () => {},
    onFormSubmit: () => {},
  });

  const mgrSelectIds = collectElements(mgrTree, (el) => el.type === "select").map(
    (el) => el.props.id
  );
  assert.equal(mgrSelectIds.includes("ops-staff-create-booking-branch"), false);
  const mgrHtml = renderToStaticMarkup(mgrTree);
  assert.match(mgrHtml, /HotelHGrand Hyderabad \(HGR-HYD-01\)/);
  assert.match(mgrHtml, /Loading available rooms and server rate estimates/);

  // Owner with unselected branch sees branch select; error and empty availability states render cleanly
  const ownerForm = createInitialStaffBookingCreateFormState(OWNER_SCOPE, SAMPLE_BRANCHES);
  const ownerEvalError = evaluateStaffBookingCreateForm({
    scope: OWNER_SCOPE,
    form: { ...ownerForm, branchId: "2" },
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: {
      check_in_at: "2026-12-05T04:30:00Z",
      check_out_at: "2026-12-05T06:30:00Z",
      branch_id: 2,
      booking_type: "hourly",
      available_count: 0,
      available_rooms: [],
    },
    availabilityChecking: false,
    availabilityError: null,
  });

  const ownerTree = StaffBookingCreateModalView({
    isOpen: true,
    scope: OWNER_SCOPE,
    branches: SAMPLE_BRANCHES,
    form: { ...ownerForm, branchId: "2" },
    evaluation: ownerEvalError,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    customerResults: [],
    customerPaginationTotal: null,
    customerSearching: false,
    customerSearchApiError: null,
    walkInOpen: false,
    walkInForm: createInitialWalkInFormState(),
    walkInShowValidation: false,
    walkInSubmitting: false,
    walkInError: null,
    availableCategories: [],
    categoriesLoading: false,
    categoriesError: null,
    availabilityChecking: false,
    availabilityError: null,
    availabilityResult: {
      check_in_at: "2026-12-05T04:30:00Z",
      check_out_at: "2026-12-05T06:30:00Z",
      branch_id: 2,
      booking_type: "hourly",
      available_count: 0,
      available_rooms: [],
    },
    showValidationErrors: true,
    onClose: () => {},
    onSubmit: () => {},
    onFieldChange: () => {},
    onCustomerSearchQueryChange: () => {},
    onSearchCustomersTrigger: () => {},
    onSelectCustomer: () => {},
    onClearCustomer: () => {},
    onToggleWalkIn: () => {},
    onWalkInFieldChange: () => {},
    onSubmitWalkIn: () => {},
    onRefreshAvailability: () => {},
    onFormSubmit: () => {},
  });

  const ownerSelectIds = collectElements(ownerTree, (el) => el.type === "select").map(
    (el) => el.props.id
  );
  assert.equal(ownerSelectIds.includes("ops-staff-create-booking-branch"), true);
  const ownerEmptyHtml = renderToStaticMarkup(ownerTree);
  assert.match(ownerEmptyHtml, /No bookable rooms are available/);
  assert.match(ownerEmptyHtml, /Required before creating: Available room/);

  // Availability error banner
  const availErrHtml = renderToStaticMarkup(
    StaffBookingCreateModalView({
      isOpen: true,
      scope: OWNER_SCOPE,
      branches: SAMPLE_BRANCHES,
      form: { ...ownerForm, branchId: "1" },
      evaluation: ownerEvalError,
      selectedCustomer: SAMPLE_CUSTOMER,
      customerSearchQuery: "",
      customerResults: [],
      customerPaginationTotal: null,
      customerSearching: false,
      customerSearchApiError: null,
      walkInOpen: false,
      walkInForm: createInitialWalkInFormState(),
      walkInShowValidation: false,
      walkInSubmitting: false,
      walkInError: null,
      availableCategories: SAMPLE_CATEGORIES,
      categoriesLoading: false,
      categoriesError: null,
      availabilityChecking: false,
      availabilityError: "Availability endpoint timed out.",
      availabilityResult: null,
      showValidationErrors: false,
      onClose: () => {},
      onSubmit: () => {},
      onFieldChange: () => {},
      onCustomerSearchQueryChange: () => {},
      onSearchCustomersTrigger: () => {},
      onSelectCustomer: () => {},
      onClearCustomer: () => {},
      onToggleWalkIn: () => {},
      onWalkInFieldChange: () => {},
      onSubmitWalkIn: () => {},
      onRefreshAvailability: () => {},
      onFormSubmit: () => {},
    })
  );
  assert.match(availErrHtml, /Availability endpoint timed out/);
});

test("evaluateStaffBookingCreateForm enforces IST calendar dates, full_day rules, room min/occupancy bounds, and exact 1000-char special requests", () => {
  const baseValidForm = {
    ...createInitialStaffBookingCreateFormState(HYD_MANAGER_SCOPE, SAMPLE_BRANCHES),
    bookingSource: "offline" as const,
    bookingType: "hourly" as const,
    checkInLocal: "2026-12-05T10:00",
    checkOutLocal: "2026-12-05T13:00",
    guestCount: "2",
    selectedRoomId: 105,
    specialRequests: "a".repeat(1000),
  };

  // Exact 1000 characters succeeds cleanly and produces exact CreateBookingPayload
  const validEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: baseValidForm,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
  });
  assert.equal(validEval.isReadyToSubmit, true);
  assert.equal(validEval.specialRequestsError, null);
  assert.deepEqual(validEval.buildResult.payload, {
    user_id: 42,
    branch_id: 1,
    room_id: 105,
    booking_type: "hourly",
    booking_source: "offline",
    check_in_at: "2026-12-05T04:30:00Z",
    check_out_at: "2026-12-05T07:30:00Z",
    guest_count: 2,
    special_requests: "a".repeat(1000),
  });
  assert.equal("total_amount" in (validEval.buildResult.payload ?? {}), false);
  assert.equal("status" in (validEval.buildResult.payload ?? {}), false);

  // 1001 characters rejected
  const overReqEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: { ...baseValidForm, specialRequests: "a".repeat(1001) },
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
  });
  assert.equal(overReqEval.isReadyToSubmit, false);
  assert.match(overReqEval.fieldErrors.specialRequests ?? "", /1000/);

  // Impossible IST calendar date rejected
  const invalidDateEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: { ...baseValidForm, checkInLocal: "2026-02-29T10:00" },
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
  });
  assert.equal(invalidDateEval.isReadyToSubmit, false);
  assert.ok(invalidDateEval.fieldErrors.checkInLocal);

  // Full-day non-24h duration rejected
  const badFullDayEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: { ...baseValidForm, bookingType: "full_day" },
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
  });
  assert.equal(badFullDayEval.isReadyToSubmit, false);
  assert.match(badFullDayEval.fieldErrors.checkOutLocal ?? "", /24-hour/);

  // Guest count exceeding room effective_max_occupancy (3) rejected
  const overOccEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: { ...baseValidForm, guestCount: "4" },
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
  });
  assert.equal(overOccEval.isReadyToSubmit, false);
  assert.match(overOccEval.fieldErrors.guestCount ?? "", /room capacity \(3 guests\)/);

  // Hourly duration shorter than room effective_min_booking_hours (2) rejected
  const shortHourlyEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: { ...baseValidForm, checkOutLocal: "2026-12-05T11:00" },
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
  });
  assert.equal(shortHourlyEval.isReadyToSubmit, false);
  assert.match(shortHourlyEval.fieldErrors.checkOutLocal ?? "", /at least 2 hour/);
});

test("StaffBookingCreateModalView renders confirmation summary, pending disclosure, retains inputs on server error, and locks during submission", () => {
  const readyForm = {
    ...createInitialStaffBookingCreateFormState(HYD_MANAGER_SCOPE, SAMPLE_BRANCHES),
    bookingSource: "walk_in" as const,
    bookingType: "hourly" as const,
    checkInLocal: "2026-12-05T10:00",
    checkOutLocal: "2026-12-05T13:00",
    guestCount: "2",
    selectedRoomId: 105,
    specialRequests: "Airport pickup",
  };
  const readyEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: readyForm,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
  });

  let closedCount = 0;
  let submittedCount = 0;

  const readyTree = StaffBookingCreateModalView({
    isOpen: true,
    scope: HYD_MANAGER_SCOPE,
    user: HYD_MANAGER_USER,
    branches: SAMPLE_BRANCHES,
    form: readyForm,
    evaluation: readyEval,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    customerResults: [],
    customerPaginationTotal: null,
    customerSearching: false,
    customerSearchApiError: null,
    walkInOpen: false,
    walkInForm: createInitialWalkInFormState(),
    walkInShowValidation: false,
    walkInSubmitting: false,
    walkInError: null,
    availableCategories: SAMPLE_CATEGORIES,
    categoriesLoading: false,
    categoriesError: null,
    availabilityChecking: false,
    availabilityError: null,
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    showValidationErrors: false,
    serverError: "Room 105 slot was just taken by another reservation.",
    isSubmitting: false,
    onClose: () => {
      closedCount += 1;
    },
    onSubmit: () => {},
    onFieldChange: () => {},
    onCustomerSearchQueryChange: () => {},
    onSearchCustomersTrigger: () => {},
    onSelectCustomer: () => {},
    onClearCustomer: () => {},
    onToggleWalkIn: () => {},
    onWalkInFieldChange: () => {},
    onSubmitWalkIn: () => {},
    onRefreshAvailability: () => {},
    onFormSubmit: (e) => {
      e.preventDefault();
      submittedCount += 1;
    },
  });

  const html = renderToStaticMarkup(readyTree);
  assert.match(html, /Initial Status: Pending/);
  assert.match(
    html,
    new RegExp(STAFF_BOOKING_PENDING_DISCLOSURE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  );
  assert.match(
    html,
    new RegExp(STAFF_BOOKING_ESTIMATE_DISCLOSURE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  );
  assert.match(html, /Room 105 · Deluxe Suite/);
  assert.match(html, /Walk-In · Hourly/);
  assert.match(html, /2,400/);
  assert.match(html, /Airport pickup/);
  assert.match(html, /Room 105 slot was just taken/);
  // Selected guest & entered details retained despite server error
  assert.match(html, /Ananya Sharma/);

  const dialogs = collectElements(readyTree, (el) => el.props.role === "dialog");
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0]?.props["aria-modal"], "true");

  const closeBtn = collectElements(
    readyTree,
    (el) => el.type === "button" && el.props["aria-label"] === "Close new booking dialog"
  )[0];
  assert.equal(closeBtn?.props.disabled, false);
  (closeBtn?.props.onClick as () => void)();
  assert.equal(closedCount, 1);

  const submitBtn = collectElements(
    readyTree,
    (el) => typeof el.type === "function" && el.props.type === "submit"
  )[0];
  assert.equal(submitBtn?.props.disabled, false);

  const formEl = collectElements(readyTree, (el) => el.type === "form")[0];
  (formEl?.props.onSubmit as (e: { preventDefault: () => void }) => void)({
    preventDefault: () => {},
  });
  assert.equal(submittedCount, 1);

  // Busy submission locks submit and close buttons cleanly
  const busyTree = StaffBookingCreateModalView({
    isOpen: true,
    scope: HYD_MANAGER_SCOPE,
    user: HYD_MANAGER_USER,
    branches: SAMPLE_BRANCHES,
    form: readyForm,
    evaluation: readyEval,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    customerResults: [],
    customerPaginationTotal: null,
    customerSearching: false,
    customerSearchApiError: null,
    walkInOpen: false,
    walkInForm: createInitialWalkInFormState(),
    walkInShowValidation: false,
    walkInSubmitting: false,
    walkInError: null,
    availableCategories: SAMPLE_CATEGORIES,
    categoriesLoading: false,
    categoriesError: null,
    availabilityChecking: false,
    availabilityError: null,
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    showValidationErrors: false,
    isSubmitting: true,
    onClose: () => {},
    onSubmit: () => {},
    onFieldChange: () => {},
    onCustomerSearchQueryChange: () => {},
    onSearchCustomersTrigger: () => {},
    onSelectCustomer: () => {},
    onClearCustomer: () => {},
    onToggleWalkIn: () => {},
    onWalkInFieldChange: () => {},
    onSubmitWalkIn: () => {},
    onRefreshAvailability: () => {},
    onFormSubmit: () => {},
  });
  const busyHtml = renderToStaticMarkup(busyTree);
  assert.match(busyHtml, /Creating Booking\.\.\./);
  const busySubmitBtn = collectElements(
    busyTree,
    (el) => typeof el.type === "function" && el.props.type === "submit"
  )[0];
  const busyCloseBtn = collectElements(
    busyTree,
    (el) => el.type === "button" && el.props["aria-label"] === "Close new booking dialog"
  )[0];
  assert.equal(busySubmitBtn?.props.disabled, true);
  assert.equal(busyCloseBtn?.props.disabled, true);

  // Closed modal renders nothing
  const closedHtml = renderToStaticMarkup(
    StaffBookingCreateModalView({
      isOpen: false,
      scope: HYD_MANAGER_SCOPE,
      branches: SAMPLE_BRANCHES,
      form: readyForm,
      evaluation: readyEval,
      selectedCustomer: null,
      customerSearchQuery: "",
      customerResults: [],
      customerPaginationTotal: null,
      customerSearching: false,
      customerSearchApiError: null,
      walkInOpen: false,
      walkInForm: createInitialWalkInFormState(),
      walkInShowValidation: false,
      walkInSubmitting: false,
      walkInError: null,
      availableCategories: [],
      categoriesLoading: false,
      categoriesError: null,
      availabilityChecking: false,
      availabilityError: null,
      availabilityResult: null,
      showValidationErrors: false,
      onClose: () => {},
      onSubmit: () => {},
      onFieldChange: () => {},
      onCustomerSearchQueryChange: () => {},
      onSearchCustomersTrigger: () => {},
      onSelectCustomer: () => {},
      onClearCustomer: () => {},
      onToggleWalkIn: () => {},
      onWalkInFieldChange: () => {},
      onSubmitWalkIn: () => {},
      onRefreshAvailability: () => {},
      onFormSubmit: () => {},
    })
  );
  assert.equal(closedHtml, "");
});

test("Stage 3C.1 isolates availability criteria, clears outdated room/estimates on change, and shows inline guidance without clicking disabled submit", () => {
  const initialForm = {
    ...createInitialStaffBookingCreateFormState(HYD_MANAGER_SCOPE, SAMPLE_BRANCHES),
    checkInLocal: "2026-12-05T10:00",
    checkOutLocal: "2026-12-05T13:00",
    guestCount: "2",
  };
  const keyParams = (form: typeof initialForm) => ({
    resolvedBranchId: resolveEffectiveStaffBookingBranchId(HYD_MANAGER_SCOPE, form.branchId),
    bookingType: form.bookingType,
    checkInLocal: form.checkInLocal,
    checkOutLocal: form.checkOutLocal,
    guestCount: form.guestCount,
    categoryId: form.categoryId,
    acFilter: form.acFilter,
  });

  const baseKey = buildAvailabilityCriteriaKey(keyParams(initialForm));

  // Selecting a room, typing special requests, or switching booking source preserves criteria & room selection
  assert.equal(isAvailabilityCriterionField("selectedRoomId"), false);
  assert.equal(isAvailabilityCriterionField("specialRequests"), false);
  assert.equal(isAvailabilityCriterionField("bookingSource"), false);

  const afterRoomSelect = applyStaffBookingCreateFieldChange(initialForm, "selectedRoomId", 105);
  assert.equal(afterRoomSelect.availabilityInvalidated, false);
  assert.equal(afterRoomSelect.nextForm.selectedRoomId, 105);
  assert.equal(buildAvailabilityCriteriaKey(keyParams(afterRoomSelect.nextForm)), baseKey);

  const afterNotesEdit = applyStaffBookingCreateFieldChange(
    afterRoomSelect.nextForm,
    "specialRequests",
    "Late arrival"
  );
  assert.equal(afterNotesEdit.availabilityInvalidated, false);
  assert.equal(afterNotesEdit.nextForm.selectedRoomId, 105);
  assert.equal(buildAvailabilityCriteriaKey(keyParams(afterNotesEdit.nextForm)), baseKey);

  const afterSourceChange = applyStaffBookingCreateFieldChange(
    afterNotesEdit.nextForm,
    "bookingSource",
    "offline"
  );
  assert.equal(afterSourceChange.availabilityInvalidated, false);
  assert.equal(afterSourceChange.nextForm.selectedRoomId, 105);
  assert.equal(buildAvailabilityCriteriaKey(keyParams(afterSourceChange.nextForm)), baseKey);

  // Changing any availability criterion clears selectedRoomId and changes criteria key
  for (const [field, nextVal] of [
    ["checkOutLocal", "2026-12-05T14:00"],
    ["guestCount", "3"],
    ["categoryId", "10"],
    ["acFilter", "ac"],
    ["bookingType", "full_day"],
  ] as const) {
    assert.equal(isAvailabilityCriterionField(field), true);
    const updated = applyStaffBookingCreateFieldChange(afterSourceChange.nextForm, field, nextVal);
    assert.equal(updated.availabilityInvalidated, true);
    assert.equal(updated.nextForm.selectedRoomId, null);
    assert.notEqual(buildAvailabilityCriteriaKey(keyParams(updated.nextForm)), baseKey);
  }

  // Outdated availability result (availabilityStale=true) prevents submission and hides old room/price
  const staleEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: afterSourceChange.nextForm,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
    availabilityStale: true,
  });
  assert.equal(staleEval.availabilityStale, true);
  assert.equal(staleEval.selectedRoom, null);
  assert.equal(staleEval.estimateSummary, null);
  assert.equal(staleEval.isReadyToSubmit, false);

  const staleTree = StaffBookingCreateModalView({
    isOpen: true,
    scope: HYD_MANAGER_SCOPE,
    user: HYD_MANAGER_USER,
    branches: SAMPLE_BRANCHES,
    form: afterSourceChange.nextForm,
    evaluation: staleEval,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    customerResults: [],
    customerPaginationTotal: null,
    customerSearching: false,
    customerSearchApiError: null,
    walkInOpen: false,
    walkInForm: createInitialWalkInFormState(),
    walkInShowValidation: false,
    walkInSubmitting: false,
    walkInError: null,
    availableCategories: SAMPLE_CATEGORIES,
    categoriesLoading: false,
    categoriesError: null,
    availabilityChecking: false,
    availabilityError: null,
    availabilityResult: null,
    availabilityStale: true,
    showValidationErrors: false,
    onClose: () => {},
    onSubmit: () => {},
    onFieldChange: () => {},
    onCustomerSearchQueryChange: () => {},
    onSearchCustomersTrigger: () => {},
    onSelectCustomer: () => {},
    onClearCustomer: () => {},
    onToggleWalkIn: () => {},
    onWalkInFieldChange: () => {},
    onSubmitWalkIn: () => {},
    onRefreshAvailability: () => {},
    onFormSubmit: () => {},
  });
  const staleHtml = renderToStaticMarkup(staleTree);
  assert.match(staleHtml, /Stay criteria changed — checking updated room availability/);
  assert.doesNotMatch(staleHtml, /Room 105 · Deluxe Suite/);
  assert.doesNotMatch(staleHtml, /2,400/);
  const staleSubmitBtn = collectElements(
    staleTree,
    (el) => typeof el.type === "function" && el.props.type === "submit"
  )[0];
  assert.equal(staleSubmitBtn?.props.disabled, true);

  // Missing customer, Owner branch, and room inline guidance visible even when showValidationErrors=false
  const ownerMissingForm = createInitialStaffBookingCreateFormState(OWNER_SCOPE, SAMPLE_BRANCHES);
  const ownerMissingEval = evaluateStaffBookingCreateForm({
    scope: OWNER_SCOPE,
    form: ownerMissingForm,
    selectedCustomer: null,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: null,
    availabilityChecking: false,
    availabilityError: null,
  });
  const ownerMissingHtml = renderToStaticMarkup(
    StaffBookingCreateModalView({
      isOpen: true,
      scope: OWNER_SCOPE,
      branches: SAMPLE_BRANCHES,
      form: ownerMissingForm,
      evaluation: ownerMissingEval,
      selectedCustomer: null,
      customerSearchQuery: "",
      customerResults: [],
      customerPaginationTotal: null,
      customerSearching: false,
      customerSearchApiError: null,
      walkInOpen: false,
      walkInForm: createInitialWalkInFormState(),
      walkInShowValidation: false,
      walkInSubmitting: false,
      walkInError: null,
      availableCategories: [],
      categoriesLoading: false,
      categoriesError: null,
      availabilityChecking: false,
      availabilityError: null,
      availabilityResult: null,
      showValidationErrors: false,
      onClose: () => {},
      onSubmit: () => {},
      onFieldChange: () => {},
      onCustomerSearchQueryChange: () => {},
      onSearchCustomersTrigger: () => {},
      onSelectCustomer: () => {},
      onClearCustomer: () => {},
      onToggleWalkIn: () => {},
      onWalkInFieldChange: () => {},
      onSubmitWalkIn: () => {},
      onRefreshAvailability: () => {},
      onFormSubmit: () => {},
    })
  );
  assert.match(ownerMissingHtml, /Select an existing customer or create a walk-in guest profile/);
  assert.match(ownerMissingHtml, /Select a branch before searching available rooms/);
  assert.match(ownerMissingHtml, /Required before creating: Guest profile · Branch · Available room/);

  // Missing room inline guidance visible when rooms are available & showValidationErrors=false
  const unselectedRoomForm = { ...initialForm, selectedRoomId: null };
  const unselectedRoomEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: unselectedRoomForm,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
  });
  const unselectedRoomHtml = renderToStaticMarkup(
    StaffBookingCreateModalView({
      isOpen: true,
      scope: HYD_MANAGER_SCOPE,
      user: HYD_MANAGER_USER,
      branches: SAMPLE_BRANCHES,
      form: unselectedRoomForm,
      evaluation: unselectedRoomEval,
      selectedCustomer: SAMPLE_CUSTOMER,
      customerSearchQuery: "",
      customerResults: [],
      customerPaginationTotal: null,
      customerSearching: false,
      customerSearchApiError: null,
      walkInOpen: false,
      walkInForm: createInitialWalkInFormState(),
      walkInShowValidation: false,
      walkInSubmitting: false,
      walkInError: null,
      availableCategories: SAMPLE_CATEGORIES,
      categoriesLoading: false,
      categoriesError: null,
      availabilityChecking: false,
      availabilityError: null,
      availabilityResult: SAMPLE_AVAIL_RESPONSE,
      showValidationErrors: false,
      onClose: () => {},
      onSubmit: () => {},
      onFieldChange: () => {},
      onCustomerSearchQueryChange: () => {},
      onSearchCustomersTrigger: () => {},
      onSelectCustomer: () => {},
      onClearCustomer: () => {},
      onToggleWalkIn: () => {},
      onWalkInFieldChange: () => {},
      onSubmitWalkIn: () => {},
      onRefreshAvailability: () => {},
      onFormSubmit: () => {},
    })
  );
  assert.match(unselectedRoomHtml, /Select an available room for the chosen stay window/);
  assert.match(unselectedRoomHtml, /Required before creating: Available room/);
});

test("Stage 3D.1 invalidates conflict availability without losing customer/stay inputs and requires fresh availability", () => {
  const readyForm = {
    ...createInitialStaffBookingCreateFormState(HYD_MANAGER_SCOPE, SAMPLE_BRANCHES),
    bookingSource: "offline" as const,
    bookingType: "hourly" as const,
    checkInLocal: "2026-12-05T10:00",
    checkOutLocal: "2026-12-05T13:00",
    guestCount: "2",
    selectedRoomId: 105,
    specialRequests: "Corner room near lift",
  };

  // HTTP 409 clears ONLY selectedRoomId while preserving branch, dates, source, guests, and notes
  const invalidatedForm = invalidateStaffBookingAvailabilitySelection(readyForm);
  assert.equal(invalidatedForm.selectedRoomId, null);
  assert.equal(invalidatedForm.branchId, readyForm.branchId);
  assert.equal(invalidatedForm.bookingSource, "offline");
  assert.equal(invalidatedForm.checkInLocal, readyForm.checkInLocal);
  assert.equal(invalidatedForm.checkOutLocal, readyForm.checkOutLocal);
  assert.equal(invalidatedForm.guestCount, "2");
  assert.equal(invalidatedForm.specialRequests, "Corner room near lift");

  // Evaluation blocks submission even if caller still held an old snapshot until fresh availability loads
  const invalidatedEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: readyForm,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "Ananya",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
    availabilityConflictInvalidated: true,
  });
  assert.equal(invalidatedEval.availabilityStale, true);
  assert.equal(invalidatedEval.availableRooms.length, 0);
  assert.equal(invalidatedEval.selectedRoom, null);
  assert.equal(invalidatedEval.estimateSummary, null);
  assert.equal(invalidatedEval.isReadyToSubmit, false);
  assert.match(invalidatedEval.fieldErrors.roomId ?? "", /expired after a conflict/i);

  const invalidatedTree = StaffBookingCreateModalView({
    isOpen: true,
    scope: HYD_MANAGER_SCOPE,
    user: HYD_MANAGER_USER,
    branches: SAMPLE_BRANCHES,
    form: invalidatedForm,
    evaluation: invalidatedEval,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "Ananya",
    customerResults: [],
    customerPaginationTotal: null,
    customerSearching: false,
    customerSearchApiError: null,
    walkInOpen: false,
    walkInForm: createInitialWalkInFormState(),
    walkInShowValidation: false,
    walkInSubmitting: false,
    walkInError: null,
    availableCategories: SAMPLE_CATEGORIES,
    categoriesLoading: false,
    categoriesError: null,
    availabilityChecking: false,
    availabilityError: null,
    availabilityResult: null,
    availabilityConflictInvalidated: true,
    serverError: "Room is already booked. Room availability may have changed — refresh availability before retrying.",
    showValidationErrors: true,
    onClose: () => {},
    onSubmit: () => {},
    onFieldChange: () => {},
    onCustomerSearchQueryChange: () => {},
    onSearchCustomersTrigger: () => {},
    onSelectCustomer: () => {},
    onClearCustomer: () => {},
    onToggleWalkIn: () => {},
    onWalkInFieldChange: () => {},
    onSubmitWalkIn: () => {},
    onRefreshAvailability: () => {},
    onFormSubmit: () => {},
  });
  const invalidatedHtml = renderToStaticMarkup(invalidatedTree);
  assert.match(invalidatedHtml, /Previous room availability was invalidated after a reservation conflict/);
  assert.match(invalidatedHtml, /Ananya Sharma/);
  assert.match(invalidatedHtml, /Corner room near lift/);
  const submitBtn = collectElements(
    invalidatedTree,
    (el) => typeof el.type === "function" && el.props.type === "submit"
  )[0];
  assert.equal(submitBtn?.props.disabled, true);

  // Fresh availability + newly chosen room makes form submittable again
  const refreshedForm = applyStaffBookingCreateFieldChange(invalidatedForm, "selectedRoomId", 105).nextForm;
  const refreshedEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: refreshedForm,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "Ananya",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
    availabilityConflictInvalidated: false,
  });
  assert.equal(refreshedEval.isReadyToSubmit, true);
  assert.equal(refreshedEval.buildResult.payload?.room_id, 105);
});

test("StaffBookingCreateModal disables submission and displays Price not configured for unpriced rooms", () => {
  const unpricedRoom: PublicAvailableRoom = {
    id: 201,
    branch_id: 1,
    category_id: 20,
    room_number: "101",
    floor: 1,
    is_ac: true,
    amenities: [],
    effective_hourly_rate: null,
    effective_full_day_rate: null,
    effective_min_booking_hours: 1,
    effective_max_occupancy: 2,
    category: {
      id: 20,
      name: "Standard",
      description: null,
      max_occupancy: 2,
      min_booking_hours: 1,
      base_hourly_rate: null,
      base_full_day_rate: null,
    },
  };
  const unpricedAvailability: PublicAvailabilityResponse = {
    check_in_at: "2026-12-05T04:30:00Z",
    check_out_at: "2026-12-05T07:30:00Z",
    branch_id: 1,
    booking_type: "hourly",
    available_count: 1,
    available_rooms: [unpricedRoom],
  };

  let form = createInitialStaffBookingCreateFormState(
    HYD_MANAGER_SCOPE,
    SAMPLE_BRANCHES,
    Date.parse("2026-12-05T03:15:00Z")
  );
  form = applyStaffBookingCreateFieldChange(form, "checkInLocal", "2026-12-05T10:00").nextForm;
  form = applyStaffBookingCreateFieldChange(form, "checkOutLocal", "2026-12-05T13:00").nextForm;
  form = applyStaffBookingCreateFieldChange(form, "selectedRoomId", 201).nextForm;

  const evaluation = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "Ananya",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: unpricedAvailability,
    availabilityChecking: false,
    availabilityError: null,
  });

  assert.equal(evaluation.isReadyToSubmit, false);
  assert.match(evaluation.fieldErrors.roomId ?? "", /Pricing is not configured/i);

  const tree = StaffBookingCreateModalView({
    isOpen: true,
    scope: HYD_MANAGER_SCOPE,
    user: HYD_MANAGER_USER,
    branches: SAMPLE_BRANCHES,
    form,
    evaluation,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "Ananya",
    customerResults: [],
    customerPaginationTotal: null,
    customerSearching: false,
    customerSearchApiError: null,
    walkInOpen: false,
    walkInForm: createInitialWalkInFormState(),
    walkInShowValidation: false,
    walkInSubmitting: false,
    walkInError: null,
    availableCategories: [
      {
        id: 20,
        branch_id: 1,
        name: "Standard",
        description: null,
        base_hourly_rate: null,
        base_full_day_rate: null,
        max_occupancy: 2,
        min_booking_hours: 1,
        is_active: true,
        created_at: null,
        updated_at: null,
      },
    ],
    categoriesLoading: false,
    categoriesError: null,
    availabilityChecking: false,
    availabilityError: null,
    availabilityResult: unpricedAvailability,
    showValidationErrors: true,
    onClose: () => {},
    onSubmit: () => {},
    onFieldChange: () => {},
    onCustomerSearchQueryChange: () => {},
    onSearchCustomersTrigger: () => {},
    onSelectCustomer: () => {},
    onClearCustomer: () => {},
    onToggleWalkIn: () => {},
    onWalkInFieldChange: () => {},
    onSubmitWalkIn: () => {},
    onRefreshAvailability: () => {},
    onFormSubmit: () => {},
  });

  const html = renderToStaticMarkup(tree);
  assert.match(html, /Price not configured/);
  assert.doesNotMatch(html, /₹0(?:\.00)?(?!\d)/);

  const submitBtn = collectElements(
    tree,
    (el) => typeof el.type === "function" && el.props.type === "submit"
  )[0];
  assert.equal(submitBtn?.props.disabled, true);
});

test("Stage 4: StaffBookingCreateModalView renders offline payment controls, balance calculation, and printable receipt", () => {
  let payForm = createInitialStaffBookingCreateFormState(
    HYD_MANAGER_SCOPE,
    SAMPLE_BRANCHES,
    Date.parse("2026-12-05T03:15:00Z")
  );
  payForm = applyStaffBookingCreateFieldChange(payForm, "checkInLocal", "2026-12-05T10:00").nextForm;
  payForm = applyStaffBookingCreateFieldChange(payForm, "checkOutLocal", "2026-12-05T13:00").nextForm;
  payForm = applyStaffBookingCreateFieldChange(payForm, "selectedRoomId", 105).nextForm;
  payForm = applyStaffBookingCreateFieldChange(payForm, "confirmImmediately", true).nextForm;
  payForm = applyStaffBookingCreateFieldChange(payForm, "offlinePaymentMethod", "upi").nextForm;
  payForm = applyStaffBookingCreateFieldChange(payForm, "offlineAmountPaid", "1000").nextForm;

  const payEval = evaluateStaffBookingCreateForm({
    scope: HYD_MANAGER_SCOPE,
    form: payForm,
    selectedCustomer: SAMPLE_CUSTOMER,
    customerSearchQuery: "Ananya",
    walkInForm: createInitialWalkInFormState(),
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    availabilityChecking: false,
    availabilityError: null,
  });

  const sharedProps = {
    isOpen: true,
    scope: HYD_MANAGER_SCOPE,
    user: HYD_MANAGER_USER,
    branches: SAMPLE_BRANCHES,
    branchesLoading: false,
    branchesError: null,
    form: payForm,
    evaluation: payEval,
    selectedCustomer: SAMPLE_CUSTOMER,
    submitting: false,
    submitError: null,
    customerSearchQuery: "Ananya",
    customerSearching: false,
    customerResults: [],
    customerPaginationTotal: null,
    customerSearchError: null,
    customerSearchApiError: null,
    walkInOpen: false,
    walkInForm: createInitialWalkInFormState(),
    walkInShowValidation: false,
    walkInSubmitting: false,
    walkInError: null,
    availableCategories: SAMPLE_CATEGORIES,
    categoriesLoading: false,
    categoriesError: null,
    availabilityChecking: false,
    availabilityError: null,
    availabilityResult: SAMPLE_AVAIL_RESPONSE,
    showValidationErrors: false,
    onClose: () => {},
    onSubmit: () => {},
    onFieldChange: () => {},
    onCustomerSearchQueryChange: () => {},
    onSearchCustomersTrigger: () => {},
    onSelectCustomer: () => {},
    onClearCustomer: () => {},
    onToggleWalkIn: () => {},
    onWalkInFieldChange: () => {},
    onSubmitWalkIn: () => {},
    onRefreshAvailability: () => {},
    onFormSubmit: () => {},
  };

  const formHtml = renderToStaticMarkup(StaffBookingCreateModalView(sharedProps));
  assert.match(formHtml, /Remaining balance:/);
  assert.match(formHtml, /₹1,400\.00/);
  assert.match(formHtml, /Confirm Stay Immediately/);

  const receiptBooking: StaffBooking = {
    id: 901,
    booking_reference: "HGR-WALKIN901",
    user_id: 42,
    branch_id: 1,
    room_id: 105,
    booking_source: "walk_in",
    booking_type: "hourly",
    status: "confirmed",
    check_in_at: "2026-12-05T04:30:00Z",
    check_out_at: "2026-12-05T07:30:00Z",
    actual_check_in_at: null,
    actual_check_out_at: null,
    guest_count: 2,
    base_amount: "2400.00",
    tax_amount: "0.00",
    total_amount: "2400.00",
    total_paid: "1000.00",
    balance_due: "1400.00",
    payment_status: "partial",
    notes: "Offline advance via UPI",
    cancellation_reason: null,
    created_at: "2026-12-05T04:00:00Z",
    updated_at: "2026-12-05T04:00:00Z",
    customer: { id: 42, full_name: "Ananya Sharma", email: "ananya@example.com", phone: "+919876500001" },
    branch: { id: 1, name: "Hastinapuram", code: "HGR-HYD-01", city: "Hyderabad" },
    room: { id: 105, room_number: "105", floor: 1, is_ac: true, status: "reserved", category_id: 10, category_name: "Deluxe Suite" },
  };

  const receiptHtml = renderToStaticMarkup(
    StaffBookingCreateModalView({
      ...sharedProps,
      createdBookingReceipt: receiptBooking,
    })
  );
  assert.match(receiptHtml, /HGR-WALKIN901/);
  assert.match(receiptHtml, /Room 105/);
  assert.match(receiptHtml, /Print Receipt/);
});
