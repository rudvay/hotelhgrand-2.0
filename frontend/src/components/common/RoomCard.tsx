import { ArrowRight, Clock, Layers, MapPin, Users } from "lucide-react";
import type { PublicRoom } from "../../types/api";
import { ButtonLink } from "./Button";
import { Card, CardBody } from "./Card";

function formatInr(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(amount);
}

export function RoomCard({ room }: { room: PublicRoom }) {
  const category = room.category;
  const branch = room.branch;

  return (
    <Card interactive>
      <CardBody style={{ display: "flex", flexDirection: "column", gap: "16px", height: "100%" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px" }}>
          <div>
            {category ? <span className="badge badge-gold">{category.name}</span> : null}
            <h3 style={{ marginTop: "10px" }}>Room {room.room_number}</h3>
          </div>
          {room.floor !== null ? (
            <span className="badge badge-navy">
              <Layers size={12} aria-hidden="true" />
              Floor {room.floor}
            </span>
          ) : null}
        </div>

        {branch ? (
          <div className="meta-item">
            <MapPin size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
            <span>
              {branch.name} &middot; {branch.city}
            </span>
          </div>
        ) : null}

        {category?.description ? <p style={{ fontSize: "0.9375rem" }}>{category.description}</p> : null}

        {category ? (
          <>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", fontSize: "0.875rem", color: "var(--color-text-secondary)" }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <Users size={15} aria-hidden="true" />
                Up to {category.max_occupancy} guest{category.max_occupancy === 1 ? "" : "s"}
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <Clock size={15} aria-hidden="true" />
                Min {category.min_booking_hours} hr{category.min_booking_hours === 1 ? "" : "s"}
              </span>
            </div>

            <div className="pricing-grid" style={{ marginTop: "auto" }}>
              <div className="pricing-tile">
                <div className="field-label">Hourly rate</div>
                <div style={{ fontWeight: 700, fontSize: "1.0625rem" }}>
                  {formatInr(category.base_hourly_rate)}
                  <span style={{ fontWeight: 500, fontSize: "0.8125rem", color: "var(--color-text-muted)" }}>
                    {" "}/ hr
                  </span>
                </div>
              </div>
              <div className="pricing-tile">
                <div className="field-label">Full-day rate</div>
                <div style={{ fontWeight: 700, fontSize: "1.0625rem" }}>
                  {formatInr(category.base_full_day_rate)}
                  <span style={{ fontWeight: 500, fontSize: "0.8125rem", color: "var(--color-text-muted)" }}>
                    {" "}/ day
                  </span>
                </div>
              </div>
            </div>
          </>
        ) : null}

        <div>
          <ButtonLink to={`/rooms/${room.id}`} variant="secondary" size="sm">
            View room details
            <ArrowRight size={15} aria-hidden="true" />
          </ButtonLink>
        </div>
      </CardBody>
    </Card>
  );
}
