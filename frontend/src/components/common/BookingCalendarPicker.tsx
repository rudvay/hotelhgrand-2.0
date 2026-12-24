import { Calendar, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { parseValidDateKey } from "../../utils/propertyTime.ts";

export const CALENDAR_WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const CALENDAR_MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const SHORT_WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const SHORT_MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export interface PropertyDateTimeParts {
  dateKey: string;
  timePart: string;
}

/** Split an IST `YYYY-MM-DDTHH:mm` string cleanly into calendar date and clock time. */
export function splitPropertyDateTimeLocal(
  value: string,
  fallbackDateTimeLocal: string
): PropertyDateTimeParts {
  const cleanFallback = fallbackDateTimeLocal.trim();
  const fallbackDate = parseValidDateKey(cleanFallback.slice(0, 10)) ?? "2026-01-01";
  const fallbackTime = /^\d{2}:\d{2}/.test(cleanFallback.slice(11, 16))
    ? cleanFallback.slice(11, 16)
    : "09:00";

  const trimmed = (value || "").trim();
  const datePart = parseValidDateKey(trimmed.slice(0, 10)) ?? fallbackDate;
  const rawTime = trimmed.slice(11, 16);
  const timePart = /^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime) ? rawTime : fallbackTime;
  return { dateKey: datePart, timePart };
}

export interface YearMonth {
  year: number;
  month: number; // 1-12
}

export function parseYearMonthFromDateKey(dateKey: string): YearMonth {
  const valid = parseValidDateKey(dateKey);
  if (!valid) {
    return { year: 2026, month: 1 };
  }
  return {
    year: Number(valid.slice(0, 4)),
    month: Number(valid.slice(5, 7)),
  };
}

export function stepYearMonth(year: number, month: number, deltaMonths: number): YearMonth {
  const total = year * 12 + (month - 1) + deltaMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return { year: nextYear, month: nextMonth };
}

export function compareYearMonth(a: YearMonth, b: YearMonth): number {
  if (a.year !== b.year) {
    return a.year - b.year;
  }
  return a.month - b.month;
}

export function formatMonthYearLabel(year: number, month: number): string {
  const name = CALENDAR_MONTH_NAMES[month - 1] ?? "Month";
  return `${name} ${year}`;
}

/** Format `YYYY-MM-DD` as `Mon, 21 Dec 2026` purely from calendar digits (host-TZ-safe). */
export function formatCalendarDisplayDate(dateKey: string): string {
  const valid = parseValidDateKey(dateKey);
  if (!valid) {
    return "Select date";
  }
  const year = Number(valid.slice(0, 4));
  const month = Number(valid.slice(5, 7));
  const day = Number(valid.slice(8, 10));
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const weekday = SHORT_WEEKDAY_NAMES[utcDate.getUTCDay()];
  const monthShort = SHORT_MONTH_NAMES[month - 1];
  return `${weekday}, ${day} ${monthShort} ${year}`;
}

export interface CalendarCell {
  dateKey: string | null;
  dayNumber: number | null;
}

/** Build leading blank cells + all valid days in `year`-`month` aligned to Sun..Sat columns. */
export function buildMonthCalendarGrid(year: number, month: number): CalendarCell[] {
  const firstDayOfWeek = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const cells: CalendarCell[] = [];
  for (let i = 0; i < firstDayOfWeek; i += 1) {
    cells.push({ dateKey: null, dayNumber: null });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push({
      dateKey: `${year}-${pad2(month)}-${pad2(day)}`,
      dayNumber: day,
    });
  }
  while (cells.length % 7 !== 0) {
    cells.push({ dateKey: null, dayNumber: null });
  }
  return cells;
}

export type CalendarDayStatus = "past" | "unavailable" | "selected" | "selectable";

export function getCalendarDayStatus(params: {
  dateKey: string;
  selectedDateKey: string;
  minDateKey: string;
  maxDateKey?: string | null;
  unavailableSet?: ReadonlySet<string>;
}): CalendarDayStatus {
  const { dateKey, selectedDateKey, minDateKey, maxDateKey, unavailableSet } = params;
  if (dateKey < minDateKey) {
    return "past";
  }
  if (maxDateKey && dateKey > maxDateKey) {
    return "unavailable";
  }
  if (unavailableSet?.has(dateKey)) {
    return "unavailable";
  }
  if (dateKey === selectedDateKey) {
    return "selected";
  }
  return "selectable";
}

/** Combine a chosen calendar date and IST clock time, clamping to `minDateTimeLocal` if selecting today. */
export function combinePropertyDateAndTime(
  nextDateKey: string,
  currentTimePart: string,
  minDateTimeLocal: string
): string {
  const cleanMinDate = minDateTimeLocal.slice(0, 10);
  const cleanMinTime = /^\d{2}:\d{2}/.test(minDateTimeLocal.slice(11, 16))
    ? minDateTimeLocal.slice(11, 16)
    : "00:00";

  let nextTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(currentTimePart)
    ? currentTimePart
    : cleanMinTime;

  if (nextDateKey === cleanMinDate && nextTime < cleanMinTime) {
    nextTime = cleanMinTime;
  }
  return `${nextDateKey}T${nextTime}`;
}

