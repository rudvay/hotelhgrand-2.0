import { RefreshCw, X } from "lucide-react";
import type { FormEvent } from "react";
import type {
  BookingSource,
  BookingStatus,
  BookingType,
  CancellationInitiator,
} from "../../types/api";
import {
  getBookingSourceLabel,
  getBookingStatusLabel,
  getBookingTypeLabel,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";

export interface BookingFilterState {
  q: string;
  status: BookingStatus | "";
  cancellation_initiator?: CancellationInitiator | "";
  booking_type: BookingType | "";
  booking_source: BookingSource | "";
  check_in_from: string;
  check_in_to: string;
}

export const EMPTY_BOOKING_FILTERS: BookingFilterState = {
  q: "",
  status: "",
  cancellation_initiator: "",
  booking_type: "",
  booking_source: "",
  check_in_from: "",
  check_in_to: "",
};

const CANCELLATION_INITIATOR_OPTIONS: readonly { value: CancellationInitiator; label: string }[] = [
  { value: "customer", label: "Customer" },
  { value: "manager", label: "Branch Manager" },
  { value: "owner", label: "Owner" },
  { value: "system", label: "Automated System" },
];

const BOOKING_STATUS_OPTIONS: readonly BookingStatus[] = [
  "pending",
  "confirmed",
  "checked_in",
  "checked_out",
  "cancelled",
  "no_show",
];

const BOOKING_TYPE_OPTIONS: readonly BookingType[] = ["hourly", "full_day"];

const BOOKING_SOURCE_OPTIONS: readonly BookingSource[] = ["online", "offline", "walk_in"];

export function hasActiveBookingFilters(filters: BookingFilterState): boolean {
  return Boolean(
    filters.q.trim() ||
      filters.status ||
      filters.cancellation_initiator ||
      filters.booking_type ||
      filters.booking_source ||
      filters.check_in_from ||
      filters.check_in_to
  );
}

export interface BookingOverviewFiltersProps {
  value: BookingFilterState;
  onChange: (next: BookingFilterState) => void;
  onReset: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  disabled?: boolean;
  idPrefix?: string;
}

export function BookingOverviewFilters({
  value,
  onChange,
  onReset,
  onRefresh,
  refreshing = false,
  disabled = false,
  idPrefix = "ops-booking",
}: BookingOverviewFiltersProps) {
  const filtersActive = hasActiveBookingFilters(value);

  const searchId = `${idPrefix}-search`;
  const statusId = `${idPrefix}-status`;
  const typeId = `${idPrefix}-type`;
  const sourceId = `${idPrefix}-source`;
  const checkInFromId = `${idPrefix}-check-in-from`;
  const checkInToId = `${idPrefix}-check-in-to`;

  function updateField<K extends keyof BookingFilterState>(
    field: K,
    fieldValue: BookingFilterState[K]
  ) {
    onChange({
      ...value,
      [field]: fieldValue,
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onRefresh?.();
  }

  return (
    <form
      className="ops-filter-bar"
      role="search"
      aria-label="Filter bookings"
      onSubmit={handleSubmit}
    >
      <div className="field-group ops-filter-span-2">
        <label className="field-label" htmlFor={searchId}>
          Search bookings
        </label>
        <input
          id={searchId}
          name="q"
          type="search"
          className="input"
          maxLength={120}
          value={value.q}
          placeholder="Reference, guest name, email, or phone"
          disabled={disabled}
          onChange={(event) => updateField("q", event.target.value)}
        />
      </div>

      <div className="field-group">
        <label className="field-label" htmlFor={statusId}>
          Booking status
        </label>
        <select
          id={statusId}
          name="status"
          className="select"
          value={value.status}
          disabled={disabled}
          onChange={(event) =>
            updateField("status", event.target.value as BookingFilterState["status"])
          }
        >
          <option value="">All statuses</option>
          {BOOKING_STATUS_OPTIONS.map((status) => (
            <option key={status} value={status}>
              {getBookingStatusLabel(status)}
            </option>
          ))}
        </select>
      </div>

      <div className="field-group">
        <label className="field-label" htmlFor={typeId}>
          Booking type
        </label>
        <select
          id={typeId}
          name="booking_type"
          className="select"
          value={value.booking_type}
          disabled={disabled}
          onChange={(event) =>
            updateField("booking_type", event.target.value as BookingFilterState["booking_type"])
          }
        >
          <option value="">All types</option>
          {BOOKING_TYPE_OPTIONS.map((bookingType) => (
            <option key={bookingType} value={bookingType}>
              {getBookingTypeLabel(bookingType)}
            </option>
          ))}
        </select>
      </div>

      <div className="field-group">
        <label className="field-label" htmlFor={sourceId}>
          Booking source
        </label>
        <select
          id={sourceId}
          name="booking_source"
          className="select"
          value={value.booking_source}
          disabled={disabled}
          onChange={(event) =>
            updateField(
              "booking_source",
              event.target.value as BookingFilterState["booking_source"]
            )
          }
        >
          <option value="">All sources</option>
          {BOOKING_SOURCE_OPTIONS.map((source) => (
            <option key={source} value={source}>
              {getBookingSourceLabel(source)}
            </option>
          ))}
        </select>
      </div>

      <div className="field-group">
        <label className="field-label" htmlFor={checkInFromId}>
          Check-in from
        </label>
        <input
          id={checkInFromId}
          name="check_in_from"
          type="date"
          className="input"
          value={value.check_in_from}
          max={value.check_in_to || undefined}
          disabled={disabled}
          onChange={(event) => updateField("check_in_from", event.target.value)}
        />
      </div>

      <div className="field-group">
        <label className="field-label" htmlFor={checkInToId}>
          Check-in to
        </label>
        <input
          id={checkInToId}
          name="check_in_to"
          type="date"
          className="input"
          value={value.check_in_to}
          min={value.check_in_from || undefined}
          disabled={disabled}
          onChange={(event) => updateField("check_in_to", event.target.value)}
        />
      </div>

      <div className="field-group">
        <label className="field-label" htmlFor={`${idPrefix}-cancel-initiator`}>
          Cancelled by
        </label>
        <select
          id={`${idPrefix}-cancel-initiator`}
          name="cancellation_initiator"
          className="select"
          value={value.cancellation_initiator ?? ""}
          disabled={disabled}
          onChange={(event) => {
            const nextInitiator = event.target.value as CancellationInitiator | "";
            onChange({
              ...value,
              status: nextInitiator ? "cancelled" : value.status,
              cancellation_initiator: nextInitiator,
            });
          }}
        >
          <option value="">All initiators</option>
          {CANCELLATION_INITIATOR_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      <div className="ops-filter-actions">
        <Button
          type="button"
          variant={value.status === "cancelled" ? "gold" : "secondary"}
          size="sm"
          onClick={() =>
            onChange({
              ...value,
              status: value.status === "cancelled" ? "" : "cancelled",
              cancellation_initiator:
                value.status === "cancelled" ? "" : value.cancellation_initiator ?? "",
            })
          }
          disabled={disabled}
        >
          {value.status === "cancelled" ? "Showing Cancelled History" : "Cancelled History"}
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onReset}
          disabled={disabled || !filtersActive}
        >
          <X size={15} aria-hidden="true" />
          Clear filters
        </Button>

        {onRefresh ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onRefresh}
            disabled={disabled || refreshing}
          >
            <RefreshCw size={15} aria-hidden="true" />
            {refreshing ? "Refreshing..." : "Refresh"}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
