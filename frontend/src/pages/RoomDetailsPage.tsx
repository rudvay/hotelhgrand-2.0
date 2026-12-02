import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Clock,
  Layers,
  MapPin,
  Users,
  XCircle,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import suiteAmbienceImg from "../assets/suite-ambience.jpg";
import { Button, ButtonLink } from "../components/common/Button";
import { Card, CardBody } from "../components/common/Card";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicAvailability, fetchPublicRoom } from "../services/publicApi";
import type { BookingType, PublicAvailabilityResponse } from "../types/api";

function formatInr(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(amount);
}

function toIsoWithOffset(localDatetime: string): string | null {
  if (!localDatetime) {
    return null;
  }
  const date = new Date(localDatetime);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

export function RoomDetailsPage() {
  const { roomId } = useParams<{ roomId: string }>();
  const parsedId = Number(roomId);
  const validId = Number.isInteger(parsedId) && parsedId >= 1;

  const { data: room, loading, error, reload } = useAsyncData(
    (signal) => {
      if (!validId) {
        return Promise.reject(new Error("Invalid room identifier."));
      }
      return fetchPublicRoom(parsedId, signal);
    },
    [roomId]
  );

  const [bookingType, setBookingType] = useState<BookingType>("hourly");
  const [checkInLocal, setCheckInLocal] = useState("");
  const [checkOutLocal, setCheckOutLocal] = useState("");
  const [guestCount, setGuestCount] = useState("1");
  const [checkingAvail, setCheckingAvail] = useState(false);
  const [availError, setAvailError] = useState<string | null>(null);
  const [availResult, setAvailResult] = useState<PublicAvailabilityResponse | null>(null);

  const handleAvailabilityCheck = async (e: FormEvent) => {
    e.preventDefault();
    if (!room) {
      return;
    }

    const checkInIso = toIsoWithOffset(checkInLocal);
    const checkOutIso = toIsoWithOffset(checkOutLocal);
    if (!checkInIso || !checkOutIso) {
      setAvailError("Please choose valid check-in and check-out date/time values.");
      setAvailResult(null);
      return;
    }

    setCheckingAvail(true);
    setAvailError(null);
    try {
      const response = await fetchPublicAvailability({
        room_id: room.id,
        booking_type: bookingType,
        check_in_at: checkInIso,
        check_out_at: checkOutIso,
        guest_count: Number(guestCount) >= 1 ? Number(guestCount) : 1,
      });
      setAvailResult(response);
    } catch (err) {
      setAvailResult(null);
      setAvailError(err instanceof Error ? err.message : "Failed to check availability.");
    } finally {
      setCheckingAvail(false);
    }
  };

  if (loading) {
    return (
      <section className="section">
        <div className="container">
          <LoadingState label="Loading room details..." />
        </div>
      </section>
    );
  }

  if (error || !room) {
    return (
      <section className="section">
        <div className="container" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <div>
            <ButtonLink to="/rooms" variant="ghost" size="sm">
              <ArrowLeft size={16} aria-hidden="true" />
              Back to rooms
            </ButtonLink>
          </div>
          {error ? (
            <ErrorState title="Room unavailable" message={error} onRetry={validId ? reload : undefined} />
          ) : (
            <EmptyState title="Room not found" message="The requested room could not be found." />
          )}
        </div>
      </section>
    );
  }

  const category = room.category;
  const branch = room.branch;
  const matchedAvailableRoom = availResult?.available_rooms.find((r) => r.id === room.id);

  return (
    <section className="section">
      <div className="container">
        <div style={{ marginBottom: "24px" }}>
          <ButtonLink to="/rooms" variant="ghost" size="sm">
            <ArrowLeft size={16} aria-hidden="true" />
            Back to rooms
          </ButtonLink>
        </div>

        <div className="detail-layout">
          <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
            <figure className="hero-media-frame" style={{ margin: 0 }}>
              <img
                src={suiteAmbienceImg}
                alt="Illustrative HotelHGrand suite interior with deep navy headboard and crisp linens"
              />
              <figcaption className="media-caption">
                Illustrative HotelHGrand suite ambience (visual presentation only)
              </figcaption>
            </figure>

            <Card>
              <CardBody style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
                  {category ? <span className="badge badge-gold">{category.name}</span> : null}
                  {room.floor !== null ? (
                    <span className="badge badge-navy">
                      <Layers size={12} aria-hidden="true" />
                      Floor {room.floor}
                    </span>
                  ) : null}
                </div>

                <div>
                  <h1>Room {room.room_number}</h1>
                  {branch ? (
                    <div className="meta-item" style={{ marginTop: "8px" }}>
                      <MapPin size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
                      <span>
                        {branch.name}, {branch.city}
                      </span>
                    </div>
                  ) : null}
                </div>

                {category?.description ? <p>{category.description}</p> : null}

                {category ? (
                  <>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "16px",
                        paddingTop: "8px",
                        borderTop: "1px solid var(--color-border)",
                      }}
                    >
                      <span className="meta-item">
                        <Users size={16} aria-hidden="true" />
                        Maximum occupancy: {category.max_occupancy} guest
                        {category.max_occupancy === 1 ? "" : "s"}
                      </span>
                      <span className="meta-item">
                        <Clock size={16} aria-hidden="true" />
                        Minimum hourly stay: {category.min_booking_hours} hour
                        {category.min_booking_hours === 1 ? "" : "s"}
                      </span>
                    </div>

                    <div className="pricing-grid">
                      <div className="pricing-tile">
                        <div className="field-label">Base Hourly Rate</div>
                        <div className="price-figure">{formatInr(category.base_hourly_rate)}</div>
                        <div style={{ fontSize: "0.8125rem", color: "var(--color-text-muted)" }}>
                          per whole hour
                        </div>
                      </div>
                      <div className="pricing-tile">
                        <div className="field-label">Base Full-Day Rate</div>
                        <div className="price-figure">{formatInr(category.base_full_day_rate)}</div>
                        <div style={{ fontSize: "0.8125rem", color: "var(--color-text-muted)" }}>
                          per 24-hour day
                        </div>
                      </div>
                    </div>
                  </>
                ) : null}
              </CardBody>
            </Card>
          </div>

          <Card>
            <CardBody style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <CalendarClock size={20} style={{ color: "var(--color-gold-text)" }} aria-hidden="true" />
                <h2>Check Availability</h2>
              </div>
              <p style={{ fontSize: "0.9375rem" }}>
                Verify whether Room {room.room_number} is open for your exact dates and times via
                the live booking availability API.
              </p>

              <form onSubmit={handleAvailabilityCheck} style={{ display: "grid", gap: "16px" }}>
                <div className="field-group">
                  <label htmlFor="stay-type" className="field-label">
                    Stay option
                  </label>
                  <select
                    id="stay-type"
                    className="select"
                    value={bookingType}
                    onChange={(e) => setBookingType(e.target.value as BookingType)}
                  >
                    <option value="hourly">Hourly stay</option>
                    <option value="full_day">Full-day stay (24h increments)</option>
                  </select>
                </div>

                <div className="field-group">
                  <label htmlFor="check-in" className="field-label">
                    Check-in date &amp; time
                  </label>
                  <input
                    id="check-in"
                    type="datetime-local"
                    className="input"
                    value={checkInLocal}
                    onChange={(e) => setCheckInLocal(e.target.value)}
                    required
                  />
                </div>

                <div className="field-group">
                  <label htmlFor="check-out" className="field-label">
                    Check-out date &amp; time
                  </label>
                  <input
                    id="check-out"
                    type="datetime-local"
                    className="input"
                    value={checkOutLocal}
                    onChange={(e) => setCheckOutLocal(e.target.value)}
                    required
                  />
                </div>

                <div className="field-group">
                  <label htmlFor="guest-count" className="field-label">
                    Guests
                  </label>
                  <input
                    id="guest-count"
                    type="number"
                    min={1}
                    max={category?.max_occupancy ?? 10}
                    className="input"
                    value={guestCount}
                    onChange={(e) => setGuestCount(e.target.value)}
                    required
                  />
                </div>

                <Button type="submit" variant="primary" disabled={checkingAvail}>
                  {checkingAvail ? "Checking availability..." : "Check Time-Slot Availability"}
                </Button>
              </form>

              {availError ? (
                <div
                  role="alert"
                  style={{
                    padding: "12px 14px",
                    borderRadius: "var(--radius-sm)",
                    backgroundColor: "var(--color-danger-soft)",
                    color: "var(--color-danger)",
                    fontSize: "0.875rem",
                    fontWeight: 600,
                  }}
                >
                  {availError}
                </div>
              ) : null}

              {availResult ? (
                matchedAvailableRoom ? (
                  <div
                    role="status"
                    style={{
                      padding: "16px",
                      borderRadius: "var(--radius-md)",
                      backgroundColor: "var(--color-success-soft)",
                      border: "1px solid color-mix(in srgb, var(--color-success) 35%, transparent)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "var(--color-success)", fontWeight: 700 }}>
                      <CheckCircle2 size={18} aria-hidden="true" />
                      Available for selected time slot
                    </div>
                    {matchedAvailableRoom.estimated_total !== undefined ? (
                      <div style={{ fontSize: "0.9375rem", color: "var(--color-text)" }}>
                        Estimated total ({matchedAvailableRoom.duration_units}{" "}
                        {bookingType === "hourly" ? "hr" : "day"}
                        {matchedAvailableRoom.duration_units === 1 ? "" : "s"}):{" "}
                        <strong>{formatInr(matchedAvailableRoom.estimated_total)}</strong>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div
                    role="status"
                    style={{
                      padding: "16px",
                      borderRadius: "var(--radius-md)",
                      backgroundColor: "var(--color-warning-soft)",
                      border: "1px solid color-mix(in srgb, var(--color-warning) 35%, transparent)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "6px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 700 }}>
                      <XCircle size={18} aria-hidden="true" />
                      Not available for this selection
                    </div>
                    <p style={{ fontSize: "0.875rem" }}>
                      Try an alternate date/time, stay duration, or guest count.
                    </p>
                  </div>
                )
              ) : null}
            </CardBody>
          </Card>
        </div>
      </div>
    </section>
  );
}
