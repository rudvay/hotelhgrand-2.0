import {
  AlertTriangle,
  CalendarPlus,
  CheckCircle2,
  Clock,
  ReceiptText,
  X,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import type {
  BookingFinancialSummary,
  ExtendBookingPayload,
  StaffBooking,
} from "../../types/api";
import { formatInr } from "../../utils/format.ts";
import {
  calculateExtendedBookingPreview,
  canExtendBooking,
  formatBookingDateTime,
  formatBookingDuration,
  getAllowedExtensionUnits,
  getBookingStatusLabel,
  getBookingTypeLabel,
  getExtendBlockReason,
  validateBookingExtension,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState } from "../common/StateFeedback.tsx";

export const EXTENSION_PAYMENT_DISCLOSURE =
  "Extending a stay updates the booking total but does not collect payment. Any outstanding balance must be settled separately.";

export const EXTENSION_PREVIEW_ESTIMATE_NOTE =
  "Preview values are estimates based on the booking's original agreed rate. The server response is authoritative.";

export interface BookingExtensionPanelProps {
  booking: StaffBooking | null;
  busyBookingId?: number | null;
  onExtend: (bookingId: number, payload: ExtendBookingPayload) => void | Promise<void>;
  financialSummary?: BookingFinancialSummary | null;
  successMessage?: string | null;
  errorMessage?: string | null;
  onDismissSuccess?: () => void;
  onDismissError?: () => void;
  onDismissFinancialSummary?: () => void;
  embedded?: boolean;
}

export interface BookingExtensionPanelViewProps extends BookingExtensionPanelProps {
  idPrefix?: string;
  extensionInput: string;
  onExtensionInputChange: (nextValue: string) => void;
  confirmOpen: boolean;
  onRequestExtend: () => void;
  onConfirmExtend: () => void;
  onCancelExtend: () => void;
}

function parseRawExtensionInput(rawValue: string): unknown {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return null;
  }
  return Number(trimmed);
}

