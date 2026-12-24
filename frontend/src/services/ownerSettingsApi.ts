import {
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  apiPut,
  clearStoredTokens,
  getStoredTokens,
  setStoredTokens,
} from "./api.ts";
import type {
  ChangeOwnerPasswordPayload,
  ChangeOwnerPasswordResponse,
  OwnerSettingsData,
  OwnerSettingsResponse,
  RequestOwnerEmailChangePayload,
  TestSmtpEmailResponse,
  UpdateOwnerProfilePayload,
  UpdateSmtpSettingsPayload,
  VerifyOwnerEmailChangePayload,
} from "../types/api";

/** Fetch Owner profile settings and email verification capability status (Owner-only). */
export async function fetchOwnerSettings(signal?: AbortSignal): Promise<OwnerSettingsData> {
  const data = await apiGet<OwnerSettingsResponse>("/auth/owner/settings", {
    auth: true,
    signal,
  });
  return data.settings;
}

/** Update the authenticated Owner's full display name (Owner-only). */
export async function updateOwnerProfile(
  payload: UpdateOwnerProfilePayload
): Promise<OwnerSettingsResponse> {
  return apiPatch<OwnerSettingsResponse>("/auth/owner/settings/profile", payload, {
    auth: true,
  });
}

/** Request a verified login email change for the Owner (Owner-only). */
export async function requestOwnerEmailChange(
  payload: RequestOwnerEmailChangePayload
): Promise<OwnerSettingsResponse> {
  return apiPost<OwnerSettingsResponse>("/auth/owner/settings/email", payload, {
    auth: true,
  });
}

/** Verify pending login email change using the emailed verification token (Owner-only). */
export async function verifyOwnerEmailChange(
  payload: VerifyOwnerEmailChangePayload
): Promise<OwnerSettingsResponse> {
  const response = await apiPost<OwnerSettingsResponse>("/auth/owner/settings/email/verify", payload, {
    auth: true,
  });
  if (response.access_token && response.refresh_token) {
    setStoredTokens({
      access_token: response.access_token,
      refresh_token: response.refresh_token,
    });
  }
  return response;
}

/** Cancel any pending unverified email change (Owner-only). */
export async function cancelOwnerEmailChange(): Promise<OwnerSettingsResponse> {
  return apiDelete<OwnerSettingsResponse>("/auth/owner/settings/email", {
    auth: true,
  });
}

/** Change Owner password, revoke sessions on server, and clear local tokens (Owner-only). */
export async function changeOwnerPassword(
  payload: Omit<ChangeOwnerPasswordPayload, "refresh_token">
): Promise<ChangeOwnerPasswordResponse> {
  const tokens = getStoredTokens();
  const body: ChangeOwnerPasswordPayload = {
    ...payload,
    ...(tokens?.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
  };
  const response = await apiPost<ChangeOwnerPasswordResponse>(
    "/auth/owner/settings/password",
    body,
    { auth: true }
  );
  clearStoredTokens();
  return response;
}

/** Validate and save Owner SMTP configuration securely on server (Owner-only). */
export async function saveOwnerSmtpSettings(
  payload: UpdateSmtpSettingsPayload
): Promise<OwnerSettingsResponse> {
  return apiPut<OwnerSettingsResponse>("/auth/owner/settings/smtp", payload, {
    auth: true,
  });
}

/** Send a test email to an explicit recipient using current Owner SMTP config (Owner-only). */
export async function sendOwnerSmtpTestEmail(
  recipientEmail: string
): Promise<TestSmtpEmailResponse> {
  return apiPost<TestSmtpEmailResponse>(
    "/auth/owner/settings/smtp/test",
    { recipient_email: recipientEmail },
    { auth: true }
  );
}
