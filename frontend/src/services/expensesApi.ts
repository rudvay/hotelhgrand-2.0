import { apiDelete, apiGet, apiGetBlob, apiPatch, apiPost } from "./api.ts";
import type {
  CreateExpensePayload,
  ExpenseDetailResponse,
  ExpenseMutationResponse,
  ExpenseRecord,
  ExpensesListResponse,
  ExpenseSummaryResponse,
  ExpenseType,
  UpdateExpensePayload,
} from "../types/api";

export interface ExpenseListFilters {
  q?: string;
  category?: string;
  expense_type?: ExpenseType | "";
  branch_id?: number | null;
  payment_method?: string;
  date_from?: string;
  date_to?: string;
  sort_by?: "expense_date" | "amount" | "created_at";
  sort_dir?: "asc" | "desc";
  page?: number;
  limit?: number;
}

export type ExpenseSummaryFilters = Omit<ExpenseListFilters, "sort_by" | "sort_dir" | "page" | "limit">;

function buildExpenseFormData(
  payload: CreateExpensePayload | UpdateExpensePayload,
  receiptFile?: File | null
): FormData {
  const formData = new FormData();
  if (payload.expense_name !== undefined) {
    formData.append("expense_name", payload.expense_name);
  }
  if (payload.category !== undefined) {
    formData.append("category", payload.category);
  }
  if (payload.expense_type !== undefined) {
    formData.append("expense_type", payload.expense_type);
  }
  if (payload.branch_id !== undefined && payload.branch_id !== null) {
    formData.append("branch_id", String(payload.branch_id));
  } else if (payload.expense_type === "company_wide") {
    formData.append("branch_id", "");
  }
  if (payload.amount !== undefined) {
    formData.append("amount", String(payload.amount));
  }
  if (payload.expense_date !== undefined) {
    formData.append("expense_date", payload.expense_date);
  }
  if (payload.description !== undefined) {
    formData.append("description", payload.description ?? "");
  }
  if (payload.vendor_name !== undefined) {
    formData.append("vendor_name", payload.vendor_name ?? "");
  }
  if (payload.payment_method !== undefined) {
    formData.append("payment_method", payload.payment_method ?? "");
  }
  if (payload.notes !== undefined) {
    formData.append("notes", payload.notes ?? "");
  }
  if ("remove_receipt" in payload && payload.remove_receipt) {
    formData.append("remove_receipt", "true");
  }
  if (receiptFile) {
    formData.append("receipt", receiptFile);
  }
  return formData;
}

/** Fetch paginated Owner-only expenses with filtering and sorting. */
export async function fetchExpenses(
  filters?: ExpenseListFilters,
  signal?: AbortSignal
): Promise<ExpensesListResponse> {
  return apiGet<ExpensesListResponse>("/expenses", {
    params: {
      q: filters?.q?.trim() || undefined,
      category: filters?.category || undefined,
      expense_type: filters?.expense_type || undefined,
      branch_id: filters?.branch_id ?? undefined,
      payment_method: filters?.payment_method || undefined,
      date_from: filters?.date_from || undefined,
      date_to: filters?.date_to || undefined,
      sort_by: filters?.sort_by || undefined,
      sort_dir: filters?.sort_dir || undefined,
      page: filters?.page,
      limit: filters?.limit,
    },
    auth: true,
    signal,
  });
}

/** Fetch Owner-only expense summary metrics and breakdowns. */
export async function fetchExpenseSummary(
  filters?: ExpenseSummaryFilters,
  signal?: AbortSignal
): Promise<ExpenseSummaryResponse> {
  return apiGet<ExpenseSummaryResponse>("/expenses/summary", {
    params: {
      q: filters?.q?.trim() || undefined,
      category: filters?.category || undefined,
      expense_type: filters?.expense_type || undefined,
      branch_id: filters?.branch_id ?? undefined,
      payment_method: filters?.payment_method || undefined,
      date_from: filters?.date_from || undefined,
      date_to: filters?.date_to || undefined,
    },
    auth: true,
    signal,
  });
}

/** Fetch a single expense record (Owner-only). */
export async function fetchExpense(
  expenseId: number,
  signal?: AbortSignal
): Promise<ExpenseRecord> {
  const data = await apiGet<ExpenseDetailResponse>(`/expenses/${expenseId}`, {
    auth: true,
    signal,
  });
  return data.expense;
}

/** Create a branch or company-wide expense (Owner-only). */
export async function createExpense(
  payload: CreateExpensePayload,
  receiptFile?: File | null
): Promise<ExpenseMutationResponse> {
  const body = receiptFile ? buildExpenseFormData(payload, receiptFile) : payload;
  return apiPost<ExpenseMutationResponse>("/expenses", body, { auth: true });
}

/** Update an existing expense record (Owner-only). */
export async function updateExpense(
  expenseId: number,
  payload: UpdateExpensePayload,
  receiptFile?: File | null
): Promise<ExpenseMutationResponse> {
  const body = receiptFile ? buildExpenseFormData(payload, receiptFile) : payload;
  return apiPatch<ExpenseMutationResponse>(`/expenses/${expenseId}`, body, { auth: true });
}

/** Delete an expense record (Owner-only). */
export async function deleteExpense(expenseId: number): Promise<{ message: string }> {
  return apiDelete<{ message: string }>(`/expenses/${expenseId}`, { auth: true });
}

/** Remove an attached receipt from an expense (Owner-only). */
export async function removeExpenseReceipt(
  expenseId: number
): Promise<ExpenseMutationResponse> {
  return apiDelete<ExpenseMutationResponse>(`/expenses/${expenseId}/receipt`, {
    auth: true,
  });
}

/** Download an expense receipt blob securely with Bearer auth (Owner-only). */
export async function fetchExpenseReceiptBlob(
  expenseId: number,
  download = true
): Promise<Blob> {
  return apiGetBlob(`/expenses/${expenseId}/receipt`, {
    params: { download: download ? "1" : "0" },
    auth: true,
  });
}
