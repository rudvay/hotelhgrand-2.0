import type {
  ExpenseRecord,
  ExpenseReportScope,
  ExpenseReportType,
  ExpenseSummaryResponse,
  ProfitLossReportResponse,
  PublicBranch,
  StructuredExpenseReportResponse,
} from "../types/api";
import { computeExpenseSummaryFromRecords } from "./expenses.ts";

export const DEMO_PUBLIC_BRANCHES: readonly PublicBranch[] = [
  {
    id: 1,
    name: "Hastinapuram",
    code: "HGR-HYD-01",
    address: null,
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: null,
    phone: "+91 99661 11069",
    email: null,
  },
  {
    id: 2,
    name: "Panjagutta",
    code: "HGR-HYD-02",
    address: null,
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: null,
    phone: "+91 99661 11069",
    email: null,
  },
  {
    id: 3,
    name: "Hayathnagar",
    code: "HGR-HYD-03",
    address: null,
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: null,
    phone: "+91 99661 11069",
    email: null,
  },
  {
    id: 4,
    name: "LB Nagar",
    code: "HGR-HYD-04",
    address: null,
    city: "Hyderabad",
    state: "Telangana",
    country: "India",
    postal_code: null,
    phone: "+91 99661 11069",
    email: null,
  },
];

export interface DemoExpenseOverview {
  expenses: ExpenseRecord[];
  summary: ExpenseSummaryResponse;
  profitLoss: ProfitLossReportResponse;
  monthlyTotals: Array<{ month: string; label: string; totalAmount: number; count: number }>;
  sampleCategoriesCovered: string[];
}

export const DEMO_CATEGORIES: readonly string[] = [
  "Salaries",
  "Food & Kitchen",
  "Utilities",
  "Maintenance",
  "Housekeeping",
  "Marketing",
  "Software & Administration",
  "Miscellaneous",
];

interface DemoExpenseSeedItem {
  id: number;
  expense_name: string;
  category: string;
  expense_type: "branch" | "company_wide";
  branch_id: number | null;
  branch_name: string | null;
  branch_code: string | null;
  amount: number;
  expense_date: string;
  vendor_name: string;
  payment_method: string;
  description: string;
}

/**
 * Mathematically reconciled demo dataset (strictly isolated with negative IDs & DEMO DATA tags):
 * - Total: ₹2,40,000 | Branch: ₹1,80,000 | Company-Wide: ₹60,000
 * - Branches: Hastinapuram ₹52,000 | Panjagutta ₹48,000 | Hayathnagar ₹42,000 | LB Nagar ₹38,000
 * - Categories: Salaries ₹70k, Food & Kitchen ₹45k, Utilities ₹32k, Maintenance ₹28k,
 *               Housekeeping ₹20k, Marketing ₹18k, Software & Administration ₹15k, Miscellaneous ₹12k
 * - Months: Sep ₹48,000 | Oct ₹55,000 | Nov ₹62,000 | Dec ₹75,000
 */
