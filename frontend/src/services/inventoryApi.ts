import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "./api";
import type {
  BookingType,
  CreateRoomPayload,
  PublicAvailabilityResponse,
  RoomCategory,
  RoomCategoryPayload,
  RoomStatus,
  StaffRoom,
  UpdateRoomPayload,
} from "../types/api";

export interface StaffRoomsFilters {
  branch_id?: number | null;
  category_id?: number | null;
  status?: RoomStatus | "";
  is_active?: boolean | null;
  is_ac?: boolean | null;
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
    },
    signal,
  });
  return data.rooms;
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
