import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import type {
  BookingSource,
  BookingType,
  PaginationMeta,
  StaffBooking,
} from "../../types/api";
import {
  formatBookingDateTime,
  formatBookingDuration,
  formatOptionalInr,
  getBookingSourceLabel,
  getBookingStatusBadgeClass,
  getBookingStatusLabel,
  getBookingTypeLabel,
  getCancellationInitiatorLabel,
  resolveEffectiveCancellationInitiator,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";

export interface BookingOverviewTableProps {
  bookings: readonly StaffBooking[];
  pagination?: PaginationMeta | null;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onPageChange?: (page: number) => void;
  selectedBookingId?: number | null;
  onSelectBooking?: (booking: StaffBooking) => void;
  hasActiveFilters?: boolean;
  onClearFilters?: () => void;
  title?: string;
  subtitle?: string;
}

function getBookingSourceBadgeClass(source: BookingSource | string | null | undefined): string {
  switch (source) {
    case "online":
      return "badge-source-online";
    case "offline":
      return "badge-source-offline";
    case "walk_in":
      return "badge-source-walk-in";
    default:
      return "badge-neutral";
  }
}

function getBookingTypeBadgeClass(bookingType: BookingType | string | null | undefined): string {
  switch (bookingType) {
    case "hourly":
      return "badge-type-hourly";
    case "full_day":
      return "badge-type-full-day";
    default:
      return "badge-neutral";
  }
}

function formatCustomerPrimary(booking: StaffBooking): string {
  const fullName = booking.customer?.full_name?.trim();
  if (fullName) {
    return fullName;
  }
  return `Customer #${booking.user_id}`;
}

function formatCustomerSecondary(booking: StaffBooking): string | null {
  const phone = booking.customer?.phone?.trim();
  const email = booking.customer?.email?.trim();
  if (phone && email) {
    return `${phone} · ${email}`;
  }
  return phone || email || null;
}

function formatRoomPrimary(booking: StaffBooking): string {
  const roomNumber = booking.room?.room_number?.trim();
  if (roomNumber) {
    return `Room ${roomNumber}`;
  }
  return `Room #${booking.room_id}`;
}

function formatRoomSecondary(booking: StaffBooking): string | null {
  const categoryName = booking.room?.category_name?.trim() || null;
  const floorLabel =
    typeof booking.room?.floor === "number" && Number.isFinite(booking.room.floor)
      ? `Floor ${booking.room.floor}`
      : null;
  const parts = [categoryName, floorLabel].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function formatGuestCount(guestCount: number | null | undefined): string | null {
  if (typeof guestCount !== "number" || !Number.isFinite(guestCount) || guestCount < 1) {
    return null;
  }
  return `${guestCount} guest${guestCount === 1 ? "" : "s"}`;
}

export function buildVisiblePageNumbers(currentPage: number, totalPages: number): number[] {
  if (!Number.isFinite(totalPages) || totalPages < 1) {
    return [1];
  }
  const safeTotal = Math.floor(totalPages);
  const safeCurrent = Math.min(safeTotal, Math.max(1, Math.floor(currentPage)));
  if (safeTotal <= 5) {
    return Array.from({ length: safeTotal }, (_, index) => index + 1);
  }
  let start = Math.max(1, safeCurrent - 2);
  const end = Math.min(safeTotal, start + 4);
  start = Math.max(1, end - 4);
  const pages: number[] = [];
  for (let page = start; page <= end; page += 1) {
    pages.push(page);
  }
  return pages;
}

function formatPaginationSummary(pagination: PaginationMeta): string {
  const total = Math.max(0, pagination.total);
  if (total === 0) {
    return "0 bookings";
  }
  const safePage = Math.max(1, pagination.page);
  const safeLimit = Math.max(1, pagination.limit);
  const safeTotalPages = Math.max(1, pagination.total_pages);
  const start = Math.min(total, (safePage - 1) * safeLimit + 1);
  const end = Math.min(total, safePage * safeLimit);
  return `Showing ${start}–${end} of ${total} booking${total === 1 ? "" : "s"} · Page ${safePage} of ${safeTotalPages}`;
}

export function BookingOverviewTable({
  bookings,
  pagination = null,
  loading = false,
  error = null,
  onRetry,
  onPageChange,
  selectedBookingId = null,
  onSelectBooking,
  hasActiveFilters = false,
  onClearFilters,
  title = "Bookings Overview",
  subtitle = "Hourly and full-day reservations in local property time. Check-in and check-out stamps include both date and time.",
}: BookingOverviewTableProps) {
  const totalLabelCount = pagination ? pagination.total : bookings.length;
  const pageNumbers = pagination
    ? buildVisiblePageNumbers(pagination.page, pagination.total_pages)
    : [];
  const safeCurrentPage = pagination ? Math.max(1, pagination.page) : 1;
  const safeTotalPages = pagination ? Math.max(1, pagination.total_pages) : 1;

  return (
    <section className="ops-section-card" aria-labelledby="ops-booking-overview-heading">
      <div className="ops-section-header">
        <div className="ops-section-title-group">
          <span className="eyebrow">Reservation Ledger</span>
          <h2 id="ops-booking-overview-heading" style={{ fontSize: "1.25rem" }}>
            {title}
          </h2>
          <p className="ops-status-note">{subtitle}</p>
        </div>

        <div className="ops-inline-badges">
          <span className="badge badge-navy">
            {totalLabelCount} booking{totalLabelCount === 1 ? "" : "s"}
          </span>
        </div>
      </div>

      {loading ? (
        <div className="ops-state-slot">
          <LoadingState label="Loading bookings..." />
        </div>
      ) : null}

      {!loading && error ? (
        <div className="ops-state-slot">
          <ErrorState
            title="Unable to load bookings"
            message={error}
            onRetry={onRetry}
          />
        </div>
      ) : null}

      {!loading && !error && bookings.length === 0 ? (
        <div className="ops-state-slot">
          <EmptyState
            icon={<CalendarDays size={24} />}
            title={hasActiveFilters ? "No matching bookings found" : "No bookings recorded"}
            message={
              hasActiveFilters
                ? "No reservations matched your active search, status, type, source, or date filters."
                : "Reservations created online, offline, or as walk-ins will appear here."
            }
            action={
              hasActiveFilters && onClearFilters ? (
                <Button variant="secondary" size="sm" onClick={onClearFilters}>
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : null}

      {!loading && !error && bookings.length > 0 ? (
        <>
          {/* Desktop & Tablet Table */}
          <div className="ops-table-card ops-desktop-table-only">
            <div
              className="ops-table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Bookings overview table"
            >
              <table className="ops-table">
                <thead>
                  <tr>
                    <th scope="col">Reference</th>
                    <th scope="col">Customer</th>
                    <th scope="col">Room</th>
                    <th scope="col">Source</th>
                    <th scope="col">Type</th>
                    <th scope="col">Check-In</th>
                    <th scope="col">Check-Out</th>
                    <th scope="col">Booking Status</th>
                    <th scope="col" className="ops-cell-num">
                      Total Amount
                    </th>
                    {onSelectBooking ? (
                      <th scope="col" className="ops-cell-num">
                        Details
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {bookings.map((booking) => {
                    const customerSecondary = formatCustomerSecondary(booking);
                    const roomSecondary = formatRoomSecondary(booking);
                    const guestLabel = formatGuestCount(booking.guest_count);
                    const durationLabel = formatBookingDuration(
                      booking.booking_type,
                      booking.duration_units
                    );
                    const isSelected = selectedBookingId === booking.id;

                    return (
                      <tr key={booking.id}>
                        <th scope="row">
                          <div className="ops-cell-primary ops-cell-mono">
                            {booking.booking_reference}
                          </div>
                          {guestLabel ? (
                            <div className="ops-cell-secondary">{guestLabel}</div>
                          ) : null}
                        </th>
                        <td>
                          <div className="ops-cell-primary">{formatCustomerPrimary(booking)}</div>
                          {customerSecondary ? (
                            <div className="ops-cell-secondary">{customerSecondary}</div>
                          ) : null}
                        </td>
                        <td>
                          <div className="ops-cell-primary">{formatRoomPrimary(booking)}</div>
                          {roomSecondary ? (
                            <div className="ops-cell-secondary">{roomSecondary}</div>
                          ) : null}
                        </td>
                        <td>
                          <span
                            className={`badge ${getBookingSourceBadgeClass(booking.booking_source)}`}
                          >
                            {getBookingSourceLabel(booking.booking_source)}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`badge ${getBookingTypeBadgeClass(booking.booking_type)}`}
                          >
                            {getBookingTypeLabel(booking.booking_type)}
                          </span>
                          <div className="ops-cell-secondary">{durationLabel}</div>
                        </td>
                        <td>
                          <div className="ops-cell-primary">
                            {formatBookingDateTime(booking.check_in_at)}
                          </div>
                          {booking.actual_check_in_at ? (
                            <div className="ops-cell-secondary">
                              Actual: {formatBookingDateTime(booking.actual_check_in_at)}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <div className="ops-cell-primary">
                            {formatBookingDateTime(booking.check_out_at)}
                          </div>
                          {booking.actual_check_out_at ? (
                            <div className="ops-cell-secondary">
                              Actual: {formatBookingDateTime(booking.actual_check_out_at)}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <span className={`badge ${getBookingStatusBadgeClass(booking.status)}`}>
                            {getBookingStatusLabel(booking.status)}
                          </span>
                          {booking.status === "cancelled" ? (
                            <div className="ops-cell-secondary" style={{ marginTop: "4px", maxWidth: "240px" }}>
                              <div>
                                By{" "}
                                <strong>
                                  {getCancellationInitiatorLabel(
                                    resolveEffectiveCancellationInitiator(booking),
                                    booking.cancelled_by_user
                                  )}
                                </strong>
                                {booking.cancelled_at_ist || booking.cancelled_at
                                  ? ` · ${formatBookingDateTime(
                                      booking.cancelled_at_ist ?? booking.cancelled_at
                                    )}`
                                  : ""}
                              </div>
                              {booking.cancellation_reason ? (
                                <div title={booking.cancellation_reason}>
                                  {booking.cancellation_reason}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </td>
                        <td className="ops-cell-num">{formatOptionalInr(booking.total_amount)}</td>
                        {onSelectBooking ? (
                          <td className="ops-cell-num">
                            <Button
                              variant={isSelected ? "gold" : "secondary"}
                              size="sm"
                              aria-pressed={isSelected}
                              onClick={() => onSelectBooking(booking)}
                            >
                              {isSelected ? "Viewing" : "Details"}
                            </Button>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Card Fallback */}
          <div className="ops-mobile-list" role="list" aria-label="Booking overview cards">
            {bookings.map((booking) => {
              const customerSecondary = formatCustomerSecondary(booking);
              const roomSecondary = formatRoomSecondary(booking);
              const guestLabel = formatGuestCount(booking.guest_count);
              const durationLabel = formatBookingDuration(
                booking.booking_type,
                booking.duration_units
              );
              const isSelected = selectedBookingId === booking.id;

              return (
                <article key={booking.id} className="ops-mobile-row-card" role="listitem">
                  <div className="ops-mobile-row-header">
                    <div>
                      <div className="ops-cell-primary ops-cell-mono">
                        {booking.booking_reference}
                      </div>
                      <div className="ops-cell-secondary">
                        {formatCustomerPrimary(booking)}
                        {guestLabel ? ` · ${guestLabel}` : ""}
                      </div>
                    </div>

                    <div className="ops-inline-badges">
                      <span className={`badge ${getBookingStatusBadgeClass(booking.status)}`}>
                        {getBookingStatusLabel(booking.status)}
                      </span>
                      {onSelectBooking ? (
                        <Button
                          variant={isSelected ? "gold" : "secondary"}
                          size="sm"
                          aria-pressed={isSelected}
                          onClick={() => onSelectBooking(booking)}
                        >
                          {isSelected ? "Viewing" : "Details"}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {booking.status === "cancelled" ? (
                    <div className="ops-cell-secondary">
                      <strong>
                        {getCancellationInitiatorLabel(
                          resolveEffectiveCancellationInitiator(booking),
                          booking.cancelled_by_user
                        )}
                      </strong>
                      {booking.cancelled_at_ist || booking.cancelled_at
                        ? ` · ${formatBookingDateTime(
                            booking.cancelled_at_ist ?? booking.cancelled_at
                          )}`
                        : ""}
                      {booking.cancellation_reason ? ` — ${booking.cancellation_reason}` : ""}
                    </div>
                  ) : null}

                  <div className="ops-inline-badges">
                    <span className={`badge ${getBookingSourceBadgeClass(booking.booking_source)}`}>
                      {getBookingSourceLabel(booking.booking_source)}
                    </span>
                    <span className={`badge ${getBookingTypeBadgeClass(booking.booking_type)}`}>
                      {getBookingTypeLabel(booking.booking_type)}
                    </span>
                    <span className="ops-cell-secondary">{durationLabel}</span>
                  </div>

                  <div className="ops-mobile-meta-grid">
                    <div>
                      <span className="ops-cell-secondary">Room</span>
                      <div className="ops-cell-primary">{formatRoomPrimary(booking)}</div>
                      {roomSecondary ? (
                        <div className="ops-cell-secondary">{roomSecondary}</div>
                      ) : null}
                    </div>

                    <div>
                      <span className="ops-cell-secondary">Total Amount</span>
                      <div className="ops-cell-primary">
                        {formatOptionalInr(booking.total_amount)}
                      </div>
                      {customerSecondary ? (
                        <div className="ops-cell-secondary">{customerSecondary}</div>
                      ) : null}
                    </div>

                    <div>
                      <span className="ops-cell-secondary">Check-In</span>
                      <div className="ops-cell-primary">
                        {formatBookingDateTime(booking.check_in_at)}
                      </div>
                      {booking.actual_check_in_at ? (
                        <div className="ops-cell-secondary">
                          Actual: {formatBookingDateTime(booking.actual_check_in_at)}
                        </div>
                      ) : null}
                    </div>

                    <div>
                      <span className="ops-cell-secondary">Check-Out</span>
                      <div className="ops-cell-primary">
                        {formatBookingDateTime(booking.check_out_at)}
                      </div>
                      {booking.actual_check_out_at ? (
                        <div className="ops-cell-secondary">
                          Actual: {formatBookingDateTime(booking.actual_check_out_at)}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      ) : null}

      {!loading && !error && pagination && pagination.total > 0 ? (
        <nav className="ops-pagination" aria-label="Booking pagination">
          <div className="ops-pagination-meta">{formatPaginationSummary(pagination)}</div>

          <div className="ops-pagination-controls">
            <button
              type="button"
              className="ops-page-btn"
              disabled={!onPageChange || !pagination.has_prev || safeCurrentPage <= 1}
              onClick={() => onPageChange?.(safeCurrentPage - 1)}
              aria-label="Previous page"
            >
              <ChevronLeft size={15} aria-hidden="true" />
              Previous
            </button>

            {pageNumbers.map((pageNumber) => {
              const isCurrent = pageNumber === safeCurrentPage;
              return (
                <button
                  key={pageNumber}
                  type="button"
                  className={isCurrent ? "ops-page-btn ops-page-btn-active" : "ops-page-btn"}
                  disabled={!onPageChange}
                  aria-label={`Page ${pageNumber}`}
                  aria-current={isCurrent ? "page" : undefined}
                  onClick={() => {
                    if (!isCurrent) {
                      onPageChange?.(pageNumber);
                    }
                  }}
                >
                  {pageNumber}
                </button>
              );
            })}

            <button
              type="button"
              className="ops-page-btn"
              disabled={
                !onPageChange || !pagination.has_next || safeCurrentPage >= safeTotalPages
              }
              onClick={() => onPageChange?.(safeCurrentPage + 1)}
              aria-label="Next page"
            >
              Next
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          </div>
        </nav>
      ) : null}
    </section>
  );
}