const DEMO_EXPENSES_SEED: DemoExpenseSeedItem[] = [
  // Hastinapuram (₹52,000)
  {
    id: -201,
    expense_name: "[DEMO] Hastinapuram Front Desk & Housekeeping Payroll",
    category: "Salaries",
    expense_type: "branch",
    branch_id: 1,
    branch_name: "Hastinapuram",
    branch_code: "HGR-HYD-01",
    amount: 16000,
    expense_date: "2026-09-05",
    vendor_name: "Branch Payroll (Demo)",
    payment_method: "Bank Transfer",
    description: "DEMO DATA: September branch payroll allocation.",
  },
  {
    id: -202,
    expense_name: "[DEMO] Hastinapuram Guest Breakfast & Kitchen Provisions",
    category: "Food & Kitchen",
    expense_type: "branch",
    branch_id: 1,
    branch_name: "Hastinapuram",
    branch_code: "HGR-HYD-01",
    amount: 13000,
    expense_date: "2026-10-10",
    vendor_name: "Deccan Hospitality Foods (Demo)",
    payment_method: "UPI",
    description: "DEMO DATA: October kitchen and beverage inventory.",
  },
  {
    id: -203,
    expense_name: "[DEMO] Hastinapuram Commercial Power & Water Utilities",
    category: "Utilities",
    expense_type: "branch",
    branch_id: 1,
    branch_name: "Hastinapuram",
    branch_code: "HGR-HYD-01",
    amount: 10000,
    expense_date: "2026-11-12",
    vendor_name: "TGSPDCL & Metro Water (Demo)",
    payment_method: "Bank Transfer",
    description: "DEMO DATA: November electricity, water, and internet bills.",
  },
  {
    id: -204,
    expense_name: "[DEMO] Hastinapuram Split AC & Plumbing Maintenance",
    category: "Maintenance",
    expense_type: "branch",
    branch_id: 1,
    branch_name: "Hastinapuram",
    branch_code: "HGR-HYD-01",
    amount: 7000,
    expense_date: "2026-12-08",
    vendor_name: "CoolTech HVAC Services (Demo)",
    payment_method: "Card",
    description: "DEMO DATA: December preventive AC and room fixture maintenance.",
  },
  {
    id: -205,
    expense_name: "[DEMO] Hastinapuram Linen Wash & Housekeeping Consumables",
    category: "Housekeeping",
    expense_type: "branch",
    branch_id: 1,
    branch_name: "Hastinapuram",
    branch_code: "HGR-HYD-01",
    amount: 6000,
    expense_date: "2026-12-18",
    vendor_name: "HygienePro Supply (Demo)",
    payment_method: "UPI",
    description: "DEMO DATA: December sanitizers, toiletries, and laundry.",
  },

  // Panjagutta (₹48,000)
  {
    id: -206,
    expense_name: "[DEMO] Panjagutta Front Office & Steward Payroll",
    category: "Salaries",
    expense_type: "branch",
    branch_id: 2,
    branch_name: "Panjagutta",
    branch_code: "HGR-HYD-02",
    amount: 14000,
    expense_date: "2026-09-08",
    vendor_name: "Branch Payroll (Demo)",
    payment_method: "Bank Transfer",
    description: "DEMO DATA: September branch staff salaries.",
  },
  {
    id: -207,
    expense_name: "[DEMO] Panjagutta Kitchen Dry Ration & Guest Dining Stock",
    category: "Food & Kitchen",
    expense_type: "branch",
    branch_id: 2,
    branch_name: "Panjagutta",
    branch_code: "HGR-HYD-02",
    amount: 12000,
    expense_date: "2026-10-14",
    vendor_name: "Deccan Hospitality Foods (Demo)",
    payment_method: "UPI",
    description: "DEMO DATA: October pantry and dining kitchen stock.",
  },
  {
    id: -208,
    expense_name: "[DEMO] Panjagutta Electricity, Water & Fiber Broadband",
    category: "Utilities",
    expense_type: "branch",
    branch_id: 2,
    branch_name: "Panjagutta",
    branch_code: "HGR-HYD-02",
    amount: 9000,
    expense_date: "2026-11-16",
    vendor_name: "TGSPDCL & ACT Fibernet (Demo)",
    payment_method: "Bank Transfer",
    description: "DEMO DATA: November power and dual-ISP connectivity.",
  },
  {
    id: -209,
    expense_name: "[DEMO] Panjagutta Elevator & Electrical Panel Service",
    category: "Maintenance",
    expense_type: "branch",
    branch_id: 2,
    branch_name: "Panjagutta",
    branch_code: "HGR-HYD-02",
    amount: 8000,
    expense_date: "2026-12-11",
    vendor_name: "Metro Mechanical Care (Demo)",
    payment_method: "Card",
    description: "DEMO DATA: December electrical and lift maintenance.",
  },
  {
    id: -210,
    expense_name: "[DEMO] Panjagutta Guest Amenities & Floor Care",
    category: "Housekeeping",
    expense_type: "branch",
    branch_id: 2,
    branch_name: "Panjagutta",
    branch_code: "HGR-HYD-02",
    amount: 5000,
    expense_date: "2026-12-20",
    vendor_name: "FreshPress Linen Care (Demo)",
    payment_method: "Cash",
    description: "DEMO DATA: December room linen cleaning and amenities.",
  },

  // Hayathnagar (₹42,000)
  {
    id: -211,
    expense_name: "[DEMO] Hayathnagar Operations & Reception Payroll",
    category: "Salaries",
    expense_type: "branch",
    branch_id: 3,
    branch_name: "Hayathnagar",
    branch_code: "HGR-HYD-03",
    amount: 10000,
    expense_date: "2026-09-10",
    vendor_name: "Branch Payroll (Demo)",
    payment_method: "Bank Transfer",
    description: "DEMO DATA: September branch payroll.",
  },
  {
    id: -212,
    expense_name: "[DEMO] Hayathnagar Kitchen & Complimentary Beverage Stock",
    category: "Food & Kitchen",
    expense_type: "branch",
    branch_id: 3,
    branch_name: "Hayathnagar",
    branch_code: "HGR-HYD-03",
    amount: 11000,
    expense_date: "2026-10-18",
    vendor_name: "Deccan Hospitality Foods (Demo)",
    payment_method: "UPI",
    description: "DEMO DATA: October tea, breakfast, and pantry stock.",
  },
  {
    id: -213,
    expense_name: "[DEMO] Hayathnagar Grid Power & Water Supply",
    category: "Utilities",
    expense_type: "branch",
    branch_id: 3,
    branch_name: "Hayathnagar",
    branch_code: "HGR-HYD-03",
    amount: 7000,
    expense_date: "2026-11-20",
    vendor_name: "TGSPDCL Grid (Demo)",
    payment_method: "Bank Transfer",
    description: "DEMO DATA: November property electricity & water charges.",
  },
  {
    id: -214,
    expense_name: "[DEMO] Hayathnagar Geyser & Carpentry Refurbishment",
    category: "Maintenance",
    expense_type: "branch",
    branch_id: 3,
    branch_name: "Hayathnagar",
    branch_code: "HGR-HYD-03",
    amount: 9000,
    expense_date: "2026-11-25",
    vendor_name: "CoolTech HVAC Services (Demo)",
    payment_method: "Card",
    description: "DEMO DATA: November room fixture and geyser servicing.",
  },
  {
    id: -215,
    expense_name: "[DEMO] Hayathnagar Housekeeping & Disinfection Supplies",
    category: "Housekeeping",
    expense_type: "branch",
    branch_id: 3,
    branch_name: "Hayathnagar",
    branch_code: "HGR-HYD-03",
    amount: 5000,
    expense_date: "2026-12-21",
    vendor_name: "HygienePro Supply (Demo)",
    payment_method: "Cash",
    description: "DEMO DATA: December cleaning chemicals and bedsheet laundry.",
  },

  // LB Nagar (₹38,000)
  {
    id: -216,
    expense_name: "[DEMO] LB Nagar Front Desk Staff Payroll",
    category: "Salaries",
    expense_type: "branch",
    branch_id: 4,
    branch_name: "LB Nagar",
    branch_code: "HGR-HYD-04",
    amount: 12000,
    expense_date: "2026-10-05",
    vendor_name: "Branch Payroll (Demo)",
    payment_method: "Bank Transfer",
    description: "DEMO DATA: October branch operations salaries.",
  },
  {
    id: -217,
    expense_name: "[DEMO] LB Nagar Shift Supervisor Allowances",
    category: "Salaries",
    expense_type: "branch",
    branch_id: 4,
    branch_name: "LB Nagar",
    branch_code: "HGR-HYD-04",
    amount: 3000,
    expense_date: "2026-11-04",
    vendor_name: "Branch Payroll (Demo)",
    payment_method: "Bank Transfer",
    description: "DEMO DATA: November night-shift supervision allowance.",
  },
  {
    id: -218,
    expense_name: "[DEMO] LB Nagar Guest Dining & Kitchen Supplies",
    category: "Food & Kitchen",
    expense_type: "branch",
    branch_id: 4,
    branch_name: "LB Nagar",
    branch_code: "HGR-HYD-04",
    amount: 9000,
    expense_date: "2026-11-10",
    vendor_name: "Deccan Hospitality Foods (Demo)",
    payment_method: "UPI",
    description: "DEMO DATA: November guest kitchen supplies.",
  },
  {
    id: -219,
    expense_name: "[DEMO] LB Nagar Electricity & Fiber Internet Bill",
    category: "Utilities",
    expense_type: "branch",
    branch_id: 4,
    branch_name: "LB Nagar",
    branch_code: "HGR-HYD-04",
    amount: 6000,
    expense_date: "2026-12-06",
    vendor_name: "TGSPDCL & ACT Fibernet (Demo)",
    payment_method: "Bank Transfer",
    description: "DEMO DATA: December electricity and guest Wi-Fi.",
  },
  {
    id: -220,
    expense_name: "[DEMO] LB Nagar Lobby Lighting & HVAC Tune-up",
    category: "Maintenance",
    expense_type: "branch",
    branch_id: 4,
    branch_name: "LB Nagar",
    branch_code: "HGR-HYD-04",
    amount: 4000,
    expense_date: "2026-12-12",
    vendor_name: "CoolTech HVAC Services (Demo)",
    payment_method: "Cheque",
    description: "DEMO DATA: December lobby lighting and AC filter care.",
  },
  {
    id: -221,
    expense_name: "[DEMO] LB Nagar Guest Toiletries & Laundry Care",
    category: "Housekeeping",
    expense_type: "branch",
    branch_id: 4,
    branch_name: "LB Nagar",
    branch_code: "HGR-HYD-04",
    amount: 4000,
    expense_date: "2026-12-19",
    vendor_name: "FreshPress Linen Care (Demo)",
    payment_method: "UPI",
    description: "DEMO DATA: December housekeeping toiletries and wash.",
  },

  // Company-Wide (₹60,000 — strictly unallocated to branches)
  {
    id: -222,
    expense_name: "[DEMO] Google Ads & Brand Discovery Campaign (Sep)",
    category: "Marketing",
    expense_type: "company_wide",
    branch_id: null,
    branch_name: null,
    branch_code: null,
    amount: 8000,
    expense_date: "2026-09-18",
    vendor_name: "Brand Digital Ads (Demo)",
    payment_method: "Card",
    description: "DEMO DATA: Central corporate marketing campaign (unallocated).",
  },
  {
    id: -223,
    expense_name: "[DEMO] Cloud PMS & Booking Channel Software (Oct)",
    category: "Software & Administration",
    expense_type: "company_wide",
    branch_id: null,
    branch_name: null,
    branch_code: null,
    amount: 7000,
    expense_date: "2026-10-20",
    vendor_name: "Hospitality Cloud SaaS (Demo)",
    payment_method: "Card",
    description: "DEMO DATA: Central software subscriptions for hotel operations.",
  },
  {
    id: -224,
    expense_name: "[DEMO] Accounting Suite & Corporate Admin Portal (Nov)",
    category: "Software & Administration",
    expense_type: "company_wide",
    branch_id: null,
    branch_name: null,
    branch_code: null,
    amount: 8000,
    expense_date: "2026-11-18",
    vendor_name: "Hospitality Cloud SaaS (Demo)",
    payment_method: "Bank Transfer",
    description: "DEMO DATA: Central corporate software and administration.",
  },
  {
    id: -225,
    expense_name: "[DEMO] Central Statutory Filing & Safety Audit (Nov)",
    category: "Miscellaneous",
    expense_type: "company_wide",
    branch_id: null,
    branch_name: null,
    branch_code: null,
    amount: 7000,
    expense_date: "2026-11-26",
    vendor_name: "Corporate Compliance Advisory (Demo)",
    payment_method: "Cheque",
    description: "DEMO DATA: Central operational compliance and miscellaneous costs.",
  },
  {
    id: -226,
    expense_name: "[DEMO] Central Finance & Admin Management Payroll (Dec)",
    category: "Salaries",
    expense_type: "company_wide",
    branch_id: null,
    branch_name: null,
    branch_code: null,
    amount: 15000,
    expense_date: "2026-12-01",
    vendor_name: "Central Head Office Payroll (Demo)",
    payment_method: "Bank Transfer",
    description: "DEMO DATA: Central head-office administration salaries.",
  },
  {
    id: -227,
    expense_name: "[DEMO] Year-End HotelHGrand Corporate Digital Campaign (Dec)",
    category: "Marketing",
    expense_type: "company_wide",
    branch_id: null,
    branch_name: null,
    branch_code: null,
    amount: 10000,
    expense_date: "2026-12-10",
    vendor_name: "Brand Digital Ads (Demo)",
    payment_method: "Card",
    description: "DEMO DATA: Corporate holiday acquisition campaign.",
  },
  {
    id: -228,
    expense_name: "[DEMO] Head Office Stationery & Misc Central Ops (Dec)",
    category: "Miscellaneous",
    expense_type: "company_wide",
    branch_id: null,
    branch_name: null,
    branch_code: null,
    amount: 5000,
    expense_date: "2026-12-22",
    vendor_name: "Corporate Office Supplies (Demo)",
    payment_method: "Cash",
    description: "DEMO DATA: Central miscellaneous operational supplies.",
  },
];

