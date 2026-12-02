export type BookingType = "hourly" | "full_day";
export type UserRole = "owner" | "branch_manager" | "customer";
export type RoomStatus = "available" | "occupied" | "maintenance" | "out_of_service";
export type AcFilterValue = "all" | "ac" | "non_ac";

export interface ApiErrorPayload {
  error: string;
  message: string;
}

export interface AuthBranchSummary {
  id: number;
  code: string;
  name: string;
  city: string;
}

export interface AuthUser {
  id: number;
  full_name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  branch_id: number | null;
  is_active: boolean;
  created_at: string | null;
  branch?: AuthBranchSummary;
}

export interface AuthTokens {
  access_token: string;
  refresh_token: string;
}

export interface LoginResponse extends AuthTokens {
  token_type: string;
  user: AuthUser;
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
  is_ac: boolean;
  amenities: string[];
  effective_hourly_rate: number | null;
  effective_full_day_rate: number | null;
  effective_min_booking_hours: number | null;
  effective_max_occupancy: number | null;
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

export interface RoomCategory {
  id: number;
  branch_id: number;
  name: string;
  description: string | null;
  base_hourly_rate: number;
  base_full_day_rate: number;
  max_occupancy: number;
  min_booking_hours: number;
  is_active: boolean;
  created_at: string | null;
  updated_at: string | null;
}

export interface StaffRoom {
  id: number;
  branch_id: number;
  category_id: number;
  room_number: string;
  floor: number | null;
  status: RoomStatus;
  is_active: boolean;
  is_ac: boolean;
  amenities: string[];
  hourly_rate: number | null;
  full_day_rate: number | null;
  min_booking_hours: number | null;
  max_occupancy: number | null;
  effective_hourly_rate: number | null;
  effective_full_day_rate: number | null;
  effective_min_booking_hours: number | null;
  effective_max_occupancy: number | null;
  notes: string | null;
  created_at: string | null;
  updated_at: string | null;
  category?: PublicRoomCategory;
  branch?: AuthBranchSummary;
}

export interface CreateRoomPayload {
  branch_id?: number;
  category_id: number;
  room_number: string;
  floor: number | null;
  status: RoomStatus;
  is_active: boolean;
  is_ac: boolean;
  amenities: string[];
  hourly_rate: number | null;
  full_day_rate: number | null;
  min_booking_hours: number | null;
  max_occupancy: number | null;
  notes: string | null;
}

export interface UpdateRoomPayload {
  category_id: number;
  room_number: string;
  floor: number | null;
  status: RoomStatus;
  is_active: boolean;
  is_ac: boolean;
  amenities: string[];
  hourly_rate: number | null;
  full_day_rate: number | null;
  min_booking_hours: number | null;
  max_occupancy: number | null;
  notes: string | null;
}

export interface RoomCategoryPayload {
  branch_id?: number;
  name: string;
  description: string | null;
  base_hourly_rate: number;
  base_full_day_rate: number;
  max_occupancy: number;
  min_booking_hours: number;
  is_active: boolean;
}
