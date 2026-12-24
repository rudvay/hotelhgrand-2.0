import { apiGet, apiGetBlob } from "./api.ts";
import type {
  ExpenseReportScope,
  ExpenseReportType,
  ProfitLossReportResponse,
  StructuredExpenseReportResponse,
} from "../types/api";

export interface ProfitLossReportFilters {
  date_from?: string;
  date_to?: string;
  branch_id?: number | null;
}

export interface StructuredExpenseReportFilters {
  report_type?: ExpenseReportType;
  scope?: ExpenseReportScope;
  branch_id?: number | null;
  category?: string;
  payment_method?: string;
  date_from?: string;
  date_to?: string;
  period_ref?: string;
}

/** Fetch Owner-only consolidated company and branch Profit & Loss report. */
export async function fetchProfitLossReport(
  filters?: ProfitLossReportFilters,
  signal?: AbortSignal
): Promise<ProfitLossReportResponse> {
  return apiGet<ProfitLossReportResponse>("/reports/profit-loss", {
    auth: true,
    params: {
      date_from: filters?.date_from || undefined,
      date_to: filters?.date_to || undefined,
      branch_id: filters?.branch_id ?? undefined,
    },
    signal,
  });
}

/** Download Owner-only Profit & Loss report CSV blob. */
export async function exportProfitLossReportCsv(
  filters?: ProfitLossReportFilters,
  signal?: AbortSignal
): Promise<Blob> {
  return apiGetBlob("/reports/profit-loss/export", {
    auth: true,
    params: {
      date_from: filters?.date_from || undefined,
      date_to: filters?.date_to || undefined,
      branch_id: filters?.branch_id ?? undefined,
    },
    signal,
  });
}

/** Fetch Owner-only structured financial & expense report. */
export async function fetchStructuredExpenseReport(
  filters?: StructuredExpenseReportFilters,
  signal?: AbortSignal
): Promise<StructuredExpenseReportResponse> {
  return apiGet<StructuredExpenseReportResponse>("/reports/expenses", {
    auth: true,
    params: {
      report_type: filters?.report_type || undefined,
      scope: filters?.scope || undefined,
      branch_id: filters?.branch_id ?? undefined,
      category: filters?.category || undefined,
      payment_method: filters?.payment_method || undefined,
      date_from: filters?.date_from || undefined,
      date_to: filters?.date_to || undefined,
      period_ref: filters?.period_ref || undefined,
    },
    signal,
  });
}

/** Download Owner-only structured financial report as Excel (.xlsx), PDF (.pdf), or CSV. */
export async function exportStructuredExpenseReport(
  format: "xlsx" | "pdf" | "csv",
  filters?: StructuredExpenseReportFilters,
  signal?: AbortSignal
): Promise<Blob> {
  return apiGetBlob("/reports/expenses/export", {
    auth: true,
    params: {
      format,
      report_type: filters?.report_type || undefined,
      scope: filters?.scope || undefined,
      branch_id: filters?.branch_id ?? undefined,
      category: filters?.category || undefined,
      payment_method: filters?.payment_method || undefined,
      date_from: filters?.date_from || undefined,
      date_to: filters?.date_to || undefined,
      period_ref: filters?.period_ref || undefined,
    },
    signal,
  });
}
