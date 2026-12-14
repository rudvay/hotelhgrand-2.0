import { Check, Clock, Edit3, Layers, MapPin, Snowflake, Users, Wind, X } from "lucide-react";
import { useEffect } from "react";
import type { StaffRoom } from "../../types/api";
import { formatOptionalInr } from "../../utils/format";
import { formatRuleSourceLabel } from "../../utils/roomForm";
import { Button } from "../common/Button";

interface RoomDetailModalProps {
  room: StaffRoom | null;
  onClose: () => void;
  onEdit: (room: StaffRoom) => void;
}

function statusBadgeClass(status: StaffRoom["status"]): string {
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
  }
}

function statusLabel(status: StaffRoom["status"]): string {
  switch (status) {
    case "available":
      return "Available";
    case "occupied":
      return "Occupied";
    case "cleaning":
      return "Cleaning";
    case "maintenance":
      return "Maintenance";
    case "out_of_service":
      return "Out of Service";
  }
}

export function RoomDetailModal({ room, onClose, onEdit }: RoomDetailModalProps) {
  useEffect(() => {
    if (!room) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [room, onClose]);

  if (!room) {
    return null;
  }

  const categoryName = room.category?.name;
  const hourly = room.effective_hourly_rate ?? room.category?.base_hourly_rate ?? null;
  const fullDay = room.effective_full_day_rate ?? room.category?.base_full_day_rate ?? null;
  const minHours = room.effective_min_booking_hours ?? room.category?.min_booking_hours ?? 1;
  const maxOcc = room.effective_max_occupancy ?? room.category?.max_occupancy ?? 1;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="modal-dialog modal-dialog-lg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="room-detail-modal-title"
      >
        <div className="modal-header">
          <div>
            <div className="detail-badges-row" style={{ marginBottom: "8px" }}>
              {categoryName ? <span className="badge badge-gold">{categoryName}</span> : null}
              <span className={`badge ${room.is_ac ? "badge-ac" : "badge-non-ac"}`}>
                {room.is_ac ? (
                  <>
                    <Snowflake size={12} aria-hidden="true" />
                    AC
                  </>
                ) : (
                  <>
                    <Wind size={12} aria-hidden="true" />
                    Non-AC
                  </>
                )}
              </span>
              <span className={`badge ${statusBadgeClass(room.status)}`}>
                {statusLabel(room.status)}
              </span>
              <span className={`badge ${room.is_active ? "badge-success" : "badge-danger"}`}>
                {room.is_active ? "Active" : "Inactive"}
              </span>
            </div>
            <h2 id="room-detail-modal-title" style={{ fontSize: "1.5rem" }}>
              Room {room.room_number}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close room details"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="modal-body">
          <div className="detail-specs-row" style={{ borderTop: "none", paddingTop: 0 }}>
            {room.branch ? (
              <span className="meta-item">
                <MapPin size={16} aria-hidden="true" />
                {room.branch.name} ({room.branch.code}) &middot; {room.branch.city}
              </span>
            ) : null}
            {room.floor !== null ? (
              <span className="meta-item">
                <Layers size={16} aria-hidden="true" />
                Floor {room.floor}
              </span>
            ) : null}
          </div>

          {room.category?.description ? <p>{room.category.description}</p> : null}

          <div className="pricing-grid">
            <div className="pricing-tile">
              <div className="override-card-top">
                <span className="field-label">Hourly Rate</span>
                <span
                  className={`badge ${
                    room.hourly_rate !== null
                      ? "badge-gold"
                      : hourly !== null
                        ? "badge-navy"
                        : "badge-neutral"
                  }`}
                >
                  {room.hourly_rate !== null ? "Custom" : hourly !== null ? "Inherited" : "Not set"}
                </span>
              </div>
              <div className="price-figure">{formatOptionalInr(hourly, "Price not configured")}</div>
              <div className="rate-subtext">
                {hourly === null
                  ? "No hourly rate configured"
                  : formatRuleSourceLabel(room.hourly_rate, categoryName, "Custom room rate")}
              </div>
              {room.hourly_rate !== null && room.category ? (
                <div className="field-hint" style={{ marginTop: "4px" }}>
                  Category default: {formatOptionalInr(room.category.base_hourly_rate, "Not set")}
                </div>
              ) : null}
            </div>

            <div className="pricing-tile">
              <div className="override-card-top">
                <span className="field-label">Full-Day Rate</span>
                <span
                  className={`badge ${
                    room.full_day_rate !== null
                      ? "badge-gold"
                      : fullDay !== null
                        ? "badge-navy"
                        : "badge-neutral"
                  }`}
                >
                  {room.full_day_rate !== null
                    ? "Custom"
                    : fullDay !== null
                      ? "Inherited"
                      : "Not set"}
                </span>
              </div>
              <div className="price-figure">{formatOptionalInr(fullDay, "Price not configured")}</div>
              <div className="rate-subtext">
                {fullDay === null
                  ? "No full-day rate configured"
                  : formatRuleSourceLabel(room.full_day_rate, categoryName, "Custom room rate")}
              </div>
              {room.full_day_rate !== null && room.category ? (
                <div className="field-hint" style={{ marginTop: "4px" }}>
                  Category default:{" "}
                  {formatOptionalInr(room.category.base_full_day_rate, "Not set")}
                </div>
              ) : null}
            </div>

            <div className="pricing-tile">
              <div className="override-card-top">
                <span className="field-label">Min Hourly Stay</span>
                <span
                  className={`badge ${room.min_booking_hours !== null ? "badge-gold" : "badge-navy"}`}
                >
                  {room.min_booking_hours !== null ? "Custom" : "Inherited"}
                </span>
              </div>
              <div className="price-figure" style={{ fontSize: "1.25rem" }}>
                <Clock size={16} aria-hidden="true" style={{ marginRight: "6px" }} />
                {minHours} hr{minHours === 1 ? "" : "s"}
              </div>
              <div className="rate-subtext">
                {formatRuleSourceLabel(room.min_booking_hours, categoryName, "Custom room rule")}
              </div>
            </div>

            <div className="pricing-tile">
              <div className="override-card-top">
                <span className="field-label">Max Occupancy</span>
                <span
                  className={`badge ${room.max_occupancy !== null ? "badge-gold" : "badge-navy"}`}
                >
                  {room.max_occupancy !== null ? "Custom" : "Inherited"}
                </span>
              </div>
              <div className="price-figure" style={{ fontSize: "1.25rem" }}>
                <Users size={16} aria-hidden="true" style={{ marginRight: "6px" }} />
                {maxOcc} guest{maxOcc === 1 ? "" : "s"}
              </div>
              <div className="rate-subtext">
                {formatRuleSourceLabel(room.max_occupancy, categoryName, "Custom room rule")}
              </div>
            </div>
          </div>

          <div className="field-group">
            <span className="field-label">Facilities &amp; Amenities</span>
            {room.amenities.length > 0 ? (
              <div className="amenities-list">
                {room.amenities.map((item) => (
                  <span key={item} className="amenity-chip">
                    <Check size={13} aria-hidden="true" />
                    {item}
                  </span>
                ))}
              </div>
            ) : (
              <p className="field-hint">No specific amenities listed for this room.</p>
            )}
          </div>

          {room.notes ? (
            <div className="field-group">
              <span className="field-label">Internal Staff Notes</span>
              <p style={{ fontSize: "0.9375rem" }}>{room.notes}</p>
            </div>
          ) : null}

          <div className="modal-footer">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                onClose();
                onEdit(room);
              }}
            >
              <Edit3 size={15} aria-hidden="true" />
              Edit Room
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
