import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { apiGet, apiPost, apiPut, ApiError, buildApiUrl, clearStoredTokens, setStoredTokens } from "../src/services/api.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(TEST_DIR, "../src");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentPath = fileURLToPath(context.parentURL);
      if (parentPath.startsWith(SRC_ROOT) && !path.extname(specifier)) {
        const tsCandidate = `${path.resolve(path.dirname(parentPath), specifier)}.ts`;
        if (fs.existsSync(tsCandidate)) {
          return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { patchStaffRoomStatus } = await import("../src/services/inventoryApi.ts");
import type { AuthUser, PublicBranch, StaffRoom } from "../src/types/api.ts";
import { validateAvailabilityInput } from "../src/utils/availability.ts";
const { formatInr, formatOptionalInr } = await import("../src/utils/format.ts");
const {
  acFilterToQueryParam,
  canManageInventory,
  createInitialRoomFormState,
  formatCategoryRateOptionLabel,
  formatRuleSourceLabel,
  getAuthorizedBranchOptions,
  validateAmenityCandidate,
  validateAndBuildCategoryPayload,
  validateAndBuildRoomPayload,
} = await import("../src/utils/roomForm.ts");

const SAMPLE_BRANCHES: PublicBranch[] = [
  {
    id: 1,
    name: "HotelHGrand Hyderabad",
    code: "HGR-HYD-01",
    address: "Road No. 12",
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: "500034",
    phone: "+91-40-40001001",
    email: "hyderabad@hotelhgrand.in",
  },
  {
    id: 2,
    name: "HotelHGrand Bengaluru",
    code: "HGR-BLR-01",
    address: "100 Feet Road",
    city: "Bengaluru",
    state: "Karnataka",
    country: "India",
    postal_code: "560038",
    phone: "+91-80-40002002",
    email: "bengaluru@hotelhgrand.in",
  },
];

const INHERITING_ROOM: StaffRoom = {
  id: 10,
  branch_id: 1,
  category_id: 5,
  room_number: "101",
  floor: 1,
  status: "available",
  is_active: true,
  is_ac: true,
  amenities: ["Wi-Fi", "TV"],
  hourly_rate: null,
  full_day_rate: null,
  min_booking_hours: null,
  max_occupancy: null,
  effective_hourly_rate: 750,
  effective_full_day_rate: 4500,
  effective_min_booking_hours: 2,
  effective_max_occupancy: 3,
  notes: null,
  created_at: null,
  updated_at: null,
  category: {
    id: 5,
    name: "Deluxe",
    description: "Deluxe room",
    base_hourly_rate: 750,
    base_full_day_rate: 4500,
    max_occupancy: 3,
    min_booking_hours: 2,
  },
};

const OVERRIDDEN_ROOM: StaffRoom = {
  ...INHERITING_ROOM,
  id: 11,
  room_number: "102",
  is_ac: false,
  amenities: ["Wi-Fi", "Work Desk"],
  hourly_rate: 650,
  full_day_rate: 3900,
  min_booking_hours: 3,
  max_occupancy: 4,
  effective_hourly_rate: 650,
  effective_full_day_rate: 3900,
  effective_min_booking_hours: 3,
  effective_max_occupancy: 4,
};

test("room creation keeps empty overrides as null so category defaults are inherited", () => {
  const form = createInitialRoomFormState({ defaultBranchId: 1, defaultCategoryId: 5 });
  form.roomNumber = " 201 ";
  form.floor = "2";
  form.isAc = false;
  form.amenities = ["Wi-Fi", "wi-fi", " Balcony "];

  const result = validateAndBuildRoomPayload(form, { isCreate: true, isOwner: true });
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.createPayload.branch_id, 1);
  assert.equal(result.createPayload.category_id, 5);
  assert.equal(result.createPayload.room_number, "201");
  assert.equal(result.createPayload.floor, 2);
  assert.equal(result.createPayload.is_ac, false);
  assert.deepEqual(result.createPayload.amenities, ["Wi-Fi", "Balcony"]);
  assert.equal(result.createPayload.hourly_rate, null);
  assert.equal(result.createPayload.full_day_rate, null);
  assert.equal(result.createPayload.min_booking_hours, null);
  assert.equal(result.createPayload.max_occupancy, null);
});

test("room edit initializes inheriting fields as empty and sends explicit null when clearing overrides", () => {
  const inheritingForm = createInitialRoomFormState({ room: INHERITING_ROOM });
  assert.equal(inheritingForm.hourlyRateInput, "");
  assert.equal(inheritingForm.fullDayRateInput, "");
  assert.equal(inheritingForm.minBookingHoursInput, "");
  assert.equal(inheritingForm.maxOccupancyInput, "");

  const editForm = createInitialRoomFormState({ room: OVERRIDDEN_ROOM });
  assert.equal(editForm.hourlyRateInput, "650");
  assert.equal(editForm.fullDayRateInput, "3900");
  assert.equal(editForm.minBookingHoursInput, "3");
  assert.equal(editForm.maxOccupancyInput, "4");
  assert.equal(editForm.isAc, false);

  // Clear all overrides and toggle back to AC
  editForm.hourlyRateInput = "";
  editForm.fullDayRateInput = "";
  editForm.minBookingHoursInput = "";
  editForm.maxOccupancyInput = "";
  editForm.isAc = true;

  const result = validateAndBuildRoomPayload(editForm, { isCreate: false, isOwner: true });
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.updatePayload.is_ac, true);
  assert.equal(result.updatePayload.hourly_rate, null);
  assert.equal(result.updatePayload.full_day_rate, null);
  assert.equal(result.updatePayload.min_booking_hours, null);
  assert.equal(result.updatePayload.max_occupancy, null);
});

