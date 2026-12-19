import { ApiError, apiGet, apiPost, clearStoredTokens, getStoredTokens, setStoredTokens } from "./api";
import type { AuthUser, LoginResponse, StaffPortalRole } from "../types/api";

export async function loginWithCredentials(
  email: string,
  password: string,
  expectedRole?: StaffPortalRole
): Promise<LoginResponse> {
  const body: {
    email: string;
    password: string;
    expected_role?: StaffPortalRole;
  } = { email, password };
  if (expectedRole) {
    body.expected_role = expectedRole;
  }

  const data = await apiPost<LoginResponse>("/auth/login", body);

  if (
    expectedRole &&
    (data.user.role !== expectedRole ||
      (expectedRole === "branch_manager" && data.user.branch_id === null))
  ) {
    clearStoredTokens();
    throw new ApiError(
      403,
      expectedRole === "branch_manager" && data.user.role === "branch_manager"
        ? "forbidden"
        : "forbidden_role",
      "You do not have permission to sign in through this portal."
    );
  }

  setStoredTokens({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
  });
  return data;
}

export async function fetchCurrentUser(signal?: AbortSignal): Promise<AuthUser> {
  const data = await apiGet<{ user: AuthUser }>("/auth/me", { auth: true, signal });
  return data.user;
}

export async function logoutSession(): Promise<void> {
  const tokens = getStoredTokens();
  try {
    if (tokens?.access_token) {
      await apiPost<{ message: string }>(
        "/auth/logout",
        tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {},
        { auth: true }
      );
    }
  } finally {
    clearStoredTokens();
  }
}

export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string
): Promise<LoginResponse> {
  const data = await apiPost<LoginResponse>(
    "/auth/change-password",
    { current_password: currentPassword, new_password: newPassword },
    { auth: true }
  );
  setStoredTokens({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
  });
  return data;
}
