import { apiGet, apiPatch, apiPost } from "./api";
import type {
  PaginationMeta,
  StaffPermissions,
  TeamAttendanceRecord,
  TeamEmployee,
  TeamSalaryPaymentRecord,
  TeamSummaryResponse,
} from "../types/api";

export interface TeamMetaResponse {
  job_roles: string[];
  attendance_statuses: string[];
  payment_methods: string[];
  employment_statuses: string[];
}

export async function fetchTeamMeta(signal?: AbortSignal): Promise<TeamMetaResponse> {
  return apiGet<TeamMetaResponse>("/team/meta", { auth: true, signal });
}

export async function fetchTeamSummary(
  filters?: { branch_id?: number | null; pay_period?: string },
  signal?: AbortSignal
): Promise<TeamSummaryResponse> {
  return apiGet<TeamSummaryResponse>("/team/summary", {
    auth: true,
    params: {
      branch_id: filters?.branch_id ?? undefined,
      pay_period: filters?.pay_period || undefined,
    },
    signal,
  });
}

export async function fetchTeamEmployees(
  filters?: {
    branch_id?: number | null;
    employment_status?: string;
    job_role?: string;
    pay_period?: string;
    q?: string;
  },
  signal?: AbortSignal
): Promise<{ pay_period: string; employees: TeamEmployee[] }> {
  return apiGet("/team/employees", {
    auth: true,
    params: {
      branch_id: filters?.branch_id ?? undefined,
      employment_status: filters?.employment_status || undefined,
      job_role: filters?.job_role || undefined,
      pay_period: filters?.pay_period || undefined,
      q: filters?.q?.trim() || undefined,
    },
    signal,
  });
}

export async function fetchTeamEmployeeDetail(
  staffId: number,
  signal?: AbortSignal
): Promise<{
  employee: TeamEmployee;
  pay_period: string;
  salary_payments: TeamSalaryPaymentRecord[];
  attendance_history: TeamAttendanceRecord[];
}> {
  return apiGet(`/team/employees/${staffId}`, { auth: true, signal });
}

export interface SaveTeamEmployeePayload {
  branch_id?: number;
  full_name: string;
  phone: string;
  email?: string | null;
  address?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  job_role: string;
  joining_date: string;
  monthly_salary: number;
  employment_status?: "active" | "inactive";
  notes?: string | null;
}

export async function createTeamEmployee(
  payload: SaveTeamEmployeePayload
): Promise<{ message: string; employee: TeamEmployee }> {
  return apiPost("/team/employees", payload, { auth: true });
}

export async function updateTeamEmployee(
  staffId: number,
  payload: Partial<SaveTeamEmployeePayload>
): Promise<{ message: string; employee: TeamEmployee }> {
  return apiPatch(`/team/employees/${staffId}`, payload, { auth: true });
}

export async function updateTeamEmployeePermissions(
  staffId: number,
  permissions: Partial<StaffPermissions>
): Promise<{ message: string; employee: TeamEmployee }> {
  return apiPatch(`/team/employees/${staffId}/permissions`, permissions, { auth: true });
}

export async function fetchTeamAttendance(
  filters?: { branch_id?: number | null; attendance_date?: string; page?: number; limit?: number },
  signal?: AbortSignal
): Promise<{ attendance: TeamAttendanceRecord[]; pagination: PaginationMeta }> {
  return apiGet("/team/attendance", {
    auth: true,
    params: {
      branch_id: filters?.branch_id ?? undefined,
      attendance_date: filters?.attendance_date || undefined,
      page: filters?.page,
      limit: filters?.limit,
    },
    signal,
  });
}

export async function recordTeamAttendance(payload: {
  staff_id: number;
  attendance_date: string;
  status: "present" | "absent" | "half_day" | "leave";
  check_in_note?: string | null;
  notes?: string | null;
}): Promise<{ message: string; attendance: TeamAttendanceRecord }> {
  return apiPost("/team/attendance", payload, { auth: true });
}

export async function fetchSalaryPayments(
  filters?: { branch_id?: number | null; pay_period?: string; page?: number; limit?: number },
  signal?: AbortSignal
): Promise<{ salary_payments: TeamSalaryPaymentRecord[]; pagination: PaginationMeta }> {
  return apiGet("/team/salary-payments", {
    auth: true,
    params: {
      branch_id: filters?.branch_id ?? undefined,
      pay_period: filters?.pay_period || undefined,
      page: filters?.page,
      limit: filters?.limit,
    },
    signal,
  });
}

export async function createSalaryPayment(payload: {
  staff_id: number;
  pay_period: string;
  amount: number;
  payment_date: string;
  payment_method: string;
  payment_reference?: string | null;
  notes?: string | null;
  client_request_id?: string;
}): Promise<{
  message: string;
  salary_payment: TeamSalaryPaymentRecord;
  idempotent_replay?: boolean;
}> {
  return apiPost("/team/salary-payments", payload, { auth: true });
}
