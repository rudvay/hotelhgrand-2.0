import { Building2, Calendar, Download, Edit3, Globe2, Paperclip, Trash2, User, X } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchExpenseReceiptBlob } from "../../services/expensesApi.ts";
import type { ExpenseRecord } from "../../types/api";
import {
  formatExpenseDate,
  formatReceiptSize,
  getExpenseTypeLabel,
} from "../../utils/expenses.ts";
import { formatInr } from "../../utils/format.ts";
import { Button } from "../common/Button.tsx";

export interface ExpenseDetailModalProps {
  expense: ExpenseRecord | null;
  onClose: () => void;
  onEdit: (expense: ExpenseRecord) => void;
  onRequestDelete: (expense: ExpenseRecord) => void;
}

export function ExpenseDetailModal({
  expense,
  onClose,
  onEdit,
  onRequestDelete,
}: ExpenseDetailModalProps) {
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    setDownloadError(null);
    if (!expense) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [expense, onClose]);

  if (!expense) {
    return null;
  }

  const handleDownloadReceipt = async () => {
    if (!expense.receipt) {
      return;
    }
    setDownloading(true);
    setDownloadError(null);
    try {
      const blob = await fetchExpenseReceiptBlob(expense.id, true);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = expense.receipt.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : "Unable to download receipt attachment."
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="modal-dialog modal-dialog-md"
        role="dialog"
        aria-modal="true"
        aria-labelledby="expense-detail-modal-title"
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">Expense Details</span>
            <h2
              id="expense-detail-modal-title"
              style={{ fontSize: "1.35rem", marginTop: "4px" }}
            >
              {expense.expense_name}
            </h2>
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close expense details"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="modal-body">
          <div className="detail-badges-row">
            <span
              className={`badge ${
                expense.expense_type === "branch" ? "badge-navy" : "badge-gold"
              }`}
            >
              {expense.expense_type === "branch" ? (
                <Building2 size={12} aria-hidden="true" />
              ) : (
                <Globe2 size={12} aria-hidden="true" />
              )}
              {getExpenseTypeLabel(expense.expense_type)}
            </span>
            <span className="badge badge-neutral">{expense.category}</span>
            <span className="badge badge-gold">{formatInr(expense.amount)}</span>
          </div>

          <div className="booking-review-grid">
            <div className="booking-review-item">
              <span className="field-label">Expense Date</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <Calendar size={14} aria-hidden="true" />
                {formatExpenseDate(expense.expense_date)}
              </span>
            </div>

            <div className="booking-review-item">
              <span className="field-label">Scope / Branch</span>
              <span style={{ fontWeight: 600 }}>
                {expense.expense_type === "branch"
                  ? expense.branch
                    ? `${expense.branch.name} (${expense.branch.code})`
                    : `Branch #${expense.branch_id}`
                  : "Company-Wide (Not allocated to branches)"}
              </span>
            </div>

            <div className="booking-review-item">
              <span className="field-label">Vendor Name</span>
              <span>{expense.vendor_name ?? "Not provided"}</span>
            </div>

            <div className="booking-review-item">
              <span className="field-label">Payment Method Note</span>
              <span>{expense.payment_method ?? "Not specified"}</span>
            </div>
          </div>

          {expense.description ? (
            <div className="booking-review-item">
              <span className="field-label">Description</span>
              <p style={{ fontSize: "0.9375rem" }}>{expense.description}</p>
            </div>
          ) : null}

          {expense.notes ? (
            <div className="booking-review-item">
              <span className="field-label">Notes</span>
              <p style={{ fontSize: "0.9375rem" }}>{expense.notes}</p>
            </div>
          ) : null}

          <div className="exp-receipt-box">
            <div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
              <Paperclip size={15} aria-hidden="true" />
              {expense.receipt ? (
                <span style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                  {expense.receipt.filename}{" "}
                  {expense.receipt.size_bytes
                    ? `(${formatReceiptSize(expense.receipt.size_bytes)})`
                    : ""}
                </span>
              ) : (
                <span className="ops-cell-secondary">No receipt attachment</span>
              )}
            </div>
            {expense.receipt ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={handleDownloadReceipt}
                disabled={downloading}
              >
                <Download size={14} aria-hidden="true" />
                {downloading ? "Downloading..." : "Download Receipt"}
              </Button>
            ) : null}
          </div>

          {downloadError ? (
            <div className="avail-banner avail-banner-error" role="alert">
              {downloadError}
            </div>
          ) : null}

          <div className="ops-cell-secondary" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <User size={13} aria-hidden="true" />
            Recorded by {expense.creator?.full_name ?? `Owner #${expense.created_by}`}
          </div>

          <div className="modal-footer">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button
              variant="secondary"
              className="ops-btn-danger-outline"
              onClick={() => onRequestDelete(expense)}
            >
              <Trash2 size={14} aria-hidden="true" />
              Delete
            </Button>
            <Button variant="primary" onClick={() => onEdit(expense)}>
              <Edit3 size={14} aria-hidden="true" />
              Edit Expense
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
