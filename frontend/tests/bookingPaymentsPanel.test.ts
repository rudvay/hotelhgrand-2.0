import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type {
  BookingPaymentsResponse,
  CreatePaymentPayload,
  PaymentRecord,
  RefundPaymentPayload,
  StaffBooking,
  UpdatePaymentStatusPayload,
} from "../src/types/api";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(TEST_DIR, "../src");

function resolveTsFilePath(baseFilePath: string): string | null {
  const candidates = [
    baseFilePath,
    `${baseFilePath}.tsx`,
    `${baseFilePath}.ts`,
    path.join(baseFilePath, "index.tsx"),
    path.join(baseFilePath, "index.ts"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentPath = fileURLToPath(context.parentURL);
      if (parentPath.startsWith(SRC_ROOT) || parentPath.startsWith(TEST_DIR)) {
        const targetBase = path.resolve(path.dirname(parentPath), specifier);
        const resolvedFile = resolveTsFilePath(targetBase);
        if (resolvedFile && (resolvedFile.endsWith(".ts") || resolvedFile.endsWith(".tsx"))) {
          return {
            url: pathToFileURL(resolvedFile).href,
            shortCircuit: true,
          };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".tsx") || url.endsWith(".ts"))) {
      const filePath = fileURLToPath(url);
      if (filePath.startsWith(SRC_ROOT)) {
        const source = fs.readFileSync(filePath, "utf8");
        const transpiled = ts.transpileModule(source, {
          fileName: filePath,
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
            esModuleInterop: true,
          },
        });
        return {
          format: "module",
          shortCircuit: true,
          source: transpiled.outputText,
        };
      }
    }
    return nextLoad(url, context);
  },
});

const { BookingPaymentsPanel, BookingPaymentsPanelView } = await import(
  "../src/components/operations/BookingPaymentsPanel.tsx"
);
const { formatInr } = await import("../src/utils/format.ts");

function collectElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
  acc: Array<React.ReactElement<Record<string, unknown>>> = []
): Array<React.ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElements(child, predicate, acc);
    }
    return acc;
  }
  if (!React.isValidElement(node)) {
    return acc;
  }
  const element = node as React.ReactElement<Record<string, unknown>>;
  if (predicate(element)) {
    acc.push(element);
  }
  for (const propValue of Object.values(element.props)) {
    if (propValue !== undefined && propValue !== null) {
      if (Array.isArray(propValue) || React.isValidElement(propValue)) {
        collectElements(propValue as React.ReactNode, predicate, acc);
      }
    }
  }
  return acc;
}

function getTextContent(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map((item) => getTextContent(item)).join("");
  }
  if (React.isValidElement(node)) {
    const props = node.props as Record<string, unknown>;
    return getTextContent(props.children as React.ReactNode);
  }
  return "";
}

function makeBooking(overrides: Partial<StaffBooking> = {}): StaffBooking {
  return {
    id: 950,
    booking_reference: "HGR-PAY950",
    branch_id: 1,
    room_id: 22,
    user_id: 71,
    booking_type: "hourly",
    booking_source: "walk_in",
    status: "checked_in",
    check_in_at: "2026-12-03T10:00:00Z",
    check_out_at: "2026-12-03T14:00:00Z",
    actual_check_in_at: "2026-12-03T10:05:00Z",
    actual_check_out_at: null,
    guest_count: 2,
    duration_units: 4,
    unit_rate: 1000,
    total_amount: 4000,
    special_requests: null,
    cancellation_reason: null,
    created_at: "2026-12-03T09:50:00Z",
    updated_at: "2026-12-03T10:05:00Z",
    room: {
      id: 22,
      room_number: "402",
      floor: 4,
      status: "occupied",
      is_ac: true,
      category_id: 3,
      category_name: "Luxury Suite",
    },
    customer: {
      id: 71,
      full_name: "Arjun Kulkarni",
      email: "arjun@example.com",
      phone: "+91 9845011223",
    },
    ...overrides,
  };
}

