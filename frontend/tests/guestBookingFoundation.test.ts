import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import type { PublicAvailableRoom } from "../src/types/api";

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

const { ApiError, apiGet, setStoredTokens, clearStoredTokens } = await import(
  "../src/services/api.ts"
);
const {
  cancelPublicGuestBooking,
  createPublicGuestBooking,
  fetchPublicGuestBooking,
} = await import("../src/services/publicApi.ts");
const {
  PAST_CHECKIN_ERROR_MESSAGE,
  PAST_CHECKIN_GRACE_MS,
  getConfiguredRateForBookingType,
  isPublicRoomBookableWithPricing,
  toIsoUtc,
  validateAvailabilityInput,
  validateGuestAvailabilityInput,
  validateGuestCheckInLocal,
} = await import("../src/utils/availability.ts");
const {
  formatDateToPropertyDateTimeLocal,
  formatNextPropertyMinuteLocal,
  getMsUntilNextPropertyMinute,
  subscribePropertyMinuteRollover,
} = await import("../src/utils/propertyTime.ts");
const {
  buildCreatePublicBookingPayload,
  formatGuestBookingApiError,
  validateGuestBookingDetails,
} = await import("../src/utils/guestBooking.ts");
const {
  clearExpiredGuestBookingTokens,
  clearInMemoryGuestBookingTokens,
  getGuestBookingToken,
  normalizeGuestBookingReference,
  removeGuestBookingToken,
  saveGuestBookingToken,
  saveGuestBookingTokenWithResult,
} = await import("../src/utils/guestTokenStorage.ts");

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

function installMockBrowserStorage(options?: { throwOnAccess?: boolean }) {
  const local = createMemoryStorage();
  const session = createMemoryStorage();
  if (options?.throwOnAccess) {
    (globalThis as unknown as { window?: unknown }).window = {
      get localStorage() {
        throw new DOMException("Blocked", "SecurityError");
      },
      get sessionStorage() {
        throw new DOMException("Blocked", "SecurityError");
      },
    };
  } else {
    (globalThis as unknown as { window?: unknown }).window = {
      localStorage: local,
      sessionStorage: session,
    };
  }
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

function buildAvailableRoom(overrides: Partial<PublicAvailableRoom> = {}): PublicAvailableRoom {
  return {
    id: 101,
    branch_id: 1,
    category_id: 1,
    room_number: "101",
    floor: 1,
    is_ac: true,
    amenities: ["Wi-Fi", "Desk"],
    effective_hourly_rate: 750,
    effective_full_day_rate: 4500,
    effective_min_booking_hours: 2,
    effective_max_occupancy: 2,
    category: {
      id: 1,
      name: "Standard",
      description: "Standard stay category",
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
    booking_type: "hourly",
    duration_units: 3,
    unit_rate: 750,
    estimated_total: 2250,
    ...overrides,
  };
}

test("IST conversion maps 2026-12-11T10:00 to 2026-12-11T04:30:00.000Z and validates duration", () => {
  assert.equal(toIsoUtc("2026-12-11T10:00"), "2026-12-11T04:30:00.000Z");
  assert.equal(toIsoUtc("2026-12-12T01:30"), "2026-12-11T20:00:00.000Z");
  assert.equal(toIsoUtc("2024-02-29T10:00"), "2024-02-29T04:30:00.000Z");

  const validation = validateAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2026-12-11T10:00",
    checkOutLocal: "2026-12-11T13:00",
    guestCountInput: "2",
    minBookingHours: 2,
    maxOccupancy: 2,
    referenceNowMs: Date.parse("2026-12-11T04:00:00.000Z"),
  });
  assert.deepEqual(validation, {
    ok: true,
    checkInIso: "2026-12-11T04:30:00.000Z",
    checkOutIso: "2026-12-11T07:30:00.000Z",
    guestCount: 2,
    durationUnits: 3,
  });
});

