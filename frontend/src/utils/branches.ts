import type { AdminBranchRecord } from "../types/api";

export interface BranchFormValues {
  name: string;
  code: string;
  city: string;
  state: string;
  country: string;
  postal_code: string;
  address: string;
  phone: string;
  whatsapp: string;
  email: string;
  google_maps_url: string;
  latitude: string;
  longitude: string;
}

export type BranchFormErrors = Partial<Record<keyof BranchFormValues, string>>;

export const EMPTY_BRANCH_FORM: BranchFormValues = {
  name: "",
  code: "",
  city: "Hyderabad",
  state: "Telangana",
  country: "India",
  postal_code: "",
  address: "",
  phone: "",
  whatsapp: "",
  email: "",
  google_maps_url: "",
  latitude: "",
  longitude: "",
};

export function branchRecordToFormValues(branch: AdminBranchRecord): BranchFormValues {
  return {
    name: branch.name,
    code: branch.code,
    city: branch.city,
    state: branch.state ?? "",
    country: branch.country,
    postal_code: branch.postal_code ?? "",
    address: branch.address ?? "",
    phone: branch.phone,
    whatsapp: branch.whatsapp ?? "",
    email: branch.email ?? "",
    google_maps_url: branch.google_maps_url ?? "",
    latitude: typeof branch.latitude === "number" ? String(branch.latitude) : "",
    longitude: typeof branch.longitude === "number" ? String(branch.longitude) : "",
  };
}

function validatePhoneText(raw: string, label: string, required: boolean): string | null {
  const cleaned = raw.trim();
  if (!cleaned) {
    return required ? `${label} is required.` : null;
  }
  if (cleaned.length > 20) {
    return `${label} must not exceed 20 characters.`;
  }
  if (!/^[0-9+\-() ]+$/.test(cleaned)) {
    return `${label} contains unsupported characters.`;
  }
  const digits = cleaned.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) {
    return `${label} must contain between 7 and 15 digits.`;
  }
  return null;
}

export function validateBranchForm(
  values: BranchFormValues,
  options?: { identityLocked?: boolean }
): BranchFormErrors {
  const errors: BranchFormErrors = {};
  if (!options?.identityLocked) {
    const name = values.name.trim();
    if (!name) {
      errors.name = "Branch name is required.";
    } else if (name.length > 120) {
      errors.name = "Branch name must not exceed 120 characters.";
    }
    const code = values.code.trim().toUpperCase();
    if (!code) {
      errors.code = "Branch code is required.";
    } else if (code.length > 20) {
      errors.code = "Branch code must not exceed 20 characters.";
    } else if (!/^[A-Z0-9_-]+$/.test(code)) {
      errors.code = "Code may contain only letters, digits, hyphens, and underscores.";
    }
  }

  if (!values.city.trim()) {
    errors.city = "City is required.";
  } else if (values.city.trim().length > 100) {
    errors.city = "City must not exceed 100 characters.";
  }

  if (!values.country.trim()) {
    errors.country = "Country is required.";
  } else if (values.country.trim().length > 100) {
    errors.country = "Country must not exceed 100 characters.";
  }

  const phoneErr = validatePhoneText(values.phone, "Contact phone", true);
  if (phoneErr) {
    errors.phone = phoneErr;
  }
  const waErr = validatePhoneText(values.whatsapp, "WhatsApp number", false);
  if (waErr) {
    errors.whatsapp = waErr;
  }

  const email = values.email.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = "Please provide a valid email address.";
  }

  const maps = values.google_maps_url.trim();
  if (maps) {
    if (maps.length > 500) {
      errors.google_maps_url = "Google Maps URL must not exceed 500 characters.";
    } else if (!/^https?:\/\/\S+$/i.test(maps)) {
      errors.google_maps_url = "Google Maps URL must start with http:// or https://.";
    }
  }

  const latRaw = (values.latitude ?? "").trim();
  if (latRaw) {
    const latNum = Number(latRaw);
    if (!Number.isFinite(latNum) || latNum < -90 || latNum > 90) {
      errors.latitude = "Latitude must be a valid number between -90 and 90.";
    }
  }

  const lngRaw = (values.longitude ?? "").trim();
  if (lngRaw) {
    const lngNum = Number(lngRaw);
    if (!Number.isFinite(lngNum) || lngNum < -180 || lngNum > 180) {
      errors.longitude = "Longitude must be a valid number between -180 and 180.";
    }
  }

  return errors;
}

export function filterAdminBranches(
  branches: readonly AdminBranchRecord[],
  filters: { q: string; status: "" | "active" | "inactive" }
): AdminBranchRecord[] {
  const query = filters.q.trim().toLowerCase();
  return branches.filter((branch) => {
    if (filters.status === "active" && !branch.is_active) {
      return false;
    }
    if (filters.status === "inactive" && branch.is_active) {
      return false;
    }
    if (!query) {
      return true;
    }
    const haystack = [branch.name, branch.code, branch.city, branch.phone, branch.address ?? ""]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
}

export function summarizeAdminBranches(branches: readonly AdminBranchRecord[]) {
  let active = 0;
  let inactive = 0;
  let totalActiveRooms = 0;
  let totalActiveManagers = 0;

  for (const branch of branches) {
    if (branch.is_active) {
      active += 1;
    } else {
      inactive += 1;
    }
    totalActiveRooms += branch.active_rooms_count;
    totalActiveManagers += branch.active_managers_count;
  }

  return {
    total: branches.length,
    active,
    inactive,
    totalActiveRooms,
    totalActiveManagers,
  };
}
