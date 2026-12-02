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