test("IST conversion remains identical regardless of host OS timezone (UTC & America/New_York)", () => {
  const propertyTimeUrl = pathToFileURL(path.resolve(SRC_ROOT, "utils/propertyTime.ts")).href;
  for (const tz of ["UTC", "America/New_York", "Asia/Kolkata"]) {
    const script = [
      `import ts from "typescript";`,
      `import fs from "node:fs";`,
      `import { fileURLToPath } from "node:url";`,
      `const src = fs.readFileSync(fileURLToPath(${JSON.stringify(propertyTimeUrl)}), "utf8");`,
      `const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;`,
      `const mod = await import("data:text/javascript;base64," + Buffer.from(out).toString("base64"));`,
      `const parsed = mod.parsePropertyDateTimeLocalToDate("2026-12-11T10:00");`,
      `if (!parsed || parsed.toISOString() !== "2026-12-11T04:30:00.000Z") { process.exit(2); }`,
    ].join(" ");
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: path.resolve(TEST_DIR, ".."),
        env: { ...process.env, TZ: tz },
        encoding: "utf8",
      }
    );
    assert.equal(result.status, 0, `Expected IST conversion to match under TZ=${tz}: ${result.stderr}`);
  }
});

test("Invalid and impossible datetime strings are rejected safely", () => {
  assert.equal(toIsoUtc(""), null);
  assert.equal(toIsoUtc("not-a-date"), null);
  assert.equal(toIsoUtc("2026-02-29T10:00"), null);
  assert.equal(toIsoUtc("2026-04-31T10:00"), null);
  assert.equal(toIsoUtc("2026-13-01T10:00"), null);
  assert.equal(toIsoUtc("2026-12-11T25:00"), null);
  assert.equal(toIsoUtc("2026-02-29T10:00:00Z"), null);

  const invalidResult = validateAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2026-02-29T10:00",
    checkOutLocal: "2026-03-01T12:00",
    guestCountInput: "1",
  });
  assert.equal(invalidResult.ok, false);
});

test("Guest booking requests send X-Guest-Token strictly via header and never attach staff Bearer JWTs", async () => {
  installMockBrowserStorage();
  setStoredTokens({
    access_token: "staff-access-secret-jwt",
    refresh_token: "staff-refresh-secret-jwt",
  });

  const capturedCalls: Array<{
    url: string;
    method: string | undefined;
    headers: Headers;
    body: string | undefined;
  }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedCalls.push({
      url: String(input),
      method: init?.method,
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (String(input).endsWith("/cancel")) {
      return jsonResponse({
        message: "Booking cancelled successfully.",
        booking: {
          id: 1,
          booking_reference: "HGR-TOKEN01",
          status: "cancelled",
        },
      });
    }
    if (init?.method === "POST") {
      return jsonResponse(
        {
          message: "Booking confirmed successfully.",
          booking: { id: 1, booking_reference: "HGR-TOKEN01", status: "confirmed" },
          guest_token: "signed-guest-token-value",
          guest_token_expires_at: "2026-12-20T00:00:00Z",
        },
        201
      );
    }
    return jsonResponse({
      booking: { id: 1, booking_reference: "HGR-TOKEN01", status: "confirmed" },
    });
  }) as typeof fetch;

  try {
    await createPublicGuestBooking({
      branch_id: 1,
      room_id: 101,
      booking_type: "hourly",
      booking_source: "online",
      check_in_at: "2026-12-11T04:30:00.000Z",
      check_out_at: "2026-12-11T07:30:00.000Z",
      guest_count: 1,
      full_name: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 9876543210",
    });

    await fetchPublicGuestBooking(" hgr-token01 ", "signed-guest-token-value");
    await cancelPublicGuestBooking("hgr-token01", "signed-guest-token-value", {
      cancellation_reason: "Plans changed",
    });

    assert.equal(capturedCalls.length, 3);
    for (const call of capturedCalls) {
      assert.equal(call.headers.get("Authorization"), null);
      assert.equal(call.url.includes("signed-guest-token-value"), false);
      assert.equal(call.url.includes("guest_token="), false);
      assert.equal(call.url.includes("token="), false);
    }

    assert.equal(capturedCalls[1].method, "GET");
    assert.ok(capturedCalls[1].url.endsWith("/api/public/bookings/HGR-TOKEN01"));
    assert.equal(capturedCalls[1].headers.get("X-Guest-Token"), "signed-guest-token-value");

    assert.equal(capturedCalls[2].method, "PATCH");
    assert.ok(capturedCalls[2].url.endsWith("/api/public/bookings/HGR-TOKEN01/cancel"));
    assert.equal(capturedCalls[2].headers.get("X-Guest-Token"), "signed-guest-token-value");
  } finally {
    globalThis.fetch = originalFetch;
    clearStoredTokens();
  }
});