test("room form validation rejects invalid pricing, occupancy, min hours, and empty room number", () => {
  const form = createInitialRoomFormState({ defaultBranchId: 1, defaultCategoryId: 5 });
  form.roomNumber = "   ";
  form.hourlyRateInput = "-50";
  form.fullDayRateInput = "120.999";
  form.minBookingHoursInput = "0";
  form.maxOccupancyInput = "0";

  const result = validateAndBuildRoomPayload(form, { isCreate: true, isOwner: true });
  assert.equal(result.ok, false);
  if (result.ok) return;

  assert.ok(result.errors.roomNumber);
  assert.ok(result.errors.hourlyRateInput);
  assert.ok(result.errors.fullDayRateInput);
  assert.ok(result.errors.minBookingHoursInput);
  assert.ok(result.errors.maxOccupancyInput);
});

test("amenities validation trims whitespace and blocks empty or case-insensitive duplicates", () => {
  assert.deepEqual(validateAmenityCandidate("  Work Desk  ", ["Wi-Fi"]), {
    ok: true,
    value: "Work Desk",
  });
  assert.equal(validateAmenityCandidate("   ", ["Wi-Fi"]).ok, false);
  assert.equal(validateAmenityCandidate("wi-fi", ["Wi-Fi"]).ok, false);
  assert.equal(validateAmenityCandidate("X".repeat(51), []).ok, false);
  assert.equal(
    validateAmenityCandidate(
      "New Item",
      Array.from({ length: 30 }, (_, idx) => `Item ${idx}`)
    ).ok,
    false
  );
});

test("inherited vs custom rule labels and AC filter mapping behave accurately", () => {
  assert.equal(
    formatRuleSourceLabel(null, "Deluxe", "Custom room rate"),
    "Inherited from Deluxe Category"
  );
  assert.equal(formatRuleSourceLabel(650, "Deluxe", "Custom room rate"), "Custom room rate");

  assert.equal(acFilterToQueryParam("all"), null);
  assert.equal(acFilterToQueryParam("ac"), true);
  assert.equal(acFilterToQueryParam("non_ac"), false);
});

test("role-based visibility restricts branch options and inventory access by role", () => {
  const owner: AuthUser = {
    id: 1,
    full_name: "Srikanth",
    email: "owner@hotelhgrand.in",
    phone: null,
    role: "owner",
    branch_id: null,
    is_active: true,
    created_at: null,
  };
  const manager: AuthUser = {
    id: 2,
    full_name: "BLR Manager",
    email: "blr@hotelhgrand.in",
    phone: null,
    role: "branch_manager",
    branch_id: 2,
    is_active: true,
    created_at: null,
  };
  const customer: AuthUser = {
    id: 3,
    full_name: "Guest",
    email: "guest@example.com",
    phone: "+919999999999",
    role: "customer",
    branch_id: null,
    is_active: true,
    created_at: null,
  };

  assert.equal(canManageInventory(owner), true);
  assert.equal(canManageInventory(manager), true);
  assert.equal(canManageInventory(customer), false);
  assert.equal(canManageInventory(null), false);

  assert.deepEqual(
    getAuthorizedBranchOptions(owner, SAMPLE_BRANCHES).map((b) => b.id),
    [1, 2]
  );
  assert.deepEqual(
    getAuthorizedBranchOptions(manager, SAMPLE_BRANCHES).map((b) => b.id),
    [2]
  );
  assert.deepEqual(getAuthorizedBranchOptions(customer, SAMPLE_BRANCHES), []);
});

