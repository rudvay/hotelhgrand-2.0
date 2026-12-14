const inrFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});

/**
 * Format a numeric INR currency value for display.
 */
export function formatInr(amount: number): string {
  return inrFormatter.format(amount);
}

/**
 * Format a nullable INR currency value, returning a human-friendly label when unset.
 */
export function formatOptionalInr(
  amount: number | null | undefined,
  fallback = "Price not configured"
): string {
  if (typeof amount !== "number" || !Number.isFinite(amount)) {
    return fallback;
  }
  return formatInr(amount);
}
