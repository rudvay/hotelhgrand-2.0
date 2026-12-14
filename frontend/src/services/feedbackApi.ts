import { apiGet } from "./api.ts";
import type {
  OwnerFeedbackListResponse,
  OwnerFeedbackSummaryResponse,
} from "../types/api";

export interface OwnerFeedbackFilters {
  branch_id?: number | null;
  rating?: number | null;
  date_from?: string;
  date_to?: string;
  page?: number;
  limit?: number;
}

/** Fetch paginated Owner-only customer feedback list. */
export async function fetchOwnerFeedback(
  filters?: OwnerFeedbackFilters,
  signal?: AbortSignal
): Promise<OwnerFeedbackListResponse> {
  return apiGet<OwnerFeedbackListResponse>("/feedback", {
    auth: true,
    params: {
      branch_id: filters?.branch_id ?? undefined,
      rating: filters?.rating ?? undefined,
      date_from: filters?.date_from || undefined,
      date_to: filters?.date_to || undefined,
      page: filters?.page,
      limit: filters?.limit,
    },
    signal,
  });
}

/** Fetch Owner-only customer feedback KPIs and recent entries. */
export async function fetchOwnerFeedbackSummary(
  filters?: Omit<OwnerFeedbackFilters, "page" | "limit">,
  signal?: AbortSignal
): Promise<OwnerFeedbackSummaryResponse> {
  return apiGet<OwnerFeedbackSummaryResponse>("/feedback/summary", {
    auth: true,
    params: {
      branch_id: filters?.branch_id ?? undefined,
      rating: filters?.rating ?? undefined,
      date_from: filters?.date_from || undefined,
      date_to: filters?.date_to || undefined,
    },
    signal,
  });
}
