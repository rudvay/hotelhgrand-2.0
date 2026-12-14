import { AlertTriangle, CalendarCheck2, Clock, DoorClosed, LogIn } from "lucide-react";
import type { StaffBooking } from "../../types/api";
import {
  canCancelBooking,
  canCheckInBooking,
  canCheckOutBooking,
  canConfirmBooking,
  canMarkNoShowBooking,
  formatBookingDateTime,
  getBookingStatusBadgeClass,
  getBookingStatusLabel,
  partitionOperationalQueues,
  type OperationalQueueItem,
  type OperationalQueueTab,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";
import type { BookingLifecycleActionKind } from "./BookingLifecycleActions.tsx";

export interface OperationalQueuesSectionProps {
  bookings: readonly StaffBooking[];
  activeTab: OperationalQueueTab;
  loading?: boolean;
  error?: string | null;
  busyBookingId?: number | null;
  busyAction?: BookingLifecycleActionKind | null;
  referenceDate?: Date;
  onTabChange: (tab: OperationalQueueTab) => void;
  onRetry: () => void;
  onSelectBooking: (booking: StaffBooking) => void;
  onConfirmBooking: (booking: StaffBooking) => void;
  onCheckInBooking: (booking: StaffBooking) => void;
  onCheckOutBooking: (booking: StaffBooking) => void;
  onCancelBooking: (booking: StaffBooking) => void;
  onMarkNoShow: (booking: StaffBooking) => void;
}

function QueueBadgeIcon(tab: OperationalQueueTab) {
  switch (tab) {
    case "arrivals":
      return <LogIn size={15} aria-hidden="true" />;
    case "departures":
      return <DoorClosed size={15} aria-hidden="true" />;
    case "pending":
      return <Clock size={15} aria-hidden="true" />;
    case "no_show":
      return <AlertTriangle size={15} aria-hidden="true" />;
  }
}

export function OperationalQueuesSection({
  bookings,
  activeTab,
  loading = false,
  error = null,
  busyBookingId = null,
  busyAction = null,
  referenceDate,
  onTabChange,
  onRetry,
  onSelectBooking,
  onConfirmBooking,
  onCheckInBooking,
  onCheckOutBooking,
  onCancelBooking,
  onMarkNoShow,
}: OperationalQueuesSectionProps) {
  const queues = partitionOperationalQueues(bookings, referenceDate);

  const tabs: Array<{ key: OperationalQueueTab; label: string; items: OperationalQueueItem[] }> = [
    { key: "arrivals", label: "Arrivals & Upcoming", items: queues.arrivals },
    { key: "departures", label: "Departures & Overdue", items: queues.departures },
    { key: "pending", label: "Pending Queue", items: queues.pending },
    { key: "no_show", label: "No-Show Queue", items: queues.noShow },
  ];

  const currentItems = tabs.find((t) => t.key === activeTab)?.items ?? [];

  return (
    <section className="ops-section-card" aria-labelledby="ops-queues-heading">
      <div className="ops-section-header">
        <div className="ops-section-title-group">
          <span className="eyebrow">Front-Desk Queues ({queues.todayDateKey} IST)</span>
          <h2 id="ops-queues-heading" style={{ fontSize: "1.25rem" }}>
            Arrivals, Departures &amp; Action Queues
          </h2>
          <p className="ops-status-note">
            Actionable arrivals, due/overdue departures, pending approvals, and no-show reviews.
            Stay-duration changes and extensions remain offline branch procedures.
          </p>
        </div>
      </div>

      <div className="ops-inline-badges" role="tablist" aria-label="Operational queues">
        {tabs.map((tab) => {
          const isActive = tab.key === activeTab;
          return (
            <Button
              key={tab.key}
              variant={isActive ? "primary" : "secondary"}
              size="sm"
              role="tab"
              aria-selected={isActive}
              onClick={() => onTabChange(tab.key)}
            >
              {QueueBadgeIcon(tab.key)}
              <span>{tab.label}</span>
              <span className={`badge ${tab.items.length > 0 ? "badge-gold" : "badge-neutral"}`}>
                {tab.items.length}
              </span>
            </Button>
          );
        })}
      </div>

      {loading && bookings.length === 0 ? (
        <div className="ops-state-slot">
          <LoadingState label="Loading operational queues..." />
        </div>
      ) : error && bookings.length === 0 ? (
        <div className="ops-state-slot">
          <ErrorState title="Unable to load operational queues" message={error} onRetry={onRetry} />
        </div>
      ) : currentItems.length === 0 ? (
        <div className="ops-state-slot">
          <EmptyState
            icon={<CalendarCheck2 size={22} />}
            title="Queue is clear"
            message="No bookings currently match this operational queue."
          />
        </div>
      ) : (
        <div className="ops-table-card" style={{ marginTop: "var(--space-3)" }}>
          <div className="ops-table-wrap" tabIndex={0} role="region" aria-label="Operational queue items">
            <table className="ops-table ops-table-compact">
              <thead>
                <tr>
                  <th scope="col">Reference</th>
                  <th scope="col">Guest &amp; Room</th>
                  <th scope="col">Schedule (IST)</th>
                  <th scope="col">Status &amp; Queue Flags</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {currentItems.map(({ booking, isTodayArrival, isOverdueDeparture, isEligibleNoShow }) => {
                  const isBusy = busyBookingId === booking.id;
                  return (
                  <tr key={booking.id}>
                    <th scope="row" style={{ fontWeight: 500 }}>
                      <div className="ops-cell-primary">{booking.booking_reference}</div>
                      <div className="ops-cell-secondary">Branch #{booking.branch_id}</div>
                    </th>
                    <td>
                      <div className="ops-cell-primary">
                        {booking.customer?.full_name ?? "Guest"}
                      </div>
                      <div className="ops-cell-secondary">
                        Room {booking.room?.room_number ?? `#${booking.room_id}`} · {booking.guest_count} guest
                        {booking.guest_count === 1 ? "" : "s"}
                      </div>
                    </td>
                    <td>
                      <div className="ops-cell-primary">
                        In: {formatBookingDateTime(booking.check_in_at)}
                      </div>
                      <div className="ops-cell-secondary">
                        Out: {formatBookingDateTime(booking.check_out_at)}
                      </div>
                    </td>
                    <td>
                      <div className="ops-inline-badges">
                        <span className={`badge ${getBookingStatusBadgeClass(booking.status)}`}>
                          {getBookingStatusLabel(booking.status)}
                        </span>
                        {isTodayArrival ? <span className="badge badge-gold">Today</span> : null}
                        {isOverdueDeparture ? (
                          <span className="badge badge-danger">Overdue Check-out</span>
                        ) : null}
                        {isEligibleNoShow ? (
                          <span className="badge badge-warning">Past Check-in</span>
                        ) : null}
                      </div>
                    </td>
                    <td>
                      <div className="ops-inline-badges">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onSelectBooking(booking)}
                        >
                          Inspect
                        </Button>
                        {canConfirmBooking(booking) ? (
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => onConfirmBooking(booking)}
                          >
                            {isBusy && busyAction === "confirm" ? "Confirming..." : "Confirm"}
                          </Button>
                        ) : null}
                        {canCheckInBooking(booking) ? (
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => onCheckInBooking(booking)}
                          >
                            {isBusy && busyAction === "check_in" ? "Checking in..." : "Check In"}
                          </Button>
                        ) : null}
                        {canCheckOutBooking(booking) ? (
                          <Button
                            variant="gold"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => onCheckOutBooking(booking)}
                          >
                            {isBusy && busyAction === "check_out" ? "Checking out..." : "Check Out"}
                          </Button>
                        ) : null}
                        {canMarkNoShowBooking(booking) ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => onMarkNoShow(booking)}
                          >
                            {isBusy && busyAction === "no_show" ? "Updating..." : "No-Show"}
                          </Button>
                        ) : null}
                        {canCancelBooking(booking) ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            className="ops-btn-danger-outline"
                            disabled={isBusy}
                            onClick={() => onCancelBooking(booking)}
                          >
                            {isBusy && busyAction === "cancel" ? "Cancelling..." : "Cancel"}
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