export function buildDemoExpenseRecords(): ExpenseRecord[] {
  return DEMO_EXPENSES_SEED.map((item) => ({
    id: item.id,
    expense_name: item.expense_name,
    category: item.category,
    expense_type: item.expense_type,
    branch_id: item.branch_id,
    branch:
      item.branch_id !== null && item.branch_name && item.branch_code
        ? {
            id: item.branch_id,
            code: item.branch_code,
            name: item.branch_name,
            city: "Hyderabad",
          }
        : null,
    amount: item.amount,
    currency: "INR",
    expense_date: item.expense_date,
    description: item.description,
    vendor_name: item.vendor_name,
    payment_method: item.payment_method,
    receipt: null,
    notes: "DEMO DATA — ISOLATED ILLUSTRATIVE RECORD (NOT IN PRODUCTION DATABASE)",
    is_demo: true,
    created_by: 0,
    creator: { id: 0, full_name: "Demo Preview" },
    created_at: `${item.expense_date}T10:00:00+05:30`,
    updated_at: `${item.expense_date}T10:00:00+05:30`,
  }));
}

export function buildSampleDemoExpenseOverview(): DemoExpenseOverview {
  const expenses = buildDemoExpenseRecords();
  const baseSummary = computeExpenseSummaryFromRecords(expenses);

  const summary: ExpenseSummaryResponse = {
    ...baseSummary,
    filters: {
      q: null,
      category: null,
      expense_type: null,
      branch_id: null,
      payment_method: null,
      date_from: null,
      date_to: null,
    },
  };

  const monthlyTotals = summary.monthly_trend.map((m) => ({
    month: m.month,
    label: `${m.label} (Demo)`,
    totalAmount: m.total_amount,
    count: m.count,
  }));

  // Section 9 rule: Never fabricate revenue or profit in Profit & Loss.
  const profitLoss: ProfitLossReportResponse = {
    currency: "INR",
    scope: "company_wide",
    filters: {
      date_from: "2026-09-01",
      date_to: "2026-12-31",
      branch_id: null,
      branch_name: null,
    },
    summary: {
      gross_revenue: 0,
      total_refunded: 0,
      net_revenue: 0,
      branch_expenses_total: summary.branch_expenses_total,
      company_wide_expenses_total: summary.company_wide_expenses_total,
      total_expenses: summary.total_expenses,
      net_profit_loss: -summary.total_expenses,
      profit_margin_percent: null,
      is_profitable: false,
      payment_count: 0,
      expense_count: expenses.length,
      has_reliable_revenue: false,
      revenue_status_note:
        "DEMO DATA NOTICE: Revenue records are not fabricated. Reliable collected revenue for the same reporting period is required before calculating genuine Profit & Loss.",
      company_wide_expenses_excluded_for_branch_scope: false,
    },
    by_branch: summary.by_branch.map((b) => ({
      branch_id: b.branch_id,
      branch_code: b.branch_code ?? "",
      branch_name: b.branch_name,
      city: b.city ?? "Hyderabad",
      is_active: true,
      gross_revenue: 0,
      refunded_amount: 0,
      net_revenue: 0,
      branch_expenses: b.total_amount,
      net_profit_loss: -b.total_amount,
      profit_margin_percent: null,
      payment_count: 0,
      expense_count: b.count,
    })),
    expense_by_category: summary.by_category,
    monthly_trend: summary.monthly_trend.map((m) => ({
      month: m.month,
      label: `${m.label} (Demo)`,
      gross_revenue: 0,
      refunded_amount: 0,
      net_revenue: 0,
      branch_expenses: m.branch_total,
      company_wide_expenses: m.company_wide_total,
      total_expenses: m.total_amount,
      net_profit_loss: -m.total_amount,
      profit_margin_percent: null,
    })),
    definitions: {
      demo_notice:
        "DEMO DATA ONLY — Reconciled ₹2,40,000 illustrative dataset. Does not affect genuine financial transactions or real Profit & Loss.",
    },
  };

  return {
    expenses,
    summary,
    profitLoss,
    monthlyTotals,
    sampleCategoriesCovered: [...DEMO_CATEGORIES],
  };
}