function toUnavailableSet(
  unavailableDates?: ReadonlySet<string> | readonly string[]
): ReadonlySet<string> {
  if (!unavailableDates) {
    return new Set();
  }
  return unavailableDates instanceof Set ? unavailableDates : new Set(unavailableDates);
}

export interface BookingCalendarPanelProps {
  idPrefix: string;
  selectedDateKey: string;
  minDateKey: string;
  maxDateKey?: string | null;
  unavailableDates?: ReadonlySet<string> | readonly string[];
  onSelectDateKey: (dateKey: string) => void;
}

export function BookingCalendarPanel({
  idPrefix,
  selectedDateKey,
  minDateKey,
  maxDateKey = null,
  unavailableDates,
  onSelectDateKey,
}: BookingCalendarPanelProps) {
  const minYearMonth = useMemo(() => parseYearMonthFromDateKey(minDateKey), [minDateKey]);
  const selectedYearMonth = useMemo(
    () => parseYearMonthFromDateKey(selectedDateKey),
    [selectedDateKey]
  );

  const [viewMonth, setViewMonth] = useState<YearMonth>(() =>
    compareYearMonth(selectedYearMonth, minYearMonth) >= 0 ? selectedYearMonth : minYearMonth
  );

  useEffect(() => {
    if (compareYearMonth(viewMonth, minYearMonth) < 0) {
      setViewMonth(minYearMonth);
    }
  }, [minYearMonth, viewMonth]);

  const unavailableSet = useMemo(() => toUnavailableSet(unavailableDates), [unavailableDates]);
  const gridCells = useMemo(
    () => buildMonthCalendarGrid(viewMonth.year, viewMonth.month),
    [viewMonth.month, viewMonth.year]
  );

  const canGoPrev = compareYearMonth(viewMonth, minYearMonth) > 0;
  const maxYearMonth = maxDateKey ? parseYearMonthFromDateKey(maxDateKey) : null;
  const canGoNext = maxYearMonth ? compareYearMonth(viewMonth, maxYearMonth) < 0 : true;
  const canPickToday =
    !unavailableSet.has(minDateKey) && (!maxDateKey || minDateKey <= maxDateKey);

  return (
    <div
      id={`${idPrefix}-calendar-panel`}
      className="booking-calendar-panel"
      role="region"
      aria-label="Check-in calendar"
    >
      <div className="booking-calendar-header">
        <button
          type="button"
          className="booking-calendar-nav-btn"
          onClick={() => canGoPrev && setViewMonth((m) => stepYearMonth(m.year, m.month, -1))}
          disabled={!canGoPrev}
          aria-label="Previous month"
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>

        <div className="booking-calendar-month-wrap">
          <span className="booking-calendar-month-label" aria-live="polite">
            {formatMonthYearLabel(viewMonth.year, viewMonth.month)}
          </span>
          {canPickToday && selectedDateKey !== minDateKey ? (
            <button
              type="button"
              className="booking-calendar-today-btn"
              onClick={() => {
                setViewMonth(minYearMonth);
                onSelectDateKey(minDateKey);
              }}
            >
              Today
            </button>
          ) : null}
        </div>

        <button
          type="button"
          className="booking-calendar-nav-btn"
          onClick={() => canGoNext && setViewMonth((m) => stepYearMonth(m.year, m.month, 1))}
          disabled={!canGoNext}
          aria-label="Next month"
        >
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="booking-calendar-weekdays" role="row">
        {CALENDAR_WEEKDAY_LABELS.map((day) => (
          <span key={day} className="booking-calendar-weekday" role="columnheader">
            {day}
          </span>
        ))}
      </div>

      <div className="booking-calendar-grid" role="grid" aria-label={formatMonthYearLabel(viewMonth.year, viewMonth.month)}>
        {gridCells.map((cell, idx) => {
          if (!cell.dateKey || cell.dayNumber === null) {
            return <span key={`empty-${idx}`} className="booking-calendar-spacer" aria-hidden="true" />;
          }

          const status = getCalendarDayStatus({
            dateKey: cell.dateKey,
            selectedDateKey,
            minDateKey,
            maxDateKey,
            unavailableSet,
          });
          const isToday = cell.dateKey === minDateKey;
          const isDisabled = status === "past" || status === "unavailable";

          const classNames = [
            "booking-calendar-day",
            status === "selected" ? "booking-calendar-day-selected" : "",
            status === "past" ? "booking-calendar-day-past" : "",
            status === "unavailable" ? "booking-calendar-day-unavailable" : "",
            status === "selectable" ? "booking-calendar-day-selectable" : "",
            isToday ? "booking-calendar-day-today" : "",
          ]
            .filter(Boolean)
            .join(" ");

          const dayLabel = formatCalendarDisplayDate(cell.dateKey);
          const ariaLabel =
            status === "past"
              ? `${dayLabel} — Past date, unavailable`
              : status === "unavailable"
                ? `${dayLabel} — Unavailable`
                : status === "selected"
                  ? `${dayLabel} — Selected check-in date`
                  : `${dayLabel}${isToday ? " (Today)" : ""}`;

          return (
            <button
              key={cell.dateKey}
              type="button"
              className={classNames}
              disabled={isDisabled}
              aria-disabled={isDisabled || undefined}
              aria-pressed={status === "selected"}
              aria-label={ariaLabel}
              title={status === "unavailable" ? "Unavailable for selected stay" : undefined}
              onClick={() => {
                if (!isDisabled && cell.dateKey) {
                  onSelectDateKey(cell.dateKey);
                }
              }}
            >
              <span>{cell.dayNumber}</span>
            </button>
          );
        })}
      </div>

      <div className="booking-calendar-legend" aria-label="Calendar status key">
        <span className="booking-calendar-legend-item">
          <span className="booking-calendar-swatch booking-calendar-swatch-selected" aria-hidden="true" />
          Selected
        </span>
        <span className="booking-calendar-legend-item">
          <span className="booking-calendar-swatch booking-calendar-swatch-available" aria-hidden="true" />
          Selectable
        </span>
        <span className="booking-calendar-legend-item">
          <span className="booking-calendar-swatch booking-calendar-swatch-unavailable" aria-hidden="true" />
          Unavailable
        </span>
        <span className="booking-calendar-legend-item">
          <span className="booking-calendar-swatch booking-calendar-swatch-past" aria-hidden="true" />
          Past
        </span>
      </div>
    </div>
  );
}

