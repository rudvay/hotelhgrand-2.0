import { apiGet } from "./api";
import type {
  BookingType,
  PublicAvailabilityResponse,
  PublicBranch,
  PublicRoom,
} from "../types/api";

export interface PublicRoomsFilters {
  branch_id?: number | null;
  category_id?: number | null;
  is_ac?: boolean | null;
}

export interface PublicAvailabilityParams {
  check_in_at: string;
  check_out_at: string;
  branch_id?: number | null;
  category_id?: number | null;
  room_id?: number | null;
  booking_type?: BookingType | null;
  guest_count?: number | null;
  is_ac?: boolean | null;
}

export async function fetchPublicBranches(signal?: AbortSignal): Promise<PublicBranch[]> {
  const data = await apiGet<{ branches: PublicBranch[] }>("/public/branches", { signal });
  return data.branches;
}

export async function fetchPublicBranch(
  branchId: number,
  signal?: AbortSignal
): Promise<PublicBranch> {
  const data = await apiGet<{ branch: PublicBranch }>(`/public/branches/${branchId}`, {
    signal,
  });
  return data.branch;
}

export async function fetchPublicRooms(
  filters?: PublicRoomsFilters,
  signal?: AbortSignal
): Promise<PublicRoom[]> {
  const data = await apiGet<{ rooms: PublicRoom[] }>("/public/rooms", {
    params: {
      branch_id: filters?.branch_id,
      category_id: filters?.category_id,
      is_ac: filters?.is_ac,
    },
    signal,
  });
  return data.rooms;
}

export async function fetchPublicRoom(
  roomId: number,
  signal?: AbortSignal
): Promise<PublicRoom> {
  const data = await apiGet<{ room: PublicRoom }>(`/public/rooms/${roomId}`, { signal });
  return data.room;
}

export async function fetchPublicAvailability(
  params: PublicAvailabilityParams,
  signal?: AbortSignal
): Promise<PublicAvailabilityResponse> {
  return apiGet<PublicAvailabilityResponse>("/public/availability", {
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