/** Filter and compile a scoped Demo Profit & Loss statement without ever fabricating revenue or profit. */
export function buildDemoProfitLossReport(
  records: readonly ExpenseRecord[],
  options: {
    branch_id: number | null;
    date_from: string;
    date_to: string;
  }
): ProfitLossReportResponse {
  const filtered = records.filter((r) => {
    if (options.branch_id !== null) {
      if (r.expense_type !== "branch" || r.branch_id !== options.branch_id) {
        return false;
      }
    }
    if (options.date_from && r.expense_date < options.date_from) return false;
    if (options.date_to && r.expense_date > options.date_to) return false;
    return true;
  });

  const summary = computeExpenseSummaryFromRecords(filtered);
  const selectedBranchName =
    options.branch_id !== null
      ? DEMO_PUBLIC_BRANCHES.find((b) => b.id === options.branch_id)?.name ?? `Branch #${options.branch_id}`
      : null;

  return {
    currency: "INR",
    scope: options.branch_id !== null ? "branch" : "company_wide",
    filters: {
      date_from: options.date_from || "2026-09-01",
      date_to: options.date_to || "2026-12-31",
      branch_id: options.branch_id,
      branch_name: selectedBranchName,
    },
    summary: {
      gross_revenue: 0,
      total_refunded: 0,
      net_revenue: 0,
      branch_expenses_total: summary.branch_expenses_total,
      company_wide_expenses_total: summary.company_wide_expenses_total,
      total_expenses: summary.total_expenses,
      net_profit_loss: -summary.total_expenses,
      profit_margin_percent: null,
      is_profitable: false,
      payment_count: 0,
      expense_count: filtered.length,
      has_reliable_revenue: false,
      revenue_status_note:
        "DEMO DATA NOTICE: Reliable collected revenue data is required for Profit & Loss calculation. Collected revenue and profit are never fabricated from demo expense figures.",
      company_wide_expenses_excluded_for_branch_scope: options.branch_id !== null,
    },
    by_branch: summary.by_branch.map((b) => ({
      branch_id: b.branch_id,
      branch_code: b.branch_code ?? "",
      branch_name: b.branch_name,
      city: b.city ?? "Hyderabad",
      is_active: true,
      gross_revenue: 0,
      refunded_amount: 0,
      net_revenue: 0,
      branch_expenses: b.total_amount,
      net_profit_loss: -b.total_amount,
      profit_margin_percent: null,
      payment_count: 0,
      expense_count: b.count,
    })),
    expense_by_category: summary.by_category,
    monthly_trend: summary.monthly_trend.map((m) => ({
      month: m.month,
      label: `${m.label} (Demo)`,
      gross_revenue: 0,
      refunded_amount: 0,
      net_revenue: 0,
      branch_expenses: m.branch_total,
      company_wide_expenses: m.company_wide_total,
      total_expenses: m.total_amount,
      net_profit_loss: -m.total_amount,
      profit_margin_percent: null,
    })),
    definitions: {
      demo_notice:
        "DEMO DATA ONLY — Reconciled ₹2,40,000 illustrative dataset. Does not affect genuine financial transactions or real Profit & Loss.",
    },
  };
}

