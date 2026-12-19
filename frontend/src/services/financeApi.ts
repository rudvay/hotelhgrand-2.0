import { apiGet, apiPost } from "./api";
import type {
  FinanceExpenseRecord,
  FinanceSummaryResponse,
  PaginationMeta,
} from "../types/api";

export interface FinanceFilterParams {
  branch_id?: number | null;
  date_from?: string | null;
  date_to?: string | null;
}

export async function fetchFinanceSummary(
  filters?: FinanceFilterParams,
  signal?: AbortSignal
): Promise<FinanceSummaryResponse> {
  return apiGet<FinanceSummaryResponse>("/finance/summary", {
    auth: true,
    params: {
      branch_id: filters?.branch_id ?? undefined,
      date_from: filters?.date_from || undefined,
      date_to: filters?.date_to || undefined,
    },
    signal,
  });
}

export async function fetchFinanceExpenses(
  filters?: FinanceFilterParams & { category?: string; q?: string; page?: number; limit?: number },
  signal?: AbortSignal
): Promise<{
  expenses: FinanceExpenseRecord[];
  categories: string[];
  payment_methods: string[];
  pagination: PaginationMeta;
}> {
  return apiGet("/finance/expenses", {
    auth: true,
    params: {
      branch_id: filters?.branch_id ?? undefined,
      category: filters?.category || undefined,
      date_from: filters?.date_from || undefined,
      date_to: filters?.date_to || undefined,
      q: filters?.q?.trim() || undefined,
      page: filters?.page,
      limit: filters?.limit,
    },
    signal,
  });
}

export interface CreateFinanceExpensePayload {
  expense_name: string;
  category: string;
  expense_type?: "branch" | "company_wide";
  branch_id?: number | null;
  amount: number;
  expense_date: string;
  payment_method?: string | null;
  vendor_name?: string | null;
  description?: string | null;
  notes?: string | null;
  client_request_id?: string;
}

export async function createFinanceExpense(
  payload: CreateFinanceExpensePayload
): Promise<{ message: string; expense: FinanceExpenseRecord; idempotent_replay?: boolean }> {
  return apiPost("/finance/expenses", payload, { auth: true });
}
