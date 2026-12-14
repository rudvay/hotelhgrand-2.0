import type {
  AcFilterValue,
  AuthUser,
  CreateRoomPayload,
  PublicBranch,
  RoomCategory,
  RoomCategoryPayload,
  RoomStatus,
  StaffRoom,
  UpdateRoomPayload,
} from "../types/api";
import { formatOptionalInr } from "./format";

export const PRESET_AMENITIES = [
  "Wi-Fi",
  "TV",
  "Geyser",
  "Work Desk",
  "Balcony",
  "Wardrobe",
  "Room Service",
  "Mini Fridge",
  "Coffee Maker",
  "Hair Dryer",
] as const;

export const MAX_AMENITIES_COUNT = 30;
export const MAX_AMENITY_LENGTH = 50;
export const MAX_CURRENCY_AMOUNT = 99_999_999.99;
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

export interface RoomFormState {
  branchId: string;
  categoryId: string;
  roomNumber: string;
  floor: string;
  isAc: boolean;
  amenities: string[];
  hourlyRateInput: string;
  fullDayRateInput: string;
  minBookingHoursInput: string;
  maxOccupancyInput: string;
  status: RoomStatus;
  isActive: boolean;
  notes: string;
}

export interface RoomFormErrors {
  branchId?: string;
  categoryId?: string;
  roomNumber?: string;
  floor?: string;
  amenities?: string;
  hourlyRateInput?: string;
  fullDayRateInput?: string;
  minBookingHoursInput?: string;
  maxOccupancyInput?: string;
}

export type AmenityValidationResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

export function validateAmenityCandidate(
  rawValue: string,
  existingAmenities: readonly string[]
): AmenityValidationResult {
  const cleaned = rawValue.trim();
  if (!cleaned) {
    return { ok: false, error: "Amenity name cannot be empty." };
  }
  if (cleaned.length > MAX_AMENITY_LENGTH) {
    return {
      ok: false,
      error: `Each amenity must not exceed ${MAX_AMENITY_LENGTH} characters.`,
    };
  }
  const lowered = cleaned.toLowerCase();
  if (existingAmenities.some((item) => item.trim().toLowerCase() === lowered)) {
    return { ok: false, error: `"${cleaned}" is already added to this room.` };
  }
  if (existingAmenities.length >= MAX_AMENITIES_COUNT) {
    return {
      ok: false,
      error: `A room can have at most ${MAX_AMENITIES_COUNT} amenities.`,
    };
  }
  return { ok: true, value: cleaned };
}

export function createInitialRoomFormState(options?: {
  room?: StaffRoom | null;
  defaultBranchId?: number | null;
  defaultCategoryId?: number | null;
}): RoomFormState {
  const room = options?.room ?? null;
  if (room) {
    return {
      branchId: String(room.branch_id),
      categoryId: String(room.category_id),
      roomNumber: room.room_number,
      floor: room.floor !== null ? String(room.floor) : "",
      isAc: room.is_ac,
      amenities: [...room.amenities],
      // Only populate custom overrides; leave empty when inheriting category defaults.
      hourlyRateInput: room.hourly_rate !== null ? String(room.hourly_rate) : "",
      fullDayRateInput: room.full_day_rate !== null ? String(room.full_day_rate) : "",
      minBookingHoursInput:
        room.min_booking_hours !== null ? String(room.min_booking_hours) : "",
      maxOccupancyInput: room.max_occupancy !== null ? String(room.max_occupancy) : "",
      status: room.status,
      isActive: room.is_active,
      notes: room.notes ?? "",
    };
  }

  return {
    branchId: options?.defaultBranchId ? String(options.defaultBranchId) : "",
    categoryId: options?.defaultCategoryId ? String(options.defaultCategoryId) : "",
    roomNumber: "",
    floor: "",
    isAc: true,
    amenities: [],
    hourlyRateInput: "",
    fullDayRateInput: "",
    minBookingHoursInput: "",
    maxOccupancyInput: "",
    status: "available",
    isActive: true,
    notes: "",
  };
}

function parseOptionalCurrencyInput(
  raw: string,
  label: string
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric < 0) {
      return { ok: false, error: `${label} must be 0 or greater.` };
    }
    return {
      ok: false,
      error: `${label} must be a valid non-negative amount with up to 2 decimal places.`,
    };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) {
    return { ok: false, error: `${label} must be 0 or greater.` };
  }
  if (num > MAX_CURRENCY_AMOUNT) {
    return { ok: false, error: `${label} must not exceed ${MAX_CURRENCY_AMOUNT}.` };
  }
  return { ok: true, value: Number(num.toFixed(2)) };
}