test("Existing authenticated API requests preserve staff JWT Authorization header", async () => {
  installMockBrowserStorage();
  setStoredTokens({
    access_token: "staff-access-jwt",
    refresh_token: "staff-refresh-jwt",
  });

  let seenAuthHeader: string | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    seenAuthHeader = new Headers(init?.headers).get("Authorization");
    return jsonResponse({ ok: true });
  }) as typeof fetch;

  try {
    await apiGet<{ ok: boolean }>("/auth/me", { auth: true });
    assert.equal(seenAuthHeader, "Bearer staff-access-jwt");
  } finally {
    globalThis.fetch = originalFetch;
    clearStoredTokens();
  }
});

test("Guest token sessionStorage isolates by reference, cleans expired entries, and tolerates blocked storage", () => {
  const { local, session } = installMockBrowserStorage();
  const nowMs = Date.parse("2026-12-10T12:00:00.000Z");

  assert.equal(normalizeGuestBookingReference(" hgr-ref01 "), "HGR-REF01");

  const savedA = saveGuestBookingToken("hgr-aaa", "tok-aaa", "2026-12-15T12:00:00.000Z", nowMs);
  const savedB = saveGuestBookingToken("HGR-BBB", "tok-bbb", "2026-12-16T12:00:00.000Z", nowMs);
  assert.equal(savedA, true);
  assert.equal(savedB, true);
  assert.equal(local.length, 0);

  assert.deepEqual(getGuestBookingToken("HGR-AAA", nowMs), {
    token: "tok-aaa",
    expiresAt: "2026-12-15T12:00:00.000Z",
  });
  assert.deepEqual(getGuestBookingToken("hgr-bbb", nowMs), {
    token: "tok-bbb",
    expiresAt: "2026-12-16T12:00:00.000Z",
  });

  // Expired token rejected and evicted on read
  const expiredCheckTime = Date.parse("2026-12-15T13:00:00.000Z");
  assert.equal(getGuestBookingToken("HGR-AAA", expiredCheckTime), null);
  assert.equal(session.getItem("hotelhgrand_guest_booking_token:HGR-AAA"), null);
  assert.deepEqual(getGuestBookingToken("HGR-BBB", expiredCheckTime), {
    token: "tok-bbb",
    expiresAt: "2026-12-16T12:00:00.000Z",
  });

  // Corrupted JSON entry is rejected and cleaned up
  session.setItem("hotelhgrand_guest_booking_token:HGR-CORRUPT", "{bad-json");
  assert.equal(getGuestBookingToken("HGR-CORRUPT", nowMs), null);
  assert.equal(session.getItem("hotelhgrand_guest_booking_token:HGR-CORRUPT"), null);

  clearExpiredGuestBookingTokens(Date.parse("2026-12-16T13:00:00.000Z"));
  assert.equal(session.getItem("hotelhgrand_guest_booking_token:HGR-BBB"), null);

  saveGuestBookingToken("HGR-REM", "tok-rem", "2026-12-20T12:00:00.000Z", nowMs);
  removeGuestBookingToken("hgr-rem");
  assert.equal(getGuestBookingToken("HGR-REM", nowMs), null);

  // Blocked sessionStorage throws on write/read: retains in memory without crashing
  clearInMemoryGuestBookingTokens();
  installMockBrowserStorage({ throwOnAccess: true });
  assert.equal(
    saveGuestBookingToken("HGR-BLOCKED", "tok-blocked", "2026-12-20T12:00:00.000Z", nowMs),
    false
  );
  assert.deepEqual(getGuestBookingToken("hgr-blocked", nowMs), {
    token: "tok-blocked",
    expiresAt: "2026-12-20T12:00:00.000Z",
  });
  assert.equal(getGuestBookingToken("HGR-OTHER", nowMs), null);

  // Write succeeds to memory even when sessionStorage.setItem throws; read throws also falls back
  const selectiveSession = createMemoryStorage();
  let throwSet = true;
  let throwGet = false;
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: createMemoryStorage(),
    sessionStorage: {
      get length() {
        return selectiveSession.length;
      },
      clear: () => selectiveSession.clear(),
      key: (i: number) => selectiveSession.key(i),
      removeItem: (k: string) => selectiveSession.removeItem(k),
      getItem: (k: string) => {
        if (throwGet) {
          throw new DOMException("Read blocked", "SecurityError");
        }
        return selectiveSession.getItem(k);
      },
      setItem: (k: string, v: string) => {
        if (throwSet) {
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        selectiveSession.setItem(k, v);
      },
    },
  };

  const memOnlyOutcome = saveGuestBookingTokenWithResult(
    "HGR-MEM-WRITE",
    "tok-mem-write",
    "2026-12-20T12:00:00.000Z",
    nowMs
  );
  assert.deepEqual(memOnlyOutcome, {
    retainedInMemory: true,
    persistedToSessionStorage: false,
  });
  assert.deepEqual(getGuestBookingToken("HGR-MEM-WRITE", nowMs), {
    token: "tok-mem-write",
    expiresAt: "2026-12-20T12:00:00.000Z",
  });

  throwSet = false;
  saveGuestBookingToken("HGR-MEM-READ", "tok-mem-read", "2026-12-20T12:00:00.000Z", nowMs);
  throwGet = true;
  assert.deepEqual(getGuestBookingToken("HGR-MEM-READ", nowMs), {
    token: "tok-mem-read",
    expiresAt: "2026-12-20T12:00:00.000Z",
  });
  assert.equal(
    getGuestBookingToken("HGR-MEM-READ", Date.parse("2026-12-21T00:00:00.000Z")),
    null
  );

  assert.doesNotThrow(() => removeGuestBookingToken("HGR-BLOCKED"));
  assert.doesNotThrow(() => clearExpiredGuestBookingTokens(nowMs));
  clearInMemoryGuestBookingTokens();
});

