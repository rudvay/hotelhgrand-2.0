import type {
  BranchManagerRecord,
  CreateBranchManagerPayload,
  PublicBranch,
  UpdateBranchManagerPayload,
} from "../types/api";
import {
  DEFAULT_PHONE_COUNTRY,
  detectCountryFromExplicitPhone,
  normalizePhoneCountryCode,
  validateContactEmail,
  validateContactFullName,
  validateContactPhone,
} from "./authValidation.ts";
import { PROPERTY_TIME_ZONE } from "./propertyTime.ts";

export const MIN_MANAGER_PASSWORD_LENGTH = 8;
export const MAX_MANAGER_PASSWORD_LENGTH = 128;

export interface StaffManagerFormState {
  fullName: string;
  email: string;
  phone: string;
  phoneCountry?: string;
  password: string;
  branchId: string;
}

export interface StaffManagerFormErrors {
  fullName?: string;
  email?: string;
  phone?: string;
  password?: string;
  branchId?: string;
}

export type StaffManagerValidationResult =
  | {
      ok: true;
      createPayload: CreateBranchManagerPayload;
      updatePayload?: never;
    }
  | {
      ok: true;
      updatePayload: UpdateBranchManagerPayload;
      createPayload?: never;
    }
  | {
      ok: false;
      errors: StaffManagerFormErrors;
      formError?: string;
    };

export interface StaffManagerSummaryStats {
  total: number;
  active: number;
  inactive: number;
  coveredBranchesCount: number;
  totalBranchesCount: number;
}

const CREATED_DATE_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  timeZone: PROPERTY_TIME_ZONE,
  day: "2-digit",
  month: "short",
  year: "numeric",
});

/** Build initial form state for creating or editing a branch manager. */
export function createInitialStaffManagerFormState(options: {
  manager: BranchManagerRecord | null;
  branches: readonly PublicBranch[];
}): StaffManagerFormState {
  const { manager, branches } = options;
  if (manager) {
    return {
      fullName: manager.full_name,
      email: manager.email,
      phone: manager.phone ?? "",
      phoneCountry: detectCountryFromExplicitPhone(manager.phone) ?? DEFAULT_PHONE_COUNTRY,
      password: "",
      branchId: String(manager.branch_id),
    };
  }
  return {
    fullName: "",
    email: "",
    phone: "",
    phoneCountry: DEFAULT_PHONE_COUNTRY,
    password: "",
    branchId: branches[0] ? String(branches[0].id) : "",
  };
}