function parseOptionalIntInput(
  raw: string,
  label: string,
  minVal: number,
  maxVal: number
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  if (!/^-?\d+$/.test(trimmed)) {
    return { ok: false, error: `${label} must be a whole number.` };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < minVal || parsed > maxVal) {
    return {
      ok: false,
      error: `${label} must be between ${minVal} and ${maxVal}.`,
    };
  }
  return { ok: true, value: parsed };
}

export type BuildRoomPayloadResult =
  | {
      ok: true;
      createPayload: CreateRoomPayload;
      updatePayload: UpdateRoomPayload;
    }
  | {
      ok: false;
      errors: RoomFormErrors;
    };

export function validateAndBuildRoomPayload(
  form: RoomFormState,
  options: { isCreate: boolean; isOwner: boolean }
): BuildRoomPayloadResult {
  const errors: RoomFormErrors = {};

  let parsedBranchId: number | undefined;
  if (options.isCreate && options.isOwner) {
    const branchTrimmed = form.branchId.trim();
    const branchNum = Number(branchTrimmed);
    if (!branchTrimmed || !Number.isInteger(branchNum) || branchNum < 1) {
      errors.branchId = "Please select a branch.";
    } else {
      parsedBranchId = branchNum;
    }
  }

  const catTrimmed = form.categoryId.trim();
  const catNum = Number(catTrimmed);
  if (!catTrimmed || !Number.isInteger(catNum) || catNum < 1) {
    errors.categoryId = "Please select a room category.";
  }

  const cleanedRoomNumber = form.roomNumber.trim();
  if (!cleanedRoomNumber) {
    errors.roomNumber = "Room number is required.";
  } else if (cleanedRoomNumber.length > 20) {
    errors.roomNumber = "Room number must not exceed 20 characters.";
  }

  const floorResult = parseOptionalIntInput(form.floor, "Floor", INT32_MIN, INT32_MAX);
  if (!floorResult.ok) {
    errors.floor = floorResult.error;
  }

  const hourlyResult = parseOptionalCurrencyInput(form.hourlyRateInput, "Hourly rate override");
  if (!hourlyResult.ok) {
    errors.hourlyRateInput = hourlyResult.error;
  }

  const fullDayResult = parseOptionalCurrencyInput(
    form.fullDayRateInput,
    "Full-day rate override"
  );
  if (!fullDayResult.ok) {
    errors.fullDayRateInput = fullDayResult.error;
  }

  const minHoursResult = parseOptionalIntInput(
    form.minBookingHoursInput,
    "Minimum booking hours",
    1,
    INT32_MAX
  );
  if (!minHoursResult.ok) {
    errors.minBookingHoursInput = minHoursResult.error;
  }

  const maxOccResult = parseOptionalIntInput(
    form.maxOccupancyInput,
    "Maximum occupancy",
    1,
    INT32_MAX
  );
  if (!maxOccResult.ok) {
    errors.maxOccupancyInput = maxOccResult.error;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  const normalizedAmenities: string[] = [];
  const seen = new Set<string>();
  for (const item of form.amenities) {
    const cleaned = item.trim();
    if (!cleaned) {
      continue;
    }
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      normalizedAmenities.push(cleaned);
    }
  }

  const commonFields = {
    category_id: catNum,
    room_number: cleanedRoomNumber,
    floor: floorResult.ok ? floorResult.value : null,
    status: form.status,
    is_active: form.isActive,
    is_ac: form.isAc,
    amenities: normalizedAmenities,
    // Explicitly send null when empty so clearing an override restores category inheritance.
    hourly_rate: hourlyResult.ok ? hourlyResult.value : null,
    full_day_rate: fullDayResult.ok ? fullDayResult.value : null,
    min_booking_hours: minHoursResult.ok ? minHoursResult.value : null,
    max_occupancy: maxOccResult.ok ? maxOccResult.value : null,
    notes: form.notes.trim() ? form.notes.trim() : null,
  };

  const createPayload: CreateRoomPayload =
    parsedBranchId !== undefined
      ? { branch_id: parsedBranchId, ...commonFields }
      : { ...commonFields };

  return {
    ok: true,
    createPayload,
    updatePayload: commonFields,
  };
}

