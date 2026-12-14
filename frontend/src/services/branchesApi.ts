import { apiGet, apiPatch, apiPost } from "./api.ts";
import type {
  AdminBranchesListResponse,
  AdminBranchRecord,
  BranchMutationResponse,
  CreateBranchPayload,
  UpdateBranchPayload,
  UpdateBranchStatusPayload,
} from "../types/api";

export interface AdminBranchListFilters {
  q?: string;
  is_active?: boolean;
}

/** List all active and inactive branches (Owner-only). */
export async function fetchAdminBranches(
  filters?: AdminBranchListFilters,
  signal?: AbortSignal
): Promise<AdminBranchRecord[]> {
  const data = await apiGet<AdminBranchesListResponse>("/branches", {
    auth: true,
    params: {
      q: filters?.q?.trim() || undefined,
      is_active: filters?.is_active !== undefined ? filters.is_active : undefined,
    },
    signal,
  });
  return data.branches;
}

/** Create a new expansion branch (Owner-only). */
export async function createAdminBranch(
  payload: CreateBranchPayload
): Promise<BranchMutationResponse> {
  return apiPost<BranchMutationResponse>("/branches", payload, { auth: true });
}

/** Update branch details while preserving core identities and IDs (Owner-only). */
export async function updateAdminBranch(
  branchId: number,
  payload: UpdateBranchPayload
): Promise<BranchMutationResponse> {
  return apiPatch<BranchMutationResponse>(`/branches/${branchId}`, payload, {
    auth: true,
  });
}

/** Activate or deactivate a branch with server-side safety guards (Owner-only). */
export async function updateAdminBranchStatus(
  branchId: number,
  payload: UpdateBranchStatusPayload
): Promise<BranchMutationResponse> {
  return apiPatch<BranchMutationResponse>(`/branches/${branchId}/status`, payload, {
    auth: true,
  });
}
