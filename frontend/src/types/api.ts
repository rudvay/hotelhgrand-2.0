export type BookingType = "hourly" | "full_day";
export type BookingSource = "online" | "offline" | "walk_in";
export type BookingStatus =
  | "pending"
  | "confirmed"
  | "checked_in"
  | "checked_out"
  | "cancelled"
  | "no_show";
export type GuestBookingPaymentStatus = "unpaid" | "partially_paid" | "paid";
export type UserRole = "owner" | "branch_manager" | "customer";
export type RoomStatus =
  | "available"
  | "occupied"
  | "cleaning"
  | "maintenance"
  | "out_of_service";
export type AcFilterValue = "all" | "ac" | "non_ac";
export type PaymentMethod = "card" | "upi" | "cash" | "bank_transfer" | "wallet" | "netbanking";
export type OnlinePaymentMethod = "upi" | "card" | "netbanking" | "wallet";
export type PaymentStatus =
  | "pending"
  | "completed"
  | "failed"
  | "refunded"
  | "partially_refunded";
export type PaymentAttemptStatus =
  | "initiating"
  | "pending"
  | "reconciling"
  | "succeeded"
  | "failed"
  | "late_after_cancellation";
export type ReconciliationStatus =
  | "not_needed"
  | "pending_lookup"
  | "reconciled_existing_order"
  | "reconciled_not_created"
  | "manual_review_required";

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
  is_active?: boolean;
}

export interface AuthUser {
  id: number;
  full_name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  branch_id: number | null;
  is_active: boolean;
  must_change_password?: boolean;
  last_login_at?: string | null;
  password_changed_at?: string | null;
  created_at: string | null;
  branch?: AuthBranchSummary | null;
}

export interface BranchManagerRecord extends AuthUser {
  role: "branch_manager";
  branch_id: number;
  branch: AuthBranchSummary | null;
}

export interface BranchManagersListResponse {
  branch_managers: BranchManagerRecord[];
}

export interface BranchManagerDetailResponse {
  branch_manager: BranchManagerRecord;
}

export interface CreateBranchManagerPayload {
  full_name: string;
  email: string;
  password: string;
  branch_id: number;
  phone?: string | null;
  phone_country?: string | null;
}

export interface CreateBranchManagerResponse {
  message: string;
  user: BranchManagerRecord;
}

export interface UpdateBranchManagerPayload {
  full_name?: string;
  email?: string;
  branch_id?: number;
  phone?: string | null;
  phone_country?: string | null;
}

export interface UpdateBranchManagerResponse {
  message: string;
  branch_manager: BranchManagerRecord;
}

export interface UpdateBranchManagerStatusPayload {
  is_active: boolean;
}

export interface AuthTokens {
  access_token: string;
  refresh_token: string;
}

export type StaffPortalRole = "owner" | "branch_manager";

export interface LoginResponse extends AuthTokens {
  token_type: string;
  user: AuthUser;
}

