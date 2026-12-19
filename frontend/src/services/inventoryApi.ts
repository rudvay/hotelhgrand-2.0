import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "./api";
import type {
  BookingType,
  BranchPricingRule,
  CreateBranchPricingRulePayload,
  CreateRoomPayload,
  PricingAuditLogsResponse,
  PublicAvailabilityResponse,
  RoomBookingHistoryResponse,
  RoomCategory,
  RoomCategoryPayload,
  RoomInventorySummaryResponse,
  RoomStatus,
  StaffRoom,
  UpdateBranchPricingRulePayload,
  UpdateRoomPayload,
} from "../types/api";

export interface StaffRoomsFilters {
  branch_id?: number | null;
  category_id?: number | null;
  status?: RoomStatus | "";
  is_active?: boolean | null;
  is_ac?: boolean | null;
  q?: string;
}

export interface StaffAvailabilityParams {
  check_in_at: string;
  check_out_at: string;
  branch_id?: number | null;
  category_id?: number | null;
  room_id?: number | null;
  booking_type?: BookingType | null;
  guest_count?: number | null;
  is_ac?: boolean | null;
  exclude_booking_id?: number | null;
}

export async function fetchStaffRooms(
  filters?: StaffRoomsFilters,
  signal?: AbortSignal
): Promise<StaffRoom[]> {
  const data = await apiGet<{ rooms: StaffRoom[] }>("/rooms", {
    auth: true,
    params: {
      branch_id: filters?.branch_id,
      category_id: filters?.category_id,
      status: filters?.status || undefined,
      is_active: filters?.is_active,
      is_ac: filters?.is_ac,
      q: filters?.q?.trim() || undefined,
    },
    signal,
  });
  return data.rooms;
}

export async function fetchRoomBookingHistory(
  roomId: number,
  page = 1,
  limit = 15,
  signal?: AbortSignal
): Promise<RoomBookingHistoryResponse> {
  return apiGet<RoomBookingHistoryResponse>(`/rooms/${roomId}/bookings`, {
    auth: true,
    params: { page, limit },
    signal,
  });
}

export async function fetchStaffRoom(roomId: number, signal?: AbortSignal): Promise<StaffRoom> {
  const data = await apiGet<{ room: StaffRoom }>(`/rooms/${roomId}`, {
    auth: true,
    signal,
  });
  return data.room;
}

export async function createStaffRoom(payload: CreateRoomPayload): Promise<StaffRoom> {
  const data = await apiPost<{ message: string; room: StaffRoom }>("/rooms", payload, {
    auth: true,
  });
  return data.room;
}

export async function updateStaffRoom(
  roomId: number,
  payload: UpdateRoomPayload
): Promise<StaffRoom> {
  const data = await apiPut<{ message: string; room: StaffRoom }>(`/rooms/${roomId}`, payload, {
    auth: true,
  });
  return data.room;
}

export async function patchStaffRoomStatus(
  roomId: number,
  status: RoomStatus,
  notes?: string | null
): Promise<StaffRoom> {
  const body: { status: RoomStatus; notes?: string | null } = { status };
  if (notes !== undefined) {
    body.notes = notes;
  }
  const data = await apiPatch<{ message: string; room: StaffRoom }>(
    `/rooms/${roomId}/status`,
    body,
    { auth: true }
  );
  return data.room;
}

export async function deleteStaffRoom(roomId: number): Promise<void> {
  await apiDelete<{ message: string }>(`/rooms/${roomId}`, { auth: true });
}

export async function fetchStaffAvailability(
  params: StaffAvailabilityParams,
  signal?: AbortSignal
): Promise<PublicAvailabilityResponse> {
  return apiGet<PublicAvailabilityResponse>("/rooms/availability", {
    auth: true,
    params: {
      check_in_at: params.check_in_at,
      check_out_at: params.check_out_at,
      branch_id: params.branch_id,
      category_id: params.category_id,
      room_id: params.room_id,
      booking_type: params.booking_type,
      guest_count: params.guest_count,
      is_ac: params.is_ac,
      exclude_booking_id: params.exclude_booking_id,
    },
    signal,
  });
}