/** Filter and compile a structured report strictly over isolated demo records when Demo Mode is active. */
export function buildDemoStructuredExpenseReport(
  records: readonly ExpenseRecord[],
  options: {
    report_type: ExpenseReportType;
    scope: ExpenseReportScope;
    branch_id: number | null;
    category: string;
    payment_method: string;
    date_from: string;
    date_to: string;
  }
): StructuredExpenseReportResponse {
  const effectiveScope: ExpenseReportScope =
    options.report_type === "company_wide"
      ? "company_wide"
      : options.branch_id !== null
        ? "branch"
        : options.scope;

  const filtered = records.filter((r) => {
    if (effectiveScope === "company_wide" && r.expense_type !== "company_wide") return false;
    if (effectiveScope === "branch") {
      if (r.expense_type !== "branch") return false;
      if (options.branch_id !== null && r.branch_id !== options.branch_id) return false;
    }
    if (options.category && r.category !== options.category) return false;
    if (options.payment_method && (r.payment_method ?? "Unspecified") !== options.payment_method) {
      return false;
    }
    if (options.date_from && r.expense_date < options.date_from) return false;
    if (options.date_to && r.expense_date > options.date_to) return false;
    return true;
  });

  const summary = computeExpenseSummaryFromRecords(filtered);
  const selectedBranchName =
    options.branch_id !== null
      ? filtered.find((r) => r.branch_id === options.branch_id)?.branch?.name ?? `Branch #${options.branch_id}`
      : null;

  return {
    title: `[DEMO DATA] HotelHGrand ${options.report_type.replace("_", "-").toUpperCase()} Report`,
    report_type: options.report_type,
    scope: effectiveScope,
    scope_label:
      selectedBranchName ??
      (effectiveScope === "company_wide"
        ? "Company-Wide (Unallocated)"
        : effectiveScope === "branch"
          ? "All Branches (Branch-Only)"
          : "Consolidated Overall (All Branches + Company-Wide)"),
    period_label:
      options.date_from || options.date_to
        ? `${options.date_from || "Sep 2026"} to ${options.date_to || "Dec 2026"}`
        : "Sep 2026 – Dec 2026 (Demo Dataset)",
    date_from: options.date_from || "2026-09-01",
    date_to: options.date_to || "2026-12-31",
    currency: "INR",
    is_demo: true,
    summary: {
      total_expenses: summary.total_expenses,
      branch_expenses_total: summary.branch_expenses_total,
      company_wide_expenses_total: summary.company_wide_expenses_total,
      record_count: summary.record_count,
    },
    by_category: summary.by_category,
    by_branch: summary.by_branch.map((b) => ({
      branch_id: b.branch_id,
      branch_code: b.branch_code,
      branch_name: b.branch_name,
      total_amount: b.total_amount,
      count: b.count,
    })),
    by_payment_method: summary.by_payment_method ?? [],
    monthly_trend: summary.monthly_trend.map((m) => ({
      month: m.month,
      total_amount: m.total_amount,
      count: m.count,
    })),
    transactions: filtered.map((r) => ({
      id: r.id,
      expense_name: r.expense_name,
      category: r.category,
      expense_type: r.expense_type,
      branch_name: r.branch?.name ?? "Company-Wide",
      amount: r.amount,
      expense_date: r.expense_date,
      payment_method: r.payment_method ?? "Unspecified",
      vendor_name: r.vendor_name,
    })),
  };
}

