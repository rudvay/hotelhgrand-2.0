import { validateContactEmail, validateContactFullName } from "./authValidation.ts";

export const OWNER_MIN_PASSWORD_LENGTH = 8;
export const OWNER_MAX_PASSWORD_LENGTH = 128;

export interface OwnerProfileFormErrors {
  fullName?: string;
}

export interface OwnerEmailFormErrors {
  newEmail?: string;
  currentPassword?: string;
}

export interface OwnerPasswordFormErrors {
  currentPassword?: string;
  newPassword?: string;
  confirmPassword?: string;
}

/** Validate Owner full display name form input. */
export function validateOwnerProfileForm(
  rawFullName: string,
  currentFullName?: string
): { ok: true; fullName: string } | { ok: false; errors: OwnerProfileFormErrors; formError?: string } {
  const check = validateContactFullName(rawFullName);
  if (check.error) {
    return { ok: false, errors: { fullName: check.error } };
  }
  if (currentFullName && check.value === currentFullName) {
    return {
      ok: false,
      errors: {},
      formError: "No changes detected. Enter a different display name before saving.",
    };
  }
  return { ok: true, fullName: check.value };
}

/** Validate Owner login email change request fields. */
export function validateOwnerEmailChangeForm(
  rawNewEmail: string,
  currentPassword: string,
  activeEmail?: string
):
  | { ok: true; newEmail: string; currentPassword: string }
  | { ok: false; errors: OwnerEmailFormErrors } {
  const errors: OwnerEmailFormErrors = {};
  const emailCheck = validateContactEmail(rawNewEmail);
  if (emailCheck.error) {
    errors.newEmail = emailCheck.error;
  } else if (activeEmail && emailCheck.value === activeEmail.trim().toLowerCase()) {
    errors.newEmail = "New email must be different from your current login email.";
  }

  if (!currentPassword) {
    errors.currentPassword = "Current password is required to authorize an email change.";
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, newEmail: emailCheck.value, currentPassword };
}

/** Validate Owner password change inputs against backend policy. */
export function validateOwnerPasswordChangeForm(
  currentPassword: string,
  newPassword: string,
  confirmPassword: string
):
  | { ok: true; currentPassword: string; newPassword: string; confirmPassword: string }
  | { ok: false; errors: OwnerPasswordFormErrors } {
  const errors: OwnerPasswordFormErrors = {};

  if (!currentPassword) {
    errors.currentPassword = "Current password is required.";
  }

  if (!newPassword) {
    errors.newPassword = "New password is required.";
  } else if (newPassword.length < OWNER_MIN_PASSWORD_LENGTH) {
    errors.newPassword = `Password must be at least ${OWNER_MIN_PASSWORD_LENGTH} characters long.`;
  } else if (newPassword.length > OWNER_MAX_PASSWORD_LENGTH) {
    errors.newPassword = `Password must not exceed ${OWNER_MAX_PASSWORD_LENGTH} characters.`;
  } else if (currentPassword && newPassword === currentPassword) {
    errors.newPassword = "New password must be different from your current password.";
  }

  if (!confirmPassword) {
    errors.confirmPassword = "Please confirm your new password.";
  } else if (newPassword && confirmPassword !== newPassword) {
    errors.confirmPassword = "New password and confirmation do not match.";
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, currentPassword, newPassword, confirmPassword };
}

export interface OwnerSmtpFormErrors {
  host?: string;
  port?: string;
  fromEmail?: string;
  testRecipientEmail?: string;
}

export interface OwnerSmtpFormInput {
  host: string;
  port: string;
  securityMode: "starttls" | "ssl" | "none";
  fromEmail: string;
  username: string;
  password: string;
  clearPassword: boolean;
}

/** Validate Owner SMTP configuration inputs before sending to backend. */
export function validateOwnerSmtpForm(input: OwnerSmtpFormInput):
  | {
      ok: true;
      payload: {
        host: string;
        port: number;
        security_mode: "starttls" | "ssl" | "none";
        from_email: string;
        username: string;
        password?: string;
        clear_password: boolean;
      };
    }
  | { ok: false; errors: OwnerSmtpFormErrors } {
  const errors: OwnerSmtpFormErrors = {};
  const host = input.host.trim();
  if (!host || /\s/.test(host)) {
    errors.host = "Enter a valid SMTP server hostname (without spaces).";
  }

  const parsedPort = Number(input.port.trim());
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    errors.port = "SMTP port must be a whole number between 1 and 65535.";
  }

  const emailCheck = validateContactEmail(input.fromEmail);
  if (emailCheck.error) {
    errors.fromEmail = emailCheck.error;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    payload: {
      host,
      port: parsedPort,
      security_mode: input.securityMode,
      from_email: emailCheck.value,
      username: input.username.trim(),
      ...(input.password.trim() ? { password: input.password } : {}),
      clear_password: input.clearPassword,
    },
  };
}

/** Validate recipient email address for SMTP test send. */
export function validateSmtpTestRecipient(
  rawEmail: string
): { ok: true; recipientEmail: string } | { ok: false; error: string } {
  const check = validateContactEmail(rawEmail);
  if (check.error) {
    return { ok: false, error: check.error };
  }
  return { ok: true, recipientEmail: check.value };
}
