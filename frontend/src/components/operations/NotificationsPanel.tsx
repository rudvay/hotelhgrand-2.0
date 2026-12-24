import { AlertTriangle, Bell, CheckCheck, RefreshCw } from "lucide-react";
import type { DashboardNotificationRecord, DashboardNotificationType } from "../../types/api";
import {
  formatBookingDateTime,
  formatNotificationTypeLabel,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";

const NOTIFICATION_TYPE_OPTIONS: Array<{ value: "" | DashboardNotificationType; label: string }> = [
  { value: "", label: "All Alert Types" },
  { value: "guest_booking_confirmed", label: "Online Booking" },
  { value: "booking_created", label: "New Desk Booking" },
  { value: "booking_cancelled", label: "Booking Cancelled" },
  { value: "booking_checked_in", label: "Guest Checked In" },
  { value: "booking_checked_out", label: "Guest Checked Out" },
  { value: "payment_succeeded", label: "Payment Succeeded" },
  { value: "payment_failed", label: "Payment Failed" },
  { value: "room_unavailable", label: "Room Unavailable" },
  { value: "maintenance_reported", label: "Maintenance Reported" },
  { value: "late_payment_after_cancellation", label: "Late Payment Review" },
];

export interface NotificationsPanelProps {
  notifications: readonly DashboardNotificationRecord[];
  unreadCount: number;
  unreadOnly: boolean;
  notificationTypeFilter?: DashboardNotificationType | "";
  loading?: boolean;
  error?: string | null;
  busyNotificationId?: number | null;
  markingAllRead?: boolean;
  inspectingBookingId?: number | null;
  inspectError?: string | null;
  onDismissInspectError?: () => void;
  onToggleUnreadOnly: (unreadOnly: boolean) => void;
  onNotificationTypeChange?: (type: DashboardNotificationType | "") => void;
  onRefresh: () => void;
  onMarkRead: (notification: DashboardNotificationRecord) => void;
  onMarkAllRead?: () => void;
  onInspectBooking?: (bookingId: number) => void;
}

export function NotificationsPanel({
  notifications,
  unreadCount,
  unreadOnly,
  notificationTypeFilter = "",
  loading = false,
  error = null,
  busyNotificationId = null,
  markingAllRead = false,
  inspectingBookingId = null,
  inspectError = null,
  onDismissInspectError,
  onToggleUnreadOnly,
  onNotificationTypeChange,
  onRefresh,
  onMarkRead,
  onMarkAllRead,
  onInspectBooking,
}: NotificationsPanelProps) {
  return (
    <section className="ops-section-card" aria-labelledby="ops-notifications-heading">
      <div className="ops-section-header">
        <div className="ops-section-title-group">
          <span className="eyebrow">Operations Alerts</span>
          <div className="ops-inline-badges">
            <h2 id="ops-notifications-heading" style={{ fontSize: "1.25rem" }}>
              Manager Notifications
            </h2>
            <span className={`badge ${unreadCount > 0 ? "badge-warning" : "badge-neutral"}`}>
              {unreadCount} unread
            </span>
          </div>
          <p className="ops-status-note">
            Branch alerts for new bookings, cancellations, check-ins, check-outs, payments, and room status updates.
          </p>
        </div>

        <div className="ops-inline-badges">
          {onNotificationTypeChange ? (
            <select
              className="select"
              value={notificationTypeFilter}
              onChange={(e) =>
                onNotificationTypeChange(e.target.value as DashboardNotificationType | "")
              }
              aria-label="Filter notifications by alert type"
              style={{ minWidth: "170px", minHeight: "36px", padding: "6px 10px" }}
            >
              {NOTIFICATION_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value || "all"} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          ) : null}
          <Button
            variant={unreadOnly ? "primary" : "secondary"}
            size="sm"
            onClick={() => onToggleUnreadOnly(!unreadOnly)}
          >
            {unreadOnly ? "Showing Unread" : "All Notifications"}
          </Button>
          {onMarkAllRead && unreadCount > 0 ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={markingAllRead}
              onClick={onMarkAllRead}
            >
              <CheckCheck size={14} aria-hidden="true" />
              {markingAllRead ? "Marking All..." : "Mark All Read"}
            </Button>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            onClick={onRefresh}
            disabled={loading}
            aria-label="Refresh notifications"
          >
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {inspectError ? (
        <div
          className="avail-banner avail-banner-error"
          role="alert"
          style={{ marginBottom: "var(--space-3)" }}
        >
          <div className="override-card-top">
            <span className="avail-banner-title">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{inspectError}</span>
            </span>
            {onDismissInspectError ? (
              <button
                type="button"
                className="inline-link-btn"
                onClick={onDismissInspectError}
                aria-label="Dismiss booking inspection error"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {loading && notifications.length === 0 ? (
        <div className="ops-state-slot">
          <LoadingState label="Loading manager notifications..." />
        </div>
      ) : error && notifications.length === 0 ? (
        <div className="ops-state-slot">
          <ErrorState
            title="Unable to load notifications"
            message={error}
            onRetry={onRefresh}
          />
        </div>
      ) : notifications.length === 0 ? (
        <div className="ops-state-slot">
          <EmptyState
            icon={<Bell size={22} />}
            title={unreadOnly ? "No unread notifications" : "No notifications yet"}
            message={
              unreadOnly
                ? "All current branch alerts have been reviewed."
                : "New booking, payment, and room alerts will appear here."
            }
          />
        </div>
      ) : (
        <div className="ops-dashboard-stack" style={{ gap: "var(--space-3)" }}>
          {notifications.map((item) => {
            const busy = busyNotificationId === item.id;
            const bookingId = item.booking_id;
            return (
              <article
                key={item.id}
                className="booking-review-item"
                style={{
                  borderLeft: item.is_read ? "3px solid var(--color-border)" : "3px solid var(--color-gold)",
                  paddingLeft: "var(--space-3)",
                }}
              >
                <div className="ops-section-header" style={{ marginBottom: "var(--space-1)" }}>
                  <div className="ops-inline-badges">
                    <span className={`badge ${item.is_read ? "badge-neutral" : "badge-gold"}`}>
                      {formatNotificationTypeLabel(item.notification_type)}
                    </span>
                    {item.branch ? (
                      <span className="badge badge-navy">
                        {item.branch.name} ({item.branch.code})
                      </span>
                    ) : null}
                    {item.room && !item.booking ? (
                      <span className="badge badge-neutral">
                        Room {item.room.room_number}
                      </span>
                    ) : null}
                    {!item.is_read ? (
                      <span className="badge badge-warning">Unread</span>
                    ) : null}
                  </div>
                  <span className="ops-cell-secondary">
                    {formatBookingDateTime(item.created_at)}
                  </span>
                </div>

                <strong>{item.title}</strong>
                <p style={{ margin: "4px 0 8px", fontSize: "0.9375rem" }}>{item.message}</p>

                <div className="ops-inline-badges">
                  {item.booking?.booking_reference ? (
                    <span className="ops-cell-secondary">
                      Ref: <strong>{item.booking.booking_reference}</strong>
                      {item.booking.room_number ? ` · Room ${item.booking.room_number}` : ""}
                    </span>
                  ) : null}
                  {onInspectBooking && bookingId !== null ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={inspectingBookingId === bookingId}
                      onClick={() => onInspectBooking(bookingId)}
                    >
                      {inspectingBookingId === bookingId ? "Opening..." : "Inspect Booking"}
                    </Button>
                  ) : null}
                  {!item.is_read ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => onMarkRead(item)}
                    >
                      <CheckCheck size={14} aria-hidden="true" />
                      {busy ? "Marking..." : "Mark as Read"}
                    </Button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