function escapePdfText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)").replace(/[^\x20-\x7e]/g, "?");
}

function buildDemoPdfBlob(report: StructuredExpenseReportResponse): Blob {
  const lines = [
    "HotelHGrand - DEMO DATA ONLY (ILLUSTRATIVE REPORT)",
    `Title: ${report.title}`,
    `Scope: ${report.scope_label} | Period: ${report.period_label}`,
    `Total: INR ${report.summary.total_expenses.toLocaleString("en-IN")} | Branch: INR ${report.summary.branch_expenses_total.toLocaleString("en-IN")} | Company: INR ${report.summary.company_wide_expenses_total.toLocaleString("en-IN")}`,
    `Records: ${report.summary.record_count} (Excluded from real production financials & P&L)`,
    "--------------------------------------------------------------------",
    "Category Breakdown:",
    ...report.by_category.map((c) => {
      const pct =
        report.summary.total_expenses > 0
          ? Math.round((c.total_amount / report.summary.total_expenses) * 1000) / 10
          : 0;
      return `  - ${c.category}: INR ${c.total_amount.toLocaleString("en-IN")} (${pct}%, ${c.count} entries)`;
    }),
    "Branch Breakdown:",
    ...(report.by_branch.length > 0
      ? report.by_branch.map(
          (b) => `  - ${b.branch_name}: INR ${b.total_amount.toLocaleString("en-IN")} (${b.count} entries)`
        )
      : ["  - None in selected scope"]),
    "Monthly Breakdown:",
    ...report.monthly_trend.map(
      (m) => `  - ${m.month}: INR ${m.total_amount.toLocaleString("en-IN")} (${m.count} entries)`
    ),
  ];

  const streamOps = ["BT", "/F1 10 Tf", "40 760 Td", "14 TL"];
  lines.slice(0, 48).forEach((line, idx) => {
    const escaped = escapePdfText(line);
    streamOps.push(idx === 0 ? `(${escaped}) Tj` : `T* (${escaped}) Tj`);
  });
  streamOps.push("ET");
  const stream = streamOps.join("\n");

  const objects: string[] = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];

  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefStart = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new Blob([body], { type: "application/pdf" });
}