export function acFilterToQueryParam(filter: AcFilterValue): boolean | null {
  if (filter === "ac") {
    return true;
  }
  if (filter === "non_ac") {
    return false;
  }
  return null;
}

export function canManageInventory(user: AuthUser | null): boolean {
  return user?.role === "owner" || user?.role === "branch_manager";
}

export function getAuthorizedBranchOptions(
  user: AuthUser | null,
  branches: readonly PublicBranch[]
): PublicBranch[] {
  if (!user) {
    return [];
  }
  if (user.role === "owner") {
    return [...branches];
  }
  if (user.role === "branch_manager" && user.branch_id !== null) {
    return branches.filter((b) => b.id === user.branch_id);
  }
  return [];
}

export function formatRuleSourceLabel(
  overrideValue: number | null | undefined,
  categoryName?: string | null,
  customLabel = "Custom room setting"
): string {
  if (overrideValue !== null && overrideValue !== undefined) {
    return customLabel;
  }
  return categoryName ? `Inherited from ${categoryName} Category` : "Inherited from Category";
}

export function formatCategoryRateOptionLabel(
  cat: Pick<RoomCategory, "name" | "base_hourly_rate" | "base_full_day_rate">
): string {
  if (cat.base_hourly_rate === null && cat.base_full_day_rate === null) {
    return `${cat.name} (Price not configured)`;
  }
  const hourlyText =
    cat.base_hourly_rate !== null
      ? `${formatOptionalInr(cat.base_hourly_rate)}/hr`
      : "Hourly: Not set";
  const fullDayText =
    cat.base_full_day_rate !== null
      ? `${formatOptionalInr(cat.base_full_day_rate)}/day`
      : "Full-day: Not set";
  return `${cat.name} (${hourlyText} · ${fullDayText})`;
}

export interface CategoryFormInput {
  isEdit: boolean;
  isOwner: boolean;
  branchId: string;
  name: string;
  description: string;
  baseHourlyRate: string;
  baseFullDayRate: string;
  minBookingHours: string;
  maxOccupancy: string;
  isActive: boolean;
}

export type BuildCategoryPayloadResult =
  | { ok: true; payload: RoomCategoryPayload }
  | { ok: false; error: string };

export function validateAndBuildCategoryPayload(
  input: CategoryFormInput
): BuildCategoryPayloadResult {
  const cleanedName = input.name.trim();
  if (!cleanedName) {
    return { ok: false, error: "Category name is required." };
  }

  const hourlyResult = parseOptionalCurrencyInput(input.baseHourlyRate, "Base hourly rate");
  if (!hourlyResult.ok) {
    return { ok: false, error: hourlyResult.error };
  }

  const fullDayResult = parseOptionalCurrencyInput(input.baseFullDayRate, "Base full-day rate");
  if (!fullDayResult.ok) {
    return { ok: false, error: fullDayResult.error };
  }

  const minHoursResult = parseOptionalIntInput(
    input.minBookingHours,
    "Minimum booking hours",
    1,
    INT32_MAX
  );
  if (!minHoursResult.ok || minHoursResult.value === null) {
    return { ok: false, error: "Minimum booking hours must be a whole number of at least 1." };
  }

  const maxOccResult = parseOptionalIntInput(
    input.maxOccupancy,
    "Maximum occupancy",
    1,
    INT32_MAX
  );
  if (!maxOccResult.ok || maxOccResult.value === null) {
    return { ok: false, error: "Maximum occupancy must be a whole number of at least 1." };
  }

  const payload: RoomCategoryPayload = {
    name: cleanedName,
    description: input.description.trim() ? input.description.trim() : null,
    base_hourly_rate: hourlyResult.value,
    base_full_day_rate: fullDayResult.value,
    min_booking_hours: minHoursResult.value,
    max_occupancy: maxOccResult.value,
    is_active: input.isActive,
  };

  if (!input.isEdit && input.isOwner) {
    const parsedBranch = Number(input.branchId);
    if (!Number.isInteger(parsedBranch) || parsedBranch < 1) {
      return { ok: false, error: "Please select a branch." };
    }
    payload.branch_id = parsedBranch;
  }

  return { ok: true, payload };
}
