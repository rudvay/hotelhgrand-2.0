export interface StoredGuestBookingToken {
  token: string;
  expiresAt: string;
}

export interface GuestTokenSaveResult {
  retainedInMemory: boolean;
  persistedToSessionStorage: boolean;
}

const GUEST_TOKEN_KEY_PREFIX = "hotelhgrand_guest_booking_token:";

/**
 * Module-scoped ephemeral in-memory fallback keyed by normalized uppercase booking reference.
 * Preserves SPA same-page-load navigation when sessionStorage is unavailable or blocked.
 * Limitation: does NOT survive full page refreshes, tab closure, browser restarts, or device changes.
 */
const inMemoryGuestTokens = new Map<string, StoredGuestBookingToken>();

function getSafeSessionStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) {
      return null;
    }
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Normalize a booking reference to trimmed uppercase before indexing storage. */
export function normalizeGuestBookingReference(bookingReference: string): string {
  return typeof bookingReference === "string" ? bookingReference.trim().toUpperCase() : "";
}

function buildGuestTokenStorageKey(bookingReference: string): string | null {
  const normalizedRef = normalizeGuestBookingReference(bookingReference);
  return normalizedRef ? `${GUEST_TOKEN_KEY_PREFIX}${normalizedRef}` : null;
}

function isTokenRecordValid(
  token: unknown,
  expiresAt: unknown,
  referenceNowMs: number
): StoredGuestBookingToken | null {
  if (typeof token !== "string" || typeof expiresAt !== "string") {
    return null;
  }
  const cleanedToken = token.trim();
  const cleanedExpiresAt = expiresAt.trim();
  if (!cleanedToken || !cleanedExpiresAt) {
    return null;
  }
  const expiresAtMs = Date.parse(cleanedExpiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= referenceNowMs) {
    return null;
  }
  return { token: cleanedToken, expiresAt: cleanedExpiresAt };
}

function parseStoredGuestTokenRecord(
  rawValue: string | null,
  referenceNowMs: number
): StoredGuestBookingToken | null {
  if (!rawValue) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawValue) as Partial<StoredGuestBookingToken>;
    return isTokenRecordValid(parsed.token, parsed.expiresAt, referenceNowMs);
  } catch {
    return null;
  }
}

function clearExpiredInMemoryTokens(referenceNowMs: number): void {
  for (const [ref, record] of inMemoryGuestTokens.entries()) {
    if (!isTokenRecordValid(record.token, record.expiresAt, referenceNowMs)) {
      inMemoryGuestTokens.delete(ref);
    }
  }
}

/** Remove all module-scoped in-memory guest tokens (useful for deterministic test isolation). */
export function clearInMemoryGuestBookingTokens(): void {
  inMemoryGuestTokens.clear();
}

/** Remove any expired or corrupted guest-token entries from memory and sessionStorage safely. */
export function clearExpiredGuestBookingTokens(referenceNowMs: number = Date.now()): void {
  clearExpiredInMemoryTokens(referenceNowMs);
  const storage = getSafeSessionStorage();
  if (!storage) {
    return;
  }
  try {
    const keysToRemove: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key || !key.startsWith(GUEST_TOKEN_KEY_PREFIX)) {
        continue;
      }
      const record = parseStoredGuestTokenRecord(storage.getItem(key), referenceNowMs);
      if (!record) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors cleanly.
  }
}

/**
 * Persist a booking-scoped guest token in memory and (when available) sessionStorage,
 * returning exact persistence outcomes for both layers without exposing the token.
 */
export function saveGuestBookingTokenWithResult(
  bookingReference: string,
  token: string,
  expiresAt: string,
  referenceNowMs: number = Date.now()
): GuestTokenSaveResult {
  const normalizedRef = normalizeGuestBookingReference(bookingReference);
  const key = buildGuestTokenStorageKey(bookingReference);
  const record = isTokenRecordValid(token, expiresAt, referenceNowMs);

  if (!normalizedRef || !key || !record) {
    return { retainedInMemory: false, persistedToSessionStorage: false };
  }

  clearExpiredGuestBookingTokens(referenceNowMs);
  inMemoryGuestTokens.set(normalizedRef, record);

  const storage = getSafeSessionStorage();
  if (!storage) {
    return { retainedInMemory: true, persistedToSessionStorage: false };
  }

  try {
    storage.setItem(key, JSON.stringify(record));
    return { retainedInMemory: true, persistedToSessionStorage: true };
  } catch {
    return { retainedInMemory: true, persistedToSessionStorage: false };
  }
}

/**
 * Persist a booking-scoped guest token in sessionStorage (with in-memory SPA fallback),
 * returning true if sessionStorage succeeded or false if only in-memory fallback is active.
 */
export function saveGuestBookingToken(
  bookingReference: string,
  token: string,
  expiresAt: string,
  referenceNowMs: number = Date.now()
): boolean {
  return saveGuestBookingTokenWithResult(bookingReference, token, expiresAt, referenceNowMs)
    .persistedToSessionStorage;
}

/**
 * Retrieve a non-expired booking-scoped guest token from sessionStorage or the ephemeral
 * in-memory fallback, evicting expired or malformed entries automatically.
 */
export function getGuestBookingToken(
  bookingReference: string,
  referenceNowMs: number = Date.now()
): StoredGuestBookingToken | null {
  const normalizedRef = normalizeGuestBookingReference(bookingReference);
  const key = buildGuestTokenStorageKey(bookingReference);
  if (!normalizedRef || !key) {
    return null;
  }

  const storage = getSafeSessionStorage();
  if (storage) {
    try {
      const rawValue = storage.getItem(key);
      if (rawValue !== null) {
        const parsed = parseStoredGuestTokenRecord(rawValue, referenceNowMs);
        if (!parsed) {
          storage.removeItem(key);
          inMemoryGuestTokens.delete(normalizedRef);
          return null;
        }
        inMemoryGuestTokens.set(normalizedRef, parsed);
        return { ...parsed };
      }
    } catch {
      // Fall through to in-memory runtime fallback when sessionStorage read throws.
    }
  }

  const memoryRecord = inMemoryGuestTokens.get(normalizedRef);
  if (!memoryRecord) {
    return null;
  }
  const validMemory = isTokenRecordValid(
    memoryRecord.token,
    memoryRecord.expiresAt,
    referenceNowMs
  );
  if (!validMemory) {
    inMemoryGuestTokens.delete(normalizedRef);
    return null;
  }
  return { ...validMemory };
}

/** Remove any stored guest token for the supplied booking reference from memory and sessionStorage. */
export function removeGuestBookingToken(bookingReference: string): void {
  const normalizedRef = normalizeGuestBookingReference(bookingReference);
  const key = buildGuestTokenStorageKey(bookingReference);
  if (normalizedRef) {
    inMemoryGuestTokens.delete(normalizedRef);
  }
  if (!key) {
    return;
  }
  const storage = getSafeSessionStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage access errors cleanly.
  }
}
