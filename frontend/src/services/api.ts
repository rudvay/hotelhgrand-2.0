import type { ApiErrorPayload } from "../types/api";

const DEFAULT_API_BASE_URL = "http://127.0.0.1:5000/api";

export const API_BASE_URL: string = (
  import.meta.env.VITE_API_BASE_URL || DEFAULT_API_BASE_URL
).replace(/\/+$/, "");

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export type QueryParams = Record<string, string | number | boolean | null | undefined>;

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

export async function apiGet<T>(
  path: string,
  options?: {
    params?: QueryParams;
    signal?: AbortSignal;
  }
): Promise<T> {
  const url = buildApiUrl(path, options?.params);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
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

  let payload: unknown = null;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const errPayload = (payload ?? {}) as Partial<ApiErrorPayload>;
    throw new ApiError(
      response.status,
      typeof errPayload.error === "string" ? errPayload.error : "request_failed",
      typeof errPayload.message === "string"
        ? errPayload.message
        : `Request failed with status ${response.status}.`
    );
  }

  return payload as T;
}