export interface PublicBranch {
  id: number;
  name: string;
  code: string;
  address: string | null;
  city: string;
  state: string | null;
  country: string;
  postal_code: string | null;
  phone: string;
  whatsapp?: string | null;
  email: string | null;
  google_maps_url?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface PublicRoomCategory {
  id: number;
  name: string;
  description: string | null;
  max_occupancy: number;
  min_booking_hours: number;
  base_hourly_rate: number | null;
  base_full_day_rate: number | null;
}

export interface PublicRoomBranchSummary {
  id: number;
  name: string;
  city: string;
}

export interface PublicCategoryBranchSummary {
  id: number;
  name: string;
  code?: string;
  city: string;
}

export interface PublicPricingPackage {
  id: number;
  duration_hours: number;
  package_price: number;
  standard_package_price?: number;
  discount_amount?: number;
  included_occupancy: number;
  max_occupancy: number | null;
  extra_person_fee: number | null;
  extra_person_count: number;
  extra_person_fee_total: number;
  calculated_total: number;
  weekday: number | null;
  is_special: boolean;
  special_name: string | null;
  special_inclusions: string | null;
  valid_from: string | null;
  valid_until: string | null;
}

export interface PublicCategoryOption {
  option_key: string;
  category_id: number;
  branch_id: number;
  name: string;
  description: string | null;
  is_ac: boolean | null;
  ac_label: "AC" | "Non-AC" | null;
  pricing_mode?: "package" | BookingType;
  pricing_packages?: PublicPricingPackage[];
  weekday_offers?: PublicPricingPackage[];
  matched_package?: PublicPricingPackage | null;
  hourly_rate: number | null;
  full_day_rate: number | null;
  min_booking_hours: number;
  max_occupancy: number;
  amenities: string[];
  is_price_configured: boolean;
  price_status: "configured" | "not_configured";
  available_rooms_count: number;
  bookable_rooms_count: number;
  is_bookable: boolean;
  meets_occupancy: boolean;
  meets_min_duration: boolean;
  booking_type: BookingType | null;
  duration_units: number | null;
  unit_rate: number | null;
  estimated_total: number | null;
  branch?: PublicCategoryBranchSummary | null;
}

export interface PublicCategoriesResponse {
  branch_id: number | null;
  booking_type: BookingType;
  check_in_at: string | null;
  check_out_at: string | null;
  availability_checked: boolean;
  categories: PublicCategoryOption[];
}

export interface PublicCategoryDetail {
  id: number;
  branch_id: number;
  name: string;
  description: string | null;
  max_occupancy: number;
  min_booking_hours: number;
  base_hourly_rate: number | null;
  base_full_day_rate: number | null;
  branch?: PublicBranch | null;
}

export interface PublicCategoryDetailResponse {
  category: PublicCategoryDetail;
  booking_type: BookingType;
  check_in_at: string | null;
  check_out_at: string | null;
  availability_checked: boolean;
  variants: PublicCategoryOption[];
}

export interface PublicRoom {
  id: number;
  branch_id: number;
  category_id: number;
  room_number: string;
  floor: number | null;
  is_ac: boolean;
  is_operationally_bookable?: boolean;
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

export interface GuestBookingContact {
  full_name: string | null;
  email: string | null;
  phone: string | null;
}

export interface GuestBookingRoomSummary {
  id: number;
  room_number: string;
  floor: number | null;
  is_ac: boolean;
  amenities: string[];
  category_id: number;
  category_name: string | null;
}

export interface GuestBooking {
  id: number;
  booking_reference: string;
  branch_id: number;
  room_id: number;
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
  pricing_mode?: "package" | BookingType;
  base_package_price?: number | null;
  extra_person_count?: number;
  extra_person_fee_total?: number;
  pricing_snapshot?: Record<string, unknown> | null;
  currency: string;
  payment_status: GuestBookingPaymentStatus;
  late_payment_review?: boolean;
  paid_amount: number;
  refunded_amount: number;
  outstanding_balance: number;
  special_requests: string | null;
  cancellation_reason: string | null;
  cancelled_by?: number | null;
  cancelled_at?: string | null;
  cancelled_at_ist?: string | null;
  cancellation_initiator?: CancellationInitiator | null;
  cancellation_source?: string | null;
  cancelled_by_user?: {
    id: number;
    full_name: string;
    role: UserRole;
  } | null;
  created_at: string | null;
  updated_at: string | null;
  guest: GuestBookingContact;
  branch?: PublicBranch;
  room?: GuestBookingRoomSummary;
}

export interface CreateGuestBookingBasePayload {
  full_name: string;
  email: string;
  phone: string;
  phone_country?: string | null;
  branch_id: number;
  category_id?: number;
  is_ac?: boolean | null;
  room_id?: number;
  booking_type: BookingType;
  guest_count?: number;
  special_requests?: string | null;
  booking_source?: "online";
}

export type CreateGuestBookingPayload =
  | (CreateGuestBookingBasePayload & {
      check_in_at: string;
      check_out_at: string;
    })
  | (CreateGuestBookingBasePayload & {
      booking_date: string;
      start_time: string;
      duration: number;
    });

export interface CreateGuestBookingResponse {
  message: string;
  booking: GuestBooking;
  guest_token: string;
  guest_token_expires_at: string;
  idempotent_replay?: boolean;
}

export interface GuestBookingDetailResponse {
  booking: GuestBooking;
}

export interface CancelGuestBookingPayload {
  cancellation_reason?: string | null;
}

export interface CancelGuestBookingResponse {
  message: string;
  booking: GuestBooking;
}

export interface GuestPaymentAttempt {
  id: number;
  attempt_reference: string;
  provider: string;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  amount_paise: number;
  amount: number;
  currency: string;
  attempt_status: PaymentAttemptStatus;
  reconciliation_status: ReconciliationStatus | null;
  gateway_method: OnlinePaymentMethod | string | null;
  payment_id: number | null;
  failure_code: string | null;
  failure_reason: string | null;
  last_reconciled_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface GuestRetryPolicySummary {
  configured: boolean;
  unlimited_retries?: boolean;
  failed_attempts_count: number;
  max_retry_count: number | null;
  retry_deadline_minutes: number | null;
  retry_deadline_anchor?: "check_in_at" | string;
  retry_deadline_at: string | null;
  allowed?: boolean;
  reason_code?: string | null;
  reason?: string | null;
}

export interface RazorpayCheckoutPrefill {
  name: string | null;
  email: string | null;
  contact: string | null;
}

export interface RazorpayCheckoutDescriptor {
  provider: string;
  environment: "test" | "live" | string;
  key_id: string | null;
  order_id: string;
  amount_paise: number;
  currency: string;
  name: string;
  description: string;
  prefill: RazorpayCheckoutPrefill;
  notes: {
    booking_reference: string;
    attempt_reference: string;
  };
}

export interface CreateGuestPaymentOrderResponse {
  message: string;
  resumed?: boolean;
  reconciled?: boolean;
  booking_reference: string;
  booking_status: BookingStatus;
  payment_status: GuestBookingPaymentStatus;
  attempt: GuestPaymentAttempt;
  checkout?: RazorpayCheckoutDescriptor;
}

export interface VerifyGuestPaymentPayload {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
  attempt_reference?: string;
}

export interface VerifyGuestPaymentResponse {
  message: string;
  booking_reference: string;
  booking_status: BookingStatus;
  payment_status: GuestBookingPaymentStatus;
  late_payment_review: boolean;
  attempt: GuestPaymentAttempt;
  payment_id: number;
}

export interface GuestPaymentStatusResponse {
  booking_reference: string;
  booking_status: BookingStatus;
  currency: string;
  booking_total: number;
  paid_amount: number;
  refunded_amount: number;
  outstanding_balance: number;
  payment_status: GuestBookingPaymentStatus;
  late_payment_review: boolean;
  reconciliation_pending: boolean;
  latest_attempt: GuestPaymentAttempt | null;
  attempts: GuestPaymentAttempt[];
  payments_enabled?: boolean;
  gateway_configured?: boolean;
  gateway_environment?: "test" | "live" | string;
  retry_policy: GuestRetryPolicySummary;
}

export interface RetrieveGuestBookingPayload {
  booking_reference: string;
  email: string;
  phone: string;
  phone_country?: string;
}

export interface RetrieveGuestBookingResponse {
  booking: GuestBooking;
  guest_token: string;
  guest_token_expires_at: string;
}

export interface RoomCategory {
  id: number;
  branch_id: number;
  name: string;
  description: string | null;
  base_hourly_rate: number | null;
  base_full_day_rate: number | null;
  max_occupancy: number;
  min_booking_hours: number;
  is_active: boolean;
  created_at: string | null;
  updated_at: string | null;
}

export interface RoomReservationSummary {
  id: number;
  booking_reference: string;
  status: BookingStatus | string;
  check_in_at: string | null;
  check_out_at: string | null;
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
  is_reserved?: boolean;
  reserved_bookings_count?: number;
  next_confirmed_booking?: RoomReservationSummary | null;
  active_checked_in_booking?: RoomReservationSummary | null;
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
  base_hourly_rate: number | null;
  base_full_day_rate: number | null;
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
  phone_country?: string | null;
  password?: string | null;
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

export type CancellationInitiator = "customer" | "manager" | "owner" | "system";

export interface BookingCancellationAudit {
  booking_id: number;
  booking_reference: string;
  cancellation_reason: string | null;
  initiated_by: CancellationInitiator | null;
  cancelled_by_user_id: number | null;
  cancelled_by_user: {
    id: number;
    full_name: string;
    role: UserRole;
  } | null;
  cancelled_at: string | null;
  cancelled_at_ist: string | null;
  cancellation_source: string | null;
}

export interface StaffBookingCustomerSummary {
  id: number;
  full_name: string;
  email: string;
  phone: string | null;
}

export interface StaffBookingGuestSummary {
  full_name: string | null;
  email: string | null;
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
  pricing_mode?: string;
  base_package_price?: number | null;
  extra_person_count?: number;
  extra_person_fee_total?: number;
  currency?: string;
  payment_status?: "unpaid" | "partially_paid" | "paid" | "refunded" | string;
  late_payment_review?: boolean;
  paid_amount?: number;
  refunded_amount?: number;
  outstanding_balance?: number;
  special_requests: string | null;
  cancellation_reason: string | null;
  cancelled_by?: number | null;
  cancelled_at?: string | null;
  cancelled_at_ist?: string | null;
  cancellation_initiator?: CancellationInitiator | null;
  cancellation_source?: string | null;
  cancellation_audit?: BookingCancellationAudit | null;
  cancelled_by_user?: {
    id: number;
    full_name: string;
    role: UserRole;
  } | null;
  created_at: string | null;
  updated_at: string | null;
  branch?: AuthBranchSummary;
  room?: StaffBookingRoomSummary;
  customer?: StaffBookingCustomerSummary;
  guest?: StaffBookingGuestSummary;
}

export interface CreateOfflineInitialPaymentPayload {
  payment_method: PaymentMethod;
  amount_paid: number;
  transaction_reference?: string;
  notes?: string;
}

export interface CreateBookingPayload {
  user_id?: number;
  branch_id?: number;
  room_id?: number;
  category_id?: number;
  is_ac?: boolean;
  booking_type: BookingType;
  booking_source?: BookingSource;
  check_in_at: string;
  check_out_at: string;
  guest_count?: number;
  special_requests?: string | null;
  confirm?: boolean;
  initial_payment?: CreateOfflineInitialPaymentPayload;
}

export interface CustomerPhoneLookupResponse {
  phone: string;
  customer: CustomerSummary | null;
}

export interface UpdateBookingPayload {
  guest_count?: number;
  special_requests?: string | null;
}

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

export type ExpenseType = "branch" | "company_wide";

export type ExpenseCategory =
  | "Room Maintenance"
  | "Food & Kitchen"
  | "Staff Salaries"
  | "Electricity & Utilities"
  | "Housekeeping"
  | "Furniture & Equipment"
  | "Marketing"
  | "Other";

export interface ExpenseReceiptMetadata {
  has_attachment: boolean;
  filename: string;
  mime_type: string | null;
  size_bytes: number | null;
  download_url: string;
}

export interface ExpenseCreatorSummary {
  id: number;
  full_name: string;
}

export interface ExpenseRecord {
  id: number;
  expense_name: string;
  category: ExpenseCategory | string;
  expense_type: ExpenseType;
  branch_id: number | null;
  branch: AuthBranchSummary | null;
  amount: number;
  currency: string;
  expense_date: string;
  description: string | null;
  vendor_name: string | null;
  payment_method: string | null;
  receipt: ExpenseReceiptMetadata | null;
  notes: string | null;
  is_demo?: boolean;
  created_by: number;
  creator: ExpenseCreatorSummary | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface ExpensesListResponse {
  expenses: ExpenseRecord[];
  pagination: PaginationMeta;
}

export interface ExpenseDetailResponse {
  expense: ExpenseRecord;
}

export interface ExpenseMutationResponse {
  message: string;
  expense: ExpenseRecord;
}

export interface ExpenseCategoryBreakdown {
  category: string;
  total_amount: number;
  count: number;
}

export interface ExpenseBranchBreakdown {
  branch_id: number;
  branch_code: string | null;
  branch_name: string;
  city: string | null;
  total_amount: number;
  count: number;
}

export interface ExpenseMonthlyTrend {
  month: string;
  label: string;
  branch_total: number;
  company_wide_total: number;
  total_amount: number;
  count: number;
}

export interface ExpensePaymentMethodBreakdown {
  payment_method: string;
  total_amount: number;
  count: number;
}

export interface ExpenseMonthlyCategoryPoint {
  month: string;
  label: string;
  total_amount: number;
  categories: Record<string, number>;
}

export interface ExpenseSummaryHighlights {
  average_monthly_expense: number;
  highest_spending_category: ExpenseCategoryBreakdown | null;
  highest_spending_branch: ExpenseBranchBreakdown | null;
}

export interface ExpenseSummaryResponse {
  currency: string;
  filters: {
    q: string | null;
    category: string | null;
    expense_type: ExpenseType | null;
    branch_id: number | null;
    payment_method?: string | null;
    date_from: string | null;
    date_to: string | null;
  };
  total_expenses: number;
  branch_expenses_total: number;
  company_wide_expenses_total: number;
  record_count: number;
  branch_record_count: number;
  company_wide_record_count: number;
  by_category: ExpenseCategoryBreakdown[];
  by_branch: ExpenseBranchBreakdown[];
  by_payment_method?: ExpensePaymentMethodBreakdown[];
  monthly_trend: ExpenseMonthlyTrend[];
  monthly_category_matrix?: ExpenseMonthlyCategoryPoint[];
  highlights?: ExpenseSummaryHighlights;
  type_comparison: {
    branch_total: number;
    company_wide_total: number;
    branch_percentage: number;
    company_wide_percentage: number;
  };
}

export interface CreateExpensePayload {
  expense_name: string;
  category: ExpenseCategory | string;
  expense_type: ExpenseType;
  branch_id: number | null;
  amount: number;
  expense_date: string;
  description?: string | null;
  vendor_name?: string | null;
  payment_method?: string | null;
  notes?: string | null;
}

export interface UpdateExpensePayload extends Partial<CreateExpensePayload> {
  remove_receipt?: boolean;
}

export interface SmtpSettingsStatus {
  configured: boolean;
  smtp_configured: boolean;
  source: "owner_settings" | "environment" | "custom_handler" | "unconfigured" | string;
  host: string;
  port: number;
  security_mode: "starttls" | "ssl" | "none";
  use_ssl: boolean;
  use_tls: boolean;
  from_email: string;
  username: string;
  password_configured: boolean;
  updated_at: string | null;
}

export interface UpdateSmtpSettingsPayload {
  host: string;
  port: number;
  security_mode: "starttls" | "ssl" | "none";
  from_email: string;
  username?: string;
  password?: string;
  clear_password?: boolean;
}

export interface TestSmtpEmailResponse {
  message: string;
  result: {
    recipient_email: string;
    transport: string;
  };
}

export interface OwnerSettingsData {
  user: AuthUser;
  pending_email: string | null;
  pending_email_expires_at: string | null;
  email_delivery_configured: boolean;
  smtp?: SmtpSettingsStatus;
}

export type HotelMediaSlotType =
  | "logo"
  | "branch_photo"
  | "ac_room"
  | "non_ac_room"
  | "gallery";

export interface HotelMediaAsset {
  id: string;
  url: string;
  thumbnail_url?: string;
  card_url?: string;
  storage_backend?: "cloudinary" | "local";
  public_id?: string | null;
  title: string;
  alt: string;
  width?: number;
  height?: number;
  mime_type?: string;
  format?: string;
  updated_at?: string | null;
  branch_id?: number | null;
  category?: "ac" | "non_ac" | "interior";
  filename?: string;
  size_bytes?: number;
}

export interface PublicBranchMediaOverrides {
  branch_photo: HotelMediaAsset | null;
  ac_room: HotelMediaAsset | null;
  non_ac_room: HotelMediaAsset | null;
  gallery: HotelMediaAsset[];
}

export interface PublicMediaManifest {
  logo: HotelMediaAsset | null;
  branches: Record<string, PublicBranchMediaOverrides>;
  company_gallery: HotelMediaAsset[];
}

export interface StaffBranchMediaGroup {
  branch: {
    id: number;
    name: string;
    code: string;
    city: string;
  };
  branch_photo: HotelMediaAsset | null;
  ac_room: HotelMediaAsset | null;
  non_ac_room: HotelMediaAsset | null;
  gallery: HotelMediaAsset[];
}

export interface StaffMediaOverview {
  permissions: {
    scope: "company" | "branch";
    can_manage_logo: boolean;
    can_manage_branch_photo: boolean;
    can_manage_company_gallery: boolean;
    assigned_branch_id: number | null;
  };
  logo: HotelMediaAsset | null;
  branches: StaffBranchMediaGroup[];
  company_gallery: HotelMediaAsset[];
}

export interface OwnerSettingsResponse {
  settings: OwnerSettingsData;
  message?: string;
  access_token?: string;
  refresh_token?: string;
  token_type?: "Bearer";
}

export interface UpdateOwnerProfilePayload {
  full_name: string;
}

export interface RequestOwnerEmailChangePayload {
  new_email: string;
  current_password: string;
}

export interface VerifyOwnerEmailChangePayload {
  token: string;
}

export interface ChangeOwnerPasswordPayload {
  current_password: string;
  new_password: string;
  confirm_password: string;
  refresh_token?: string;
}

export interface ChangeOwnerPasswordResponse {
  message: string;
  requires_relogin: boolean;
}

export interface RoomInventorySummaryItem {
  branch_id: number;
  branch_name: string | null;
  category_id: number;
  category_name: string | null;
  is_category_active: boolean;
  active_rooms_total: number;
  inactive_rooms_total: number;
  active_ac_rooms: number;
  active_non_ac_rooms: number;
  available_ac_rooms: number;
  available_non_ac_rooms: number;
  reserved_ac_rooms?: number;
  reserved_non_ac_rooms?: number;
  occupied_ac_rooms: number;
  occupied_non_ac_rooms: number;
  cleaning_ac_rooms: number;
  cleaning_non_ac_rooms: number;
  maintenance_ac_rooms: number;
  maintenance_non_ac_rooms: number;
  out_of_service_ac_rooms: number;
  out_of_service_non_ac_rooms: number;
}

export interface RoomInventorySummaryTotals {
  active_rooms: number;
  inactive_rooms: number;
  active_ac_rooms: number;
  active_non_ac_rooms: number;
  available_ac_rooms: number;
  available_non_ac_rooms: number;
  reserved_ac_rooms?: number;
  reserved_non_ac_rooms?: number;
}

export interface RoomBookingHistoryItem {
  id: number;
  booking_reference: string;
  booking_type: BookingType;
  booking_source: BookingSource;
  status: BookingStatus;
  check_in_at: string | null;
  check_out_at: string | null;
  actual_check_in_at: string | null;
  actual_check_out_at: string | null;
  guest_count: number;
  total_amount: number;
  guest_name: string | null;
  created_at: string | null;
}

export interface RoomBookingHistoryResponse {
  room: StaffRoom;
  bookings: RoomBookingHistoryItem[];
  pagination: PaginationMeta;
}

export interface RoomInventorySummaryResponse {
  summary: RoomInventorySummaryItem[];
  totals: RoomInventorySummaryTotals;
}

export interface BranchPricingRule {
  id: number;
  branch_id: number;
  branch_name: string | null;
  category_id: number | null;
  category_name: string | null;
  is_ac: boolean;
  ac_label: "AC" | "Non-AC";
  duration_hours: number;
  package_price: number | null;
  included_occupancy: number;
  max_occupancy: number | null;
  extra_person_fee: number | null;
  weekday: number | null;
  is_special: boolean;
  special_name: string | null;
  special_inclusions: string | null;
  valid_from: string | null;
  valid_until: string | null;
  is_active: boolean;
  created_by_user_id: number | null;
  updated_by_user_id: number | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface CreateBranchPricingRulePayload {
  branch_id: number;
  category_id?: number | null;
  is_ac: boolean;
  duration_hours: number;
  package_price: number;
  included_occupancy?: number;
  max_occupancy?: number | null;
  extra_person_fee?: number | null;
  weekday?: number | null;
  special_name?: string | null;
  special_inclusions?: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
  is_active?: boolean;
  reason?: string | null;
}

export interface UpdateBranchPricingRulePayload {
  category_id?: number | null;
  is_ac?: boolean;
  duration_hours?: number;
  package_price?: number;
  included_occupancy?: number;
  max_occupancy?: number | null;
  extra_person_fee?: number | null;
  weekday?: number | null;
  special_name?: string | null;
  special_inclusions?: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
  is_active?: boolean;
  reason?: string | null;
}

export interface PricingAuditLogEntry {
  id: number;
  pricing_rule_id: number;
  branch_id: number;
  branch_name: string | null;
  actor_user_id: number | null;
  actor_name: string | null;
  action: "created" | "updated" | "activated" | "deactivated" | "deleted" | string;
  previous_state: Record<string, unknown> | null;
  new_state: Record<string, unknown> | null;
  reason: string | null;
  created_at: string | null;
}

export interface PricingAuditLogsResponse {
  audit_logs: PricingAuditLogEntry[];
  pagination: PaginationMeta;
}

export type DashboardNotificationType =
  | "guest_booking_confirmed"
  | "booking_created"
  | "booking_cancelled"
  | "booking_checked_in"
  | "booking_checked_out"
  | "payment_succeeded"
  | "payment_failed"
  | "room_unavailable"
  | "maintenance_reported"
  | "late_payment_after_cancellation"
  | "partially_paid_no_show_review";

export interface DashboardNotificationRecord {
  id: number;
  branch_id: number;
  booking_id: number | null;
  room_id?: number | null;
  payment_id: number | null;
  event_key: string;
  notification_type: DashboardNotificationType | string;
  title: string;
  message: string;
  is_read: boolean;
  read_at: string | null;
  read_by_user_id: number | null;
  created_at: string | null;
  updated_at: string | null;
  branch?: {
    id: number;
    name: string;
    code: string;
    city: string;
  };
  room?: {
    id: number;
    room_number: string;
    floor: number | null;
    status: string;
    is_active: boolean;
  };
  booking?: {
    id: number;
    booking_reference: string;
    status: BookingStatus | string;
    booking_type: BookingType | string;
    booking_source: BookingSource | string;
    check_in_at: string | null;
    check_out_at: string | null;
    room_number: string | null;
  };
}

export interface DashboardNotificationsListResponse {
  notifications: DashboardNotificationRecord[];
  unread_count: number;
  pagination: PaginationMeta;
}

export interface UnreadNotificationCountResponse {
  unread_count: number;
  branch_id: number | null;
}

export interface NotificationMarkReadResponse {
  message: string;
  notification: DashboardNotificationRecord;
}

export interface ProfitLossSummary {
  gross_revenue: number;
  total_refunded: number;
  net_revenue: number;
  branch_expenses_total: number;
  company_wide_expenses_total: number;
  total_expenses: number;
  net_profit_loss: number;
  profit_margin_percent: number | null;
  is_profitable: boolean;
  payment_count: number;
  expense_count: number;
  has_reliable_revenue?: boolean;
  revenue_status_note?: string;
  company_wide_expenses_excluded_for_branch_scope: boolean;
}

export type ExpenseReportType =
  | "daily"
  | "weekly"
  | "monthly"
  | "quarterly"
  | "annual"
  | "branch_wise"
  | "category_wise"
  | "company_wide";

export type ExpenseReportScope = "overall" | "branch" | "company_wide";

export interface StructuredExpenseReportResponse {
  title: string;
  report_type: ExpenseReportType;
  scope: ExpenseReportScope;
  scope_label: string;
  period_label: string;
  date_from: string | null;
  date_to: string | null;
  currency: "INR";
  is_demo: boolean;
  summary: {
    total_expenses: number;
    branch_expenses_total: number;
    company_wide_expenses_total: number;
    record_count: number;
  };
  by_category: ExpenseCategoryBreakdown[];
  by_branch: Array<{
    branch_id: number;
    branch_code: string | null;
    branch_name: string;
    total_amount: number;
    count: number;
  }>;
  by_payment_method: ExpensePaymentMethodBreakdown[];
  monthly_trend: Array<{ month: string; total_amount: number; count: number }>;
  transactions: Array<{
    id: number;
    expense_name: string;
    category: string;
    expense_type: ExpenseType;
    branch_name: string;
    amount: number;
    expense_date: string;
    payment_method: string;
    vendor_name: string | null;
  }>;
}

export interface ProfitLossBranchRow {
  branch_id: number;
  branch_code: string;
  branch_name: string;
  city: string;
  is_active: boolean;
  gross_revenue: number;
  refunded_amount: number;
  net_revenue: number;
  branch_expenses: number;
  net_profit_loss: number;
  profit_margin_percent: number | null;
  payment_count: number;
  expense_count: number;
}

export interface ProfitLossCategoryBreakdown {
  category: string;
  total_amount: number;
  count: number;
}

export interface ProfitLossMonthlyTrendItem {
  month: string;
  label: string;
  gross_revenue: number;
  refunded_amount: number;
  net_revenue: number;
  branch_expenses: number;
  company_wide_expenses: number;
  total_expenses: number;
  net_profit_loss: number;
  profit_margin_percent: number | null;
}

export interface ProfitLossReportResponse {
  currency: "INR";
  scope: "company_wide" | "branch";
  filters: {
    date_from: string | null;
    date_to: string | null;
    branch_id: number | null;
    branch_name: string | null;
  };
  summary: ProfitLossSummary;
  by_branch: ProfitLossBranchRow[];
  expense_by_category: ProfitLossCategoryBreakdown[];
  monthly_trend: ProfitLossMonthlyTrendItem[];
  definitions: Record<string, string>;
}

export interface PublicGuestFeedbackRecord {
  id: number;
  booking_reference: string;
  branch_id: number;
  rating: number;
  comment: string | null;
  created_at: string | null;
}

export interface PublicGuestFeedbackStateResponse {
  eligible: boolean;
  booking_status: BookingStatus | string;
  feedback: PublicGuestFeedbackRecord | null;
}

export interface SubmitGuestFeedbackPayload {
  rating: number;
  comment?: string | null;
}

export interface SubmitGuestFeedbackResponse {
  message: string;
  feedback: PublicGuestFeedbackRecord;
}

export interface OwnerFeedbackRecord {
  id: number;
  booking_id: number;
  booking_reference: string | null;
  branch_id: number;
  branch: {
    id: number;
    name: string;
    code: string;
    city: string;
  } | null;
  rating: number;
  comment: string | null;
  guest_name: string | null;
  check_in_at: string | null;
  check_out_at: string | null;
  created_at: string | null;
}

export interface OwnerFeedbackSummaryStats {
  total_count: number;
  average_rating: number | null;
  rating_distribution: Record<string, number>;
}

export interface OwnerFeedbackListResponse {
  feedback: OwnerFeedbackRecord[];
  pagination: PaginationMeta;
  summary: OwnerFeedbackSummaryStats;
  filters: {
    branch_id: number | null;
    rating: number | null;
    date_from: string | null;
    date_to: string | null;
  };
}

export interface OwnerFeedbackSummaryResponse extends OwnerFeedbackSummaryStats {
  recent_feedback: OwnerFeedbackRecord[];
  filters: {
    branch_id: number | null;
    rating: number | null;
    date_from: string | null;
    date_to: string | null;
  };
}

export interface AdminBranchRecord {
  id: number;
  name: string;
  code: string;
  address: string | null;
  city: string;
  state: string | null;
  country: string;
  postal_code: string | null;
  phone: string;
  whatsapp: string | null;
  email: string | null;
  google_maps_url: string | null;
  latitude?: number | null;
  longitude?: number | null;
  is_active: boolean;
  identity_locked: boolean;
  active_rooms_count: number;
  total_rooms_count: number;
  active_managers_count: number;
  active_bookings_count: number;
  total_bookings_count: number;
  created_at: string | null;
  updated_at: string | null;
}

export interface AdminBranchesListResponse {
  branches: AdminBranchRecord[];
}

export interface CreateBranchPayload {
  name: string;
  code: string;
  city: string;
  country: string;
  phone: string;
  address?: string | null;
  state?: string | null;
  postal_code?: string | null;
  whatsapp?: string | null;
  email?: string | null;
  google_maps_url?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  is_active?: boolean;
}

export interface UpdateBranchPayload {
  name?: string;
  code?: string;
  city?: string;
  country?: string;
  phone?: string;
  address?: string | null;
  state?: string | null;
  postal_code?: string | null;
  whatsapp?: string | null;
  email?: string | null;
  google_maps_url?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface UpdateBranchStatusPayload {
  is_active: boolean;
}

export interface BranchMutationResponse {
  message: string;
  branch: AdminBranchRecord;
}

export interface FinancePeriodBucket {
  gross_revenue: number;
  refunded_amount: number;
  net_revenue: number;
  expenses: number;
  net_profit_loss: number;
  payment_count: number;
}

export interface FinancePendingPaymentItem {
  booking_id: number;
  booking_reference: string;
  branch_id: number;
  room_number: string | null;
  status: string;
  booking_source: string;
  total_amount: number;
  paid_amount: number;
  outstanding_balance: number;
  check_in_at: string | null;
}

export interface FinanceSummaryResponse {
  currency: string;
  scope: {
    role: UserRole;
    branch_id: number | null;
    property_date: string;
    date_from: string | null;
    date_to: string | null;
  };
  periods: {
    daily: FinancePeriodBucket;
    weekly: FinancePeriodBucket;
    monthly: FinancePeriodBucket;
  };
  collections: {
    online: number;
    cash: number;
    upi: number;
    card: number;
    other: number;
    late_review_count: number;
    late_review_amount: number;
  };
  pending_payments: {
    count: number;
    total_amount: number;
    items: FinancePendingPaymentItem[];
  };
  summary: {
    gross_revenue: number;
    refunded_amount: number;
    net_revenue: number;
    branch_expenses: number;
    company_wide_expenses: number;
    total_expenses: number;
    net_profit_loss: number;
    profit_margin_percent: number | null;
  };
  expense_by_category: ExpenseCategoryBreakdown[];
  branch_comparison: ProfitLossBranchRow[];
}

export interface FinanceExpenseRecord {
  id: number;
  expense_name: string;
  category: string;
  expense_type: ExpenseType;
  branch_id: number | null;
  branch: AuthBranchSummary | null;
  amount: number;
  currency: string;
  expense_date: string;
  description: string | null;
  vendor_name: string | null;
  payment_method: string | null;
  notes: string | null;
  client_request_id: string | null;
  created_by: number;
  creator: ExpenseCreatorSummary | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface StaffPermissions {
  can_manage_front_desk: boolean;
  can_manage_housekeeping: boolean;
  can_manage_maintenance: boolean;
  can_handle_cash: boolean;
}

export interface TeamEmployee {
  id: number;
  branch_id: number;
  branch: AuthBranchSummary | null;
  full_name: string;
  phone: string;
  email: string | null;
  address: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  job_role: string;
  joining_date: string;
  monthly_salary: number;
  currency: string;
  employment_status: "active" | "inactive";
  is_active: boolean;
  permissions: StaffPermissions;
  notes: string | null;
  paid_in_period: number;
  salary_outstanding: number;
  attendance_today: "present" | "absent" | "half_day" | "leave" | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface TeamAttendanceRecord {
  id: number;
  branch_id: number;
  staff_id: number;
  staff_name: string | null;
  job_role: string | null;
  attendance_date: string;
  status: "present" | "absent" | "half_day" | "leave";
  check_in_note: string | null;
  notes: string | null;
  recorded_by: number;
  created_at: string | null;
  updated_at: string | null;
}

export interface TeamSalaryPaymentRecord {
  id: number;
  branch_id: number;
  branch_name: string | null;
  staff_id: number;
  staff_name: string | null;
  job_role: string | null;
  pay_period: string;
  amount: number;
  currency: string;
  payment_date: string;
  payment_method: string;
  payment_reference: string | null;
  notes: string | null;
  client_request_id: string | null;
  recorded_by: number;
  created_at: string | null;
}

export interface TeamSummaryResponse {
  pay_period: string;
  attendance_date: string;
  currency: string;
  summary: {
    active_staff_count: number;
    inactive_staff_count: number;
    monthly_salary_commitment: number;
    salary_paid: number;
    salary_outstanding: number;
    attendance_today: {
      present: number;
      absent: number;
      half_day: number;
      leave: number;
    };
  };
  by_branch: Array<{
    branch_id: number;
    branch_code: string;
    branch_name: string;
    active_staff_count: number;
    monthly_commitment: number;
    salary_paid: number;
    salary_outstanding: number;
  }>;
}