test("availability input validation respects room-level min hours and max occupancy", () => {
  const tooShort = validateAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2026-12-20T10:00",
    checkOutLocal: "2026-12-20T12:00",
    guestCountInput: "2",
    minBookingHours: 3,
    maxOccupancy: 4,
  });
  assert.equal(tooShort.ok, false);

  const tooManyGuests = validateAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2026-12-20T10:00",
    checkOutLocal: "2026-12-20T13:00",
    guestCountInput: "5",
    minBookingHours: 3,
    maxOccupancy: 4,
  });
  assert.equal(tooManyGuests.ok, false);

  const valid = validateAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2026-12-20T10:00",
    checkOutLocal: "2026-12-20T13:00",
    guestCountInput: "4",
    minBookingHours: 3,
    maxOccupancy: 4,
  });
  assert.equal(valid.ok, true);
});

test("API client builds AC filter query URLs, attaches auth headers, and sends null overrides", async () => {
  assert.equal(
    buildApiUrl("/public/rooms", { branch_id: 1, is_ac: false }),
    "http://127.0.0.1:5000/api/public/rooms?branch_id=1&is_ac=false"
  );

  const calls: Array<{ url: string; init?: RequestInit }> = [];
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

  setStoredTokens({ access_token: "tok-access", refresh_token: "tok-refresh" });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    if (String(input).endsWith("/rooms/999")) {
      return new Response(JSON.stringify({ error: "forbidden", message: "Denied" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ room: OVERRIDDEN_ROOM }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    await apiGet("/rooms", { auth: true, params: { is_ac: true } });
    assert.equal(calls[0].url, "http://127.0.0.1:5000/api/rooms?is_ac=true");
    assert.equal(
      (calls[0].init?.headers as Record<string, string>).Authorization,
      "Bearer tok-access"
    );

    await apiPut(
      "/rooms/11",
      {
        category_id: 5,
        room_number: "102",
        floor: 1,
        status: "available",
        is_active: true,
        is_ac: true,
        amenities: ["Wi-Fi"],
        hourly_rate: null,
        full_day_rate: null,
        min_booking_hours: null,
        max_occupancy: null,
        notes: null,
      },
      { auth: true }
    );
    const sentBody = JSON.parse(String(calls[1].init?.body));
    assert.equal(sentBody.hourly_rate, null);
    assert.equal(sentBody.full_day_rate, null);
    assert.equal(sentBody.min_booking_hours, null);
    assert.equal(sentBody.max_occupancy, null);

    await assert.rejects(
      () => apiPost("/rooms/999", {}, { auth: true }),
      (err: unknown) => err instanceof ApiError && err.status === 403 && err.code === "forbidden"
    );
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("patchStaffRoomStatus sends PATCH with auth, handles omitted/explicit/null notes, and surfaces 403/409 errors", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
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

  setStoredTokens({ access_token: "mgr-access-token", refresh_token: "mgr-refresh-token" });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });

    if (url.endsWith("/rooms/403/status")) {
      return new Response(
        JSON.stringify({ error: "forbidden", message: "You do not have access to this branch." }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/rooms/409/status")) {
      return new Response(
        JSON.stringify({
          error: "booking_conflict",
          message: "Cannot change room status away from 'occupied' while a checked-in booking exists.",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } }
      );
    }

    const parsedBody = JSON.parse(String(init?.body)) as { status: StaffRoom["status"]; notes?: string | null };
    return new Response(
      JSON.stringify({
        message: "Room status updated successfully.",
        room: {
          ...OVERRIDDEN_ROOM,
          id: 11,
          status: parsedBody.status,
          notes: "notes" in parsedBody ? parsedBody.notes ?? null : OVERRIDDEN_ROOM.notes,
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    // 1. Omitted notes leaves "notes" key out of payload completely
    const cleaned = await patchStaffRoomStatus(11, "available");
    assert.equal(calls[0].url, "http://127.0.0.1:5000/api/rooms/11/status");
    assert.equal(calls[0].init?.method, "PATCH");
    assert.equal(
      (calls[0].init?.headers as Record<string, string>).Authorization,
      "Bearer mgr-access-token"
    );
    const bodyOmitted = JSON.parse(String(calls[0].init?.body)) as Record<string, unknown>;
    assert.deepEqual(bodyOmitted, { status: "available" });
    assert.equal(Object.prototype.hasOwnProperty.call(bodyOmitted, "notes"), false);
    assert.equal(cleaned.status, "available");

    // 2. Explicit string notes and explicit null notes are serialized accurately
    const withNotes = await patchStaffRoomStatus(11, "maintenance", "AC servicing");
    assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {
      status: "maintenance",
      notes: "AC servicing",
    });
    assert.equal(withNotes.notes, "AC servicing");

    const clearedNotes = await patchStaffRoomStatus(11, "available", null);
    assert.deepEqual(JSON.parse(String(calls[2].init?.body)), {
      status: "available",
      notes: null,
    });
    assert.equal(clearedNotes.notes, null);

    // 3. 403 and 409 errors propagate as ApiError with status and code
    await assert.rejects(
      () => patchStaffRoomStatus(403, "available"),
      (err: unknown) => err instanceof ApiError && err.status === 403 && err.code === "forbidden"
    );
    await assert.rejects(
      () => patchStaffRoomStatus(409, "available"),
      (err: unknown) =>
        err instanceof ApiError && err.status === 409 && err.code === "booking_conflict"
    );
  } finally {
    clearStoredTokens();
    globalThis.fetch = originalFetch;
    delete (globalThis as unknown as { window?: unknown }).window;
  }
});

test("category payload builder and formatters support missing null rates without zero fallback", () => {
  const unpriced = validateAndBuildCategoryPayload({
    isEdit: false,
    isOwner: true,
    branchId: "1",
    name: "Standard",
    description: "Temp dev category",
    baseHourlyRate: "",
    baseFullDayRate: "   ",
    minBookingHours: "1",
    maxOccupancy: "2",
    isActive: true,
  });
  assert.equal(unpriced.ok, true);
  if (!unpriced.ok) return;
  assert.equal(unpriced.payload.base_hourly_rate, null);
  assert.equal(unpriced.payload.base_full_day_rate, null);

  const partial = validateAndBuildCategoryPayload({
    isEdit: true,
    isOwner: false,
    branchId: "1",
    name: "Standard",
    description: "",
    baseHourlyRate: "450.5",
    baseFullDayRate: "",
    minBookingHours: "1",
    maxOccupancy: "2",
    isActive: true,
  });
  assert.equal(partial.ok, true);
  if (!partial.ok) return;
  assert.equal(partial.payload.base_hourly_rate, 450.5);
  assert.equal(partial.payload.base_full_day_rate, null);

  const negativeRejected = validateAndBuildCategoryPayload({
    isEdit: false,
    isOwner: true,
    branchId: "1",
    name: "Bad Negative",
    description: "",
    baseHourlyRate: "-10",
    baseFullDayRate: "",
    minBookingHours: "1",
    maxOccupancy: "2",
    isActive: true,
  });
  assert.equal(negativeRejected.ok, false);

  assert.equal(formatOptionalInr(null), "Price not configured");
  assert.equal(formatOptionalInr(undefined, "Not set"), "Not set");
  assert.equal(formatOptionalInr(750), formatInr(750));
  assert.equal(
    formatCategoryRateOptionLabel({
      name: "Standard",
      base_hourly_rate: null,
      base_full_day_rate: null,
    }),
    "Standard (Price not configured)"
  );
  assert.match(
    formatCategoryRateOptionLabel({
      name: "Standard",
      base_hourly_rate: 500,
      base_full_day_rate: null,
    }),
    /Hourly|500.*Full-day: Not set/
  );
  assert.equal(
    formatCategoryRateOptionLabel({
      name: "Deluxe",
      base_hourly_rate: 750,
      base_full_day_rate: 4500,
    }),
    `Deluxe (${formatInr(750)}/hr · ${formatInr(4500)}/day)`
  );
});
