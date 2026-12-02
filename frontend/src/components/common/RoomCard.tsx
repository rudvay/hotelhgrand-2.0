import { ArrowRight, Clock, Layers, MapPin, Users } from "lucide-react";
import { useLocation } from "react-router-dom";
import type { PublicRoom } from "../../types/api";
import { formatInr } from "../../utils/format";
import { ButtonLink } from "./Button";
import { Card, CardBody } from "./Card";

export function RoomCard({ room }: { room: PublicRoom }) {
  const location = useLocation();
  const category = room.category;
  const branch = room.branch;
  const backTo = `${location.pathname}${location.search}`;

  return (
    <Card interactive>
      <CardBody className="room-card-body">
        <div className="room-card-header">
          <div className="room-card-top">
            {category ? <span className="badge badge-gold">{category.name}</span> : <span />}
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

        {category ? (
          <>
            <div className="room-specs-row">
              <span className="room-spec-item">
                <Users size={15} aria-hidden="true" />
                Up to {category.max_occupancy} guest{category.max_occupancy === 1 ? "" : "s"}
              </span>
              <span className="room-spec-item">
                <Clock size={15} aria-hidden="true" />
                Min {category.min_booking_hours} hr{category.min_booking_hours === 1 ? "" : "s"}
              </span>
            </div>

            <div className="pricing-grid">
              <div className="pricing-tile">
                <div className="field-label">Hourly rate</div>
                <div className="room-rate-value">
                  {formatInr(category.base_hourly_rate)}{" "}
                  <span className="room-rate-unit">/ hr</span>
                </div>
              </div>
              <div className="pricing-tile">
                <div className="field-label">Full-day rate</div>
                <div className="room-rate-value">
                  {formatInr(category.base_full_day_rate)}{" "}
                  <span className="room-rate-unit">/ day</span>
                </div>
              </div>
            </div>
          </>
        ) : null}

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