export function buildDemoReportExportBlob(
  report: StructuredExpenseReportResponse,
  format: "xlsx" | "pdf" | "csv"
): { blob: Blob; filename: string } {
  const safeBase = `hotelhgrand-demo-${report.report_type}-${report.scope}`;
  if (format === "pdf") {
    return { blob: buildDemoPdfBlob(report), filename: `${safeBase}.pdf` };
  }

  const csvCell = (val: unknown) => `"${String(val ?? "").replace(/"/g, '""')}"`;
  const rows: string[] = [
    ["[DEMO DATA - ILLUSTRATIVE ONLY - NOT FOR PRODUCTION ACCOUNTING]"].map(csvCell).join(","),
    ["Report Title", report.title].map(csvCell).join(","),
    ["Scope", report.scope_label].map(csvCell).join(","),
    ["Period", report.period_label].map(csvCell).join(","),
    ["Total Expenses (INR)", report.summary.total_expenses].map(csvCell).join(","),
    ["Branch Expenses (INR)", report.summary.branch_expenses_total].map(csvCell).join(","),
    ["Company-Wide Expenses (INR)", report.summary.company_wide_expenses_total].map(csvCell).join(","),
    "",
    ["Date", "Expense Name", "Category", "Type", "Branch", "Payment Method", "Amount (INR)", "Vendor"].map(csvCell).join(","),
    ...report.transactions.map((tx) =>
      [
        tx.expense_date,
        tx.expense_name,
        tx.category,
        tx.expense_type === "branch" ? "Branch" : "Company-Wide",
        tx.branch_name,
        tx.payment_method,
        tx.amount,
        tx.vendor_name ?? "",
      ]
        .map(csvCell)
        .join(",")
    ),
  ];

  const bom = "\uFEFF";
  const content = bom + rows.join("\r\n");
  if (format === "xlsx") {
    return {
      blob: new Blob([content], { type: "text/csv;charset=utf-8;" }),
      filename: `${safeBase}.csv`,
    };
  }
  return {
    blob: new Blob([content], { type: "text/csv;charset=utf-8;" }),
    filename: `${safeBase}.csv`,
  };
}
