import { apiGet, apiGetBlob } from "./api.ts";
import type { ProfitLossReportResponse } from "../types/api";

export interface ProfitLossReportFilters {
  date_from?: string;
  date_to?: string;
  branch_id?: number | null;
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
