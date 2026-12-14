import { Building2, Globe2, Paperclip, Save, Trash2, Upload, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { createExpense, updateExpense } from "../../services/expensesApi.ts";
import type { ExpenseRecord, ExpenseType, PublicBranch } from "../../types/api";
import {
  createInitialExpenseFormState,
  EXPENSE_CATEGORIES,
  EXPENSE_PAYMENT_METHODS,
  formatReceiptSize,
  validateExpenseForm,
  validateReceiptFile,
  type ExpenseFormErrors,
  type ExpenseFormState,
} from "../../utils/expenses.ts";
import { Button } from "../common/Button.tsx";

export interface ExpenseFormModalViewProps {
  isOpen: boolean;
  mode: "create" | "edit";
  expense: ExpenseRecord | null;
  branches: readonly PublicBranch[];
  form: ExpenseFormState;
  selectedReceiptFile: File | null;
  errors: ExpenseFormErrors;
  serverError: string | null;
  submitting: boolean;
  onChangeField: <K extends keyof ExpenseFormState>(
    field: K,
    value: ExpenseFormState[K]
  ) => void;
  onSelectType: (expenseType: ExpenseType) => void;
  onSelectReceiptFile: (file: File | null) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onClose: () => void;
}

export function ExpenseFormModalView({
  isOpen,
  mode,
  expense,
  branches,
  form,
  selectedReceiptFile,
  errors,
  serverError,
  submitting,
  onChangeField,
  onSelectType,
  onSelectReceiptFile,
  onSubmit,
  onClose,
}: ExpenseFormModalViewProps) {
  if (!isOpen) {
    return null;
  }

  const isEdit = mode === "edit";
  const isBranchExpense = form.expenseType === "branch";
  const existingReceipt = isEdit && expense?.receipt && !form.removeReceipt ? expense.receipt : null;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        className="modal-dialog modal-dialog-lg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="expense-form-modal-title"
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">
              {isEdit ? "Edit Expense Record" : "Manual Expense Entry"}
            </span>
            <h2
              id="expense-form-modal-title"
              style={{ fontSize: "1.35rem", marginTop: "4px" }}
            >
              {isEdit && expense ? `Update ${expense.expense_name}` : "Record New Expense"}
            </h2>
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close expense modal"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={onSubmit} className="modal-body" noValidate>
          {serverError ? (
            <div className="avail-banner avail-banner-error" role="alert">
              {serverError}
            </div>
          ) : null}

          <div className="field-group">
            <span className="field-label">Expense Type</span>
            <div
              className="segmented-control segmented-control-compact"
              role="radiogroup"
              aria-label="Expense type"
            >
              <button
                type="button"
                role="radio"
                aria-checked={isBranchExpense}
                className={`segment-btn ${isBranchExpense ? "segment-btn-active" : ""}`}
                onClick={() => onSelectType("branch")}
                disabled={submitting}
              >
                <Building2 size={15} aria-hidden="true" />
                Branch Expense
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={!isBranchExpense}
                className={`segment-btn ${!isBranchExpense ? "segment-btn-active" : ""}`}
                onClick={() => onSelectType("company_wide")}
                disabled={submitting}
              >
                <Globe2 size={15} aria-hidden="true" />
                Company-Wide Expense
              </button>
            </div>
            <span className="field-hint">
              {isBranchExpense
                ? "Assigned to one specific HotelHGrand branch."
                : "Central company expense kept separate in reports and never auto-distributed across branches."}
            </span>
          </div>

          <div className="form-grid-2">
            <div className="field-group">
              <label htmlFor="expense-name" className="field-label">
                Expense Name
              </label>
              <input
                id="expense-name"
                type="text"
                className={errors.expenseName ? "input input-invalid" : "input"}
                placeholder="e.g. AC Repair or Electricity Bill"
                value={form.expenseName}
                onChange={(e) => onChangeField("expenseName", e.target.value)}
                disabled={submitting}
                aria-invalid={Boolean(errors.expenseName)}
                required
              />
              {errors.expenseName ? (
                <span className="field-error" role="alert">
                  {errors.expenseName}
                </span>
              ) : null}
            </div>

            <div className="field-group">
              <label htmlFor="expense-category" className="field-label">
                Category
              </label>
              <select
                id="expense-category"
                className={errors.category ? "select input-invalid" : "select"}
                value={form.category}
                onChange={(e) => onChangeField("category", e.target.value)}
                disabled={submitting}
                aria-invalid={Boolean(errors.category)}
                required
              >
                {EXPENSE_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
              {errors.category ? (
                <span className="field-error" role="alert">
                  {errors.category}
                </span>
              ) : null}
            </div>
          </div>

          <div className="form-grid-2">
            {isBranchExpense ? (
              <div className="field-group">
                <label htmlFor="expense-branch" className="field-label">
                  Branch
                </label>
                <select
                  id="expense-branch"
                  className={errors.branchId ? "select input-invalid" : "select"}
                  value={form.branchId}
                  onChange={(e) => onChangeField("branchId", e.target.value)}
                  disabled={submitting || branches.length === 0}
                  aria-invalid={Boolean(errors.branchId)}
                  required
                >
                  <option value="">Select branch...</option>
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name} ({branch.code})
                    </option>
                  ))}
                </select>
                {errors.branchId ? (
                  <span className="field-error" role="alert">
                    {errors.branchId}
                  </span>
                ) : null}
              </div>
            ) : (
              <div className="field-group">
                <label htmlFor="expense-scope-readonly" className="field-label">
                  Branch Assignment
                </label>
                <input
                  id="expense-scope-readonly"
                  type="text"
                  className="input input-readonly"
                  value="Company-Wide (All Properties)"
                  readOnly
                />
              </div>
            )}

            <div className="field-group">
              <label htmlFor="expense-amount" className="field-label">
                Amount (INR)
              </label>
              <input
                id="expense-amount"
                type="number"
                min="0.01"
                step="0.01"
                inputMode="decimal"
                className={errors.amount ? "input input-invalid" : "input"}
                placeholder="0.00"
                value={form.amount}
                onChange={(e) => onChangeField("amount", e.target.value)}
                disabled={submitting}
                aria-invalid={Boolean(errors.amount)}
                required
              />
              {errors.amount ? (
                <span className="field-error" role="alert">
                  {errors.amount}
                </span>
              ) : null}
            </div>
          </div>

          <div className="form-grid-2">
            <div className="field-group">
              <label htmlFor="expense-date" className="field-label">
                Expense Date
              </label>
              <input
                id="expense-date"
                type="date"
                className={errors.expenseDate ? "input input-invalid" : "input"}
                value={form.expenseDate}
                onChange={(e) => onChangeField("expenseDate", e.target.value)}
                disabled={submitting}
                aria-invalid={Boolean(errors.expenseDate)}
                required
              />
              {errors.expenseDate ? (
                <span className="field-error" role="alert">
                  {errors.expenseDate}
                </span>
              ) : null}
            </div>

            <div className="field-group">
              <label htmlFor="expense-vendor" className="field-label">
                Vendor Name (Optional)
              </label>
              <input
                id="expense-vendor"
                type="text"
                className={errors.vendorName ? "input input-invalid" : "input"}
                placeholder="e.g. TSSPDCL, Metro Supplies"
                value={form.vendorName}
                onChange={(e) => onChangeField("vendorName", e.target.value)}
                disabled={submitting}
                aria-invalid={Boolean(errors.vendorName)}
              />
              {errors.vendorName ? (
                <span className="field-error" role="alert">
                  {errors.vendorName}
                </span>
              ) : null}
            </div>
          </div>

          <div className="form-grid-2">
            <div className="field-group">
              <label htmlFor="expense-payment-method" className="field-label">
                Payment Method Note (Optional)
              </label>
              <select
                id="expense-payment-method"
                className="select"
                value={form.paymentMethod}
                onChange={(e) => onChangeField("paymentMethod", e.target.value)}
                disabled={submitting}
              >
                <option value="">Not specified</option>
                {EXPENSE_PAYMENT_METHODS.map((method) => (
                  <option key={method} value={method}>
                    {method}
                  </option>
                ))}
              </select>
              <span className="field-hint">Descriptive reference only; does not process payments.</span>
            </div>

            <div className="field-group">
              <label htmlFor="expense-receipt-input" className="field-label">
                Receipt / Bill Attachment (Optional)
              </label>
              <input
                id="expense-receipt-input"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp"
                className="input"
                style={{ padding: "8px 10px" }}
                disabled={submitting}
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  onSelectReceiptFile(file);
                }}
              />
              {errors.receipt ? (
                <span className="field-error" role="alert">
                  {errors.receipt}
                </span>
              ) : (
                <span className="field-hint">PDF, PNG, JPG, or WEBP up to 5 MB.</span>
              )}
            </div>
          </div>

          {selectedReceiptFile || existingReceipt ? (
            <div className="exp-receipt-box">
              <div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
                {selectedReceiptFile ? (
                  <Upload size={15} aria-hidden="true" />
                ) : (
                  <Paperclip size={15} aria-hidden="true" />
                )}
                <span style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                  {selectedReceiptFile
                    ? `Selected: ${selectedReceiptFile.name} (${formatReceiptSize(selectedReceiptFile.size)})`
                    : `Attached: ${existingReceipt?.filename} (${formatReceiptSize(existingReceipt?.size_bytes)})`}
                </span>
              </div>

              {selectedReceiptFile ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={submitting}
                  onClick={() => onSelectReceiptFile(null)}
                >
                  Clear file
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="ops-btn-danger-outline"
                  disabled={submitting}
                  onClick={() => onChangeField("removeReceipt", true)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  Remove attachment
                </Button>
              )}
            </div>
          ) : null}

          <div className="form-grid-2">
            <div className="field-group">
              <label htmlFor="expense-description" className="field-label">
                Description (Optional)
              </label>
              <textarea
                id="expense-description"
                className={errors.description ? "input textarea input-invalid" : "input textarea"}
                placeholder="Details about items, services, or work completed..."
                value={form.description}
                onChange={(e) => onChangeField("description", e.target.value)}
                disabled={submitting}
              />
              {errors.description ? (
                <span className="field-error" role="alert">
                  {errors.description}
                </span>
              ) : null}
            </div>

            <div className="field-group">
              <label htmlFor="expense-notes" className="field-label">
                Notes (Optional)
              </label>
              <textarea
                id="expense-notes"
                className={errors.notes ? "input textarea input-invalid" : "input textarea"}
                placeholder="Internal approval remarks, invoice number, etc."
                value={form.notes}
                onChange={(e) => onChangeField("notes", e.target.value)}
                disabled={submitting}
              />
              {errors.notes ? (
                <span className="field-error" role="alert">
                  {errors.notes}
                </span>
              ) : null}
            </div>
          </div>

          <div className="modal-footer">
            <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || (isBranchExpense && branches.length === 0)}
            >
              <Save size={15} aria-hidden="true" />
              {submitting
                ? isEdit
                  ? "Saving..."
                  : "Recording..."
                : isEdit
                  ? "Save Expense"
                  : "Add Expense"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

export interface ExpenseFormModalProps {
  isOpen: boolean;
  expense: ExpenseRecord | null;
  branches: readonly PublicBranch[];
  defaultType?: ExpenseType;
  onClose: () => void;
  onSaved: (saved: ExpenseRecord, message: string) => void;
}

export function ExpenseFormModal({
  isOpen,
  expense,
  branches,
  defaultType = "branch",
  onClose,
  onSaved,
}: ExpenseFormModalProps) {
  const mode: "create" | "edit" = expense ? "edit" : "create";
  const [form, setForm] = useState<ExpenseFormState>(() =>
    createInitialExpenseFormState({ expense, branches, defaultType })
  );
  const [selectedReceiptFile, setSelectedReceiptFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<ExpenseFormErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setForm(createInitialExpenseFormState({ expense, branches, defaultType }));
    setSelectedReceiptFile(null);
    setErrors({});
    setServerError(null);
  }, [isOpen, expense, branches, defaultType]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, submitting, onClose]);

  const handleFieldChange = <K extends keyof ExpenseFormState>(
    field: K,
    value: ExpenseFormState[K]
  ) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => {
      const key = field as keyof ExpenseFormErrors;
      if (!prev[key]) {
        return prev;
      }
      return { ...prev, [key]: undefined };
    });
    if (serverError) {
      setServerError(null);
    }
  };

  const handleSelectType = (nextType: ExpenseType) => {
    setForm((prev) => ({
      ...prev,
      expenseType: nextType,
      branchId:
        nextType === "branch"
          ? prev.branchId || (branches[0] ? String(branches[0].id) : "")
          : "",
    }));
    setErrors((prev) => ({ ...prev, expenseType: undefined, branchId: undefined }));
    if (serverError) {
      setServerError(null);
    }
  };

  const handleSelectReceipt = (file: File | null) => {
    setSelectedReceiptFile(file);
    const err = validateReceiptFile(file);
    setErrors((prev) => ({ ...prev, receipt: err ?? undefined }));
    if (file) {
      setForm((prev) => ({ ...prev, removeReceipt: false }));
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setServerError(null);

    const validation = validateExpenseForm(form, {
      availableBranchIds: branches.map((b) => b.id),
      receiptFile: selectedReceiptFile,
    });
    if (!validation.ok) {
      setErrors(validation.errors);
      return;
    }

    setErrors({});
    setSubmitting(true);
    try {
      if (mode === "edit" && expense) {
        const res = await updateExpense(expense.id, validation.updatePayload, selectedReceiptFile);
        onSaved(res.expense, res.message);
      } else {
        const res = await createExpense(validation.createPayload, selectedReceiptFile);
        onSaved(res.expense, res.message);
      }
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "Unable to save expense record.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ExpenseFormModalView
      isOpen={isOpen}
      mode={mode}
      expense={expense}
      branches={branches}
      form={form}
      selectedReceiptFile={selectedReceiptFile}
      errors={errors}
      serverError={serverError}
      submitting={submitting}
      onChangeField={handleFieldChange}
      onSelectType={handleSelectType}
      onSelectReceiptFile={handleSelectReceipt}
      onSubmit={handleSubmit}
      onClose={onClose}
    />
  );
}
