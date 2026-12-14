import { AlertTriangle, Trash2, X } from "lucide-react";
import { useEffect } from "react";
import type { ExpenseRecord } from "../../types/api";
import { formatExpenseDate } from "../../utils/expenses.ts";
import { formatInr } from "../../utils/format.ts";
import { Button } from "../common/Button.tsx";

export interface ExpenseDeleteConfirmModalProps {
  expense: ExpenseRecord | null;
  submitting: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ExpenseDeleteConfirmModal({
  expense,
  submitting,
  error = null,
  onConfirm,
  onCancel,
}: ExpenseDeleteConfirmModalProps) {
  useEffect(() => {
    if (!expense) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [expense, submitting, onCancel]);

  if (!expense) {
    return null;
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onCancel();
        }
      }}
    >
      <div
        className="modal-dialog modal-dialog-md"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="expense-delete-title"
        aria-describedby="expense-delete-desc"
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">Confirm Expense Deletion</span>
            <h2
              id="expense-delete-title"
              style={{ fontSize: "1.35rem", marginTop: "4px" }}
            >
              Delete {expense.expense_name}?
            </h2>
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={onCancel}
            disabled={submitting}
            aria-label="Close delete confirmation"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="modal-body">
          {error ? (
            <div className="avail-banner avail-banner-error" role="alert">
              {error}
            </div>
          ) : null}

          <div className="avail-banner avail-banner-warning" id="expense-delete-desc">
            <div className="avail-banner-title">
              <AlertTriangle size={17} aria-hidden="true" />
              <span>Permanent deletion</span>
            </div>
            <span>
              Deleting <strong>{expense.expense_name}</strong> ({formatInr(expense.amount)} on{" "}
              {formatExpenseDate(expense.expense_date)}) permanently removes this expense record
              and any attached receipt from the ledger.
            </span>
          </div>

          <div className="modal-footer">
            <Button type="button" variant="secondary" onClick={onCancel} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="secondary"
              className="ops-btn-danger"
              onClick={onConfirm}
              disabled={submitting}
            >
              <Trash2 size={15} aria-hidden="true" />
              {submitting ? "Deleting..." : "Confirm Delete"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
