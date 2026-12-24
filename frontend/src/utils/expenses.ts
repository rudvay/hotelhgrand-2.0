import type {
  CreateExpensePayload,
  ExpenseCategory,
  ExpenseRecord,
  ExpenseSummaryResponse,
  ExpenseType,
  PublicBranch,
  UpdateExpensePayload,
} from "../types/api";
import { getPropertyCurrentDateKey } from "./operations.ts";
import { parseValidDateKey, PROPERTY_TIME_ZONE } from "./propertyTime.ts";

export const EXPENSE_CATEGORIES: readonly ExpenseCategory[] = [
  "Room Maintenance",
  "Food & Kitchen",
  "Staff Salaries",
  "Electricity & Utilities",
  "Housekeeping",
  "Furniture & Equipment",
  "Marketing",
  "Other",
];

export const EXPENSE_PAYMENT_METHODS: readonly string[] = [
  "Cash",
  "UPI",
  "Bank Transfer",
  "Card",
  "Cheque",
  "Other",
];

export const ALLOWED_RECEIPT_EXTENSIONS = [".pdf", ".png", ".jpg", ".jpeg", ".webp"] as const;
export const MAX_RECEIPT_SIZE_BYTES = 5 * 1024 * 1024;
export const MAX_EXPENSE_AMOUNT = 99999999.99;

export interface ExpenseFormState {
  expenseName: string;
  category: string;
  expenseType: ExpenseType;
  branchId: string;
  amount: string;
  expenseDate: string;
  description: string;
  vendorName: string;
  paymentMethod: string;
  notes: string;
  removeReceipt: boolean;
}

export interface ExpenseFormErrors {
  expenseName?: string;
  category?: string;
  expenseType?: string;
  branchId?: string;
  amount?: string;
  expenseDate?: string;
  description?: string;
  vendorName?: string;
  notes?: string;
  receipt?: string;
}

export type ExpenseValidationResult =
  | {
      ok: true;
      createPayload: CreateExpensePayload;
      updatePayload: UpdateExpensePayload;
    }
  | {
      ok: false;
      errors: ExpenseFormErrors;
    };

export interface ExpenseFilterState {
  q: string;
  category: string;
  expense_type: ExpenseType | "";
  branch_id: string;
  payment_method?: string;
  date_from: string;
  date_to: string;
  sort_by: "expense_date" | "amount" | "created_at";
  sort_dir: "asc" | "desc";
}

export const EMPTY_EXPENSE_FILTERS: ExpenseFilterState = {
  q: "",
  category: "",
  expense_type: "",
  branch_id: "",
  payment_method: "",
  date_from: "",
  date_to: "",
  sort_by: "expense_date",
  sort_dir: "desc",
};

const EXPENSE_DATE_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  timeZone: PROPERTY_TIME_ZONE,
  day: "2-digit",
  month: "short",
  year: "numeric",
});

/** Check whether any non-default filters are currently active. */
export function hasActiveExpenseFilters(filters: ExpenseFilterState): boolean {
  return Boolean(
    filters.q.trim() ||
      filters.category ||
      filters.expense_type ||
      filters.branch_id ||
      filters.payment_method ||
      filters.date_from ||
      filters.date_to
  );
}

/** Build initial Create/Edit expense form state. */
export function createInitialExpenseFormState(options: {
  expense: ExpenseRecord | null;
  branches: readonly PublicBranch[];
  defaultType?: ExpenseType;
}): ExpenseFormState {
  const { expense, branches, defaultType = "branch" } = options;
  if (expense) {
    return {
      expenseName: expense.expense_name,
      category: expense.category,
      expenseType: expense.expense_type,
      branchId: expense.branch_id !== null ? String(expense.branch_id) : "",
      amount: String(expense.amount),
      expenseDate: expense.expense_date,
      description: expense.description ?? "",
      vendorName: expense.vendor_name ?? "",
      paymentMethod: expense.payment_method ?? "",
      notes: expense.notes ?? "",
      removeReceipt: false,
    };
  }
  return {
    expenseName: "",
    category: EXPENSE_CATEGORIES[0],
    expenseType: defaultType,
    branchId: defaultType === "branch" && branches[0] ? String(branches[0].id) : "",
    amount: "",
    expenseDate: getPropertyCurrentDateKey(),
    description: "",
    vendorName: "",
    paymentMethod: "",
    notes: "",
    removeReceipt: false,
  };
}

