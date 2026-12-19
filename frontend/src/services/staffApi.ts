import { apiGet, apiPatch, apiPost } from "./api.ts";
import type {
  BranchManagerDetailResponse,
  BranchManagerRecord,
  BranchManagersListResponse,
  CreateBranchManagerPayload,
  CreateBranchManagerResponse,
  UpdateBranchManagerPayload,
  UpdateBranchManagerResponse,
} from "../types/api";

export interface BranchManagerListFilters {
  branch_id?: number | null;
  is_active?: boolean | null;
  q?: string;
}

/** Fetch all branch manager accounts (Owner-only). */
export async function fetchBranchManagers(
  filters?: BranchManagerListFilters,
  signal?: AbortSignal
): Promise<BranchManagerRecord[]> {
  const data = await apiGet<BranchManagersListResponse>("/auth/branch-managers", {
    params: {
      branch_id: filters?.branch_id,
      is_active: filters?.is_active,
      q: filters?.q?.trim() || undefined,
    },
    auth: true,
    signal,
  });
  return data.branch_managers;
}

/** Fetch an individual branch manager's details (Owner-only). */
export async function fetchBranchManager(
  managerId: number,
  signal?: AbortSignal
): Promise<BranchManagerRecord> {
  const data = await apiGet<BranchManagerDetailResponse>(
    `/auth/branch-managers/${managerId}`,
    {
      auth: true,
      signal,
    }
  );
  return data.branch_manager;
}

/** Provision a new branch manager account for an active branch (Owner-only). */
export async function createBranchManager(
  payload: CreateBranchManagerPayload
): Promise<CreateBranchManagerResponse> {
  return apiPost<CreateBranchManagerResponse>("/auth/branch-managers", payload, {
    auth: true,
  });
}

/** Update a branch manager's name, email, phone, or assigned branch (Owner-only). */
export async function updateBranchManager(
  managerId: number,
  payload: UpdateBranchManagerPayload
): Promise<UpdateBranchManagerResponse> {
  return apiPatch<UpdateBranchManagerResponse>(
    `/auth/branch-managers/${managerId}`,
    payload,
    { auth: true }
  );
}

/** Activate or deactivate a branch manager account (Owner-only). */
export async function updateBranchManagerStatus(
  managerId: number,
  isActive: boolean
): Promise<UpdateBranchManagerResponse> {
  return apiPatch<UpdateBranchManagerResponse>(
    `/auth/branch-managers/${managerId}/status`,
    { is_active: isActive },
    { auth: true }
  );
}

export async function resetBranchManagerPassword(
  managerId: number,
  payload?: { temporary_password?: string; require_password_change?: boolean }
): Promise<{ message: string; branch_manager: BranchManagerRecord; temporary_password?: string }> {
  return apiPost<{
    message: string;
    branch_manager: BranchManagerRecord;
    temporary_password?: string;
  }>(`/auth/branch-managers/${managerId}/reset-password`, payload ?? {}, { auth: true });
}
