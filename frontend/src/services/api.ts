import type { ApiErrorPayload, AuthTokens, LoginResponse } from "../types/api";

const DEFAULT_API_BASE_URL = "http://127.0.0.1:5000/api";
const AUTH_STORAGE_KEY = "hotelhgrand_auth_tokens";

export const API_BASE_URL: string = (
  import.meta.env?.VITE_API_BASE_URL || DEFAULT_API_BASE_URL
).replace(/\/+$/, "");

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    code: string,
    message: string,
    retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    if (retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = retryAfterSeconds;
    }
  }
}

export type QueryParams = Record<string, string | number | boolean | null | undefined>;

export interface ApiRequestOptions {
  params?: QueryParams;
  body?: unknown;
  headers?: Record<string, string | undefined>;
  signal?: AbortSignal;
  auth?: boolean;
  tokenOverride?: string;
}

type UnauthorizedHandler = () => void;
let onUnauthorizedCallback: UnauthorizedHandler | null = null;
let refreshPromise: Promise<string | null> | null = null;

export function registerUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  onUnauthorizedCallback = handler;
}

function getTokenStorage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  // Prefer per-tab sessionStorage so Owner and Manager sessions in separate tabs
  // never overwrite each other; fall back to localStorage when sessionStorage is absent.
  return window.sessionStorage ?? window.localStorage ?? null;
}

export function getStoredTokens(): AuthTokens | null {
  const storage = getTokenStorage();
  if (!storage) {
    return null;
  }
  const raw = storage.getItem(AUTH_STORAGE_KEY);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AuthTokens>;
    if (typeof parsed.access_token === "string" && typeof parsed.refresh_token === "string") {
      return {
        access_token: parsed.access_token,
        refresh_token: parsed.refresh_token,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function setStoredTokens(tokens: AuthTokens): void {
  const storage = getTokenStorage();
  if (storage) {
    storage.setItem(AUTH_STORAGE_KEY, JSON.stringify(tokens));
  }
}

export function clearStoredTokens(): void {
  const storage = getTokenStorage();
  if (storage) {
    storage.removeItem(AUTH_STORAGE_KEY);
  }
}

export function buildApiUrl(path: string, params?: QueryParams): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const baseWithPath = `${API_BASE_URL}${normalizedPath}`;

  if (!params) {
    return baseWithPath;
  }

  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }

  const queryString = search.toString();
  return queryString ? `${baseWithPath}?${queryString}` : baseWithPath;
}

async function parseErrorOrJson(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }
  return null;
}

