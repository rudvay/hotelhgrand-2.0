import type { RazorpayCheckoutDescriptor } from "../types/api";

export const RAZORPAY_CHECKOUT_SCRIPT_URL = "https://checkout.razorpay.com/v1/checkout.js";

export interface RazorpaySuccessPayload {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

export interface RazorpayFailureEvent {
  error?: {
    code?: string;
    description?: string;
    source?: string;
    step?: string;
    reason?: string;
    metadata?: {
      order_id?: string;
      payment_id?: string;
    };
  };
}

export interface RazorpayCheckoutOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  notes?: Record<string, string>;
  theme?: {
    color?: string;
  };
  modal?: {
    ondismiss?: () => void;
    escape?: boolean;
    confirm_close?: boolean;
  };
  handler: (response: RazorpaySuccessPayload) => void;
}

export interface RazorpayInstance {
  open: () => void;
  on?: (event: string, cb: (payload: RazorpayFailureEvent) => void) => void;
}

export type RazorpayConstructor = new (options: RazorpayCheckoutOptions) => RazorpayInstance;

interface WindowWithRazorpay {
  Razorpay?: RazorpayConstructor;
}

let inFlightScriptPromise: Promise<RazorpayConstructor> | null = null;

/** Reset cached Checkout script load promise (for deterministic testing). */
export function resetRazorpayCheckoutLoaderCache(): void {
  inFlightScriptPromise = null;
}

/**
 * Dynamically load Razorpay's official Standard Checkout script once and return window.Razorpay.
 * Safe under concurrent calls and recoverable after transient script load failures.
 */
export function loadRazorpayCheckoutScript(options?: {
  windowObj?: WindowWithRazorpay;
  documentObj?: Document;
}): Promise<RazorpayConstructor> {
  const win =
    options?.windowObj ??
    (typeof window !== "undefined" ? (window as unknown as WindowWithRazorpay) : undefined);
  if (win?.Razorpay) {
    return Promise.resolve(win.Razorpay);
  }

  if (inFlightScriptPromise) {
    return inFlightScriptPromise;
  }

  const doc = options?.documentObj ?? (typeof document !== "undefined" ? document : undefined);
  if (!win || !doc) {
    return Promise.reject(new Error("Razorpay Checkout is only available in a browser environment."));
  }

  inFlightScriptPromise = new Promise<RazorpayConstructor>((resolve, reject) => {
    const existing = doc.querySelector<HTMLScriptElement>(
      `script[src="${RAZORPAY_CHECKOUT_SCRIPT_URL}"]`
    );

    const handleLoaded = () => {
      if (win.Razorpay) {
        resolve(win.Razorpay);
      } else {
        inFlightScriptPromise = null;
        reject(new Error("Razorpay Checkout script loaded without exposing window.Razorpay."));
      }
    };

    const handleError = () => {
      inFlightScriptPromise = null;
      reject(new Error("Unable to load Razorpay Checkout. Please check your internet connection and try again."));
    };

    if (existing) {
      if (win.Razorpay) {
        resolve(win.Razorpay);
        return;
      }
      existing.addEventListener("load", handleLoaded, { once: true });
      existing.addEventListener("error", handleError, { once: true });
      return;
    }

    const script = doc.createElement("script");
    script.src = RAZORPAY_CHECKOUT_SCRIPT_URL;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.addEventListener("load", handleLoaded, { once: true });
    script.addEventListener("error", handleError, { once: true });
    (doc.head || doc.body || doc.documentElement).appendChild(script);
  });

  return inFlightScriptPromise;
}

export interface OpenRazorpayCheckoutParams {
  descriptor: RazorpayCheckoutDescriptor;
  onSuccess: (payload: RazorpaySuccessPayload) => void;
  onDismiss: () => void;
  onPaymentFailed?: (event: RazorpayFailureEvent) => void;
  loadScriptFn?: () => Promise<RazorpayConstructor>;
}

/** Validate non-secret checkout descriptor from backend and open Razorpay Standard Checkout modal. */
export async function openRazorpayStandardCheckout({
  descriptor,
  onSuccess,
  onDismiss,
  onPaymentFailed,
  loadScriptFn = () => loadRazorpayCheckoutScript(),
}: OpenRazorpayCheckoutParams): Promise<void> {
  if (!descriptor.key_id || !descriptor.key_id.trim()) {
    throw new Error("Payment gateway public key is missing from server checkout configuration.");
  }
  if (!descriptor.order_id || !descriptor.order_id.trim()) {
    throw new Error("Gateway order reference is missing from server response.");
  }
  if (!Number.isInteger(descriptor.amount_paise) || descriptor.amount_paise <= 0) {
    throw new Error("Authoritative payable amount must be a positive integer in paise.");
  }
  if ((descriptor.currency || "").toUpperCase() !== "INR") {
    throw new Error("Only INR online payments are supported.");
  }

  const RazorpayCtor = await loadScriptFn();

  let successDelivered = false;
  let dismissDelivered = false;

  const prefill: { name?: string; email?: string; contact?: string } = {};
  if (descriptor.prefill?.name?.trim()) {
    prefill.name = descriptor.prefill.name.trim();
  }
  if (descriptor.prefill?.email?.trim()) {
    prefill.email = descriptor.prefill.email.trim();
  }
  if (descriptor.prefill?.contact?.trim()) {
    prefill.contact = descriptor.prefill.contact.trim();
  }

  const instance = new RazorpayCtor({
    key: descriptor.key_id.trim(),
    amount: descriptor.amount_paise,
    currency: "INR",
    name: descriptor.name?.trim() || "HotelHGrand",
    description: descriptor.description?.trim() || `Booking ${descriptor.notes.booking_reference}`,
    order_id: descriptor.order_id.trim(),
    prefill,
    notes: {
      booking_reference: descriptor.notes.booking_reference,
      attempt_reference: descriptor.notes.attempt_reference,
    },
    theme: {
      color: "#142D4E",
    },
    modal: {
      escape: true,
      confirm_close: true,
      ondismiss: () => {
        if (!successDelivered && !dismissDelivered) {
          dismissDelivered = true;
          onDismiss();
        }
      },
    },
    handler: (response: RazorpaySuccessPayload) => {
      if (!successDelivered) {
        successDelivered = true;
        onSuccess(response);
      }
    },
  });

  if (typeof instance.on === "function" && onPaymentFailed) {
    instance.on("payment.failed", (failureEvent) => {
      onPaymentFailed(failureEvent ?? {});
    });
  }

  instance.open();
}