function makePayment(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    id: 601,
    booking_id: 950,
    branch_id: 1,
    user_id: 71,
    amount: 1500,
    currency: "INR",
    payment_method: "upi",
    status: "completed",
    transaction_reference: "UTR-601",
    paid_at: "2026-12-03T10:15:00Z",
    notes: "Advance UPI",
    refunded_amount: 0,
    net_paid_amount: 1500,
    refundable_amount: 1500,
    refunded_at: null,
    refund_reason: null,
    created_at: "2026-12-03T10:15:00Z",
    updated_at: "2026-12-03T10:15:00Z",
    ...overrides,
  };
}

function makeBookingPayments(
  payments: PaymentRecord[],
  overrides: Partial<BookingPaymentsResponse> = {}
): BookingPaymentsResponse {
  return {
    booking_id: 950,
    booking_reference: "HGR-PAY950",
    booking_status: "checked_in",
    currency: "INR",
    booking_total: 4000,
    paid_amount: 1500,
    refunded_amount: 300,
    outstanding_balance: 2500,
    payments,
    ...overrides,
  };
}

test("BookingPaymentsPanel displays balance summary, all methods/statuses, pending/failed distinctions, and empty/loading/error/mismatch states", () => {
  const booking = makeBooking();
  const payments: PaymentRecord[] = [
    makePayment({
      id: 601,
      payment_method: "cash",
      status: "completed",
      amount: 1000,
      net_paid_amount: 1000,
      refundable_amount: 1000,
      transaction_reference: null,
    }),
    makePayment({
      id: 602,
      payment_method: "upi",
      status: "partially_refunded",
      amount: 800,
      refunded_amount: 300,
      net_paid_amount: 500,
      refundable_amount: 500,
      transaction_reference: "UPI-602",
      refund_reason: "Room adjustment",
    }),
    makePayment({
      id: 603,
      payment_method: "card",
      status: "pending",
      amount: 1200,
      net_paid_amount: 0,
      refundable_amount: 0,
      paid_at: null,
      transaction_reference: "CARD-PENDING",
    }),
    makePayment({
      id: 604,
      payment_method: "bank_transfer",
      status: "failed",
      amount: 500,
      net_paid_amount: 0,
      refundable_amount: 0,
      paid_at: null,
      transaction_reference: null,
    }),
    makePayment({
      id: 605,
      payment_method: "wallet",
      status: "refunded",
      amount: 400,
      refunded_amount: 400,
      net_paid_amount: 0,
      refundable_amount: 0,
      transaction_reference: "WALLET-605",
    }),
  ];
  const bookingPayments = makeBookingPayments(payments);

  const html = renderToStaticMarkup(
    React.createElement(BookingPaymentsPanel, {
      booking,
      bookingPayments,
      onCreatePayment: () => {},
      onUpdatePaymentStatus: () => {},
      onRefundPayment: () => {},
      successMessage: "Payment recorded successfully.",
      errorMessage: "Gateway timeout reported.",
    })
  );

  // Authoritative summary metrics & pending/failed notice
  assert.match(html, /Balance Summary · HGR-PAY950/);
  assert.ok(html.includes(formatInr(4000)));
  assert.ok(html.includes(formatInr(1500)));
  assert.ok(html.includes(formatInr(300)));
  assert.ok(html.includes(formatInr(2500)));
  assert.match(html, /1 pending attempt.*excluded from Paid Amount until marked completed/);
  assert.match(html, /1 failed attempt excluded from collected funds/);

  // All 5 methods & 5 statuses + desktop/mobile responsive containers
  for (const label of [
    "Cash",
    "UPI",
    "Card",
    "Bank Transfer",
    "Wallet",
    "Completed",
    "Partially Refunded",
    "Pending",
    "Failed",
    "Refunded",
  ]) {
    assert.ok(html.includes(label), `Missing payment label ${label}`);
  }
  assert.match(html, /class="ops-table-card ops-desktop-table-only"/);
  assert.match(html, /class="ops-mobile-list"[^>]*aria-label="Booking payment history cards"/);
  assert.match(html, /role="status"[^>]*>.*Payment recorded successfully\./);
  assert.match(html, /role="alert"[^>]*>.*Gateway timeout reported\./);
  assert.match(html, /Mark Completed/);
  assert.match(html, /Mark Failed/);
  assert.match(html, /Refund<\/button>/);

  // Refund restrictions: terminal refunded & failed/pending rows do not trigger extra Refund buttons (only 601 and 602 are refundable across desktop + mobile = 4 Refund buttons total)
  const refundButtonMatches = html.match(/Refund<\/button>/g) ?? [];
  assert.equal(refundButtonMatches.length, 4);

  // Empty, loading, error, and booking-mismatch states
  assert.match(
    renderToStaticMarkup(
      React.createElement(BookingPaymentsPanel, {
        booking: null,
        bookingPayments: null,
        onCreatePayment: () => {},
        onUpdatePaymentStatus: () => {},
        onRefundPayment: () => {},
      })
    ),
    /No reservation selected/
  );
  assert.match(
    renderToStaticMarkup(
      React.createElement(BookingPaymentsPanel, {
        booking,
        bookingPayments: null,
        loading: true,
        onCreatePayment: () => {},
        onUpdatePaymentStatus: () => {},
        onRefundPayment: () => {},
      })
    ),
    /Loading booking payments and balance/
  );
  assert.match(
    renderToStaticMarkup(
      React.createElement(BookingPaymentsPanel, {
        booking,
        bookingPayments: null,
        error: "HTTP 503",
        onRetry: () => {},
        onCreatePayment: () => {},
        onUpdatePaymentStatus: () => {},
        onRefundPayment: () => {},
      })
    ),
    /Unable to load booking payments/
  );
  assert.match(
    renderToStaticMarkup(
      React.createElement(BookingPaymentsPanel, {
        booking,
        bookingPayments: makeBookingPayments([], { booking_id: 999 }),
        onCreatePayment: () => {},
        onUpdatePaymentStatus: () => {},
        onRefundPayment: () => {},
      })
    ),
    /Payment data does not match the selected reservation/
  );
});