async function refreshAccessToken(): Promise<string | null> {
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    const tokens = getStoredTokens();
    if (!tokens?.refresh_token) {
      return null;
    }

    try {
      const response = await fetch(buildApiUrl("/auth/refresh"), {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${tokens.refresh_token}`,
        },
      });
      if (!response.ok) {
        clearStoredTokens();
        onUnauthorizedCallback?.();
        return null;
      }
      const data = (await parseErrorOrJson(response)) as Partial<LoginResponse> | null;
      if (data?.access_token && data?.refresh_token) {
        setStoredTokens({
          access_token: data.access_token,
          refresh_token: data.refresh_token,
        });
        return data.access_token;
      }
      clearStoredTokens();
      onUnauthorizedCallback?.();
      return null;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

async function executeFetch(
  method: string,
  url: string,
  options?: ApiRequestOptions,
  bearerToken?: string | null
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (options?.headers) {
    for (const [key, value] of Object.entries(options.headers)) {
      const trimmedKey = key.trim();
      if (!trimmedKey || typeof value !== "string") {
        continue;
      }
      const lowerKey = trimmedKey.toLowerCase();
      // Authorization and transport defaults must only come from explicit auth configuration.
      if (lowerKey === "authorization" || lowerKey === "accept" || lowerKey === "content-type") {
        continue;
      }
      headers[trimmedKey] = value;
    }
  }
  const isFormData =
    typeof FormData !== "undefined" && options?.body instanceof FormData;

  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  if (options?.body !== undefined && !isFormData) {
    headers["Content-Type"] = "application/json";
  }

  try {
    return await fetch(url, {
      method,
      headers,
      body:
        options?.body !== undefined
          ? isFormData
            ? (options.body as FormData)
            : JSON.stringify(options.body)
          : undefined,
      signal: options?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiError(
      0,
      "network_error",
      "Unable to reach the HotelHGrand server. Please verify the backend service is running."
    );
  }
}

function parseRetryAfterSeconds(response: Response): number | undefined {
  if (response.status !== 429) {
    return undefined;
  }
  const raw = response.headers.get("Retry-After");
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const numericSeconds = Number(trimmed);
  if (Number.isFinite(numericSeconds) && numericSeconds > 0) {
    return Math.ceil(numericSeconds);
  }
  const retryTimestampMs = Date.parse(trimmed);
  if (Number.isFinite(retryTimestampMs)) {
    const deltaSeconds = Math.ceil((retryTimestampMs - Date.now()) / 1000);
    return deltaSeconds > 0 ? deltaSeconds : undefined;
  }
  return undefined;
}

export async function apiRequest<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  options?: ApiRequestOptions
): Promise<T> {
  const url = buildApiUrl(path, options?.params);
  const tokens = options?.auth ? getStoredTokens() : null;
  const bearerToken = options?.tokenOverride ?? tokens?.access_token ?? null;

  let response = await executeFetch(method, url, options, bearerToken);

  if (response.status === 401 && options?.auth && !options?.tokenOverride && tokens?.refresh_token) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      response = await executeFetch(method, url, options, newToken);
    }
  }

  const payload = await parseErrorOrJson(response);

  if (!response.ok) {
    const errPayload = (payload ?? {}) as Partial<ApiErrorPayload>;
    const retryAfterSeconds = parseRetryAfterSeconds(response);
    throw new ApiError(
      response.status,
      typeof errPayload.error === "string" ? errPayload.error : "request_failed",
      typeof errPayload.message === "string"
        ? errPayload.message
        : `Request failed with status ${response.status}.`,
      retryAfterSeconds
    );
  }

  return payload as T;
}

export async function apiGet<T>(
  path: string,
  options?: Omit<ApiRequestOptions, "body">
): Promise<T> {
  return apiRequest<T>("GET", path, options);
}

export async function apiPost<T>(
  path: string,
  body?: unknown,
  options?: Omit<ApiRequestOptions, "body">
): Promise<T> {
  return apiRequest<T>("POST", path, { ...options, body });
}

export async function apiPut<T>(
  path: string,
  body?: unknown,
  options?: Omit<ApiRequestOptions, "body">
): Promise<T> {
  return apiRequest<T>("PUT", path, { ...options, body });
}

export async function apiPatch<T>(
  path: string,
  body?: unknown,
  options?: Omit<ApiRequestOptions, "body">
): Promise<T> {
  return apiRequest<T>("PATCH", path, { ...options, body });
}

export async function apiDelete<T>(
  path: string,
  options?: Omit<ApiRequestOptions, "body">
): Promise<T> {
  return apiRequest<T>("DELETE", path, options);
}

export async function apiGetBlob(
  path: string,
  options?: Omit<ApiRequestOptions, "body">
): Promise<Blob> {
  const url = buildApiUrl(path, options?.params);
  const tokens = options?.auth ? getStoredTokens() : null;
  const bearerToken = options?.tokenOverride ?? tokens?.access_token ?? null;

  let response = await executeFetch("GET", url, options, bearerToken);

  if (response.status === 401 && options?.auth && !options?.tokenOverride && tokens?.refresh_token) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      response = await executeFetch("GET", url, options, newToken);
    }
  }

  if (!response.ok) {
    const payload = await parseErrorOrJson(response);
    const errPayload = (payload ?? {}) as Partial<ApiErrorPayload>;
    const retryAfterSeconds = parseRetryAfterSeconds(response);
    throw new ApiError(
      response.status,
      typeof errPayload.error === "string" ? errPayload.error : "request_failed",
      typeof errPayload.message === "string"
        ? errPayload.message
        : `Request failed with status ${response.status}.`,
      retryAfterSeconds
    );
  }

  return response.blob();
}