export async function fetchStaffCategories(
  filters?: { branch_id?: number | null; is_active?: boolean | null },
  signal?: AbortSignal
): Promise<RoomCategory[]> {
  const data = await apiGet<{ room_categories: RoomCategory[] }>("/room-categories", {
    auth: true,
    params: {
      branch_id: filters?.branch_id,
      is_active: filters?.is_active,
    },
    signal,
  });
  return data.room_categories;
}

export async function createStaffCategory(payload: RoomCategoryPayload): Promise<RoomCategory> {
  const data = await apiPost<{ message: string; room_category: RoomCategory }>(
    "/room-categories",
    payload,
    { auth: true }
  );
  return data.room_category;
}

export async function updateStaffCategory(
  categoryId: number,
  payload: RoomCategoryPayload
): Promise<RoomCategory> {
  const data = await apiPut<{ message: string; room_category: RoomCategory }>(
    `/room-categories/${categoryId}`,
    payload,
    { auth: true }
  );
  return data.room_category;
}

export async function fetchRoomInventorySummary(
  branchId?: number | null,
  signal?: AbortSignal
): Promise<RoomInventorySummaryResponse> {
  return apiGet<RoomInventorySummaryResponse>("/rooms/inventory-summary", {
    auth: true,
    params: { branch_id: branchId },
    signal,
  });
}

export interface PricingRuleFilters {
  branch_id?: number | null;
  category_id?: number | null;
  is_ac?: boolean | null;
  is_active?: boolean | null;
  weekday?: number | null;
}

export async function fetchStaffPricingRules(
  filters?: PricingRuleFilters,
  signal?: AbortSignal
): Promise<BranchPricingRule[]> {
  const data = await apiGet<{ rules: BranchPricingRule[] }>("/pricing/rules", {
    auth: true,
    params: {
      branch_id: filters?.branch_id,
      category_id: filters?.category_id,
      is_ac: filters?.is_ac,
      is_active: filters?.is_active,
      weekday: filters?.weekday,
    },
    signal,
  });
  return data.rules;
}

export async function createStaffPricingRule(
  payload: CreateBranchPricingRulePayload
): Promise<BranchPricingRule> {
  const data = await apiPost<{ message: string; rule: BranchPricingRule }>(
    "/pricing/rules",
    payload,
    { auth: true }
  );
  return data.rule;
}

export async function updateStaffPricingRule(
  ruleId: number,
  payload: UpdateBranchPricingRulePayload
): Promise<BranchPricingRule> {
  const data = await apiPut<{ message: string; rule: BranchPricingRule }>(
    `/pricing/rules/${ruleId}`,
    payload,
    { auth: true }
  );
  return data.rule;
}

export async function toggleStaffPricingRuleStatus(
  ruleId: number,
  isActive: boolean,
  reason?: string | null
): Promise<BranchPricingRule> {
  const data = await apiPatch<{ message: string; rule: BranchPricingRule }>(
    `/pricing/rules/${ruleId}/status`,
    { is_active: isActive, ...(reason ? { reason } : {}) },
    { auth: true }
  );
  return data.rule;
}

export async function fetchPricingAuditLogs(
  filters?: { branch_id?: number | null; pricing_rule_id?: number | null; page?: number; limit?: number },
  signal?: AbortSignal
): Promise<PricingAuditLogsResponse> {
  return apiGet<PricingAuditLogsResponse>("/pricing/audit-logs", {
    auth: true,
    params: {
      branch_id: filters?.branch_id,
      pricing_rule_id: filters?.pricing_rule_id,
      page: filters?.page,
      limit: filters?.limit,
    },
    signal,
  });
}
