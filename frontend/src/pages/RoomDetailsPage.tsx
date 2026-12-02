import {
  ArrowLeft,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Layers,
  MapPin,
  Snowflake,
  Users,
  Wind,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import suiteAmbienceImg from "../assets/suite-ambience.jpg";
import { Button, ButtonLink } from "../components/common/Button";
import { Card, CardBody } from "../components/common/Card";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicAvailability, fetchPublicRoom } from "../services/publicApi";
import type { BookingType, PublicAvailabilityResponse } from "../types/api";
import { validateAvailabilityInput } from "../utils/availability";
import { formatInr } from "../utils/format";

interface RoomLocationState {
  backTo?: string;
}

export function RoomDetailsPage() {
  const { roomId } = useParams<{ roomId: string }>();
  const location = useLocation();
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

  const requestSeqRef = useRef(0);
  const availAbortRef = useRef<AbortController | null>(null);

  const clearAvailabilityState = useCallback(() => {
    requestSeqRef.current += 1;
    availAbortRef.current?.abort();
    availAbortRef.current = null;
    setCheckingAvail(false);
    setAvailError(null);
    setAvailResult(null);
  }, []);

  useEffect(() => {
    clearAvailabilityState();
    return () => {
      availAbortRef.current?.abort();
    };
  }, [roomId, clearAvailabilityState]);

  const routeState = location.state as RoomLocationState | null;
  const backToRoomsUrl =
    routeState?.backTo && routeState.backTo.startsWith("/rooms")
      ? routeState.backTo
      : room
        ? `/rooms?branch_id=${room.branch_id}`
        : "/rooms";

  const handleAvailabilityCheck = async (e: FormEvent) => {
    e.preventDefault();
    if (!room) {
      return;
    }

    const category = room.category;
    const effectiveMinHours = room.effective_min_booking_hours ?? category?.min_booking_hours ?? 1;
    const effectiveMaxOccupancy = room.effective_max_occupancy ?? category?.max_occupancy;

    const validation = validateAvailabilityInput({
      bookingType,
      checkInLocal,
      checkOutLocal,
      guestCountInput: guestCount,
      minBookingHours: effectiveMinHours,
      maxOccupancy: effectiveMaxOccupancy,
    });

    if (!validation.ok) {
      clearAvailabilityState();
      setAvailError(validation.error);
      return;
    }

    availAbortRef.current?.abort();
    const controller = new AbortController();
    availAbortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setCheckingAvail(true);
    setAvailError(null);
    setAvailResult(null);

    try {
      const response = await fetchPublicAvailability(
        {
          room_id: room.id,
          booking_type: bookingType,
          check_in_at: validation.checkInIso,
          check_out_at: validation.checkOutIso,
          guest_count: validation.guestCount,
        },
        controller.signal
      );
      if (seq !== requestSeqRef.current || controller.signal.aborted) {
        return;
      }
      setAvailResult(response);
      setCheckingAvail(false);
    } catch (err) {
      if (seq !== requestSeqRef.current || controller.signal.aborted) {
        return;
      }
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      setAvailResult(null);
      setAvailError(err instanceof Error ? err.message : "Failed to check availability.");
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
        <div className="container detail-main-col">
          <div>
            <ButtonLink to={backToRoomsUrl} variant="ghost" size="sm">
              <ArrowLeft size={16} aria-hidden="true" />
              Back to rooms
            </ButtonLink>
          </div>
          {error ? (
            <ErrorState
              title="Room unavailable"
              message={error}
              onRetry={validId ? reload : undefined}
            />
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
  const minHours = room.effective_min_booking_hours ?? category?.min_booking_hours ?? 1;
  const maxOccupancy = room.effective_max_occupancy ?? category?.max_occupancy ?? null;
  const hourlyRate = room.effective_hourly_rate ?? category?.base_hourly_rate ?? null;
  const fullDayRate = room.effective_full_day_rate ?? category?.base_full_day_rate ?? null;
  const isCustomHourly =
    hourlyRate !== null && category !== undefined && hourlyRate !== category.base_hourly_rate;
  const isCustomFullDay =
    fullDayRate !== null && category !== undefined && fullDayRate !== category.base_full_day_rate;
  const isCustomMinHours =
    category !== undefined && minHours !== category.min_booking_hours;
  const isCustomMaxOcc =
    maxOccupancy !== null && category !== undefined && maxOccupancy !== category.max_occupancy;
  const amenities = room.amenities ?? [];

  return (
    <section className="section">
      <div className="container">
        <div className="detail-back-row">
          <ButtonLink to={backToRoomsUrl} variant="ghost" size="sm">
            <ArrowLeft size={16} aria-hidden="true" />
            Back to rooms
          </ButtonLink>
        </div>

        <div className="detail-layout">
          <div className="detail-main-col">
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
              <CardBody className="detail-card-body">
                <div className="detail-badges-row">
                  {category ? <span className="badge badge-gold">{category.name}</span> : null}
                  <span className={`badge ${room.is_ac ? "badge-ac" : "badge-non-ac"}`}>
                    {room.is_ac ? (
                      <>
                        <Snowflake size={12} aria-hidden="true" />
                        Air Conditioned (AC)
                      </>
                    ) : (
                      <>
                        <Wind size={12} aria-hidden="true" />
                        Non-AC
                      </>
                    )}
                  </span>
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
                    <Link
                      to={`/rooms?branch_id=${room.branch_id}`}
                      className="detail-branch-link"
                    >
                      <MapPin size={16} style={{ flexShrink: 0 }} aria-hidden="true" />
                      <span>
                        {branch.name}, {branch.city}
                      </span>
                    </Link>
                  ) : (
                    <Link
                      to={`/rooms?branch_id=${room.branch_id}`}
                      className="detail-branch-link"
                    >
                      <MapPin size={16} style={{ flexShrink: 0 }} aria-hidden="true" />
                      <span>View branch rooms</span>
                    </Link>
                  )}
                </div>

                {category?.description ? <p>{category.description}</p> : null}

                <div className="detail-amenities-section">
                  <div className="field-label">Room Facilities &amp; Amenities</div>
                  {amenities.length > 0 ? (
                    <div className="amenities-list">
                      {amenities.map((item) => (
                        <span key={item} className="amenity-chip">
                          <Check size={13} aria-hidden="true" />
                          {item}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="rate-subtext">Standard branch furnishings provided.</p>
                  )}
                </div>

                {category ? (
                  <>
                    <div className="detail-specs-row">
                      {maxOccupancy !== null ? (
                        <span className="meta-item">
                          <Users size={16} aria-hidden="true" />
                          <span>
                            Maximum occupancy: <strong>{maxOccupancy}</strong> guest
                            {maxOccupancy === 1 ? "" : "s"}{" "}
                            <span className="rate-subtext">
                              ({isCustomMaxOcc
                                ? "Custom room rule"
                                : `Inherited from ${category.name} Category`}
                              )
                            </span>
                          </span>
                        </span>
                      ) : null}
                      <span className="meta-item">
                        <Clock size={16} aria-hidden="true" />
                        <span>
                          Minimum hourly stay: <strong>{minHours}</strong> hour
                          {minHours === 1 ? "" : "s"}{" "}
                          <span className="rate-subtext">
                            ({isCustomMinHours
                              ? "Custom room rule"
                              : `Inherited from ${category.name} Category`}
                            )
                          </span>
                        </span>
                      </span>
                    </div>

                    <div className="pricing-grid">
                      {hourlyRate !== null ? (
                        <div className="pricing-tile">
                          <div className="field-label">Hourly Rate</div>
                          <div className="price-figure">{formatInr(hourlyRate)}</div>
                          <div className="rate-subtext">
                            per whole hour &middot;{" "}
                            <span className={isCustomHourly ? "rule-custom-tag" : "rule-inherited-tag"}>
                              {isCustomHourly
                                ? "Custom room rate"
                                : `Inherited from ${category.name} Category`}
                            </span>
                          </div>
                        </div>
                      ) : null}
                      {fullDayRate !== null ? (
                        <div className="pricing-tile">
                          <div className="field-label">Full-Day Rate</div>
                          <div className="price-figure">{formatInr(fullDayRate)}</div>
                          <div className="rate-subtext">
                            per 24-hour day &middot;{" "}
                            <span className={isCustomFullDay ? "rule-custom-tag" : "rule-inherited-tag"}>
                              {isCustomFullDay
                                ? "Custom room rate"
                                : `Inherited from ${category.name} Category`}
                            </span>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </>
                ) : null}
              </CardBody>
            </Card>
          </div>

          <Card className="avail-card">
            <CardBody className="detail-card-body">
              <div className="avail-header">
                <CalendarClock size={20} className="avail-header-icon" aria-hidden="true" />
                <h2>Check Availability</h2>
              </div>
              <p style={{ fontSize: "0.9375rem" }}>
                Verify whether Room {room.room_number} is open for your exact dates and times via
                the live booking availability API.
              </p>

              <form onSubmit={handleAvailabilityCheck} className="avail-form" noValidate>
                <div className="field-group">
                  <label htmlFor="stay-type" className="field-label">
                    Stay option
                  </label>
                  <select
                    id="stay-type"
                    className="select"
                    value={bookingType}
                    onChange={(e) => {
                      setBookingType(e.target.value as BookingType);
                      clearAvailabilityState();
                    }}
                    aria-describedby="stay-type-hint"
                  >
                    <option value="hourly">Hourly stay</option>
                    <option value="full_day">Full-day stay (24h increments)</option>
                  </select>
                  <p id="stay-type-hint" className="field-hint">
                    {bookingType === "hourly"
                      ? `Whole-hour window required (minimum ${minHours} hour${minHours === 1 ? "" : "s"}).`
                      : "Exact 24-hour day increments required (minimum 1 full day)."}
                  </p>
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
                    onChange={(e) => {
                      setCheckInLocal(e.target.value);
                      clearAvailabilityState();
                    }}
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
                    onChange={(e) => {
                      setCheckOutLocal(e.target.value);
                      clearAvailabilityState();
                    }}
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
                    max={maxOccupancy ?? 10}
                    step={1}
                    className="input"
                    value={guestCount}
                    onChange={(e) => {
                      setGuestCount(e.target.value);
                      clearAvailabilityState();
                    }}
                    aria-describedby="guest-count-hint"
                    required
                  />
                  {maxOccupancy !== null ? (
                    <p id="guest-count-hint" className="field-hint">
                      Maximum occupancy: {maxOccupancy} guest
                      {maxOccupancy === 1 ? "" : "s"}.
                    </p>
                  ) : null}
                </div>

                <Button type="submit" variant="primary" disabled={checkingAvail}>
                  {checkingAvail ? "Checking availability..." : "Check Time-Slot Availability"}
                </Button>
              </form>

              {availError ? (
                <div className="avail-banner avail-banner-error" role="alert">
                  {availError}
                </div>
              ) : null}

              {availResult ? (
                matchedAvailableRoom ? (
                  <div className="avail-banner avail-banner-success" role="status">
                    <div className="avail-banner-title">
                      <CheckCircle2 size={18} aria-hidden="true" />
                      Available for selected time slot
                    </div>
                    {matchedAvailableRoom.estimated_total !== undefined ? (
                      <div style={{ color: "var(--color-text)" }}>
                        Estimated total ({matchedAvailableRoom.duration_units}{" "}
                        {bookingType === "hourly" ? "hr" : "day"}
                        {matchedAvailableRoom.duration_units === 1 ? "" : "s"}):{" "}
                        <strong>{formatInr(matchedAvailableRoom.estimated_total)}</strong>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="avail-banner avail-banner-warning" role="status">
                    <div className="avail-banner-title">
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