test("Pricing guard blocks null/missing/non-finite rates and estimated totals, allowing valid configured pricing", () => {
  const unpricedHourly = buildAvailableRoom({
    effective_hourly_rate: null,
    category: {
      id: 1,
      name: "Standard",
      description: null,
      max_occupancy: 2,
      min_booking_hours: 1,
      base_hourly_rate: null,
      base_full_day_rate: 4500,
    },
    unit_rate: undefined,
    estimated_total: undefined,
  });
  assert.equal(getConfiguredRateForBookingType(unpricedHourly, "hourly"), null);
  assert.equal(isPublicRoomBookableWithPricing(unpricedHourly, "hourly"), false);

  const missingTotal = buildAvailableRoom({
    estimated_total: undefined,
  });
  assert.equal(isPublicRoomBookableWithPricing(missingTotal, "hourly"), false);

  const nonFiniteRate = buildAvailableRoom({
    effective_hourly_rate: Number.NaN,
    estimated_total: 1500,
  });
  assert.equal(isPublicRoomBookableWithPricing(nonFiniteRate, "hourly"), false);

  const nonFiniteTotal = buildAvailableRoom({
    estimated_total: Number.POSITIVE_INFINITY,
  });
  assert.equal(isPublicRoomBookableWithPricing(nonFiniteTotal, "hourly"), false);

  const zeroRate = buildAvailableRoom({
    effective_hourly_rate: 0,
    category: {
      id: 1,
      name: "Standard",
      description: null,
      max_occupancy: 2,
      min_booking_hours: 1,
      base_hourly_rate: 0,
      base_full_day_rate: 4500,
    },
    unit_rate: 0,
    estimated_total: 0,
  });
  assert.equal(getConfiguredRateForBookingType(zeroRate, "hourly"), null);
  assert.equal(isPublicRoomBookableWithPricing(zeroRate, "hourly"), false);

  const zeroUnitRate = buildAvailableRoom({
    effective_hourly_rate: 750,
    unit_rate: 0,
    estimated_total: 1500,
  });
  assert.equal(isPublicRoomBookableWithPricing(zeroUnitRate, "hourly"), false);

  const zeroEstimatedTotal = buildAvailableRoom({
    effective_hourly_rate: 750,
    unit_rate: 750,
    estimated_total: 0,
  });
  assert.equal(isPublicRoomBookableWithPricing(zeroEstimatedTotal, "hourly"), false);

  const negativeRate = buildAvailableRoom({
    effective_hourly_rate: -200,
    unit_rate: -200,
    estimated_total: -400,
  });
  assert.equal(getConfiguredRateForBookingType(negativeRate, "hourly"), null);
  assert.equal(isPublicRoomBookableWithPricing(negativeRate, "hourly"), false);

  const negativeTotal = buildAvailableRoom({
    estimated_total: -100,
  });
  assert.equal(isPublicRoomBookableWithPricing(negativeTotal, "hourly"), false);

  const zeroBuildBlocked = buildCreatePublicBookingPayload({
    room: zeroEstimatedTotal,
    schedule: {
      bookingType: "hourly",
      checkInLocal: "2026-12-11T10:00",
      checkOutLocal: "2026-12-11T13:00",
      guestCountInput: "2",
      minBookingHours: 2,
      maxOccupancy: 2,
      referenceNowMs: Date.parse("2026-12-11T04:00:00.000Z"),
    },
    guest: {
      fullName: "Asha Rao",
      email: "Asha@Example.com",
      phone: "+91 9876543210",
    },
  });
  assert.equal(zeroBuildBlocked.ok, false);

  const validRoom = buildAvailableRoom();
  assert.equal(getConfiguredRateForBookingType(validRoom, "hourly"), 750);
  assert.equal(isPublicRoomBookableWithPricing(validRoom, "hourly"), true);

  const blockedBuild = buildCreatePublicBookingPayload({
    room: unpricedHourly,
    schedule: {
      bookingType: "hourly",
      checkInLocal: "2026-12-11T10:00",
      checkOutLocal: "2026-12-11T13:00",
      guestCountInput: "2",
      minBookingHours: 2,
      maxOccupancy: 2,
      referenceNowMs: Date.parse("2026-12-11T04:00:00.000Z"),
    },
    guest: {
      fullName: "Asha Rao",
      email: "Asha@Example.com",
      phone: "+91 9876543210",
    },
  });
  assert.equal(blockedBuild.ok, false);

  const validBuild = buildCreatePublicBookingPayload({
    room: validRoom,
    schedule: {
      bookingType: "hourly",
      checkInLocal: "2026-12-11T10:00",
      checkOutLocal: "2026-12-11T13:00",
      guestCountInput: "2",
      minBookingHours: 2,
      maxOccupancy: 2,
      referenceNowMs: Date.parse("2026-12-11T04:00:00.000Z"),
    },
    guest: {
      fullName: "  Asha Rao ",
      email: " ASHA@Example.com ",
      phone: " +91 9876543210 ",
      specialRequests: "  Early kettle setup  ",
    },
  });
  assert.deepEqual(validBuild, {
    ok: true,
    payload: {
      branch_id: 1,
      room_id: 101,
      booking_type: "hourly",
      booking_source: "online",
      check_in_at: "2026-12-11T04:30:00.000Z",
      check_out_at: "2026-12-11T07:30:00.000Z",
      guest_count: 2,
      full_name: "Asha Rao",
      email: "asha@example.com",
      phone: "+919876543210",
      special_requests: "Early kettle setup",
    },
  });
});

