import { ArrowRight, Clock, Layers, MapPin, Snowflake, Users, Wind } from "lucide-react";
import { useLocation } from "react-router-dom";
import type { PublicRoom } from "../../types/api";
import { getConfiguredRateForBookingType } from "../../utils/availability";
import { formatInr } from "../../utils/format";
import { ButtonLink } from "./Button";
import { Card, CardBody } from "./Card";

export function RoomCard({ room }: { room: PublicRoom }) {
  const location = useLocation();
  const category = room.category;
  const branch = room.branch;
  const backTo = `${location.pathname}${location.search}`;

  const effectiveHourly = getConfiguredRateForBookingType(room, "hourly");
  const effectiveFullDay = getConfiguredRateForBookingType(room, "full_day");
  const effectiveMaxOccupancy = room.effective_max_occupancy ?? category?.max_occupancy ?? null;
  const effectiveMinHours = room.effective_min_booking_hours ?? category?.min_booking_hours ?? null;
  const amenities = room.amenities ?? [];
  const visibleAmenities = amenities.slice(0, 3);
  const extraAmenitiesCount = Math.max(0, amenities.length - visibleAmenities.length);

  return (
    <Card interactive>
      <CardBody className="room-card-body">
        <div className="room-card-header">
          <div className="room-card-top">
            <div className="detail-badges-row">
              {category ? <span className="badge badge-gold">{category.name}</span> : null}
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
            </div>
            {room.floor !== null ? (
              <span className="badge badge-navy">
                <Layers size={12} aria-hidden="true" />
                Floor {room.floor}
              </span>
            ) : null}
          </div>
          <h3>Room {room.room_number}</h3>
        </div>

        <div className="room-card-divider" aria-hidden="true" />

        {branch ? (
          <div className="meta-item">
            <MapPin size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
            <span>
              {branch.name} &middot; {branch.city}
            </span>
          </div>
        ) : null}

        {category?.description ? <p className="room-card-desc">{category.description}</p> : null}

        {visibleAmenities.length > 0 ? (
          <div className="amenities-list" aria-label="Key room amenities">
            {visibleAmenities.map((item) => (
              <span key={item} className="amenity-chip">
                {item}
              </span>
            ))}
            {extraAmenitiesCount > 0 ? (
              <span className="amenity-chip amenity-chip-more">+{extraAmenitiesCount} more</span>
            ) : null}
          </div>
        ) : null}

        {(effectiveMaxOccupancy !== null || effectiveMinHours !== null) ? (
          <div className="room-specs-row">
            {effectiveMaxOccupancy !== null ? (
              <span className="room-spec-item">
                <Users size={15} aria-hidden="true" />
                Up to {effectiveMaxOccupancy} guest{effectiveMaxOccupancy === 1 ? "" : "s"}
              </span>
            ) : null}
            {effectiveMinHours !== null ? (
              <span className="room-spec-item">
                <Clock size={15} aria-hidden="true" />
                Min {effectiveMinHours} hr{effectiveMinHours === 1 ? "" : "s"}
              </span>
            ) : null}
          </div>
        ) : null}

        {effectiveHourly === null && effectiveFullDay === null ? (
          <div className="pricing-tile">
            <div className="field-label">Rates</div>
            <div className="rate-subtext">Price not configured</div>
          </div>
        ) : (
          <div className="pricing-grid">
            <div className="pricing-tile">
              <div className="field-label">Hourly rate</div>
              <div className="room-rate-value">
                {effectiveHourly !== null ? (
                  <>
                    {formatInr(effectiveHourly)} <span className="room-rate-unit">/ hr</span>
                  </>
                ) : (
                  <span className="rate-subtext">Price not configured</span>
                )}
              </div>
            </div>
            <div className="pricing-tile">
              <div className="field-label">Full-day rate</div>
              <div className="room-rate-value">
                {effectiveFullDay !== null ? (
                  <>
                    {formatInr(effectiveFullDay)} <span className="room-rate-unit">/ day</span>
                  </>
                ) : (
                  <span className="rate-subtext">Price not configured</span>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="room-card-footer">
          <span className="rate-subtext">
            {branch ? branch.city : "Active room"}
          </span>
          <ButtonLink
            to={`/rooms/${room.id}`}
            state={{ backTo }}
            variant="primary"
            size="sm"
            aria-label={`View details for room ${room.room_number}`}
          >
            View room details
            <ArrowRight size={15} aria-hidden="true" />
          </ButtonLink>
        </div>
      </CardBody>
    </Card>
  );
}
