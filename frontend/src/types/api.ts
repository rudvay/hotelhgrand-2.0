export type BookingType = "hourly" | "full_day";
export type BookingSource = "online" | "offline" | "walk_in";
export type BookingStatus =
  | "pending"
  | "confirmed"
  | "checked_in"
  | "checked_out"
  | "cancelled"
  | "no_show";
export type UserRole = "owner" | "branch_manager" | "customer";
export type RoomStatus =
  | "available"
  | "occupied"
  | "cleaning"
  | "maintenance"
  | "out_of_service";
export type AcFilterValue = "all" | "ac" | "non_ac";
export type PaymentMethod = "card" | "upi" | "cash" | "bank_transfer" | "wallet";
export type PaymentStatus =
  | "pending"
  | "completed"
  | "failed"
  | "refunded"
  | "partially_refunded";

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  total_pages: number;
  has_next: boolean;
  has_prev: boolean;
}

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

export interface CustomerSummary {
  id: number;
  full_name: string;
  email: string;
  phone: string | null;
  is_active: boolean;
  created_at: string | null;
}

export interface CreateCustomerPayload {
  full_name: string;
  email: string;
  phone: string;
  password: string;
}

export interface CustomersListResponse {
  customers: CustomerSummary[];
  pagination: PaginationMeta;
}

export interface CreateCustomerResponse {
  message: string;
  customer: CustomerSummary;
}

export interface StaffBookingRoomSummary {
  id: number;
  room_number: string;
  floor: number | null;
  status: RoomStatus;
  is_ac: boolean;
  category_id: number;
  category_name: string | null;
}

export interface StaffBookingCustomerSummary {
  id: number;
  full_name: string;
  email: string;
  phone: string | null;
}

export interface StaffBooking {
  id: number;
  booking_reference: string;
  branch_id: number;
  room_id: number;
  user_id: number;
  booking_type: BookingType;
  booking_source: BookingSource;
  status: BookingStatus;
  check_in_at: string | null;
  check_out_at: string | null;
  actual_check_in_at: string | null;
  actual_check_out_at: string | null;
  guest_count: number;
  duration_units: number;
  unit_rate: number;
  total_amount: number;
  special_requests: string | null;
  cancellation_reason: string | null;
  created_at: string | null;
  updated_at: string | null;
  room?: StaffBookingRoomSummary;
  customer?: StaffBookingCustomerSummary;
}

export interface CreateBookingPayload {
  user_id?: number;
  branch_id?: number;
  room_id: number;
  booking_type: BookingType;
  booking_source?: BookingSource;
  check_in_at: string;
  check_out_at: string;
  guest_count?: number;
  special_requests?: string | null;
}

export interface UpdateBookingPayload {
  booking_type?: BookingType;
  check_in_at?: string;
  check_out_at?: string;
  guest_count?: number;
  special_requests?: string | null;
}

export type ExtendBookingPayload =
  | { check_out_at: string }
  | { new_check_out_at: string }
  | { extend_hours: number }
  | { extend_days: number };

export interface BookingsListResponse {
  bookings: StaffBooking[];
  pagination: PaginationMeta;
}

export interface BookingDetailResponse {
  booking: StaffBooking;
}

export interface BookingMutationResponse {
  message: string;
  booking: StaffBooking;
}

export interface BookingFinancialSummary {
  booking_id: number;
  booking_reference: string;
  booking_status: BookingStatus;
  currency: "INR";
  booking_total: number;
  paid_amount: number;
  refunded_amount: number;
  outstanding_balance: number;
}

export interface ExtendBookingResponse {
  message: string;
  booking: StaffBooking;
  financial_summary: BookingFinancialSummary;
}

export interface PaymentRecord {
  id: number;
  booking_id: number;
  branch_id: number;
  user_id: number;
  amount: number;
  currency: string;
  payment_method: PaymentMethod;
  status: PaymentStatus;
  transaction_reference: string | null;
  paid_at: string | null;
  notes: string | null;
  refunded_amount: number;
  net_paid_amount: number;
  refundable_amount: number;
  refunded_at: string | null;
  refund_reason: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface CreatePaymentPayload {
  booking_id: number;
  amount: number;
  payment_method: PaymentMethod;
  currency?: "INR";
  status?: Extract<PaymentStatus, "pending" | "completed">;
  transaction_reference?: string | null;
  notes?: string | null;
}

export interface UpdatePaymentStatusPayload {
  status: Extract<PaymentStatus, "completed" | "failed">;
  transaction_reference?: string | null;
  notes?: string | null;
}

export interface RefundPaymentPayload {
  refund_amount: number;
  refund_reason?: string;
}

export interface PaymentsListResponse {
  payments: PaymentRecord[];
}

export interface PaymentResponse {
  payment: PaymentRecord;
}

export interface PaymentMutationResponse {
  message: string;
  payment: PaymentRecord;
}

export interface BookingPaymentsResponse extends BookingFinancialSummary {
  payments: PaymentRecord[];
}

export interface PaymentSummaryResponse {
  currency: string;
  branch_id: number | null;
  filters: {
    start_date: string | null;
    end_date: string | null;
  };
  total_payments: number;
  gross_collected_amount: number;
  total_refunded_amount: number;
  net_collected_amount: number;
  counts_by_status: Record<PaymentStatus, number>;
  counts_by_method: Record<PaymentMethod, number>;
  definitions: {
    gross_collected_amount: string;
    total_refunded_amount: string;
    net_collected_amount: string;
  };
}