test("Guest booking validation and HTTP 429 Retry-After + error mapping behave safely", async () => {
  installMockBrowserStorage();

  const invalidGuest = validateGuestBookingDetails({
    fullName: "   ",
    email: "bad-email",
    phone: "123",
    specialRequests: "x".repeat(1001),
  });
  assert.equal(invalidGuest.ok, false);
  if (!invalidGuest.ok) {
    assert.ok(invalidGuest.fieldErrors.fullName);
    assert.ok(invalidGuest.fieldErrors.email);
    assert.ok(invalidGuest.fieldErrors.phone);
    assert.ok(invalidGuest.fieldErrors.specialRequests);
  }

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    jsonResponse(
      {
        error: "rate_limit_exceeded",
        message: "Too many booking attempts.",
      },
      429,
      { "Retry-After": "45" }
    )) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        createPublicGuestBooking({
          branch_id: 1,
          room_id: 101,
          booking_type: "hourly",
          check_in_at: "2026-12-11T04:30:00.000Z",
          check_out_at: "2026-12-11T07:30:00.000Z",
          full_name: "Asha Rao",
          email: "asha@example.com",
          phone: "+91 9876543210",
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 429);
        assert.equal(err.code, "rate_limit_exceeded");
        assert.equal(err.retryAfterSeconds, 45);
        assert.match(formatGuestBookingApiError(err), /45 seconds/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  const contactErr = formatGuestBookingApiError(
    new ApiError(409, "guest_contact_unavailable", "backend msg")
  );
  assert.equal(contactErr.toLowerCase().includes("password"), false);
  assert.equal(contactErr.toLowerCase().includes("staff"), false);

  assert.match(
    formatGuestBookingApiError(new ApiError(400, "pricing_not_configured", "No price")),
    /Pricing is not configured/
  );
  assert.match(
    formatGuestBookingApiError(new ApiError(409, "booking_conflict", "Overlap")),
    /no longer available/
  );
  assert.match(
    formatGuestBookingApiError(new ApiError(401, "guest_token_expired", "Expired")),
    /cannot be verified/
  );

  // Unexpected non-ApiError and 5xx server errors are sanitized to a safe fallback
  const nonApiErr = formatGuestBookingApiError(
    new Error("TypeError: SELECT * FROM bookings at C:\\secret\\stack.ts:42")
  );
  assert.equal(nonApiErr, "Unable to process your booking request. Please try again.");
  assert.equal(nonApiErr.includes("SELECT"), false);
  assert.equal(nonApiErr.includes("stack.ts"), false);

  const unexpected500 = formatGuestBookingApiError(
    new ApiError(500, "internal_server_error", "sqlalchemy.exc.OperationalError: password=secret")
  );
  assert.equal(unexpected500, "Unable to process your booking request. Please try again.");
  assert.equal(unexpected500.includes("OperationalError"), false);
  assert.equal(unexpected500.includes("password"), false);

  const unexpected502 = formatGuestBookingApiError(
    new ApiError(502, "bad_gateway", "Upstream internal proxy failure 10.0.0.5")
  );
  assert.equal(unexpected502, "Unable to process your booking request. Please try again.");
  assert.equal(unexpected502.includes("10.0.0.5"), false);

  // Known safe guest-facing 4xx errors remain intact
  assert.equal(
    formatGuestBookingApiError(
      new ApiError(409, "room_unavailable", "Room is currently unavailable (cleaning).")
    ),
    "Room is currently unavailable (cleaning)."
  );
  assert.equal(
    formatGuestBookingApiError(
      new ApiError(
        400,
        "check_in_in_past",
        "Check-in date and time cannot be in the past. Please select a current or future time (Asia/Kolkata IST)."
      )
    ),
    "Check-in date and time cannot be in the past. Please select a current or future time (Asia/Kolkata IST)."
  );
});

test("Stage 5B.2D Phase 2B: strict past check-in validation compares exact IST timestamps across OS timezones and clears on valid update", () => {
  assert.equal(PAST_CHECKIN_GRACE_MS, 0);

  // Reference instant: 2026-12-15T10:00:00+05:30 (2026-12-15T04:30:00.000Z)
  const refNowMs = Date.parse("2026-12-15T04:30:00.000Z");

  // 1. Past calendar date rejected
  const pastDateRes = validateGuestAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2026-12-14T10:00",
    checkOutLocal: "2026-12-14T13:00",
    guestCountInput: "1",
    referenceNowMs: refNowMs,
  });
  assert.equal(pastDateRes.ok, false);
  if (!pastDateRes.ok) {
    assert.equal(pastDateRes.error, PAST_CHECKIN_ERROR_MESSAGE);
  }

  // 2. Earlier time on current date rejected (strict timestamp comparison: 09:59 IST < 10:00 IST)
  const earlierSameDay = validateGuestAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2026-12-15T09:59",
    checkOutLocal: "2026-12-15T12:59",
    guestCountInput: "1",
    referenceNowMs: refNowMs,
  });
  assert.equal(earlierSameDay.ok, false);
  if (!earlierSameDay.ok) {
    assert.match(earlierSameDay.error, /Asia\/Kolkata/i);
  }

  // Even at exact start of minute (10:00:00), minute 10:00 has started so earliest selectable is 10:01
  assert.equal(
    validateGuestCheckInLocal("2026-12-15T10:00", refNowMs),
    PAST_CHECKIN_ERROR_MESSAGE
  );

  // 3. Started minute (10:00 at 10:00:00) is rejected; next full minute (10:01) & future time accepted
  const startedMinute = validateGuestAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2026-12-15T10:00",
    checkOutLocal: "2026-12-15T13:00",
    guestCountInput: "1",
    referenceNowMs: refNowMs,
  });
  assert.equal(startedMinute.ok, false);

  const nextMinute = validateGuestAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2026-12-15T10:01",
    checkOutLocal: "2026-12-15T13:01",
    guestCountInput: "1",
    referenceNowMs: refNowMs,
  });
  assert.equal(nextMinute.ok, true);

  // 4. Future date accepted
  const futureDate = validateGuestAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2026-12-16T10:00",
    checkOutLocal: "2026-12-16T13:00",
    guestCountInput: "1",
    referenceNowMs: refNowMs,
  });
  assert.equal(futureDate.ok, true);

  // 5. Live field error transitions from invalid to cleared when user picks valid future time
  assert.equal(validateGuestCheckInLocal("", refNowMs), null);
  assert.equal(validateGuestCheckInLocal("2026-12-15T09:30", refNowMs), PAST_CHECKIN_ERROR_MESSAGE);
  assert.equal(validateGuestCheckInLocal("2026-12-15T10:05", refNowMs), null);

  // Staff/shared validateAvailabilityInput remains permissive by default
  const staffHistorical = validateAvailabilityInput({
    bookingType: "hourly",
    checkInLocal: "2025-01-10T10:00",
    checkOutLocal: "2025-01-10T13:00",
    guestCountInput: "1",
  });
  assert.equal(staffHistorical.ok, true);

  // 6 & 7. Timestamp validation and IST min-formatting remain identical regardless of host OS timezone
  assert.equal(
    formatDateToPropertyDateTimeLocal(new Date("2026-12-15T04:30:00.000Z")),
    "2026-12-15T10:00"
  );
  const propertyTimeUrl = pathToFileURL(path.resolve(SRC_ROOT, "utils/propertyTime.ts")).href;
  const availabilityUrl = pathToFileURL(path.resolve(SRC_ROOT, "utils/availability.ts")).href;
  for (const tz of ["UTC", "America/New_York", "Asia/Kolkata"]) {
    const script = [
      `import ts from "typescript";`,
      `import fs from "node:fs";`,
      `import { fileURLToPath } from "node:url";`,
      `const propSrc = fs.readFileSync(fileURLToPath(${JSON.stringify(propertyTimeUrl)}), "utf8");`,
      `const propOut = ts.transpileModule(propSrc, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;`,
      `const propMod = await import("data:text/javascript;base64," + Buffer.from(propOut).toString("base64"));`,
      `if (propMod.formatDateToPropertyDateTimeLocal(new Date("2026-12-15T04:30:00.000Z")) !== "2026-12-15T10:00") { process.exit(3); }`,
      `// Verify past vs future boundary across midnight UTC/EST: 2026-12-15T01:00 IST == 2026-12-14T19:30Z`,
      `const midnightRefMs = Date.parse("2026-12-14T19:30:00.000Z");`,
      `const checkPast = propMod.parsePropertyDateTimeLocalToDate("2026-12-15T00:59");`,
      `const checkFuture = propMod.parsePropertyDateTimeLocalToDate("2026-12-15T01:01");`,
      `if (!checkPast || checkPast.getTime() >= midnightRefMs) { process.exit(4); }`,
      `if (!checkFuture || checkFuture.getTime() < midnightRefMs) { process.exit(5); }`,
    ].join(" ");
    const res = spawnSync(
      process.execPath,
      ["--input-type=module", "--experimental-strip-types", "-e", script],
      { env: { ...process.env, TZ: tz }, encoding: "utf8" }
    );
    assert.equal(res.status, 0, `IST timezone boundary check failed for TZ=${tz}: ${res.stderr} (${availabilityUrl})`);
  }
});

