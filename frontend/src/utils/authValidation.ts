import {
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js/min";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PHONE_ALLOWED_RE = /^[+\d][\d\s\-()]{3,24}$/;
const PHONE_SEPARATORS_RE = /[\s\-()]+/g;
const AMBIGUOUS_091_RE = /^091\d{6,}$/;
const AMBIGUOUS_091_MOBILE_RE = /^091[6-9]\d{9}$/;

function isAmbiguous091Phone(cleanedPhone: string, region?: CountryCode): boolean {
  if (cleanedPhone.startsWith("+")) {
    return false;
  }
  const compact = cleanedPhone.replace(PHONE_SEPARATORS_RE, "");
  return Boolean(
    ((region === undefined || region === "IN") && AMBIGUOUS_091_RE.test(compact)) ||
      AMBIGUOUS_091_MOBILE_RE.test(compact)
  );
}

export const DEFAULT_PHONE_COUNTRY: CountryCode = "IN";
export const AMBIGUOUS_091_PHONE_ERROR =
  "Phone numbers starting with '091' are ambiguous. Please enter +91 followed by your number, or select your country and enter the local number.";
export const MISSING_PHONE_COUNTRY_ERROR =
  "Please include an international calling code (e.g. +91) or select a phone country.";

export interface PhoneCountryOption {
  code: CountryCode;
  name: string;
  callingCode: string;
  label: string;
}

const SUPPORTED_COUNTRY_SET = new Set<string>(getCountries());

function buildPhoneCountryOptions(): PhoneCountryOption[] {
  let regionNames: Intl.DisplayNames | null = null;
  try {
    if (typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function") {
      regionNames = new Intl.DisplayNames(["en"], { type: "region" });
    }
  } catch {
    regionNames = null;
  }

  const options: PhoneCountryOption[] = getCountries().map((code) => {
    const callingCode = `+${getCountryCallingCode(code)}`;
    let name = code as string;
    try {
      name = regionNames?.of(code) ?? code;
    } catch {
      name = code;
    }
    return {
      code,
      name,
      callingCode,
      label: `${name} (${callingCode})`,
    };
  });

  options.sort((a, b) => {
    if (a.code === DEFAULT_PHONE_COUNTRY && b.code !== DEFAULT_PHONE_COUNTRY) {
      return -1;
    }
    if (b.code === DEFAULT_PHONE_COUNTRY && a.code !== DEFAULT_PHONE_COUNTRY) {
      return 1;
    }
    return a.name.localeCompare(b.name);
  });
  return options;
}

export const PHONE_COUNTRY_OPTIONS: readonly PhoneCountryOption[] = buildPhoneCountryOptions();

/** Normalize an optional ISO 3166-1 alpha-2 country code against supported libphonenumber regions. */
export function normalizePhoneCountryCode(rawCountry: unknown): CountryCode | null {
  if (typeof rawCountry !== "string") {
    return null;
  }
  const cleaned = rawCountry.trim().toUpperCase();
  if (!cleaned || !SUPPORTED_COUNTRY_SET.has(cleaned)) {
    return null;
  }
  return cleaned as CountryCode;
}

/** Detect an existing phone string's country code when explicitly '+'-prefixed. */
export function detectCountryFromExplicitPhone(rawPhone: string | null | undefined): CountryCode | null {
  if (typeof rawPhone !== "string" || !rawPhone.trim().startsWith("+")) {
    return null;
  }
  const parsed = parsePhoneNumberFromString(rawPhone.trim());
  return parsed?.country ?? null;
}

export interface StaffLoginFieldErrors {
  email?: string;
  password?: string;
}

export type StaffLoginValidationResult =
  | { ok: true; email: string; password: string }
  | { ok: false; fieldErrors: StaffLoginFieldErrors };

/** Validate guest or contact full name against backend constraints (reusable for guest bookings). */
export function validateContactFullName(rawFullName: string): {
  value: string;
  error: string | null;
} {
  const cleaned = rawFullName.trim();
  if (!cleaned) {
    return { value: "", error: "Full name is required." };
  }
  if (cleaned.length > 120) {
    return { value: cleaned, error: "Full name must not exceed 120 characters." };
  }
  return { value: cleaned, error: null };
}

/** Validate and normalize an email address (reusable for staff login and guest bookings). */
export function validateContactEmail(rawEmail: string): {
  value: string;
  error: string | null;
} {
  const cleaned = rawEmail.trim().toLowerCase();
  if (!cleaned) {
    return { value: "", error: "Email is required." };
  }
  if (cleaned.length > 255 || !EMAIL_RE.test(cleaned)) {
    return { value: cleaned, error: "Please provide a valid email address." };
  }
  return { value: cleaned, error: null };
}

/** Validate a required contact phone number and normalize to canonical E.164 via libphonenumber-js. */
export function validateContactPhone(
  rawPhone: string,
  phoneCountry?: string | null
): {
  value: string;
  rawTrimmed: string;
  e164: string | null;
  countryCode: CountryCode | null;
  error: string | null;
} {
  const cleaned = typeof rawPhone === "string" ? rawPhone.trim() : "";
  if (!cleaned) {
    return {
      value: "",
      rawTrimmed: "",
      e164: null,
      countryCode: normalizePhoneCountryCode(phoneCountry),
      error: "Phone number is required.",
    };
  }

  let explicitRegion: CountryCode | undefined;
  if (phoneCountry !== undefined && phoneCountry !== null && String(phoneCountry).trim() !== "") {
    const normalizedRegion = normalizePhoneCountryCode(phoneCountry);
    if (!normalizedRegion) {
      return {
        value: cleaned,
        rawTrimmed: cleaned,
        e164: null,
        countryCode: null,
        error: "Please select a valid phone country.",
      };
    }
    explicitRegion = normalizedRegion;
  }

  if (
    cleaned.length > 25 ||
    /[A-Za-z]/.test(cleaned) ||
    !PHONE_ALLOWED_RE.test(cleaned)
  ) {
    return {
      value: cleaned,
      rawTrimmed: cleaned,
      e164: null,
      countryCode: explicitRegion ?? null,
      error: "Please provide a valid phone number.",
    };
  }

  if (!cleaned.startsWith("+")) {
    if (isAmbiguous091Phone(cleaned, explicitRegion)) {
      return {
        value: cleaned,
        rawTrimmed: cleaned,
        e164: null,
        countryCode: explicitRegion ?? null,
        error: AMBIGUOUS_091_PHONE_ERROR,
      };
    }
    if (explicitRegion === undefined) {
      return {
        value: cleaned,
        rawTrimmed: cleaned,
        e164: null,
        countryCode: null,
        error: MISSING_PHONE_COUNTRY_ERROR,
      };
    }
  }

  const parsed = parsePhoneNumberFromString(cleaned, explicitRegion);
  if (!parsed || !parsed.isValid() || parsed.number.length > 20) {
    return {
      value: cleaned,
      rawTrimmed: cleaned,
      e164: null,
      countryCode: explicitRegion ?? null,
      error: "Please provide a valid phone number.",
    };
  }

  return {
    value: parsed.number,
    rawTrimmed: cleaned,
    e164: parsed.number,
    countryCode: parsed.country ?? explicitRegion ?? null,
    error: null,
  };
}

/** Validate email and password inputs on private Owner/Manager sign-in portals. */
export function validateStaffLoginForm(
  rawEmail: string,
  password: string
): StaffLoginValidationResult {
  const fieldErrors: StaffLoginFieldErrors = {};
  const emailCheck = validateContactEmail(rawEmail);
  if (emailCheck.error) {
    fieldErrors.email = emailCheck.error;
  }

  if (!password) {
    fieldErrors.password = "Password is required.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return { ok: true, email: emailCheck.value, password };
}
