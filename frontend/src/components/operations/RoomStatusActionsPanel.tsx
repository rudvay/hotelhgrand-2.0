import { AlertTriangle, BedDouble, CheckCircle2, Sparkles, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { RoomStatus, StaffRoom } from "../../types/api";
import {
  canManuallyUpdateRoomStatus,
  doesRoomStatusTransitionRequireConfirmation,
  formatBookingDateTime,
  getAllowedManualRoomStatusTargets,
  getPrimaryRoomStatusAction,
  getRoomStatusLabel,
  type ManualRoomStatusTarget,
} from "../../utils/operations.ts";
import { Button } from "../common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../common/StateFeedback.tsx";

export type RoomStatusFilterValue = "all" | RoomStatus;

export interface PendingRoomStatusConfirmation {
  room: StaffRoom;
  targetStatus: ManualRoomStatusTarget;
}

export interface RoomStatusActionsPanelProps {
  rooms: readonly StaffRoom[];
  loading?: boolean;
  error?: string | null;
  busyRoomId?: number | null;
  onUpdateStatus: (
    roomId: number,
    status: ManualRoomStatusTarget,
    notes?: string | null
  ) => void | Promise<void>;
  onRetry?: () => void;
  successMessage?: string | null;
  errorMessage?: string | null;
  onDismissSuccess?: () => void;
  onDismissError?: () => void;
  initialFilter?: RoomStatusFilterValue;
  title?: string;
  subtitle?: string;
}

const ROOM_STATUS_FILTER_OPTIONS: readonly { value: RoomStatusFilterValue; label: string }[] = [
  { value: "all", label: "All Rooms" },
  { value: "available", label: "Available" },
  { value: "occupied", label: "Occupied" },
  { value: "cleaning", label: "Cleaning" },
  { value: "maintenance", label: "Maintenance" },
  { value: "out_of_service", label: "Out of Service" },
];

export function filterRoomsByOperationalStatus(
  rooms: readonly StaffRoom[],
  filter: RoomStatusFilterValue
): StaffRoom[] {
  if (filter === "all") {
    return [...rooms];
  }
  return rooms.filter((room) => room.status === filter);
}

function getRoomStatusBadgeClass(status: RoomStatus | string): string {
  switch (status) {
    case "available":
      return "badge-success";
    case "occupied":
      return "badge-navy";
    case "cleaning":
      return "badge-gold";
    case "maintenance":
      return "badge-warning";
    case "out_of_service":
      return "badge-danger";
    default:
      return "badge-neutral";
  }
}

function formatRoomFloor(floor: number | null | undefined): string {
  if (typeof floor !== "number" || !Number.isFinite(floor)) {
    return "—";
  }
  return `Floor ${floor}`;
}

function formatRoomCategory(room: StaffRoom): string {
  const name = room.category?.name?.trim();
  if (name) {
    return name;
  }
  return `Category #${room.category_id}`;
}

export interface RoomStatusActionsPanelViewProps extends RoomStatusActionsPanelProps {
  idPrefix?: string;
  activeFilter: RoomStatusFilterValue;
  onFilterChange: (next: RoomStatusFilterValue) => void;
  draftStatusByRoom: Readonly<Record<number, ManualRoomStatusTarget>>;
  onDraftStatusChange: (roomId: number, status: ManualRoomStatusTarget) => void;
  onRequestStatusTransition: (room: StaffRoom, targetStatus: ManualRoomStatusTarget) => void;
  pendingConfirmation: PendingRoomStatusConfirmation | null;
  confirmNotes: string;
  onConfirmNotesChange: (notes: string) => void;
  onConfirmTransition: () => void;
  onCancelConfirmation: () => void;
}

export function RoomStatusActionsPanelView({
  idPrefix = "ops-room-status",
  rooms,
  loading = false,
  error = null,
  busyRoomId = null,
  onUpdateStatus,
  onRetry,
  successMessage = null,
  errorMessage = null,
  onDismissSuccess,
  onDismissError,
  title = "Housekeeping & Room Status Actions",
  subtitle = "Update room operational status (available, cleaning, maintenance, out of service). Occupied status is managed automatically by guest check-in and check-out.",
  activeFilter,
  onFilterChange,
  draftStatusByRoom,
  onDraftStatusChange,
  onRequestStatusTransition,
  pendingConfirmation,
  confirmNotes,
  onConfirmNotesChange,
  onConfirmTransition,
  onCancelConfirmation,
}: RoomStatusActionsPanelViewProps) {
  const headingId = `${idPrefix}-heading`;
  const confirmHeadingId = `${idPrefix}-confirm-heading`;
  const confirmNotesId = `${idPrefix}-confirm-notes`;

  const statusCounts: Record<RoomStatusFilterValue, number> = {
    all: rooms.length,
    available: 0,
    occupied: 0,
    cleaning: 0,
    maintenance: 0,
    out_of_service: 0,
  };
  for (const room of rooms) {
    if (room.status in statusCounts) {
      statusCounts[room.status] += 1;
    }
  }

  const filteredRooms = filterRoomsByOperationalStatus(rooms, activeFilter);

  function resolveSelectedDraft(room: StaffRoom): ManualRoomStatusTarget | "" {
    const allowedTargets = getAllowedManualRoomStatusTargets(room);
    if (allowedTargets.length === 0) {
      return "";
    }
    const drafted = draftStatusByRoom[room.id];
    if (drafted && allowedTargets.includes(drafted)) {
      return drafted;
    }
    return allowedTargets[0];
  }

  return (
    <section className="ops-section-card" aria-labelledby={headingId}>
      <div className="ops-section-header">
        <div className="ops-section-title-group">
          <span className="eyebrow">Room Operations</span>
          <h2 id={headingId} style={{ fontSize: "1.25rem" }}>
            {title}
          </h2>
          <p className="ops-status-note">{subtitle}</p>
        </div>

        <div className="ops-inline-badges">
          <span className="badge badge-navy">
            {filteredRooms.length} of {rooms.length} room{rooms.length === 1 ? "" : "s"}
          </span>
        </div>
      </div>

      {successMessage ? (
        <div className="avail-banner avail-banner-success" role="status" aria-live="polite">
          <div className="override-card-top">
            <span className="avail-banner-title">
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>{successMessage}</span>
            </span>
            {onDismissSuccess ? (
              <button
                type="button"
                className="inline-link-btn"
                onClick={onDismissSuccess}
                aria-label="Dismiss success notification"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {errorMessage ? (
        <div className="avail-banner avail-banner-error" role="alert">
          <div className="override-card-top">
            <span className="avail-banner-title">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{errorMessage}</span>
            </span>
            {onDismissError ? (
              <button
                type="button"
                className="inline-link-btn"
                onClick={onDismissError}
                aria-label="Dismiss error notification"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div
        className="ops-inline-badges"
        role="group"
        aria-label="Filter rooms by operational status"
      >
        {ROOM_STATUS_FILTER_OPTIONS.map((option) => {
          const active = activeFilter === option.value;
          return (
            <button
              key={option.value}
              type="button"
              className={active ? "ops-page-btn ops-page-btn-active" : "ops-page-btn"}
              aria-pressed={active}
              onClick={() => onFilterChange(option.value)}
            >
              <span>{option.label}</span>
              <span>({statusCounts[option.value]})</span>
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="ops-state-slot">
          <LoadingState label="Loading rooms for status actions..." />
        </div>
      ) : null}

      {!loading && error ? (
        <div className="ops-state-slot">
          <ErrorState
            title="Unable to load rooms"
            message={error}
            onRetry={onRetry}
          />
        </div>
      ) : null}

      {!loading && !error && filteredRooms.length === 0 ? (
        <div className="ops-state-slot">
          <EmptyState
            icon={<BedDouble size={24} />}
            title={
              rooms.length === 0
                ? "No rooms available"
                : `No ${getRoomStatusLabel(activeFilter).toLowerCase()} rooms`
            }
            message={
              rooms.length === 0
                ? "No rooms were returned for the selected branch scope."
                : `No rooms in this scope currently have status "${getRoomStatusLabel(activeFilter)}".`
            }
            action={
              rooms.length > 0 && activeFilter !== "all" ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onFilterChange("all")}
                >
                  Show all rooms
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : null}

      {!loading && !error && filteredRooms.length > 0 ? (
        <>
          {/* Desktop & Tablet Table */}
          <div className="ops-table-card ops-desktop-table-only">
            <div
              className="ops-table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Room operational status actions table"
            >
              <table className="ops-table ops-table-compact">
                <thead>
                  <tr>
                    <th scope="col">Room</th>
                    <th scope="col">Category</th>
                    <th scope="col">Floor</th>
                    <th scope="col">Operational Status</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRooms.map((room) => {
                    const isBusy = busyRoomId === room.id;
                    const editable = canManuallyUpdateRoomStatus(room);
                    const primaryAction = getPrimaryRoomStatusAction(room);
                    const allowedTargets = getAllowedManualRoomStatusTargets(room);
                    const selectedDraft = resolveSelectedDraft(room);

                    return (
                      <tr key={room.id}>
                        <th scope="row">
                          <div className="ops-cell-primary">Room {room.room_number}</div>
                          {room.branch ? (
                            <div className="ops-cell-secondary">{room.branch.name}</div>
                          ) : null}
                          {!room.is_active ? (
                            <span className="badge badge-neutral" style={{ marginTop: "4px" }}>
                              Inactive
                            </span>
                          ) : null}
                        </th>
                        <td>
                          <div className="ops-cell-primary">{formatRoomCategory(room)}</div>
                          {room.notes ? (
                            <div className="ops-cell-secondary">Note: {room.notes}</div>
                          ) : null}
                        </td>
                        <td>{formatRoomFloor(room.floor)}</td>
                        <td>
                          <div className="ops-inline-badges">
                            <span className={`badge ${getRoomStatusBadgeClass(room.status)}`}>
                              {getRoomStatusLabel(room.status)}
                            </span>
                            {room.is_reserved ? (
                              <span className="badge badge-gold">Reserved Slot</span>
                            ) : null}
                          </div>
                          {room.next_confirmed_booking ? (
                            <div className="ops-cell-secondary" style={{ marginTop: "4px" }}>
                              Next: {room.next_confirmed_booking.booking_reference} ·{" "}
                              {formatBookingDateTime(room.next_confirmed_booking.check_in_at)}
                            </div>
                          ) : null}
                          {room.active_checked_in_booking ? (
                            <div className="ops-cell-secondary" style={{ marginTop: "4px" }}>
                              Checked in: {room.active_checked_in_booking.booking_reference}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          {editable && selectedDraft ? (
                            <div className="ops-inline-badges">
                              {primaryAction ? (
                                <Button
                                  variant="gold"
                                  size="sm"
                                  disabled={isBusy}
                                  onClick={() =>
                                    onUpdateStatus(room.id, primaryAction.targetStatus)
                                  }
                                >
                                  <Sparkles size={14} aria-hidden="true" />
                                  {isBusy ? "Updating..." : primaryAction.label}
                                </Button>
                              ) : null}

                              <select
                                className="select"
                                style={{ width: "auto", minHeight: "36px", padding: "6px 10px" }}
                                aria-label={`Select status for Room ${room.room_number}`}
                                value={selectedDraft}
                                disabled={isBusy}
                                onChange={(event) =>
                                  onDraftStatusChange(
                                    room.id,
                                    event.target.value as ManualRoomStatusTarget
                                  )
                                }
                              >
                                {allowedTargets.map((target) => (
                                  <option key={target} value={target}>
                                    {getRoomStatusLabel(target)}
                                  </option>
                                ))}
                              </select>

                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={isBusy}
                                onClick={() => onRequestStatusTransition(room, selectedDraft)}
                              >
                                {isBusy ? "Saving..." : "Apply"}
                              </Button>
                            </div>
                          ) : (
                            <span className="ops-cell-secondary">
                              Managed by check-in / check-out
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Card Fallback */}
          <div className="ops-mobile-list" role="list" aria-label="Room status action cards">
            {filteredRooms.map((room) => {
              const isBusy = busyRoomId === room.id;
              const editable = canManuallyUpdateRoomStatus(room);
              const primaryAction = getPrimaryRoomStatusAction(room);
              const allowedTargets = getAllowedManualRoomStatusTargets(room);
              const selectedDraft = resolveSelectedDraft(room);

              return (
                <article key={room.id} className="ops-mobile-row-card" role="listitem">
                  <div className="ops-mobile-row-header">
                    <div>
                      <div className="ops-cell-primary">Room {room.room_number}</div>
                      <div className="ops-cell-secondary">
                        {formatRoomCategory(room)} · {formatRoomFloor(room.floor)}
                      </div>
                    </div>

                    <div className="ops-inline-badges">
                      <span className={`badge ${getRoomStatusBadgeClass(room.status)}`}>
                        {getRoomStatusLabel(room.status)}
                      </span>
                      {room.is_reserved ? (
                        <span className="badge badge-gold">Reserved Slot</span>
                      ) : null}
                      {!room.is_active ? (
                        <span className="badge badge-neutral">Inactive</span>
                      ) : null}
                    </div>
                  </div>

                  {room.next_confirmed_booking ? (
                    <div className="ops-cell-secondary">
                      Next reserved: {room.next_confirmed_booking.booking_reference} ·{" "}
                      {formatBookingDateTime(room.next_confirmed_booking.check_in_at)}
                    </div>
                  ) : null}
                  {room.active_checked_in_booking ? (
                    <div className="ops-cell-secondary">
                      Active stay: {room.active_checked_in_booking.booking_reference}
                    </div>
                  ) : null}

                  {room.notes ? (
                    <div className="ops-cell-secondary">Note: {room.notes}</div>
                  ) : null}

                  {editable && selectedDraft ? (
                    <div className="ops-inline-badges">
                      {primaryAction ? (
                        <Button
                          variant="gold"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => onUpdateStatus(room.id, primaryAction.targetStatus)}
                        >
                          <Sparkles size={14} aria-hidden="true" />
                          {isBusy ? "Updating..." : primaryAction.label}
                        </Button>
                      ) : null}

                      <select
                        className="select"
                        style={{ width: "auto", minHeight: "36px", padding: "6px 10px" }}
                        aria-label={`Mobile status selector for Room ${room.room_number}`}
                        value={selectedDraft}
                        disabled={isBusy}
                        onChange={(event) =>
                          onDraftStatusChange(
                            room.id,
                            event.target.value as ManualRoomStatusTarget
                          )
                        }
                      >
                        {allowedTargets.map((target) => (
                          <option key={target} value={target}>
                            {getRoomStatusLabel(target)}
                          </option>
                        ))}
                      </select>

                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => onRequestStatusTransition(room, selectedDraft)}
                      >
                        {isBusy ? "Saving..." : "Apply"}
                      </Button>
                    </div>
                  ) : (
                    <span className="ops-cell-secondary">Managed by check-in / check-out</span>
                  )}
                </article>
              );
            })}
          </div>
        </>
      ) : null}

      {pendingConfirmation ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onCancelConfirmation();
            }
          }}
        >
          <div
            className="modal-dialog modal-dialog-md"
            role="dialog"
            aria-modal="true"
            aria-labelledby={confirmHeadingId}
          >
            <div className="modal-header">
              <div>
                <span className="eyebrow">Confirm Operational Status</span>
                <h3 id={confirmHeadingId} style={{ marginTop: "4px" }}>
                  Mark Room {pendingConfirmation.room.room_number} as{" "}
                  {getRoomStatusLabel(pendingConfirmation.targetStatus)}?
                </h3>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={onCancelConfirmation}
                aria-label="Cancel status confirmation"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-body">
              <div className="avail-banner avail-banner-warning">
                <div className="avail-banner-title">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>This removes the room from sellable inventory</span>
                </div>
                <p>
                  Setting Room {pendingConfirmation.room.room_number} to{" "}
                  {getRoomStatusLabel(pendingConfirmation.targetStatus)} prevents new bookings
                  and check-ins, and is blocked if active checked-in or upcoming confirmed bookings
                  exist.
                </p>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor={confirmNotesId}>
                  Optional Staff Notes (leave blank to preserve existing notes)
                </label>
                <textarea
                  id={confirmNotesId}
                  className="input textarea"
                  rows={2}
                  placeholder="Reason for maintenance or out-of-service status..."
                  value={confirmNotes}
                  onChange={(event) => onConfirmNotesChange(event.target.value)}
                />
              </div>

              <div className="modal-footer">
                <Button variant="ghost" onClick={onCancelConfirmation}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  disabled={busyRoomId === pendingConfirmation.room.id}
                  onClick={onConfirmTransition}
                >
                  Confirm {getRoomStatusLabel(pendingConfirmation.targetStatus)}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function RoomStatusActionsPanel(props: RoomStatusActionsPanelProps) {
  const idPrefix = useId();
  const [activeFilter, setActiveFilter] = useState<RoomStatusFilterValue>(
    props.initialFilter ?? "all"
  );
  const [draftStatusByRoom, setDraftStatusByRoom] = useState<
    Record<number, ManualRoomStatusTarget>
  >({});
  const [pendingConfirmation, setPendingConfirmation] =
    useState<PendingRoomStatusConfirmation | null>(null);
  const [confirmNotes, setConfirmNotes] = useState<string>("");

  useEffect(() => {
    if (!pendingConfirmation) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPendingConfirmation(null);
        setConfirmNotes("");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [pendingConfirmation]);

  function handleDraftStatusChange(roomId: number, status: ManualRoomStatusTarget) {
    setDraftStatusByRoom((prev) => ({ ...prev, [roomId]: status }));
  }

  function handleRequestStatusTransition(
    room: StaffRoom,
    targetStatus: ManualRoomStatusTarget
  ) {
    if (doesRoomStatusTransitionRequireConfirmation(targetStatus)) {
      setPendingConfirmation({ room, targetStatus });
      setConfirmNotes("");
      return;
    }
    void props.onUpdateStatus(room.id, targetStatus);
  }

  function handleConfirmTransition() {
    if (!pendingConfirmation) {
      return;
    }
    const { room, targetStatus } = pendingConfirmation;
    const trimmedNotes = confirmNotes.trim();
    setPendingConfirmation(null);
    setConfirmNotes("");
    if (trimmedNotes) {
      void props.onUpdateStatus(room.id, targetStatus, trimmedNotes);
    } else {
      void props.onUpdateStatus(room.id, targetStatus);
    }
  }

  function handleCancelConfirmation() {
    setPendingConfirmation(null);
    setConfirmNotes("");
  }

  return (
    <RoomStatusActionsPanelView
      {...props}
      idPrefix={idPrefix}
      activeFilter={activeFilter}
      onFilterChange={setActiveFilter}
      draftStatusByRoom={draftStatusByRoom}
      onDraftStatusChange={handleDraftStatusChange}
      onRequestStatusTransition={handleRequestStatusTransition}
      pendingConfirmation={pendingConfirmation}
      confirmNotes={confirmNotes}
      onConfirmNotesChange={setConfirmNotes}
      onConfirmTransition={handleConfirmTransition}
      onCancelConfirmation={handleCancelConfirmation}
    />
  );
}
