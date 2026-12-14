export const PROPERTY_TIME_ZONE = "Asia/Kolkata";
export const PROPERTY_TIME_ZONE_OFFSET = "+05:30";
export const TZ_AWARE_ISO_SUFFIX_PATTERN = /(?:Z|[+-]\d{2}:?\d{2})$/i;

const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const PROPERTY_DATETIME_LOCAL_PATTERN =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,6})?$/;
export const MINUTE_MS = 60 * 1000;
const IST_OFFSET_MS = (5 * 60 + 30) * MINUTE_MS;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Validate a YYYY-MM-DD calendar date strictly (rejecting invalid dates such as 2026-02-29). */
export function parseValidDateKey(dateStr: string): string | null {
  if (typeof dateStr !== "string") {
    return null;
  }
  const trimmed = dateStr.trim();
  const match = DATE_KEY_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return null;
  }

  return trimmed;
}

/**
 * Parse a browser datetime-local string (YYYY-MM-DDTHH:mm[:ss]) explicitly in
 * Asia/Kolkata (+05:30), or parse a timezone-aware ISO-8601 timestamp into a UTC Date.
 */
export function parsePropertyDateTimeLocalToDate(rawValue: string): Date | null {
  if (typeof rawValue !== "string") {
    return null;
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return null;
  }

  if (TZ_AWARE_ISO_SUFFIX_PATTERN.test(trimmed)) {
    const datePrefixMatch = /^(\d{4}-\d{2}-\d{2})T/.exec(trimmed);
    if (datePrefixMatch && !parseValidDateKey(datePrefixMatch[1])) {
      return null;
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const match = PROPERTY_DATETIME_LOCAL_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }

  const datePart = parseValidDateKey(match[1]);
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  const seconds = match[4] !== undefined ? Number(match[4]) : 0;

  if (
    !datePart ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59 ||
    seconds < 0 ||
    seconds > 59
  ) {
    return null;
  }

  const istIso = `${datePart}T${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}${PROPERTY_TIME_ZONE_OFFSET}`;
  const parsed = new Date(istIso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Format an instant as an Asia/Kolkata (UTC+05:30) datetime-local string (`YYYY-MM-DDTHH:mm`),
 * completely independent of browser or OS timezone settings.
 */
export function formatDateToPropertyDateTimeLocal(date: Date = new Date()): string {
  const istShifted = new Date(date.getTime() + IST_OFFSET_MS);
  const year = istShifted.getUTCFullYear();
  const month = pad2(istShifted.getUTCMonth() + 1);
  const day = pad2(istShifted.getUTCDate());
  const hours = pad2(istShifted.getUTCHours());
  const minutes = pad2(istShifted.getUTCMinutes());
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

/**
 * Compute the exact UTC instant for the next full calendar minute (used to prevent selecting a
 * check-in minute that has already started, e.g. 17:30:00..17:30:59 -> 17:31:00).
 */
export function getNextPropertyMinuteDate(nowMs: number = Date.now()): Date {
  const nextMinuteMs = (Math.floor(nowMs / MINUTE_MS) + 1) * MINUTE_MS;
  return new Date(nextMinuteMs);
}

/**
 * Return the earliest selectable check-in datetime-local string (`YYYY-MM-DDTHH:mm`) in
 * Asia/Kolkata (+05:30), calculated as the next full minute regardless of browser timezone.
 */
export function formatNextPropertyMinuteLocal(nowMs: number = Date.now()): string {
  return formatDateToPropertyDateTimeLocal(getNextPropertyMinuteDate(nowMs));
}

/** Return milliseconds remaining until the next minute boundary (always 1..60000 ms). */
export function getMsUntilNextPropertyMinute(nowMs: number = Date.now()): number {
  const nextMinuteMs = getNextPropertyMinuteDate(nowMs).getTime();
  return Math.max(1, nextMinuteMs - nowMs);
}

export interface PropertyMinuteRolloverOptions {
  onMinuteChange: (nextMinLocal: string, nowMs: number) => void;
  nowFn?: () => number;
  setTimeoutFn?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timerId: ReturnType<typeof setTimeout>) => void;
}

/**
 * Schedule minute-boundary updates for minimum check-in time and return an unmount cleanup callback.
 */
export function subscribePropertyMinuteRollover({
  onMinuteChange,
  nowFn = () => Date.now(),
  setTimeoutFn = (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimeoutFn = (id) => globalThis.clearTimeout(id),
}: PropertyMinuteRolloverOptions): () => void {
  let disposed = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const scheduleNext = () => {
    if (disposed) {
      return;
    }
    const delayMs = getMsUntilNextPropertyMinute(nowFn());
    timerId = setTimeoutFn(() => {
      if (disposed) {
        return;
      }
      const currentMs = nowFn();
      onMinuteChange(formatNextPropertyMinuteLocal(currentMs), currentMs);
      scheduleNext();
    }, delayMs);
  };

  scheduleNext();

  return () => {
    disposed = true;
    if (timerId !== null) {
      clearTimeoutFn(timerId);
      timerId = null;
    }
  };
}

/** Add whole hours to an Asia/Kolkata datetime-local string cleanly without host TZ dependence. */
export function addPropertyHoursLocal(checkInLocal: string, hours: number): string {
  if (!Number.isInteger(hours) || hours < 1) {
    return "";
  }
  const parsed = parsePropertyDateTimeLocalToDate(checkInLocal);
  if (!parsed) {
    return "";
  }
  return formatDateToPropertyDateTimeLocal(new Date(parsed.getTime() + hours * 60 * MINUTE_MS));
}

/**
 * Return the Asia/Kolkata (IST) weekday matching Python datetime.weekday() (0=Mon .. 6=Sun),
 * completely independent of the browser host timezone.
 */
export function getPropertyWeekday(rawValue: string): number | null {
  const parsed = parsePropertyDateTimeLocalToDate(rawValue);
  if (!parsed) {
    return null;
  }
  const istShifted = new Date(parsed.getTime() + IST_OFFSET_MS);
  const jsSundayFirst = istShifted.getUTCDay(); // 0=Sun .. 6=Sat
  return (jsSundayFirst + 6) % 7; // 0=Mon .. 6=Sun
}