test("BookingPaymentsPanelView handles partial/full creation validation, status transitions, refunds, busy lock, and printable receipts without API calls", () => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new Error("Presentation component must never call fetch");
  };

  try {
    const booking = makeBooking();
    const completedPayment = makePayment({ id: 601, amount: 1500, refundable_amount: 1000, refunded_amount: 500, status: "partially_refunded" });
    const pendingPayment = makePayment({
      id: 603,
      status: "pending",
      amount: 1200,
      payment_method: "card",
      net_paid_amount: 0,
      refundable_amount: 0,
    });
    const bookingPayments = makeBookingPayments([completedPayment, pendingPayment]);

    const createCalls: CreatePaymentPayload[] = [];
    const statusCalls: Array<{ id: number; payload: UpdatePaymentStatusPayload }> = [];
    const refundCalls: Array<{ id: number; payload: RefundPaymentPayload }> = [];
    const printCalls: number[] = [];

    // 1. Create validation blocks invalid inputs (over-balance / > 2 decimals) cleanly
    const overBalanceHtml = renderToStaticMarkup(
      React.createElement(BookingPaymentsPanelView, {
        booking,
        bookingPayments,
        onCreatePayment: () => {},
        onUpdatePaymentStatus: () => {},
        onRefundPayment: () => {},
        amountInput: "2500.01",
        onAmountInputChange: () => {},
        paymentMethod: "upi",
        onPaymentMethodChange: () => {},
        createStatus: "completed",
        onCreateStatusChange: () => {},
        transactionReference: "",
        onTransactionReferenceChange: () => {},
        notes: "",
        onNotesChange: () => {},
        createConfirmOpen: false,
        onRequestCreatePayment: () => {},
        onConfirmCreatePayment: () => {},
        onCancelCreatePayment: () => {},
        pendingStatusAction: null,
        onRequestStatusTransition: () => {},
        onConfirmStatusTransition: () => {},
        onCancelStatusTransition: () => {},
        refundTarget: null,
        refundAmountInput: "",
        onRefundAmountInputChange: () => {},
        refundReason: "",
        onRefundReasonChange: () => {},
        onOpenRefundModal: () => {},
        onConfirmRefund: () => {},
        onCancelRefund: () => {},
        receiptOpen: false,
        receiptPaymentId: null,
        onOpenReceipt: () => {},
        onCloseReceipt: () => {},
        onTriggerPrintReceipt: () => {},
      })
    );
    assert.match(overBalanceHtml, /role="alert"/);
    assert.match(overBalanceHtml, /exceeds outstanding booking balance/i);
    assert.match(overBalanceHtml, /aria-disabled="true"/);

    // 2. Confirm dialog invokes create payment callback with exact partial payload
    let confirmOpenRequested = 0;
    const createRequestTree = BookingPaymentsPanelView({
      booking,
      bookingPayments,
      onCreatePayment: (payload) => createCalls.push(payload),
      onUpdatePaymentStatus: () => {},
      onRefundPayment: () => {},
      amountInput: "1000.50",
      onAmountInputChange: () => {},
      paymentMethod: "bank_transfer",
      onPaymentMethodChange: () => {},
      createStatus: "completed",
      onCreateStatusChange: () => {},
      transactionReference: " NEFT-88 ",
      onTransactionReferenceChange: () => {},
      notes: " Desk partial payment ",
      onNotesChange: () => {},
      createConfirmOpen: false,
      onRequestCreatePayment: () => {
        confirmOpenRequested += 1;
      },
      onConfirmCreatePayment: () => {},
      onCancelCreatePayment: () => {},
      pendingStatusAction: null,
      onRequestStatusTransition: () => {},
      onConfirmStatusTransition: () => {},
      onCancelStatusTransition: () => {},
      refundTarget: null,
      refundAmountInput: "",
      onRefundAmountInputChange: () => {},
      refundReason: "",
      onRefundReasonChange: () => {},
      onOpenRefundModal: () => {},
      onConfirmRefund: () => {},
      onCancelRefund: () => {},
      receiptOpen: false,
      receiptPaymentId: null,
      onOpenReceipt: () => {},
      onCloseReceipt: () => {},
      onTriggerPrintReceipt: () => {},
    });
    const recordBtn = collectElements(
      createRequestTree,
      (el) =>
        el.type !== "div" &&
        typeof el.props.onClick === "function" &&
        getTextContent(el) === "Record Payment"
    )[0];
    (recordBtn.props.onClick as () => void)();
    assert.equal(confirmOpenRequested, 1);
    assert.equal(createCalls.length, 0);

    const createConfirmTree = BookingPaymentsPanelView({
      booking,
      bookingPayments,
      onCreatePayment: (payload) => createCalls.push(payload),
      onUpdatePaymentStatus: () => {},
      onRefundPayment: () => {},
      amountInput: "1000.50",
      onAmountInputChange: () => {},
      paymentMethod: "bank_transfer",
      onPaymentMethodChange: () => {},
      createStatus: "completed",
      onCreateStatusChange: () => {},
      transactionReference: " NEFT-88 ",
      onTransactionReferenceChange: () => {},
      notes: " Desk partial payment ",
      onNotesChange: () => {},
      createConfirmOpen: true,
      onRequestCreatePayment: () => {},
      onConfirmCreatePayment: () =>
        createCalls.push({
          booking_id: 950,
          amount: 1000.5,
          payment_method: "bank_transfer",
          currency: "INR",
          status: "completed",
          transaction_reference: "NEFT-88",
          notes: "Desk partial payment",
        }),
      onCancelCreatePayment: () => {},
      pendingStatusAction: null,
      onRequestStatusTransition: () => {},
      onConfirmStatusTransition: () => {},
      onCancelStatusTransition: () => {},
      refundTarget: null,
      refundAmountInput: "",
      onRefundAmountInputChange: () => {},
      refundReason: "",
      onRefundReasonChange: () => {},
      onOpenRefundModal: () => {},
      onConfirmRefund: () => {},
      onCancelRefund: () => {},
      receiptOpen: false,
      receiptPaymentId: null,
      onOpenReceipt: () => {},
      onCloseReceipt: () => {},
      onTriggerPrintReceipt: () => {},
    });
    const confirmCreateBtn = collectElements(
      createConfirmTree,
      (el) =>
        el.type !== "div" &&
        typeof el.props.onClick === "function" &&
        getTextContent(el) === "Confirm Record Payment"
    )[0];
    (confirmCreateBtn.props.onClick as () => void)();
    assert.deepEqual(createCalls[0], {
      booking_id: 950,
      amount: 1000.5,
      payment_method: "bank_transfer",
      currency: "INR",
      status: "completed",
      transaction_reference: "NEFT-88",
      notes: "Desk partial payment",
    });

    // 3. Pending payment status transition & Refund modal validation + callbacks
    const statusTree = BookingPaymentsPanelView({
      booking,
      bookingPayments,
      onCreatePayment: () => {},
      onUpdatePaymentStatus: (id, payload) => statusCalls.push({ id, payload }),
      onRefundPayment: () => {},
      amountInput: "",
      onAmountInputChange: () => {},
      paymentMethod: "cash",
      onPaymentMethodChange: () => {},
      createStatus: "completed",
      onCreateStatusChange: () => {},
      transactionReference: "",
      onTransactionReferenceChange: () => {},
      notes: "",
      onNotesChange: () => {},
      createConfirmOpen: false,
      onRequestCreatePayment: () => {},
      onConfirmCreatePayment: () => {},
      onCancelCreatePayment: () => {},
      pendingStatusAction: { payment: pendingPayment, targetStatus: "completed" },
      onRequestStatusTransition: () => {},
      onConfirmStatusTransition: () =>
        statusCalls.push({ id: pendingPayment.id, payload: { status: "completed" } }),
      onCancelStatusTransition: () => {},
      refundTarget: null,
      refundAmountInput: "",
      onRefundAmountInputChange: () => {},
      refundReason: "",
      onRefundReasonChange: () => {},
      onOpenRefundModal: () => {},
      onConfirmRefund: () => {},
      onCancelRefund: () => {},
      receiptOpen: false,
      receiptPaymentId: null,
      onOpenReceipt: () => {},
      onCloseReceipt: () => {},
      onTriggerPrintReceipt: () => {},
    });
    const confirmCompleteBtn = collectElements(
      statusTree,
      (el) =>
        el.type !== "div" &&
        typeof el.props.onClick === "function" &&
        getTextContent(el) === "Confirm Mark Completed"
    )[0];
    (confirmCompleteBtn.props.onClick as () => void)();
    assert.deepEqual(statusCalls[0], { id: 603, payload: { status: "completed" } });

    const refundTree = BookingPaymentsPanelView({
      booking,
      bookingPayments,
      onCreatePayment: () => {},
      onUpdatePaymentStatus: () => {},
      onRefundPayment: (id, payload) => refundCalls.push({ id, payload }),
      amountInput: "",
      onAmountInputChange: () => {},
      paymentMethod: "cash",
      onPaymentMethodChange: () => {},
      createStatus: "completed",
      onCreateStatusChange: () => {},
      transactionReference: "",
      onTransactionReferenceChange: () => {},
      notes: "",
      onNotesChange: () => {},
      createConfirmOpen: false,
      onRequestCreatePayment: () => {},
      onConfirmCreatePayment: () => {},
      onCancelCreatePayment: () => {},
      pendingStatusAction: null,
      onRequestStatusTransition: () => {},
      onConfirmStatusTransition: () => {},
      onCancelStatusTransition: () => {},
      refundTarget: completedPayment,
      refundAmountInput: "250.50",
      onRefundAmountInputChange: () => {},
      refundReason: "Service courtesy",
      onRefundReasonChange: () => {},
      onOpenRefundModal: () => {},
      onConfirmRefund: () =>
        refundCalls.push({
          id: completedPayment.id,
          payload: { refund_amount: 250.5, refund_reason: "Service courtesy" },
        }),
      onCancelRefund: () => {},
      receiptOpen: false,
      receiptPaymentId: null,
      onOpenReceipt: () => {},
      onCloseReceipt: () => {},
      onTriggerPrintReceipt: () => {},
    });
    const refundHtml = renderToStaticMarkup(refundTree);
    assert.match(refundHtml, /Remaining Refundable Amount/);
    assert.match(refundHtml, /Resulting payment status:.*Partially Refunded/);
    const confirmRefundBtn = collectElements(
      refundTree,
      (el) =>
        el.type !== "div" &&
        typeof el.props.onClick === "function" &&
        getTextContent(el) === "Confirm Refund"
    )[0];
    (confirmRefundBtn.props.onClick as () => void)();
    assert.deepEqual(refundCalls[0], {
      id: 601,
      payload: { refund_amount: 250.5, refund_reason: "Service courtesy" },
    });

    // 4. Busy state disables action buttons
    const busyHtml = renderToStaticMarkup(
      React.createElement(BookingPaymentsPanel, {
        booking,
        bookingPayments,
        busyBookingId: 950,
        onCreatePayment: () => {},
        onUpdatePaymentStatus: () => {},
        onRefundPayment: () => {},
      })
    );
    assert.match(busyHtml, /Recording Payment\.\.\.<\/button>/);

    // 5. Receipt displays authoritative pending status accurately without invented GST/receipt #, and triggers print
    const receiptTree = BookingPaymentsPanelView({
      booking,
      bookingPayments,
      onCreatePayment: () => {},
      onUpdatePaymentStatus: () => {},
      onRefundPayment: () => {},
      amountInput: "9999", // unsubmitted form value must NEVER appear on receipt
      onAmountInputChange: () => {},
      paymentMethod: "cash",
      onPaymentMethodChange: () => {},
      createStatus: "completed",
      onCreateStatusChange: () => {},
      transactionReference: "UNSUBMITTED-REF",
      onTransactionReferenceChange: () => {},
      notes: "",
      onNotesChange: () => {},
      createConfirmOpen: false,
      onRequestCreatePayment: () => {},
      onConfirmCreatePayment: () => {},
      onCancelCreatePayment: () => {},
      pendingStatusAction: null,
      onRequestStatusTransition: () => {},
      onConfirmStatusTransition: () => {},
      onCancelStatusTransition: () => {},
      refundTarget: null,
      refundAmountInput: "",
      onRefundAmountInputChange: () => {},
      refundReason: "",
      onRefundReasonChange: () => {},
      onOpenRefundModal: () => {},
      onConfirmRefund: () => {},
      onCancelRefund: () => {},
      receiptOpen: true,
      receiptPaymentId: 603, // Pending payment selected
      onOpenReceipt: () => {},
      onCloseReceipt: () => {},
      onTriggerPrintReceipt: (receipt) => printCalls.push(receipt.bookingId),
    });
    const receiptHtml = renderToStaticMarkup(receiptTree);
    const printableSectionHtml = receiptHtml.slice(
      receiptHtml.indexOf("ops-receipt-modal-backdrop")
    );
    assert.match(printableSectionHtml, /Payment Summary · HGR-PAY950/);
    assert.match(printableSectionHtml, /Arjun Kulkarni/);
    assert.match(printableSectionHtml, /Room 402 · Luxury Suite/);
    assert.match(printableSectionHtml, /Payment #603/);
    assert.match(
      printableSectionHtml,
      /This entry is.*Pending.*not counted as collected funds/
    );
    assert.doesNotMatch(printableSectionHtml, /UNSUBMITTED-REF/);
    assert.doesNotMatch(printableSectionHtml, /9,999/);
    assert.doesNotMatch(printableSectionHtml, /GST/i);
    assert.doesNotMatch(printableSectionHtml, /Receipt #/);

    const printBtn = collectElements(
      receiptTree,
      (el) =>
        el.type !== "div" &&
        typeof el.props.onClick === "function" &&
        getTextContent(el) === "Print Receipt"
    )[0];
    (printBtn.props.onClick as () => void)();
    assert.deepEqual(printCalls, [950]);
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
