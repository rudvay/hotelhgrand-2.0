import type { ReactNode } from "react";
import type { RoomStatus } from "../../types/api";
import { getRoomStatusLabel, type RoomStatusSummary } from "../../utils/operations.ts";

export interface RoomStatusStripProps {
  summary: RoomStatusSummary;
  reservedRooms?: number;
  title?: string;
  subtitle?: string;
  action?: ReactNode;
}

interface StatusTileConfig {
  status: RoomStatus;
  count: number;
  tileClass: string;
  dotClass: string;
}

export function RoomStatusStrip({
  summary,
  reservedRooms = 0,
  title = "Live Room Operational Status",
  subtitle = "Physical housekeeping and room readiness snapshot, separate from hourly or full-day booking slot availability.",
  action,
}: RoomStatusStripProps) {
  const tiles: StatusTileConfig[] = [
    {
      status: "available",
      count: summary.available,
      tileClass: "ops-status-tile-available",
      dotClass: "ops-status-dot-available",
    },
    {
      status: "occupied",
      count: summary.occupied,
      tileClass: "ops-status-tile-occupied",
      dotClass: "ops-status-dot-occupied",
    },
    {
      status: "cleaning",
      count: summary.cleaning,
      tileClass: "ops-status-tile-cleaning",
      dotClass: "ops-status-dot-cleaning",
    },
    {
      status: "maintenance",
      count: summary.maintenance,
      tileClass: "ops-status-tile-maintenance",
      dotClass: "ops-status-dot-maintenance",
    },
    {
      status: "out_of_service",
      count: summary.out_of_service,
      tileClass: "ops-status-tile-out-of-service",
      dotClass: "ops-status-dot-out-of-service",
    },
  ];

  return (
    <section className="ops-section-card" aria-labelledby="ops-room-status-heading">
      <div className="ops-section-header">
        <div className="ops-section-title-group">
          <span className="eyebrow">Room Readiness</span>
          <h2 id="ops-room-status-heading" style={{ fontSize: "1.25rem" }}>
            {title}
          </h2>
          <p className="ops-status-note">{subtitle}</p>
        </div>

        <div className="ops-inline-badges">
          <span className="badge badge-navy">
            {summary.activeRooms} active room{summary.activeRooms === 1 ? "" : "s"}
          </span>
          {reservedRooms > 0 ? (
            <span className="badge badge-gold">
              {reservedRooms} reserved future slot{reservedRooms === 1 ? "" : "s"}
            </span>
          ) : null}
          {summary.inactiveRooms > 0 ? (
            <span className="badge badge-non-ac">
              {summary.inactiveRooms} inactive excluded
            </span>
          ) : null}
          {action}
        </div>
      </div>

      <div className="ops-status-grid" role="list" aria-label="Active room counts by status">
        {tiles.map((tile) => {
          const label = getRoomStatusLabel(tile.status);
          return (
            <div
              key={tile.status}
              className={`ops-status-tile ${tile.tileClass}`}
              role="listitem"
              aria-label={`${label}: ${tile.count} room${tile.count === 1 ? "" : "s"}`}
            >
              <div className="ops-status-label-row">
                <span className="ops-kpi-label">{label}</span>
                <span className={`ops-status-dot ${tile.dotClass}`} aria-hidden="true" />
              </div>
              <div className="ops-status-count">{tile.count}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
