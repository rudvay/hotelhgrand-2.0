import {
  DEFAULT_PHONE_COUNTRY,
  PHONE_COUNTRY_OPTIONS,
  normalizePhoneCountryCode,
} from "../../utils/authValidation.ts";

export interface PhoneNumberFieldProps {
  id: string;
  countrySelectId?: string;
  name?: string;
  phone: string;
  phoneCountry?: string | null;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  autoComplete?: string;
  error?: string;
  errorId?: string;
  inputClassName?: string;
  countryAriaLabel?: string;
  onPhoneChange: (value: string) => void;
  onCountryChange: (countryCode: string) => void;
}

/** Shared country-code selector + telephone input defaulting visibly to India (+91). */
export function PhoneNumberField({
  id,
  countrySelectId,
  name,
  phone,
  phoneCountry,
  disabled = false,
  required = false,
  placeholder,
  autoComplete,
  error,
  errorId,
  inputClassName = "input",
  countryAriaLabel = "Phone country code",
  onPhoneChange,
  onCountryChange,
}: PhoneNumberFieldProps) {
  const resolvedCountry = normalizePhoneCountryCode(phoneCountry) ?? DEFAULT_PHONE_COUNTRY;
  const resolvedCountryId = countrySelectId ?? `${id}-country`;
  const effectivePlaceholder =
    placeholder ??
    (resolvedCountry === "IN" ? "9876543210 or +91 9876543210" : "Phone number or +code");

  return (
    <div className="phone-input-row">
      <select
        id={resolvedCountryId}
        className="select"
        value={resolvedCountry}
        disabled={disabled}
        aria-label={countryAriaLabel}
        onChange={(e) => onCountryChange(e.target.value)}
      >
        {PHONE_COUNTRY_OPTIONS.map((opt) => (
          <option key={opt.code} value={opt.code}>
            {opt.label}
          </option>
        ))}
      </select>
      <input
        id={id}
        name={name}
        type="tel"
        autoComplete={autoComplete}
        maxLength={25}
        className={inputClassName}
        placeholder={effectivePlaceholder}
        value={phone}
        disabled={disabled}
        aria-invalid={Boolean(error)}
        aria-describedby={error && errorId ? errorId : undefined}
        required={required}
        onChange={(e) => onPhoneChange(e.target.value)}
      />
    </div>
  );
}
