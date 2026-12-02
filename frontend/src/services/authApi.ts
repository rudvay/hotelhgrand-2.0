import { apiGet, apiPost, clearStoredTokens, getStoredTokens, setStoredTokens } from "./api";
import type { AuthUser, LoginResponse } from "../types/api";

export async function loginWithCredentials(email: string, password: string): Promise<LoginResponse> {
  const data = await apiPost<LoginResponse>("/auth/login", { email, password });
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
