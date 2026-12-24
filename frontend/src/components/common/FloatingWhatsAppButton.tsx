export const WHATSAPP_BUSINESS_NUMBER_E164 = "919966111069";

export function buildWhatsAppContactUrl(message?: string): string {
  const base = `https://wa.me/${WHATSAPP_BUSINESS_NUMBER_E164}`;
  const trimmed = typeof message === "string" ? message.trim() : "";
  if (!trimmed) {
    return base;
  }
  return `${base}?text=${encodeURIComponent(trimmed)}`;
}

export function FloatingWhatsAppButton() {
  const href = buildWhatsAppContactUrl();

  return (
    <div className="floating-whatsapp-wrap">
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="floating-whatsapp-btn"
        aria-label="Chat with Hotel H Grand on WhatsApp"
        title="Chat on WhatsApp"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 32 32"
          width="28"
          height="28"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M16.004 3.2c-7.058 0-12.8 5.742-12.8 12.8 0 2.256.59 4.458 1.71 6.4L3.12 28.96l6.712-1.76a12.74 12.74 0 0 0 6.172 1.594h.006c7.056 0 12.796-5.742 12.796-12.8 0-3.42-1.332-6.634-3.75-9.052A12.72 12.72 0 0 0 16.004 3.2Zm7.462 18.218c-.314.884-1.824 1.69-2.536 1.798-.648.096-1.468.136-2.368-.15-.546-.174-1.248-.406-2.144-.792-3.772-1.628-6.236-5.414-6.424-5.664-.188-.25-1.534-2.04-1.534-3.892 0-1.852.97-2.762 1.314-3.138.344-.376.752-.47 1.002-.47.25 0 .5.002.72.012.232.012.542-.088.848.646.314.752 1.066 2.6 1.16 2.788.094.188.156.408.03.658-.124.25-.188.406-.376.626-.188.22-.396.49-.564.658-.188.188-.384.392-.164.768.22.376.976 1.61 2.096 2.608 1.44 1.284 2.654 1.682 3.03 1.87.376.188.596.156.816-.094.22-.25.94-1.096 1.19-1.472.25-.376.502-.312.846-.188.344.126 2.192 1.034 2.568 1.222.376.188.626.282.72.438.094.158.094.91-.22 1.794Z" />
        </svg>
        <span className="floating-whatsapp-tooltip" aria-hidden="true">
          Chat on WhatsApp
        </span>
      </a>
    </div>
  );
}