/** Validate an optional receipt File before upload. */
export function validateReceiptFile(file: File | null | undefined): string | null {
  if (!file) {
    return null;
  }
  const lowerName = file.name.trim().toLowerCase();
  const hasAllowedExt = ALLOWED_RECEIPT_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  if (!hasAllowedExt) {
    return "Receipt must be a PDF, PNG, JPG, JPEG, or WEBP file.";
  }
  if (file.size <= 0) {
    return "Selected receipt file is empty.";
  }
  if (file.size > MAX_RECEIPT_SIZE_BYTES) {
    return "Receipt file size must not exceed 5 MB.";
  }
  return null;
}

/** Validate expense form inputs and produce API-ready create/update payloads. */
export function validateExpenseForm(
  form: ExpenseFormState,
  options: {
    availableBranchIds?: readonly number[];
    receiptFile?: File | null;
  } = {}
): ExpenseValidationResult {
  const errors: ExpenseFormErrors = {};

  const cleanedName = form.expenseName.trim();
  if (!cleanedName) {
    errors.expenseName = "Expense name is required.";
  } else if (cleanedName.length > 160) {
    errors.expenseName = "Expense name must not exceed 160 characters.";
  }

  const cleanedCategory = form.category.trim();
  if (!cleanedCategory || !EXPENSE_CATEGORIES.includes(cleanedCategory as ExpenseCategory)) {
    errors.category = "Please select a valid expense category.";
  }

  if (form.expenseType !== "branch" && form.expenseType !== "company_wide") {
    errors.expenseType = "Please select Branch or Company-wide expense type.";
  }

  let resolvedBranchId: number | null = null;
  if (form.expenseType === "branch") {
    const parsedBranchId = Number(form.branchId);
    if (!form.branchId || !Number.isInteger(parsedBranchId) || parsedBranchId < 1) {
      errors.branchId = "Branch is required for a branch expense.";
    } else if (
      options.availableBranchIds &&
      options.availableBranchIds.length > 0 &&
      !options.availableBranchIds.includes(parsedBranchId)
    ) {
      errors.branchId = "Please select a valid branch.";
    } else {
      resolvedBranchId = parsedBranchId;
    }
  }

  const trimmedAmount = form.amount.trim();
  const parsedAmount = Number(trimmedAmount);
  if (!trimmedAmount) {
    errors.amount = "Amount is required.";
  } else if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    errors.amount = "Amount must be greater than 0.";
  } else if (!/^\d+(\.\d{1,2})?$/.test(trimmedAmount)) {
    errors.amount = "Amount must have at most 2 decimal places.";
  } else if (parsedAmount > MAX_EXPENSE_AMOUNT) {
    errors.amount = `Amount must not exceed ${MAX_EXPENSE_AMOUNT.toLocaleString("en-IN")}.`;
  }

  const validDate = parseValidDateKey(form.expenseDate);
  if (!validDate) {
    errors.expenseDate = "Please enter a valid expense date (YYYY-MM-DD).";
  }

  const cleanedVendor = form.vendorName.trim();
  if (cleanedVendor.length > 160) {
    errors.vendorName = "Vendor name must not exceed 160 characters.";
  }

  const cleanedDesc = form.description.trim();
  if (cleanedDesc.length > 2000) {
    errors.description = "Description must not exceed 2000 characters.";
  }

  const cleanedNotes = form.notes.trim();
  if (cleanedNotes.length > 2000) {
    errors.notes = "Notes must not exceed 2000 characters.";
  }

  const receiptErr = validateReceiptFile(options.receiptFile);
  if (receiptErr) {
    errors.receipt = receiptErr;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  const roundedAmount = Math.round(parsedAmount * 100) / 100;
  const cleanedPaymentMethod = form.paymentMethod.trim();

  const createPayload: CreateExpensePayload = {
    expense_name: cleanedName,
    category: cleanedCategory,
    expense_type: form.expenseType,
    branch_id: resolvedBranchId,
    amount: roundedAmount,
    expense_date: validDate!,
    description: cleanedDesc || null,
    vendor_name: cleanedVendor || null,
    payment_method: cleanedPaymentMethod || null,
    notes: cleanedNotes || null,
  };

  const updatePayload: UpdateExpensePayload = {
    ...createPayload,
    remove_receipt: form.removeReceipt && !options.receiptFile ? true : undefined,
  };

  return { ok: true, createPayload, updatePayload };
}

