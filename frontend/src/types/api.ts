export type BookingType = "hourly" | "full_day";

export interface ApiErrorPayload {
  error: string;
  message: string;
}

export interface PublicBranch {
  id: number;
  name: string;
  code: string;
  address: string;
  city: string;
  state: string | null;
  country: string;
  postal_code: string | null;
  phone: string;
  email: string | null;
}

export interface PublicRoomCategory {
  id: number;
  name: string;
  description: string | null;
  max_occupancy: number;
  min_booking_hours: number;
  base_hourly_rate: number;
  base_full_day_rate: number;
}

export interface PublicRoomBranchSummary {
  id: number;
  name: string;
  city: string;
}

export interface PublicRoom {
  id: number;
  branch_id: number;
  category_id: number;
  room_number: string;
  floor: number | null;
  category?: PublicRoomCategory;
  branch?: PublicRoomBranchSummary;
}

export interface PublicAvailableRoom extends PublicRoom {
  booking_type?: BookingType;
  duration_units?: number;
  unit_rate?: number;
  estimated_total?: number;
}

export interface PublicAvailabilityResponse {
  check_in_at: string;
  check_out_at: string;
  branch_id: number | null;
  booking_type: BookingType | null;
  available_count: number;
  available_rooms: PublicAvailableRoom[];
}