test("Stage 5B.2D Phase 2B.1: next-minute minimum calculation, midnight rollover, TZ independence, and fake-timer cleanup", () => {
  // Exact boundary table in Asia/Kolkata (+05:30)
  assert.equal(
    formatNextPropertyMinuteLocal(Date.parse("2026-12-13T17:30:00+05:30")),
    "2026-12-13T17:31"
  );
  assert.equal(
    formatNextPropertyMinuteLocal(Date.parse("2026-12-13T17:30:01+05:30")),
    "2026-12-13T17:31"
  );
  assert.equal(
    formatNextPropertyMinuteLocal(Date.parse("2026-12-13T17:30:59+05:30")),
    "2026-12-13T17:31"
  );
  assert.equal(
    formatNextPropertyMinuteLocal(Date.parse("2026-12-13T17:31:00+05:30")),
    "2026-12-13T17:32"
  );

  // Midnight and year-end rollovers in Asia/Kolkata
  assert.equal(
    formatNextPropertyMinuteLocal(Date.parse("2026-12-13T23:59:15+05:30")),
    "2026-12-14T00:00"
  );
  assert.equal(
    formatNextPropertyMinuteLocal(Date.parse("2026-12-31T23:59:59+05:30")),
    "2027-01-01T00:00"
  );

  // Delay until next full minute boundary
  assert.equal(
    getMsUntilNextPropertyMinute(Date.parse("2026-12-13T17:30:15.000+05:30")),
    45_000
  );
  assert.equal(
    getMsUntilNextPropertyMinute(Date.parse("2026-12-13T17:31:00.000+05:30")),
    60_000
  );

  // Browser OS timezone independence
  const propertyTimeUrl = pathToFileURL(path.resolve(SRC_ROOT, "utils/propertyTime.ts")).href;
  for (const tz of ["UTC", "America/New_York", "Asia/Kolkata"]) {
    const script = [
      `import ts from "typescript";`,
      `import fs from "node:fs";`,
      `import { fileURLToPath } from "node:url";`,
      `const src = fs.readFileSync(fileURLToPath(${JSON.stringify(propertyTimeUrl)}), "utf8");`,
      `const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;`,
      `const mod = await import("data:text/javascript;base64," + Buffer.from(out).toString("base64"));`,
      `if (mod.formatNextPropertyMinuteLocal(Date.parse("2026-12-13T17:30:15+05:30")) !== "2026-12-13T17:31") process.exit(2);`,
      `if (mod.formatNextPropertyMinuteLocal(Date.parse("2026-12-13T23:59:15+05:30")) !== "2026-12-14T00:00") process.exit(3);`,
    ].join(" ");
    const res = spawnSync(
      process.execPath,
      ["--input-type=module", "--experimental-strip-types", "-e", script],
      { env: { ...process.env, TZ: tz }, encoding: "utf8" }
    );
    assert.equal(res.status, 0, `Next-minute TZ check failed for TZ=${tz}: ${res.stderr}`);
  }

  // Deterministic fake timers for dynamic multi-minute rollover & unmount cleanup
  let fakeNowMs = Date.parse("2026-12-13T17:30:15.000+05:30");
  let nextTimerId = 1;
  const scheduled = new Map<number, { delayMs: number; cb: () => void }>();
  const clearedIds: number[] = [];
  const updates: Array<{ minLocal: string; selectedCheckInError: string | null }> = [];
  const selectedCheckIn = "2026-12-13T17:33";

  // Initially at 17:30:15, selected 17:33 is valid
  assert.equal(validateGuestCheckInLocal(selectedCheckIn, fakeNowMs), null);

  const cleanup = subscribePropertyMinuteRollover({
    nowFn: () => fakeNowMs,
    setTimeoutFn: (cb, delayMs) => {
      const id = nextTimerId++;
      scheduled.set(id, { delayMs, cb });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (id) => {
      const numId = id as unknown as number;
      clearedIds.push(numId);
      scheduled.delete(numId);
    },
    onMinuteChange: (nextMinLocal, nowMs) => {
      updates.push({
        minLocal: nextMinLocal,
        selectedCheckInError: validateGuestCheckInLocal(selectedCheckIn, nowMs),
      });
    },
  });

  // Boundary 1: 17:30:15 -> 17:31:00 (45s) => min 17:32, 17:33 still valid
  assert.equal(scheduled.size, 1);
  const timer1 = Array.from(scheduled.entries())[0];
  assert.equal(timer1[1].delayMs, 45_000);
  fakeNowMs += 45_000;
  scheduled.delete(timer1[0]);
  timer1[1].cb();

  // Boundary 2: 17:31:00 -> 17:32:00 (60s) => min 17:33, 17:33 still valid
  assert.equal(scheduled.size, 1);
  const timer2 = Array.from(scheduled.entries())[0];
  assert.equal(timer2[1].delayMs, 60_000);
  fakeNowMs += 60_000;
  scheduled.delete(timer2[0]);
  timer2[1].cb();

  // Boundary 3: 17:32:00 -> 17:33:00 (60s) => min 17:34, previously selected 17:33 becomes invalid!
  assert.equal(scheduled.size, 1);
  const timer3 = Array.from(scheduled.entries())[0];
  assert.equal(timer3[1].delayMs, 60_000);
  fakeNowMs += 60_000;
  scheduled.delete(timer3[0]);
  timer3[1].cb();

  assert.deepEqual(updates, [
    { minLocal: "2026-12-13T17:32", selectedCheckInError: null },
    { minLocal: "2026-12-13T17:33", selectedCheckInError: null },
    { minLocal: "2026-12-13T17:34", selectedCheckInError: PAST_CHECKIN_ERROR_MESSAGE },
  ]);

  // Verify timer4 for the 4th minute is already scheduled while still mounted
  assert.equal(scheduled.size, 1);
  const timer4 = Array.from(scheduled.entries())[0];
  assert.equal(timer4[1].delayMs, 60_000);

  // Unmount cleanup cancels timer4 and ignores any late callback
  cleanup();
  assert.equal(scheduled.size, 0);
  assert.deepEqual(clearedIds, [timer4[0]]);
  fakeNowMs += 60_000;
  timer4[1].cb();
  assert.equal(updates.length, 3);
  assert.equal(scheduled.size, 0);
});