/** Validate a manager password matching backend bounds (8-128 characters). */
export function validateManagerPassword(password: string): string | null {
  if (!password) {
    return "Initial password is required.";
  }
  if (password.length < MIN_MANAGER_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_MANAGER_PASSWORD_LENGTH} characters long.`;
  }
  if (password.length > MAX_MANAGER_PASSWORD_LENGTH) {
    return `Password must not exceed ${MAX_MANAGER_PASSWORD_LENGTH} characters.`;
  }
  return null;
}

/** Validate Create or Edit branch manager form state and build API payload. */
export function validateAndBuildStaffManagerPayload(
  form: StaffManagerFormState,
  options: {
    mode: "create" | "edit";
    existingManager?: BranchManagerRecord | null;
    availableBranchIds?: readonly number[];
  }
): StaffManagerValidationResult {
  const errors: StaffManagerFormErrors = {};

  const nameCheck = validateContactFullName(form.fullName);
  if (nameCheck.error) {
    errors.fullName = nameCheck.error;
  }

  const emailCheck = validateContactEmail(form.email);
  if (emailCheck.error) {
    errors.email = emailCheck.error;
  }

  const trimmedPhone = form.phone.trim();
  const resolvedPhoneCountry = normalizePhoneCountryCode(form.phoneCountry);
  let normalizedPhone: string | null = null;
  if (trimmedPhone) {
    const phoneCheck = validateContactPhone(
      trimmedPhone,
      typeof form.phoneCountry === "string" && form.phoneCountry.trim()
        ? form.phoneCountry
        : undefined
    );
    if (phoneCheck.error) {
      errors.phone = phoneCheck.error;
    } else {
      normalizedPhone = phoneCheck.value;
    }
  }

  const parsedBranchId = Number(form.branchId);
  if (!form.branchId || !Number.isInteger(parsedBranchId) || parsedBranchId < 1) {
    errors.branchId = "Please select an active HotelHGrand branch.";
  } else if (
    options.availableBranchIds &&
    options.availableBranchIds.length > 0 &&
    !options.availableBranchIds.includes(parsedBranchId)
  ) {
    errors.branchId = "Selected branch is not available.";
  }

  if (options.mode === "create") {
    const passwordErr = validateManagerPassword(form.password);
    if (passwordErr) {
      errors.password = passwordErr;
    }
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  if (options.mode === "create") {
    const createPayload: CreateBranchManagerPayload = {
      full_name: nameCheck.value,
      email: emailCheck.value,
      password: form.password,
      branch_id: parsedBranchId,
    };
    if (normalizedPhone !== null) {
      createPayload.phone = normalizedPhone;
      if (resolvedPhoneCountry) {
        createPayload.phone_country = resolvedPhoneCountry;
      }
    }
    return { ok: true, createPayload };
  }

  const existing = options.existingManager;
  const updatePayload: UpdateBranchManagerPayload = {};
  if (!existing || nameCheck.value !== existing.full_name) {
    updatePayload.full_name = nameCheck.value;
  }
  if (!existing || emailCheck.value !== existing.email) {
    updatePayload.email = emailCheck.value;
  }
  if (!existing || parsedBranchId !== existing.branch_id) {
    updatePayload.branch_id = parsedBranchId;
  }
  const existingNormalized =
    existing?.phone && existing.phone.trim()
      ? validateContactPhone(existing.phone, detectCountryFromExplicitPhone(existing.phone) ?? DEFAULT_PHONE_COUNTRY).e164 ?? existing.phone
      : null;
  if (!existing || normalizedPhone !== existingNormalized) {
    updatePayload.phone = normalizedPhone;
    if (normalizedPhone !== null && resolvedPhoneCountry) {
      updatePayload.phone_country = resolvedPhoneCountry;
    }
  }

  if (Object.keys(updatePayload).length === 0) {
    return {
      ok: false,
      errors: {},
      formError: "No changes detected. Update the name, email, phone, or assigned branch before saving.",
    };
  }

  return { ok: true, updatePayload };
}

/** Format a branch manager's created_at timestamp in property local date. */
export function formatManagerCreatedDate(isoDate: string | null | undefined): string {
  if (!isoDate) {
    return "—";
  }
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) {
    return "—";
  }
  return CREATED_DATE_FORMATTER.format(parsed);
}

/** Resolve display label for a branch manager's assigned branch. */
export function formatManagerBranchLabel(
  manager: Pick<BranchManagerRecord, "branch_id" | "branch">,
  branches: readonly PublicBranch[] = []
): { name: string; meta: string | null } {
  const fromManager = manager.branch;
  if (fromManager) {
    return {
      name: fromManager.name,
      meta: `${fromManager.code} · ${fromManager.city}`,
    };
  }
  const matched = branches.find((b) => b.id === manager.branch_id);
  if (matched) {
    return {
      name: matched.name,
      meta: `${matched.code} · ${matched.city}`,
    };
  }
  return {
    name: `Branch #${manager.branch_id}`,
    meta: null,
  };
}

/** Filter branch managers client-side for responsive toolbar filtering. */
export function filterBranchManagers(
  managers: readonly BranchManagerRecord[],
  filters: {
    q?: string;
    branchId?: string;
    status?: "" | "active" | "inactive";
  }
): BranchManagerRecord[] {
  const search = filters.q?.trim().toLowerCase() ?? "";
  const branchIdNum = filters.branchId ? Number(filters.branchId) : null;

  return managers.filter((manager) => {
    if (
      branchIdNum !== null &&
      Number.isInteger(branchIdNum) &&
      manager.branch_id !== branchIdNum
    ) {
      return false;
    }
    if (filters.status === "active" && !manager.is_active) {
      return false;
    }
    if (filters.status === "inactive" && manager.is_active) {
      return false;
    }
    if (search) {
      const haystack = [
        manager.full_name,
        manager.email,
        manager.phone ?? "",
        manager.branch?.name ?? "",
        manager.branch?.code ?? "",
        manager.branch?.city ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(search)) {
        return false;
      }
    }
    return true;
  });
}

/** Summarize staff manager counts and branch coverage for Owner KPI cards. */
export function summarizeStaffManagers(
  managers: readonly BranchManagerRecord[],
  branches: readonly PublicBranch[]
): StaffManagerSummaryStats {
  let active = 0;
  let inactive = 0;
  const coveredBranchIds = new Set<number>();

  for (const manager of managers) {
    if (manager.is_active) {
      active += 1;
      coveredBranchIds.add(manager.branch_id);
    } else {
      inactive += 1;
    }
  }

  return {
    total: managers.length,
    active,
    inactive,
    coveredBranchesCount: coveredBranchIds.size,
    totalBranchesCount: branches.length,
  };
}