export function BookingExtensionPanelView({
  idPrefix = "ops-booking-extension",
  booking,
  busyBookingId = null,
  onExtend: _onExtend,
  financialSummary = null,
  successMessage = null,
  errorMessage = null,
  onDismissSuccess,
  onDismissError,
  onDismissFinancialSummary,
  embedded = false,
  extensionInput,
  onExtensionInputChange,
  confirmOpen,
  onRequestExtend,
  onConfirmExtend,
  onCancelExtend,
}: BookingExtensionPanelViewProps) {
  const headingId = `${idPrefix}-heading`;
  const inputId = `${idPrefix}-duration-input`;
  const inputErrorId = `${idPrefix}-duration-error`;
  const confirmHeadingId = `${idPrefix}-confirm-heading`;

  const isBusy = booking !== null && busyBookingId === booking.id;
  const eligible = canExtendBooking(booking);
  const blockReason = getExtendBlockReason(booking);
  const unitDescriptor = getAllowedExtensionUnits(booking);

  const parsedInput = parseRawExtensionInput(extensionInput);
  const validation = booking ? validateBookingExtension(booking, parsedInput) : null;
  const preview = booking ? calculateExtendedBookingPreview(booking, parsedInput) : null;

  const quickPresets =
    unitDescriptor?.unit === "hours" ? [1, 2, 4, 6] : unitDescriptor?.unit === "days" ? [1, 2, 3, 5] : [];

  const canOpenConfirm = Boolean(booking && eligible && preview && validation?.valid && !isBusy);

  const relevantFinancialSummary =
    financialSummary && (!booking || financialSummary.booking_id === booking.id)
      ? financialSummary
      : null;

  const currentTotalDisplay =
    typeof booking?.total_amount === "number" && Number.isFinite(booking.total_amount)
      ? formatInr(booking.total_amount)
      : "—";

  const content = (
    <>
      {!embedded ? (
        <div className="ops-section-header">
          <div className="ops-section-title-group">
            <span className="eyebrow">Stay Extension</span>
            <h2 id={headingId} style={{ fontSize: "1.25rem" }}>
              Extend Checked-In Stay
            </h2>
            <p className="ops-status-note">
              Adjust departure for checked-in stays using whole hours or whole 24-hour days at the
              original rate snapshot.
            </p>
          </div>
          {booking ? (
            <div className="ops-inline-badges">
              <span className="badge badge-navy">{booking.booking_reference}</span>
              <span className="badge badge-neutral">{getBookingTypeLabel(booking.booking_type)}</span>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="ops-section-header" style={{ paddingTop: "var(--space-2)" }}>
          <div className="ops-section-title-group">
            <span className="eyebrow">Stay Extension</span>
            <h3 id={headingId} style={{ fontSize: "1.0625rem" }}>
              Extend Active Stay
            </h3>
            <p className="ops-status-note">
              {unitDescriptor
                ? `Add whole ${unitDescriptor.pluralLabel} at the original ${formatInr(booking?.unit_rate ?? 0)}/${unitDescriptor.singularLabel} rate snapshot.`
                : "Extend checked-in reservation checkout."}
            </p>
          </div>
        </div>
      )}

      {!embedded && successMessage ? (
        <div className="avail-banner avail-banner-success" role="status" aria-live="polite">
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
                aria-label="Dismiss extension success message"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {!embedded && errorMessage ? (
        <div className="avail-banner avail-banner-error" role="alert">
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
                aria-label="Dismiss extension error message"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {relevantFinancialSummary ? (
        <div
          className="ops-mobile-row-card"
          role="region"
          aria-label="Authoritative booking financial summary"
        >
          <div className="ops-mobile-row-header">
            <div className="ops-inline-badges">
              <ReceiptText size={16} aria-hidden="true" />
              <strong>Authoritative Financial Summary ({relevantFinancialSummary.booking_reference})</strong>
            </div>
            {onDismissFinancialSummary ? (
              <button
                type="button"
                className="inline-link-btn"
                onClick={onDismissFinancialSummary}
                aria-label="Dismiss financial summary"
              >
                Dismiss
              </button>
            ) : null}
          </div>

          <div className="ops-mobile-meta-grid">
            <div>
              <span className="ops-cell-secondary">Booking Total</span>
              <div className="ops-cell-primary">{formatInr(relevantFinancialSummary.booking_total)}</div>
            </div>
            <div>
              <span className="ops-cell-secondary">Paid Amount</span>
              <div className="ops-cell-primary">{formatInr(relevantFinancialSummary.paid_amount)}</div>
            </div>
            <div>
              <span className="ops-cell-secondary">Refunded Amount</span>
              <div className="ops-cell-primary">{formatInr(relevantFinancialSummary.refunded_amount)}</div>
            </div>
            <div>
              <span className="ops-cell-secondary">Outstanding Balance</span>
              <div className="ops-cell-primary">
                {formatInr(relevantFinancialSummary.outstanding_balance)}
              </div>
            </div>
          </div>

          <p className="ops-status-note">{EXTENSION_PAYMENT_DISCLOSURE}</p>
        </div>
      ) : null}

      {!booking ? (
        <div className="ops-state-slot">
          <EmptyState
            icon={<CalendarPlus size={24} />}
            title="No reservation selected"
            message="Select a checked-in reservation to calculate and confirm a stay extension."
          />
        </div>
      ) : !eligible ? (
        <div className="avail-banner avail-banner-warning" role="status">
          <div className="avail-banner-title">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>
              Stay extension unavailable ({getBookingStatusLabel(booking.status)})
            </span>
          </div>
          <span>{blockReason}</span>
        </div>
      ) : unitDescriptor ? (
        <div className="ops-mobile-row-card">
          <div className="ops-mobile-meta-grid">
            <div>
              <span className="ops-cell-secondary">Current Check-Out</span>
              <div className="ops-cell-primary">{formatBookingDateTime(booking.check_out_at)}</div>
            </div>
            <div>
              <span className="ops-cell-secondary">Current Stay &amp; Original Total</span>
              <div className="ops-cell-primary">
                {formatBookingDuration(booking.booking_type, booking.duration_units)} ·{" "}
                {currentTotalDisplay}
              </div>
            </div>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor={inputId}>
              Add {unitDescriptor.pluralLabel} (1–{unitDescriptor.maxUnits}{" "}
              {unitDescriptor.pluralLabel}, whole units only)
            </label>

            <div className="ops-inline-badges">
              <input
                id={inputId}
                type="number"
                className="input"
                style={{ width: "140px" }}
                min={1}
                max={unitDescriptor.maxUnits}
                step={1}
                inputMode="numeric"
                value={extensionInput}
                disabled={isBusy}
                aria-invalid={validation && !validation.valid ? "true" : undefined}
                aria-describedby={validation && !validation.valid ? inputErrorId : undefined}
                onChange={(event) => onExtensionInputChange(event.target.value)}
              />

              {quickPresets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={
                    extensionInput.trim() === String(preset)
                      ? "ops-page-btn ops-page-btn-active"
                      : "ops-page-btn"
                  }
                  disabled={isBusy}
                  onClick={() => onExtensionInputChange(String(preset))}
                >
                  +{preset} {preset === 1 ? unitDescriptor.singularLabel : unitDescriptor.pluralLabel}
                </button>
              ))}
            </div>

            {validation && !validation.valid && validation.error ? (
              <p id={inputErrorId} className="ops-status-note" role="alert" style={{ color: "var(--color-danger)" }}>
                {validation.error}
              </p>
            ) : null}
          </div>

          {preview ? (
            <div
              className="ops-table-card"
              style={{ padding: "var(--space-3)", backgroundColor: "var(--color-bg)" }}
            >
              <div className="ops-mobile-meta-grid">
                <div>
                  <span className="ops-cell-secondary">Requested Extension</span>
                  <div className="ops-cell-primary">
                    +{preview.extensionUnits}{" "}
                    {preview.extensionUnits === 1
                      ? unitDescriptor.singularLabel
                      : unitDescriptor.pluralLabel}{" "}
                    (to {preview.projectedDurationUnits} {unitDescriptor.pluralLabel} total)
                  </div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Projected Check-Out</span>
                  <div className="ops-cell-primary">
                    <Clock size={14} aria-hidden="true" style={{ marginRight: "4px", verticalAlign: "-2px" }} />
                    {preview.projectedCheckOutLabel}
                  </div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Original Booking Total</span>
                  <div className="ops-cell-primary">{formatInr(preview.currentTotalAmount)}</div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Estimated Additional Amount</span>
                  <div className="ops-cell-primary">+{formatInr(preview.additionalChargeEstimate)}</div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Estimated Updated Booking Total</span>
                  <div className="ops-cell-primary">{formatInr(preview.projectedTotalAmount)}</div>
                </div>
              </div>
              <p className="ops-status-note" style={{ marginTop: "var(--space-2)" }}>
                {EXTENSION_PREVIEW_ESTIMATE_NOTE}
              </p>
            </div>
          ) : null}

          <div className="ops-inline-badges">
            <Button
              variant="gold"
              size="md"
              disabled={!canOpenConfirm}
              aria-disabled={!canOpenConfirm}
              onClick={() => {
                if (canOpenConfirm) {
                  onRequestExtend();
                }
              }}
            >
              <CalendarPlus size={16} aria-hidden="true" />
              {isBusy ? "Extending Stay..." : "Extend Stay"}
            </Button>
          </div>
        </div>
      ) : null}

      {booking && preview && unitDescriptor && confirmOpen ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !isBusy) {
              onCancelExtend();
            }
          }}
        >
          <div
            className="modal-dialog modal-dialog-md"
            role="dialog"
            aria-modal="true"
            aria-labelledby={confirmHeadingId}
          >
            <div className="modal-header">
              <div>
                <span className="eyebrow">Confirm Stay Extension</span>
                <h3 id={confirmHeadingId} style={{ marginTop: "4px" }}>
                  Extend Stay for {booking.booking_reference}?
                </h3>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={onCancelExtend}
                disabled={isBusy}
                aria-label="Cancel booking extension"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-body">
              <div className="ops-mobile-meta-grid">
                <div>
                  <span className="ops-cell-secondary">Current Check-Out</span>
                  <div className="ops-cell-primary">
                    {formatBookingDateTime(preview.currentCheckOutAt)}
                  </div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Projected Check-Out</span>
                  <div className="ops-cell-primary">{preview.projectedCheckOutLabel}</div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Requested Extension</span>
                  <div className="ops-cell-primary">
                    +{preview.extensionUnits}{" "}
                    {preview.extensionUnits === 1
                      ? unitDescriptor.singularLabel
                      : unitDescriptor.pluralLabel}
                  </div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Original Booking Total</span>
                  <div className="ops-cell-primary">{formatInr(preview.currentTotalAmount)}</div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Estimated Additional Amount</span>
                  <div className="ops-cell-primary">+{formatInr(preview.additionalChargeEstimate)}</div>
                </div>
                <div>
                  <span className="ops-cell-secondary">Estimated Updated Booking Total</span>
                  <div className="ops-cell-primary">{formatInr(preview.projectedTotalAmount)}</div>
                </div>
              </div>

              <div className="avail-banner avail-banner-warning">
                <div className="avail-banner-title">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>Estimate &amp; Authoritative Server Calculation</span>
                </div>
                <p>{EXTENSION_PREVIEW_ESTIMATE_NOTE}</p>
              </div>

              <div className="avail-banner" style={{ border: "1px solid var(--color-border)" }}>
                <span>{EXTENSION_PAYMENT_DISCLOSURE}</span>
              </div>

              <div className="modal-footer">
                <Button variant="ghost" onClick={onCancelExtend} disabled={isBusy}>
                  Cancel
                </Button>
                <Button variant="gold" disabled={isBusy} onClick={onConfirmExtend}>
                  {isBusy ? "Extending Stay..." : "Confirm Extend Stay"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );

  if (embedded) {
    return (
      <div style={{ borderTop: "1px solid var(--color-border)", paddingTop: "var(--space-3)" }} aria-labelledby={headingId}>
        <div className="ops-dashboard-stack" style={{ gap: "var(--space-3)" }}>
          {content}
        </div>
      </div>
    );
  }

  return (
    <section className="ops-section-card" aria-labelledby={headingId}>
      {content}
    </section>
  );
}

export function BookingExtensionPanel(props: BookingExtensionPanelProps) {
  const idPrefix = useId();
  const [extensionInput, setExtensionInput] = useState<string>("1");
  const [confirmOpen, setConfirmOpen] = useState<boolean>(false);

  const { booking, busyBookingId, onExtend } = props;
  const isBusy = booking !== null && busyBookingId === booking.id;

  useEffect(() => {
    setExtensionInput("1");
    setConfirmOpen(false);
  }, [booking?.id, booking?.booking_type, booking?.status]);

  useEffect(() => {
    if (!confirmOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isBusy) {
        setConfirmOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [confirmOpen, isBusy]);

  function handleRequestExtend() {
    if (!booking || isBusy) {
      return;
    }
    const validation = validateBookingExtension(booking, parseRawExtensionInput(extensionInput));
    if (!validation.valid) {
      return;
    }
    setConfirmOpen(true);
  }

  function handleCancelExtend() {
    if (isBusy) {
      return;
    }
    setConfirmOpen(false);
  }

  function handleConfirmExtend() {
    if (!booking || isBusy) {
      return;
    }
    const preview = calculateExtendedBookingPreview(booking, parseRawExtensionInput(extensionInput));
    if (!preview) {
      setConfirmOpen(false);
      return;
    }
    setConfirmOpen(false);
    void onExtend(booking.id, preview.payload);
  }

  return (
    <BookingExtensionPanelView
      {...props}
      idPrefix={idPrefix}
      extensionInput={extensionInput}
      onExtensionInputChange={setExtensionInput}
      confirmOpen={confirmOpen}
      onRequestExtend={handleRequestExtend}
      onConfirmExtend={handleConfirmExtend}
      onCancelExtend={handleCancelExtend}
    />
  );
}
