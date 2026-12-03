import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Printer,
  ReceiptText,
  RotateCcw,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import type {
  BookingPaymentsResponse,
  CreatePaymentPayload,
  PaymentMethod,
  PaymentRecord,
  RefundPaymentPayload,
  StaffBooking,
  UpdatePaymentStatusPayload,
} from "../../types/api";
import { formatInr } from "../../utils/format.ts";
import {
  SUPPORTED_PAYMENT_METHODS,
  buildBookingReceiptSummary,
  calculateRemainingBalanceAfterPayment,
  canCollectBookingPayment,
  canCompletePendingPayment,
  canFailPendingPayment,
  canRefundPayment,
  formatBookingDateTime,
  getCollectBookingPaymentBlockReason,
  getCompletePendingPaymentBlockReason,
  getPaymentMethodLabel,
  getPaymentStatusBadgeClass,
  getPaymentStatusLabel,
  getRefundBlockReason,
  getRemainingRefundableAmount,
  paiseToInrAmount,
  validatePaymentCreationInput,
  validatePaymentRefundInput,
  type PrintableBookingReceipt,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";

export interface BookingPaymentsPanelProps {
  booking: StaffBooking | null;
  bookingPayments: BookingPaymentsResponse | null;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  busyBookingId?: number | null;
  busyPaymentId?: number | null;
  onCreatePayment: (payload: CreatePaymentPayload) => void | Promise<void>;
  onUpdatePaymentStatus: (
    paymentId: number,
    payload: UpdatePaymentStatusPayload
  ) => void | Promise<void>;
  onRefundPayment: (
    paymentId: number,
    payload: RefundPaymentPayload
  ) => void | Promise<void>;
  onPrintReceipt?: (receipt: PrintableBookingReceipt) => void;
  successMessage?: string | null;
  errorMessage?: string | null;
  onDismissSuccess?: () => void;
  onDismissError?: () => void;
}

export interface PendingStatusTransition {
  payment: PaymentRecord;
  targetStatus: "completed" | "failed";
}

export interface BookingPaymentsPanelViewProps extends BookingPaymentsPanelProps {
  idPrefix?: string;
  amountInput: string;
  onAmountInputChange: (nextValue: string) => void;
  paymentMethod: PaymentMethod;
  onPaymentMethodChange: (nextMethod: PaymentMethod) => void;
  createStatus: "completed" | "pending";
  onCreateStatusChange: (nextStatus: "completed" | "pending") => void;
  transactionReference: string;
  onTransactionReferenceChange: (nextRef: string) => void;
  notes: string;
  onNotesChange: (nextNotes: string) => void;
  createConfirmOpen: boolean;
  onRequestCreatePayment: () => void;
  onConfirmCreatePayment: () => void;
  onCancelCreatePayment: () => void;
  pendingStatusAction: PendingStatusTransition | null;
  onRequestStatusTransition: (payment: PaymentRecord, targetStatus: "completed" | "failed") => void;
  onConfirmStatusTransition: () => void;
  onCancelStatusTransition: () => void;
  refundTarget: PaymentRecord | null;
  refundAmountInput: string;
  onRefundAmountInputChange: (nextValue: string) => void;
  refundReason: string;
  onRefundReasonChange: (nextReason: string) => void;
  onOpenRefundModal: (payment: PaymentRecord) => void;
  onConfirmRefund: () => void;
  onCancelRefund: () => void;
  receiptOpen: boolean;
  receiptPaymentId: number | null;
  onOpenReceipt: (paymentId?: number | null) => void;
  onCloseReceipt: () => void;
  onTriggerPrintReceipt: (receipt: PrintableBookingReceipt) => void;
}

function summarizePendingAndFailed(payments: readonly PaymentRecord[]): {
  pendingCount: number;
  pendingTotal: number;
  failedCount: number;
} {
  let pendingCount = 0;
  let pendingPaise = 0;
  let failedCount = 0;

  for (const payment of payments) {
    if (payment.status === "pending") {
      pendingCount += 1;
      pendingPaise += Math.round(payment.amount * 100);
    } else if (payment.status === "failed") {
      failedCount += 1;
    }
  }

  return {
    pendingCount,
    pendingTotal: paiseToInrAmount(pendingPaise),
    failedCount,
  };
}

export function BookingPaymentsPanelView({
  idPrefix = "ops-booking-payments",
  booking,
  bookingPayments,
  loading = false,
  error = null,
  onRetry,
  busyBookingId = null,
  busyPaymentId = null,
  onCreatePayment: _onCreatePayment,
  onUpdatePaymentStatus: _onUpdatePaymentStatus,
  onRefundPayment: _onRefundPayment,
  onPrintReceipt: _onPrintReceipt,
  successMessage = null,
  errorMessage = null,
  onDismissSuccess,
  onDismissError,
  amountInput,
  onAmountInputChange,
  paymentMethod,
  onPaymentMethodChange,
  createStatus,
  onCreateStatusChange,
  transactionReference,
  onTransactionReferenceChange,
  notes,
  onNotesChange,
  createConfirmOpen,
  onRequestCreatePayment,
  onConfirmCreatePayment,
  onCancelCreatePayment,
  pendingStatusAction,
  onRequestStatusTransition,
  onConfirmStatusTransition,
  onCancelStatusTransition,
  refundTarget,
  refundAmountInput,
  onRefundAmountInputChange,
  refundReason,
  onRefundReasonChange,
  onOpenRefundModal,
  onConfirmRefund,
  onCancelRefund,
  receiptOpen,
  receiptPaymentId,
  onOpenReceipt,
  onCloseReceipt,
  onTriggerPrintReceipt,
}: BookingPaymentsPanelViewProps) {
  const headingId = `${idPrefix}-heading`;
  const amountInputId = `${idPrefix}-amount`;
  const amountErrorId = `${idPrefix}-amount-error`;
  const methodId = `${idPrefix}-method`;
  const statusId = `${idPrefix}-status`;
  const txRefId = `${idPrefix}-tx-ref`;
  const notesId = `${idPrefix}-notes`;
  const createConfirmHeadingId = `${idPrefix}-create-confirm-heading`;
  const statusConfirmHeadingId = `${idPrefix}-status-confirm-heading`;
  const refundHeadingId = `${idPrefix}-refund-heading`;
  const refundAmountId = `${idPrefix}-refund-amount`;
  const refundReasonId = `${idPrefix}-refund-reason`;
  const refundErrorId = `${idPrefix}-refund-error`;
  const receiptHeadingId = `${idPrefix}-receipt-heading`;

  const isBookingBusy = booking !== null && busyBookingId === booking.id;
  const isAnyMutationBusy =
    isBookingBusy || (busyPaymentId !== null && busyPaymentId !== undefined);

  const dataMismatch =
    booking !== null &&
    bookingPayments !== null &&
    booking.id !== bookingPayments.booking_id;

  const authoritativePayments =
    booking !== null && bookingPayments !== null && !dataMismatch ? bookingPayments : null;

  const canCollect =
    authoritativePayments !== null &&
    canCollectBookingPayment(booking, authoritativePayments);
  const collectBlockReason =
    booking && authoritativePayments
      ? getCollectBookingPaymentBlockReason(booking, authoritativePayments)
      : null;

  const createValidation =
    booking && authoritativePayments && canCollect
      ? validatePaymentCreationInput({
          booking,
          financialSummary: authoritativePayments,
          amountInput,
          paymentMethod,
          status: createStatus,
          transactionReference,
          notes,
        })
      : null;

  const remainingPreview =
    authoritativePayments && createStatus === "completed"
      ? calculateRemainingBalanceAfterPayment(
          authoritativePayments.outstanding_balance,
          amountInput
        )
      : null;

  const refundValidation = refundTarget
    ? validatePaymentRefundInput({
        payment: refundTarget,
        refundAmountInput,
        refundReason,
      })
    : null;

  const ledgerReceipt =
    booking && authoritativePayments && receiptOpen
      ? buildBookingReceiptSummary({
          booking,
          bookingPayments: authoritativePayments,
          selectedPaymentId: receiptPaymentId,
        })
      : null;

  const pendingAndFailed = authoritativePayments
    ? summarizePendingAndFailed(authoritativePayments.payments)
    : { pendingCount: 0, pendingTotal: 0, failedCount: 0 };

  const outstandingPaise = authoritativePayments
    ? Math.round(authoritativePayments.outstanding_balance * 100)
    : 0;
  const halfOutstanding =
    outstandingPaise >= 2 ? paiseToInrAmount(Math.floor(outstandingPaise / 2)) : null;

  const refundRemainingMax = refundTarget ? getRemainingRefundableAmount(refundTarget) : 0;

  return (
    <section className="ops-section-card" aria-labelledby={headingId}>
      <div className="ops-section-header ops-no-print">
        <div className="ops-section-title-group">
          <span className="eyebrow">Folio &amp; Settlements</span>
          <h2 id={headingId} style={{ fontSize: "1.25rem" }}>
            Payments, Refunds &amp; Summary Receipt
          </h2>
          <p className="ops-status-note">
            Collect partial or full INR payments, settle pending attempts, issue refunds, and print
            authoritative booking payment summaries.
          </p>
        </div>

        <div className="ops-inline-badges">
          {booking && authoritativePayments ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={isAnyMutationBusy}
              onClick={() => onOpenReceipt(null)}
            >
              <ReceiptText size={15} aria-hidden="true" />
              Receipt Summary
            </Button>
          ) : null}
        </div>
      </div>

      {successMessage ? (
        <div className="avail-banner avail-banner-success ops-no-print" role="status" aria-live="polite">
          <div className="override-card-top">
            <span className="avail-banner-title">
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>{successMessage}</span>
            </span>
            {onDismissSuccess ? (
              <button
                type="button"
                className="inline-link-btn"
                onClick={onDismissSuccess}
                aria-label="Dismiss payment success message"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {errorMessage ? (
        <div className="avail-banner avail-banner-error ops-no-print" role="alert">
          <div className="override-card-top">
            <span className="avail-banner-title">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{errorMessage}</span>
            </span>
            {onDismissError ? (
              <button
                type="button"
                className="inline-link-btn"
                onClick={onDismissError}
                aria-label="Dismiss payment error message"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {!booking ? (
        <div className="ops-state-slot ops-no-print">
          <EmptyState
            icon={<Wallet size={24} />}
            title="No reservation selected"
            message="Select a reservation from the Bookings Overview table to review payment history, record collections, or issue refunds."
          />
        </div>
      ) : loading && !bookingPayments ? (
        <div className="ops-state-slot ops-no-print">
          <LoadingState label="Loading booking payments and balance..." />
        </div>
      ) : error && !bookingPayments ? (
        <div className="ops-state-slot ops-no-print">
          <ErrorState
            title="Unable to load booking payments"
            message={error}
            onRetry={onRetry}
          />
        </div>
      ) : dataMismatch ? (
        <div className="avail-banner avail-banner-error ops-no-print" role="alert">
          <div className="avail-banner-title">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>Payment data does not match the selected reservation</span>
          </div>
          <span>
            Refresh payment records before collecting or refunding funds for{" "}
            {booking.booking_reference}.
          </span>
        </div>
      ) : !authoritativePayments ? (
        <div className="ops-state-slot ops-no-print">
          <EmptyState
            icon={<CreditCard size={24} />}
            title="Payment ledger unavailable"
            message="Authoritative payment details have not loaded for this booking yet."
          />
        </div>
      ) : (
        <div className="ops-dashboard-stack ops-no-print" style={{ gap: "var(--space-4)" }}>
          {/* Authoritative Financial Summary */}
          <div
            className="ops-mobile-row-card"
            role="region"
            aria-label="Booking financial balance summary"
          >
            <div className="ops-mobile-row-header">
              <div className="ops-inline-badges">
                <strong>Balance Summary · {authoritativePayments.booking_reference}</strong>
                <span className="badge badge-neutral">
                  {authoritativePayments.currency}
                </span>
              </div>
              {error ? (
                <span className="badge badge-warning">Refresh issue reported</span>
              ) : null}
            </div>

            <div className="ops-mobile-meta-grid">
              <div>
                <span className="ops-cell-secondary">Booking Total</span>
                <div className="ops-cell-primary">
                  {formatInr(authoritativePayments.booking_total)}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Paid Amount (Settled)</span>
                <div className="ops-cell-primary">
                  {formatInr(authoritativePayments.paid_amount)}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Refunded Amount</span>
                <div className="ops-cell-primary">
                  {formatInr(authoritativePayments.refunded_amount)}
                </div>
              </div>
              <div>
                <span className="ops-cell-secondary">Outstanding Balance</span>
                <div className="ops-cell-primary">
                  {formatInr(authoritativePayments.outstanding_balance)}
                </div>
              </div>
            </div>

            {pendingAndFailed.pendingCount > 0 || pendingAndFailed.failedCount > 0 ? (
              <p className="ops-status-note">
                {pendingAndFailed.pendingCount > 0
                  ? `${pendingAndFailed.pendingCount} pending attempt${
                      pendingAndFailed.pendingCount === 1 ? "" : "s"
                    } (${formatInr(
                      pendingAndFailed.pendingTotal
                    )}) excluded from Paid Amount until marked completed. `
                  : ""}
                {pendingAndFailed.failedCount > 0
                  ? `${pendingAndFailed.failedCount} failed attempt${
                      pendingAndFailed.failedCount === 1 ? "" : "s"
                    } excluded from collected funds.`
                  : ""}
              </p>
            ) : null}
          </div>

          {/* Record Payment Section */}
          {!canCollect ? (
            <div className="avail-banner avail-banner-warning" role="status">
              <div className="avail-banner-title">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>Payment collection unavailable</span>
              </div>
              <span>{collectBlockReason}</span>
            </div>
          ) : (
            <div className="ops-mobile-row-card" role="region" aria-label="Record booking payment">
              <div className="ops-mobile-row-header">
                <strong>Record Payment</strong>
                <div className="ops-inline-badges">
                  <button
                    type="button"
                    className="ops-page-btn"
                    disabled={isAnyMutationBusy || outstandingPaise <= 0}
                    onClick={() =>
                      onAmountInputChange(String(authoritativePayments.outstanding_balance))
                    }
                  >
                    Full Balance ({formatInr(authoritativePayments.outstanding_balance)})
                  </button>
                  {halfOutstanding !== null ? (
                    <button
                      type="button"
                      className="ops-page-btn"
                      disabled={isAnyMutationBusy}
                      onClick={() => onAmountInputChange(String(halfOutstanding))}
                    >
                      Partial Half ({formatInr(halfOutstanding)})
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="ops-mobile-meta-grid">
                <div className="field-group">
                  <label className="field-label" htmlFor={amountInputId}>
                    Amount (INR)
                  </label>
                  <input
                    id={amountInputId}
                    type="text"
                    inputMode="decimal"
                    className="input"
                    value={amountInput}
                    disabled={isAnyMutationBusy}
                    placeholder="e.g. 1250.00"
                    aria-invalid={
                      amountInput.trim() !== "" && createValidation && !createValidation.valid
                        ? "true"
                        : undefined
                    }
                    aria-describedby={
                      createValidation && !createValidation.valid ? amountErrorId : undefined
                    }
                    onChange={(event) => onAmountInputChange(event.target.value)}
                  />
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor={methodId}>
                    Payment Method
                  </label>
                  <select
                    id={methodId}
                    className="select"
                    value={paymentMethod}
                    disabled={isAnyMutationBusy}
                    onChange={(event) => onPaymentMethodChange(event.target.value as PaymentMethod)}
                  >
                    {SUPPORTED_PAYMENT_METHODS.map((method) => (
                      <option key={method} value={method}>
                        {getPaymentMethodLabel(method)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor={statusId}>
                    Record As
                  </label>
                  <select
                    id={statusId}
                    className="select"
                    value={createStatus}
                    disabled={isAnyMutationBusy}
                    onChange={(event) =>
                      onCreateStatusChange(event.target.value as "completed" | "pending")
                    }
                  >
                    <option value="completed">Completed (Collected Now)</option>
                    <option value="pending">Pending (Attempt Only)</option>
                  </select>
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor={txRefId}>
                    Transaction Reference (Optional)
                  </label>
                  <input
                    id={txRefId}
                    type="text"
                    className="input"
                    value={transactionReference}
                    disabled={isAnyMutationBusy}
                    maxLength={100}
                    placeholder="UTR / card auth / slip #"
                    onChange={(event) => onTransactionReferenceChange(event.target.value)}
                  />
                </div>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor={notesId}>
                  Notes (Optional)
                </label>
                <input
                  id={notesId}
                  type="text"
                  className="input"
                  value={notes}
                  disabled={isAnyMutationBusy}
                  placeholder="Optional desk remarks"
                  onChange={(event) => onNotesChange(event.target.value)}
                />
              </div>

              {createValidation && !createValidation.valid && createValidation.error ? (
                <p
                  id={amountErrorId}
                  className="ops-status-note"
                  role="alert"
                  style={{ color: "var(--color-danger)" }}
                >
                  {createValidation.error}
                </p>
              ) : createStatus === "pending" && createValidation?.valid ? (
                <p className="ops-status-note">
                  Pending attempts do not reduce the settled outstanding balance (
                  {formatInr(authoritativePayments.outstanding_balance)}) until marked completed.
                </p>
              ) : remainingPreview?.remainingBalance !== null && remainingPreview !== null ? (
                <p className="ops-status-note">
                  Projected balance after collection:{" "}
                  <strong>{formatInr(remainingPreview.remainingBalance)}</strong> (authoritative
                  balance updates from server response).
                </p>
              ) : null}

              <div className="ops-inline-badges">
                <Button
                  variant="primary"
                  size="md"
                  disabled={!createValidation?.valid || isAnyMutationBusy}
                  aria-disabled={!createValidation?.valid || isAnyMutationBusy}
                  onClick={() => {
                    if (createValidation?.valid && !isAnyMutationBusy) {
                      onRequestCreatePayment();
                    }
                  }}
                >
                  <CreditCard size={16} aria-hidden="true" />
                  {isAnyMutationBusy ? "Recording Payment..." : "Record Payment"}
                </Button>
              </div>
            </div>
          )}

          {/* Payment History Table & Mobile Cards */}
          {authoritativePayments.payments.length === 0 ? (
            <div className="ops-state-slot">
              <EmptyState
                icon={<CreditCard size={24} />}
                title="No payments recorded yet"
                message="Completed collections, pending payment attempts, and refunded entries will appear here."
              />
            </div>
          ) : (
            <>
              <div className="ops-table-card ops-desktop-table-only">
                <div
                  className="ops-table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label="Booking payment history table"
                >
                  <table className="ops-table ops-table-compact">
                    <thead>
                      <tr>
                        <th scope="col">ID</th>
                        <th scope="col">Method &amp; Ref</th>
                        <th scope="col">Status</th>
                        <th scope="col" className="ops-cell-num">
                          Amount
                        </th>
                        <th scope="col" className="ops-cell-num">
                          Refunded
                        </th>
                        <th scope="col">Created</th>
                        <th scope="col" className="ops-cell-num">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {authoritativePayments.payments.map((payment) => {
                        const isPaymentBusy =
                          isBookingBusy || busyPaymentId === payment.id || isAnyMutationBusy;
                        const completeBlockedReason = getCompletePendingPaymentBlockReason(
                          payment,
                          booking,
                          authoritativePayments.outstanding_balance
                        );
                        const canComplete = canCompletePendingPayment(
                          payment,
                          booking,
                          authoritativePayments.outstanding_balance
                        );
                        const canFail = canFailPendingPayment(payment);
                        const refundable = canRefundPayment(payment);

                        return (
                          <tr key={payment.id}>
                            <th scope="row">
                              <div className="ops-cell-primary ops-cell-mono">#{payment.id}</div>
                            </th>
                            <td>
                              <div className="ops-cell-primary">
                                {getPaymentMethodLabel(payment.payment_method)}
                              </div>
                              <div className="ops-cell-secondary ops-cell-mono">
                                {payment.transaction_reference || "No ref"}
                              </div>
                            </td>
                            <td>
                              <span className={`badge ${getPaymentStatusBadgeClass(payment.status)}`}>
                                {getPaymentStatusLabel(payment.status)}
                              </span>
                            </td>
                            <td className="ops-cell-num">{formatInr(payment.amount)}</td>
                            <td className="ops-cell-num">
                              {formatInr(payment.refunded_amount)}
                              {payment.refund_reason ? (
                                <div className="ops-cell-secondary">{payment.refund_reason}</div>
                              ) : null}
                            </td>
                            <td>
                              <div className="ops-cell-primary">
                                {formatBookingDateTime(payment.created_at)}
                              </div>
                            </td>
                            <td className="ops-cell-num">
                              <div className="ops-inline-badges" style={{ justifyContent: "flex-end" }}>
                                {payment.status === "pending" ? (
                                  <>
                                    <Button
                                      variant="primary"
                                      size="sm"
                                      disabled={!canComplete || isPaymentBusy}
                                      title={completeBlockedReason ?? undefined}
                                      onClick={() => {
                                        if (canComplete && !isPaymentBusy) {
                                          onRequestStatusTransition(payment, "completed");
                                        }
                                      }}
                                    >
                                      Mark Completed
                                    </Button>
                                    {canFail ? (
                                      <Button
                                        variant="secondary"
                                        size="sm"
                                        disabled={isPaymentBusy}
                                        onClick={() => {
                                          if (!isPaymentBusy) {
                                            onRequestStatusTransition(payment, "failed");
                                          }
                                        }}
                                      >
                                        Mark Failed
                                      </Button>
                                    ) : null}
                                  </>
                                ) : null}

                                {refundable ? (
                                  <Button
                                    variant="gold"
                                    size="sm"
                                    disabled={isPaymentBusy}
                                    onClick={() => {
                                      if (!isPaymentBusy) {
                                        onOpenRefundModal(payment);
                                      }
                                    }}
                                  >
                                    <RotateCcw size={14} aria-hidden="true" />
                                    Refund
                                  </Button>
                                ) : null}

                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={isAnyMutationBusy}
                                  onClick={() => onOpenReceipt(payment.id)}
                                >
                                  <ReceiptText size={14} aria-hidden="true" />
                                  Receipt
                                </Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Mobile Payment Cards */}
              <div className="ops-mobile-list" role="list" aria-label="Booking payment history cards">
                {authoritativePayments.payments.map((payment) => {
                  const isPaymentBusy =
                    isBookingBusy || busyPaymentId === payment.id || isAnyMutationBusy;
                  const canComplete = canCompletePendingPayment(
                    payment,
                    booking,
                    authoritativePayments.outstanding_balance
                  );
                  const canFail = canFailPendingPayment(payment);
                  const refundable = canRefundPayment(payment);

                  return (
                    <article key={payment.id} className="ops-mobile-row-card" role="listitem">
                      <div className="ops-mobile-row-header">
                        <div>
                          <div className="ops-cell-primary ops-cell-mono">#{payment.id}</div>
                          <div className="ops-cell-secondary">
                            {getPaymentMethodLabel(payment.payment_method)}
                            {payment.transaction_reference ? ` · ${payment.transaction_reference}` : ""}
                          </div>
                        </div>
                        <span className={`badge ${getPaymentStatusBadgeClass(payment.status)}`}>
                          {getPaymentStatusLabel(payment.status)}
                        </span>
                      </div>

                      <div className="ops-mobile-meta-grid">
                        <div>
                          <span className="ops-cell-secondary">Amount</span>
                          <div className="ops-cell-primary">{formatInr(payment.amount)}</div>
                        </div>
                        <div>
                          <span className="ops-cell-secondary">Refunded</span>
                          <div className="ops-cell-primary">{formatInr(payment.refunded_amount)}</div>
                        </div>
                        <div>
                          <span className="ops-cell-secondary">Created</span>
                          <div className="ops-cell-primary">
                            {formatBookingDateTime(payment.created_at)}
                          </div>
                        </div>
                      </div>

                      <div className="ops-inline-badges">
                        {payment.status === "pending" ? (
                          <>
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={!canComplete || isPaymentBusy}
                              onClick={() => {
                                if (canComplete && !isPaymentBusy) {
                                  onRequestStatusTransition(payment, "completed");
                                }
                              }}
                            >
                              Mark Completed
                            </Button>
                            {canFail ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={isPaymentBusy}
                                onClick={() => {
                                  if (!isPaymentBusy) {
                                    onRequestStatusTransition(payment, "failed");
                                  }
                                }}
                              >
                                Mark Failed
                              </Button>
                            ) : null}
                          </>
                        ) : null}

                        {refundable ? (
                          <Button
                            variant="gold"
                            size="sm"
                            disabled={isPaymentBusy}
                            onClick={() => {
                              if (!isPaymentBusy) {
                                onOpenRefundModal(payment);
                              }
                            }}
                          >
                            Refund
                          </Button>
                        ) : null}

                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isAnyMutationBusy}
                          onClick={() => onOpenReceipt(payment.id)}
                        >
                          Receipt
                        </Button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* Create Payment Confirmation Modal */}
      {booking && authoritativePayments && createValidation?.valid && createValidation.payload && createConfirmOpen ? (
        <div
          className="modal-backdrop ops-no-print"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !isAnyMutationBusy) {
              onCancelCreatePayment();
            }
          }}
        >
          <div
            className="modal-dialog modal-dialog-md"
            role="dialog"
            aria-modal="true"
            aria-labelledby={createConfirmHeadingId}
          >
            <div className="modal-header">
              <div>
                <span className="eyebrow">Confirm Payment Entry</span>
                <h3 id={createConfirmHeadingId} style={{ marginTop: "4px" }}>
                  Record {formatInr(createValidation.payload.amount)} for{" "}
                  {booking.booking_reference}?
                </h3>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={onCancelCreatePayment}
                disabled={isAnyMutationBusy}
                aria-label="Cancel payment entry"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-body">
              <div className="ops-mobile-meta-grid">
                <div>
                  <span className="ops-cell-secondary">Payment Amount</span>
                  <div className="ops-cell-primary">
                    {formatInr(createValidation.payload.amount)}
                  </div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Method &amp; Status</span>
                  <div className="ops-cell-primary">
                    {getPaymentMethodLabel(createValidation.payload.payment_method)} ·{" "}
                    {getPaymentStatusLabel(createValidation.payload.status)}
                  </div>
                </div>
                {createValidation.payload.transaction_reference ? (
                  <div>
                    <span className="ops-cell-secondary">Transaction Reference</span>
                    <div className="ops-cell-primary ops-cell-mono">
                      {createValidation.payload.transaction_reference}
                    </div>
                  </div>
                ) : null}
                {createValidation.payload.notes ? (
                  <div>
                    <span className="ops-cell-secondary">Notes</span>
                    <div className="ops-cell-primary">{createValidation.payload.notes}</div>
                  </div>
                ) : null}
              </div>

              <div className="modal-footer">
                <Button variant="ghost" onClick={onCancelCreatePayment} disabled={isAnyMutationBusy}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  disabled={isAnyMutationBusy}
                  onClick={onConfirmCreatePayment}
                >
                  {isAnyMutationBusy ? "Recording Payment..." : "Confirm Record Payment"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Pending Payment Status Transition Modal */}
      {booking && authoritativePayments && pendingStatusAction ? (
        <div
          className="modal-backdrop ops-no-print"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !isAnyMutationBusy) {
              onCancelStatusTransition();
            }
          }}
        >
          <div
            className="modal-dialog modal-dialog-md"
            role="dialog"
            aria-modal="true"
            aria-labelledby={statusConfirmHeadingId}
          >
            <div className="modal-header">
              <div>
                <span className="eyebrow">Confirm Status Update</span>
                <h3 id={statusConfirmHeadingId} style={{ marginTop: "4px" }}>
                  Mark Payment #{pendingStatusAction.payment.id} as{" "}
                  {getPaymentStatusLabel(pendingStatusAction.targetStatus)}?
                </h3>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={onCancelStatusTransition}
                disabled={isAnyMutationBusy}
                aria-label="Cancel payment status change"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-body">
              <p>
                Payment <strong>#{pendingStatusAction.payment.id}</strong> (
                {formatInr(pendingStatusAction.payment.amount)} via{" "}
                {getPaymentMethodLabel(pendingStatusAction.payment.payment_method)}) will transition
                from <strong>Pending</strong> to{" "}
                <strong>{getPaymentStatusLabel(pendingStatusAction.targetStatus)}</strong>.
              </p>

              <div className="modal-footer">
                <Button
                  variant="ghost"
                  onClick={onCancelStatusTransition}
                  disabled={isAnyMutationBusy}
                >
                  Cancel
                </Button>
                <Button
                  variant={pendingStatusAction.targetStatus === "completed" ? "primary" : "secondary"}
                  disabled={isAnyMutationBusy}
                  onClick={onConfirmStatusTransition}
                >
                  {isAnyMutationBusy
                    ? "Updating Payment..."
                    : pendingStatusAction.targetStatus === "completed"
                      ? "Confirm Mark Completed"
                      : "Confirm Mark Failed"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Refund Modal */}
      {booking && authoritativePayments && refundTarget ? (
        <div
          className="modal-backdrop ops-no-print"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !isAnyMutationBusy) {
              onCancelRefund();
            }
          }}
        >
          <div
            className="modal-dialog modal-dialog-md"
            role="dialog"
            aria-modal="true"
            aria-labelledby={refundHeadingId}
          >
            <div className="modal-header">
              <div>
                <span className="eyebrow">Process Refund</span>
                <h3 id={refundHeadingId} style={{ marginTop: "4px" }}>
                  Refund Payment #{refundTarget.id}
                </h3>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={onCancelRefund}
                disabled={isAnyMutationBusy}
                aria-label="Cancel refund"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-body">
              {getRefundBlockReason(refundTarget) ? (
                <div className="avail-banner avail-banner-error" role="alert">
                  <span>{getRefundBlockReason(refundTarget)}</span>
                </div>
              ) : (
                <>
                  <div className="ops-mobile-meta-grid">
                    <div>
                      <span className="ops-cell-secondary">Original Payment</span>
                      <div className="ops-cell-primary">{formatInr(refundTarget.amount)}</div>
                    </div>
                    <div>
                      <span className="ops-cell-secondary">Remaining Refundable Amount</span>
                      <div className="ops-cell-primary">{formatInr(refundRemainingMax)}</div>
                    </div>
                  </div>

                  <div className="ops-inline-badges">
                    <button
                      type="button"
                      className="ops-page-btn"
                      disabled={isAnyMutationBusy}
                      onClick={() => onRefundAmountInputChange(String(refundRemainingMax))}
                    >
                      Full Refundable ({formatInr(refundRemainingMax)})
                    </button>
                  </div>

                  <div className="field-group">
                    <label className="field-label" htmlFor={refundAmountId}>
                      Refund Amount (INR)
                    </label>
                    <input
                      id={refundAmountId}
                      type="text"
                      inputMode="decimal"
                      className="input"
                      value={refundAmountInput}
                      disabled={isAnyMutationBusy}
                      aria-invalid={
                        refundValidation && !refundValidation.valid ? "true" : undefined
                      }
                      aria-describedby={
                        refundValidation && !refundValidation.valid ? refundErrorId : undefined
                      }
                      onChange={(event) => onRefundAmountInputChange(event.target.value)}
                    />
                  </div>

                  <div className="field-group">
                    <label className="field-label" htmlFor={refundReasonId}>
                      Refund Reason (Optional)
                    </label>
                    <input
                      id={refundReasonId}
                      type="text"
                      className="input"
                      value={refundReason}
                      disabled={isAnyMutationBusy}
                      placeholder="e.g. Early departure adjustment"
                      onChange={(event) => onRefundReasonChange(event.target.value)}
                    />
                  </div>

                  {refundValidation && !refundValidation.valid && refundValidation.error ? (
                    <p
                      id={refundErrorId}
                      className="ops-status-note"
                      role="alert"
                      style={{ color: "var(--color-danger)" }}
                    >
                      {refundValidation.error}
                    </p>
                  ) : refundValidation?.valid && refundValidation.resultingStatus ? (
                    <p className="ops-status-note">
                      Resulting payment status:{" "}
                      <strong>{getPaymentStatusLabel(refundValidation.resultingStatus)}</strong> ·
                      Remaining refundable after refund:{" "}
                      <strong>
                        {formatInr(refundValidation.remainingRefundableAfterRefund ?? 0)}
                      </strong>
                    </p>
                  ) : null}
                </>
              )}

              <div className="modal-footer">
                <Button variant="ghost" onClick={onCancelRefund} disabled={isAnyMutationBusy}>
                  Cancel
                </Button>
                <Button
                  variant="gold"
                  disabled={!refundValidation?.valid || isAnyMutationBusy}
                  aria-disabled={!refundValidation?.valid || isAnyMutationBusy}
                  onClick={onConfirmRefund}
                >
                  {isAnyMutationBusy ? "Processing Refund..." : "Confirm Refund"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Authoritative Printable Receipt Modal */}
      {receiptOpen && ledgerReceipt ? (
        <div
          className="modal-backdrop ops-receipt-modal-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onCloseReceipt();
            }
          }}
        >
          <div
            className="modal-dialog modal-dialog-md ops-printable-receipt"
            role="dialog"
            aria-modal="true"
            aria-labelledby={receiptHeadingId}
          >
            <div className="modal-header">
              <div>
                <span className="eyebrow">HotelHGrand Authoritative Summary</span>
                <h3 id={receiptHeadingId} style={{ marginTop: "4px" }}>
                  Payment Summary · {ledgerReceipt.bookingReference}
                </h3>
              </div>
              <button
                type="button"
                className="icon-btn ops-no-print"
                onClick={onCloseReceipt}
                aria-label="Close receipt summary"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-body">
              <div className="ops-mobile-meta-grid">
                <div>
                  <span className="ops-cell-secondary">Guest</span>
                  <div className="ops-cell-primary">{ledgerReceipt.customerName}</div>
                  {ledgerReceipt.customerPhone || ledgerReceipt.customerEmail ? (
                    <div className="ops-cell-secondary">
                      {ledgerReceipt.customerPhone || ledgerReceipt.customerEmail}
                    </div>
                  ) : null}
                </div>
                <div>
                  <span className="ops-cell-secondary">Reservation</span>
                  <div className="ops-cell-primary">
                    {ledgerReceipt.bookingStatusLabel} · {ledgerReceipt.bookingTypeLabel} (
                    {ledgerReceipt.durationLabel})
                  </div>
                  <div className="ops-cell-secondary">
                    {ledgerReceipt.roomNumber ? `Room ${ledgerReceipt.roomNumber}` : "Room assigned"}
                    {ledgerReceipt.roomCategoryName ? ` · ${ledgerReceipt.roomCategoryName}` : ""}
                  </div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Check-In</span>
                  <div className="ops-cell-primary">{ledgerReceipt.checkInFormatted}</div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Check-Out</span>
                  <div className="ops-cell-primary">{ledgerReceipt.checkOutFormatted}</div>
                </div>
              </div>

              {ledgerReceipt.selectedPayment ? (
                <div
                  className="ops-mobile-row-card"
                  role="region"
                  aria-label="Selected payment receipt record"
                >
                  <div className="ops-mobile-row-header">
                    <strong>Payment #{ledgerReceipt.selectedPayment.id}</strong>
                    <span
                      className={`badge ${getPaymentStatusBadgeClass(
                        ledgerReceipt.selectedPayment.status
                      )}`}
                    >
                      {ledgerReceipt.selectedPayment.statusLabel}
                    </span>
                  </div>
                  <div className="ops-mobile-meta-grid">
                    <div>
                      <span className="ops-cell-secondary">Payment Method</span>
                      <div className="ops-cell-primary">
                        {ledgerReceipt.selectedPayment.paymentMethodLabel}
                      </div>
                    </div>
                    <div>
                      <span className="ops-cell-secondary">Transaction Reference</span>
                      <div className="ops-cell-primary ops-cell-mono">
                        {ledgerReceipt.selectedPayment.transactionReference || "—"}
                      </div>
                    </div>
                    <div>
                      <span className="ops-cell-secondary">Payment Amount</span>
                      <div className="ops-cell-primary">
                        {ledgerReceipt.selectedPayment.amountFormatted}
                      </div>
                    </div>
                    <div>
                      <span className="ops-cell-secondary">Refunded Amount</span>
                      <div className="ops-cell-primary">
                        {ledgerReceipt.selectedPayment.refundedAmountFormatted}
                      </div>
                    </div>
                  </div>
                  {ledgerReceipt.selectedPayment.status === "pending" ||
                  ledgerReceipt.selectedPayment.status === "failed" ? (
                    <p className="ops-status-note">
                      Note: This entry is{" "}
                      <strong>{ledgerReceipt.selectedPayment.statusLabel}</strong> and is not
                      counted as collected funds.
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="ops-mobile-row-card">
                <strong>Folio Balance Summary</strong>
                <div className="ops-mobile-meta-grid">
                  <div>
                    <span className="ops-cell-secondary">Booking Total</span>
                    <div className="ops-cell-primary">{ledgerReceipt.bookingTotalFormatted}</div>
                  </div>
                  <div>
                    <span className="ops-cell-secondary">Paid Amount</span>
                    <div className="ops-cell-primary">{ledgerReceipt.paidAmountFormatted}</div>
                  </div>
                  <div>
                    <span className="ops-cell-secondary">Refunded Amount</span>
                    <div className="ops-cell-primary">{ledgerReceipt.refundedAmountFormatted}</div>
                  </div>
                  <div>
                    <span className="ops-cell-secondary">Outstanding Balance</span>
                    <div className="ops-cell-primary">
                      {ledgerReceipt.outstandingBalanceFormatted}
                    </div>
                  </div>
                </div>
              </div>

              {ledgerReceipt.paymentHistory.length > 0 ? (
                <div>
                  <span className="field-label">Payment History</span>
                  <div className="ops-table-wrap">
                    <table className="ops-table ops-table-compact">
                      <thead>
                        <tr>
                          <th scope="col">ID</th>
                          <th scope="col">Method</th>
                          <th scope="col">Status</th>
                          <th scope="col">Ref</th>
                          <th scope="col" className="ops-cell-num">
                            Amount
                          </th>
                          <th scope="col" className="ops-cell-num">
                            Refunded
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {ledgerReceipt.paymentHistory.map((item) => (
                          <tr key={item.id}>
                            <th scope="row" className="ops-cell-mono">
                              #{item.id}
                            </th>
                            <td>{item.paymentMethodLabel}</td>
                            <td>{item.statusLabel}</td>
                            <td className="ops-cell-mono">{item.transactionReference || "—"}</td>
                            <td className="ops-cell-num">{item.amountFormatted}</td>
                            <td className="ops-cell-num">{item.refundedAmountFormatted}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              <div className="modal-footer ops-no-print">
                <Button variant="ghost" onClick={onCloseReceipt}>
                  Close
                </Button>
                <Button variant="primary" onClick={() => onTriggerPrintReceipt(ledgerReceipt)}>
                  <Printer size={16} aria-hidden="true" />
                  Print Receipt
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function BookingPaymentsPanel(props: BookingPaymentsPanelProps) {
  const idPrefix = useId();
  const [amountInput, setAmountInput] = useState<string>("");
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  const [createStatus, setCreateStatus] = useState<"completed" | "pending">("completed");
  const [transactionReference, setTransactionReference] = useState<string>("");
  const [notes, setNotes] = useState<string>("");
  const [createConfirmOpen, setCreateConfirmOpen] = useState<boolean>(false);
  const [pendingStatusAction, setPendingStatusAction] = useState<PendingStatusTransition | null>(
    null
  );
  const [refundTarget, setRefundTarget] = useState<PaymentRecord | null>(null);
  const [refundAmountInput, setRefundAmountInput] = useState<string>("");
  const [refundReason, setRefundReason] = useState<string>("");
  const [receiptOpen, setReceiptOpen] = useState<boolean>(false);
  const [receiptPaymentId, setReceiptPaymentId] = useState<number | null>(null);

  const {
    booking,
    bookingPayments,
    busyBookingId,
    busyPaymentId,
    onCreatePayment,
    onUpdatePaymentStatus,
    onRefundPayment,
    onPrintReceipt,
  } = props;

  const isAnyMutationBusy =
    (booking !== null && busyBookingId === booking.id) ||
    (busyPaymentId !== null && busyPaymentId !== undefined);

  useEffect(() => {
    setAmountInput("");
    setTransactionReference("");
    setNotes("");
    setCreateConfirmOpen(false);
    setPendingStatusAction(null);
    setRefundTarget(null);
    setRefundAmountInput("");
    setRefundReason("");
    setReceiptOpen(false);
    setReceiptPaymentId(null);
  }, [booking?.id]);

  useEffect(() => {
    const anyDialogOpen =
      createConfirmOpen || pendingStatusAction !== null || refundTarget !== null || receiptOpen;
    if (!anyDialogOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isAnyMutationBusy) {
        return;
      }
      if (receiptOpen) {
        setReceiptOpen(false);
        return;
      }
      if (refundTarget) {
        setRefundTarget(null);
        return;
      }
      if (pendingStatusAction) {
        setPendingStatusAction(null);
        return;
      }
      if (createConfirmOpen) {
        setCreateConfirmOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [createConfirmOpen, pendingStatusAction, refundTarget, receiptOpen, isAnyMutationBusy]);

  function handleRequestCreatePayment() {
    if (!booking || !bookingPayments || isAnyMutationBusy) {
      return;
    }
    const check = validatePaymentCreationInput({
      booking,
      financialSummary: bookingPayments,
      amountInput,
      paymentMethod,
      status: createStatus,
      transactionReference,
      notes,
    });
    if (!check.valid) {
      return;
    }
    setCreateConfirmOpen(true);
  }

  function handleConfirmCreatePayment() {
    if (!booking || !bookingPayments || isAnyMutationBusy) {
      return;
    }
    const check = validatePaymentCreationInput({
      booking,
      financialSummary: bookingPayments,
      amountInput,
      paymentMethod,
      status: createStatus,
      transactionReference,
      notes,
    });
    setCreateConfirmOpen(false);
    if (!check.valid || !check.payload) {
      return;
    }
    void onCreatePayment(check.payload);
  }

  function handleRequestStatusTransition(
    payment: PaymentRecord,
    targetStatus: "completed" | "failed"
  ) {
    if (isAnyMutationBusy) {
      return;
    }
    setPendingStatusAction({ payment, targetStatus });
  }

  function handleConfirmStatusTransition() {
    if (!pendingStatusAction || isAnyMutationBusy) {
      return;
    }
    const actionToRun = pendingStatusAction;
    setPendingStatusAction(null);
    void onUpdatePaymentStatus(actionToRun.payment.id, { status: actionToRun.targetStatus });
  }

  function handleOpenRefundModal(payment: PaymentRecord) {
    if (isAnyMutationBusy) {
      return;
    }
    setRefundTarget(payment);
    setRefundAmountInput(String(getRemainingRefundableAmount(payment)));
    setRefundReason("");
  }

  function handleConfirmRefund() {
    if (!refundTarget || isAnyMutationBusy) {
      return;
    }
    const check = validatePaymentRefundInput({
      payment: refundTarget,
      refundAmountInput,
      refundReason,
    });
    if (!check.valid || !check.payload) {
      return;
    }
    const targetId = refundTarget.id;
    setRefundTarget(null);
    void onRefundPayment(targetId, check.payload);
  }

  function handleOpenReceipt(paymentId: number | null = null) {
    setReceiptPaymentId(paymentId);
    setReceiptOpen(true);
  }

  function handleTriggerPrintReceipt(receipt: PrintableBookingReceipt) {
    if (onPrintReceipt) {
      onPrintReceipt(receipt);
      return;
    }
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  }

  return (
    <BookingPaymentsPanelView
      {...props}
      idPrefix={idPrefix}
      amountInput={amountInput}
      onAmountInputChange={setAmountInput}
      paymentMethod={paymentMethod}
      onPaymentMethodChange={setPaymentMethod}
      createStatus={createStatus}
      onCreateStatusChange={setCreateStatus}
      transactionReference={transactionReference}
      onTransactionReferenceChange={setTransactionReference}
      notes={notes}
      onNotesChange={setNotes}
      createConfirmOpen={createConfirmOpen}
      onRequestCreatePayment={handleRequestCreatePayment}
      onConfirmCreatePayment={handleConfirmCreatePayment}
      onCancelCreatePayment={() => setCreateConfirmOpen(false)}
      pendingStatusAction={pendingStatusAction}
      onRequestStatusTransition={handleRequestStatusTransition}
      onConfirmStatusTransition={handleConfirmStatusTransition}
      onCancelStatusTransition={() => setPendingStatusAction(null)}
      refundTarget={refundTarget}
      refundAmountInput={refundAmountInput}
      onRefundAmountInputChange={setRefundAmountInput}
      refundReason={refundReason}
      onRefundReasonChange={setRefundReason}
      onOpenRefundModal={handleOpenRefundModal}
      onConfirmRefund={handleConfirmRefund}
      onCancelRefund={() => setRefundTarget(null)}
      receiptOpen={receiptOpen}
      receiptPaymentId={receiptPaymentId}
      onOpenReceipt={handleOpenReceipt}
      onCloseReceipt={() => setReceiptOpen(false)}
      onTriggerPrintReceipt={handleTriggerPrintReceipt}
    />
  );
}