export interface BookingCalendarPickerProps {
  idPrefix: string;
  value: string;
  minDateTimeLocal: string;
  onChange: (nextDateTimeLocal: string) => void;
  unavailableDates?: ReadonlySet<string> | readonly string[];
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideInlinePanel?: boolean;
  invalid?: boolean;
  describedBy?: string;
}

export function BookingCalendarPicker({
  idPrefix,
  value,
  minDateTimeLocal,
  onChange,
  unavailableDates,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  hideInlinePanel = false,
  invalid = false,
  describedBy,
}: BookingCalendarPickerProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = controlledOpen !== undefined ? controlledOpen : internalOpen;

  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) {
      setInternalOpen(next);
    }
    onOpenChange?.(next);
  };

  const { dateKey, timePart } = useMemo(
    () => splitPropertyDateTimeLocal(value, minDateTimeLocal),
    [value, minDateTimeLocal]
  );

  const minDateKey = parseValidDateKey(minDateTimeLocal.slice(0, 10)) ?? dateKey;
  const minTimePart = /^\d{2}:\d{2}/.test(minDateTimeLocal.slice(11, 16))
    ? minDateTimeLocal.slice(11, 16)
    : "00:00";

  const handleSelectDateKey = (nextDateKey: string) => {
    onChange(combinePropertyDateAndTime(nextDateKey, timePart, minDateTimeLocal));
    if (hideInlinePanel || controlledOpen !== undefined) {
      setOpen(false);
    }
  };

  const handleTimeChange = (nextTime: string) => {
    if (!nextTime) {
      return;
    }
    onChange(`${dateKey}T${nextTime}`);
  };

  return (
    <div className="booking-calendar-picker">
      <div className="booking-dt-controls">
        <button
          id={`${idPrefix}-date-trigger`}
          type="button"
          className={`booking-date-trigger${invalid ? " input-invalid" : ""}`}
          aria-expanded={isOpen}
          aria-controls={`${idPrefix}-calendar-panel`}
          aria-describedby={describedBy}
          onClick={() => setOpen(!isOpen)}
        >
          <span className="booking-date-trigger-main">
            <Calendar size={16} className="booking-date-trigger-icon" aria-hidden="true" />
            <span>{formatCalendarDisplayDate(dateKey)}</span>
          </span>
          {isOpen ? (
            <ChevronUp size={15} className="booking-date-trigger-chevron" aria-hidden="true" />
          ) : (
            <ChevronDown size={15} className="booking-date-trigger-chevron" aria-hidden="true" />
          )}
        </button>

        <div className="booking-time-wrap">
          <Clock size={15} className="booking-time-icon" aria-hidden="true" />
          <input
            id={`${idPrefix}-time`}
            type="time"
            className={`input booking-time-input${invalid ? " input-invalid" : ""}`}
            aria-label="Check-in time in IST"
            min={dateKey === minDateKey ? minTimePart : undefined}
            value={timePart}
            onChange={(e) => handleTimeChange(e.target.value)}
            required
          />
        </div>
      </div>

      {!hideInlinePanel && isOpen ? (
        <BookingCalendarPanel
          idPrefix={idPrefix}
          selectedDateKey={dateKey}
          minDateKey={minDateKey}
          unavailableDates={unavailableDates}
          onSelectDateKey={handleSelectDateKey}
        />
      ) : null}
    </div>
  );
}