/** Format YYYY-MM-DD date string for readable display. */
export function formatExpenseDate(dateKey: string | null | undefined): string {
  if (!dateKey) {
    return "—";
  }
  const valid = parseValidDateKey(dateKey);
  if (!valid) {
    return dateKey;
  }
  const parsed = new Date(`${valid}T00:00:00+05:30`);
  if (Number.isNaN(parsed.getTime())) {
    return valid;
  }
  return EXPENSE_DATE_FORMATTER.format(parsed);
}

export function getExpenseTypeLabel(expenseType: ExpenseType): string {
  return expenseType === "branch" ? "Branch Expense" : "Company-Wide";
}

export function formatReceiptSize(sizeBytes: number | null | undefined): string {
  if (typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return "";
  }
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`;
  }
  if (sizeBytes < 1024 * 1024) {
    return `${(sizeBytes / 1024).toFixed(1)} KB`;
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Compute an ExpenseSummaryResponse client-side from saved records (for pure summary checks/testing). */
export function computeExpenseSummaryFromRecords(
  records: readonly ExpenseRecord[]
): Omit<ExpenseSummaryResponse, "filters"> {
  let totalPaise = 0;
  let branchPaise = 0;
  let companyPaise = 0;
  let branchCount = 0;
  let companyCount = 0;

  const categoryMap = new Map<string, { paise: number; count: number }>();
  const branchMap = new Map<
    number,
    { branch_id: number; branch_code: string | null; branch_name: string; city: string | null; paise: number; count: number }
  >();
  const monthMap = new Map<
    string,
    { branchPaise: number; companyPaise: number; count: number; categoriesPaise: Record<string, number> }
  >();
  const paymentMethodMap = new Map<string, { paise: number; count: number }>();

  for (const exp of records) {
    const paise = Math.round(exp.amount * 100);
    totalPaise += paise;

    const catEntry = categoryMap.get(exp.category) ?? { paise: 0, count: 0 };
    catEntry.paise += paise;
    catEntry.count += 1;
    categoryMap.set(exp.category, catEntry);

    const pmName = (exp.payment_method ?? "").trim() || "Unspecified";
    const pmEntry = paymentMethodMap.get(pmName) ?? { paise: 0, count: 0 };
    pmEntry.paise += paise;
    pmEntry.count += 1;
    paymentMethodMap.set(pmName, pmEntry);

    const monthKey = exp.expense_date.slice(0, 7);
    const mEntry = monthMap.get(monthKey) ?? {
      branchPaise: 0,
      companyPaise: 0,
      count: 0,
      categoriesPaise: {},
    };
    mEntry.count += 1;
    mEntry.categoriesPaise[exp.category] = (mEntry.categoriesPaise[exp.category] ?? 0) + paise;

    if (exp.expense_type === "branch") {
      branchPaise += paise;
      branchCount += 1;
      mEntry.branchPaise += paise;
      if (exp.branch_id !== null) {
        const existingBranch = branchMap.get(exp.branch_id) ?? {
          branch_id: exp.branch_id,
          branch_code: exp.branch?.code ?? null,
          branch_name: exp.branch?.name ?? `Branch #${exp.branch_id}`,
          city: exp.branch?.city ?? null,
          paise: 0,
          count: 0,
        };
        existingBranch.paise += paise;
        existingBranch.count += 1;
        branchMap.set(exp.branch_id, existingBranch);
      }
    } else {
      companyPaise += paise;
      companyCount += 1;
      mEntry.companyPaise += paise;
    }
    monthMap.set(monthKey, mEntry);
  }

  const branchPct =
    totalPaise > 0 ? Math.round(((branchPaise / totalPaise) * 100) * 100) / 100 : 0;
  const companyPct =
    totalPaise > 0 ? Math.round((100 - branchPct) * 100) / 100 : 0;

  const byCategory = Array.from(categoryMap.entries())
    .map(([category, info]) => ({
      category,
      total_amount: info.paise / 100,
      count: info.count,
    }))
    .sort((a, b) => b.total_amount - a.total_amount || a.category.localeCompare(b.category));

  const byBranch = Array.from(branchMap.values())
    .map((item) => ({
      branch_id: item.branch_id,
      branch_code: item.branch_code,
      branch_name: item.branch_name,
      city: item.city,
      total_amount: item.paise / 100,
      count: item.count,
    }))
    .sort((a, b) => b.total_amount - a.total_amount || a.branch_name.localeCompare(b.branch_name));

  const byPaymentMethod = Array.from(paymentMethodMap.entries())
    .map(([payment_method, info]) => ({
      payment_method,
      total_amount: info.paise / 100,
      count: info.count,
    }))
    .sort((a, b) => b.total_amount - a.total_amount || a.payment_method.localeCompare(b.payment_method));

  const sortedMonths = Array.from(monthMap.entries()).sort(([a], [b]) => a.localeCompare(b));
  const monthlyTrend = sortedMonths.map(([month, info]) => ({
    month,
    label: formatMonthDisplayLabel(month),
    branch_total: info.branchPaise / 100,
    company_wide_total: info.companyPaise / 100,
    total_amount: (info.branchPaise + info.companyPaise) / 100,
    count: info.count,
  }));

  const monthlyCategoryMatrix = sortedMonths.map(([month, info]) => ({
    month,
    label: formatMonthDisplayLabel(month),
    total_amount: (info.branchPaise + info.companyPaise) / 100,
    categories: Object.fromEntries(
      Object.entries(info.categoriesPaise).map(([cat, cPaise]) => [cat, cPaise / 100])
    ),
  }));

  return {
    currency: "INR",
    total_expenses: totalPaise / 100,
    branch_expenses_total: branchPaise / 100,
    company_wide_expenses_total: companyPaise / 100,
    record_count: records.length,
    branch_record_count: branchCount,
    company_wide_record_count: companyCount,
    by_category: byCategory,
    by_branch: byBranch,
    by_payment_method: byPaymentMethod,
    monthly_trend: monthlyTrend,
    monthly_category_matrix: monthlyCategoryMatrix,
    highlights: {
      average_monthly_expense:
        monthlyTrend.length > 0 ? Math.round((totalPaise / monthlyTrend.length)) / 100 : 0,
      highest_spending_category: byCategory[0] ?? null,
      highest_spending_branch: byBranch[0] ?? null,
    },
    type_comparison: {
      branch_total: branchPaise / 100,
      company_wide_total: companyPaise / 100,
      branch_percentage: branchPct,
      company_wide_percentage: companyPct,
    },
  };
}

function formatMonthDisplayLabel(monthKey: string): string {
  const [yr, mo] = monthKey.split("-").map(Number);
  if (!yr || !mo) {
    return monthKey;
  }
  const dt = new Date(Date.UTC(yr, mo - 1, 1));
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    month: "short",
    year: "numeric",
  }).format(dt);
}
