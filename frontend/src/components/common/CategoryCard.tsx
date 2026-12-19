import { ArrowRight, CheckCircle2, Clock, MapPin, Snowflake, Users, Wind, XCircle } from "lucide-react";
import type { BookingType, PublicCategoryOption } from "../../types/api";
import {
  getConfiguredCategoryRateForBookingType,
  isCategoryOptionInPackageMode,
} from "../../utils/availability";
import { formatInr } from "../../utils/format";
import { buildCategoryDetailsUrl } from "../../utils/guestBooking";
import { getCategoryRoomMedia } from "../../utils/hotelMedia";
import { Button, ButtonLink } from "./Button";
import { Card, CardBody } from "./Card";

export interface CategoryCardProps {
  option: PublicCategoryOption;
  availabilityChecked?: boolean;
  bookingType?: BookingType;
  checkInLocal?: string;
  checkOutLocal?: string;
  guestCountInput?: string;
}

export function CategoryCard({
  option,
  availabilityChecked = false,
  bookingType = "hourly",
  checkInLocal,
  checkOutLocal,
  guestCountInput,
}: CategoryCardProps) {
  const branch = option.branch;
  const isPackageMode = isCategoryOptionInPackageMode(option);
  const packages = option.pricing_packages ?? [];
  const weekdayOffers = option.weekday_offers ?? [];
  const hourlyRate = getConfiguredCategoryRateForBookingType(option, "hourly");
  const fullDayRate = getConfiguredCategoryRateForBookingType(option, "full_day");
  const amenities = option.amenities ?? [];
  const visibleAmenities = amenities.slice(0, 3);
  const extraAmenitiesCount = Math.max(0, amenities.length - visibleAmenities.length);

  const hasConfiguredPrice = isPackageMode
    ? packages.length > 0 || option.is_price_configured
    : hourlyRate !== null;
  const targetUrl = buildCategoryDetailsUrl(option.category_id, {
    isAc: option.is_ac,
    ...(availabilityChecked
      ? {
          bookingType,
          checkInLocal,
          checkOutLocal,
          guestCountInput,
        }
      : {}),
  });

  const availBadgeLabel =
    option.available_rooms_count > 0
      ? `${option.available_rooms_count} room${option.available_rooms_count === 1 ? "" : "s"} available`
      : "0 rooms available";

  const canBookNow =
    hasConfiguredPrice &&
    (!availabilityChecked ? option.available_rooms_count > 0 : option.is_bookable);
  const roomMedia = getCategoryRoomMedia(option.is_ac, branch);

  return (
    <Card interactive>
      <div className="room-showcase-media">
        <img src={roomMedia.src} alt={roomMedia.alt} loading="lazy" />
      </div>

      <CardBody className="room-card-body">
        <div className="room-card-header">
          <div className="room-card-top">
            <div className="detail-badges-row">
              <span className="badge badge-gold">{option.name}</span>
              {option.ac_label ? (
                <span className={`badge ${option.is_ac ? "badge-ac" : "badge-non-ac"}`}>
                  {option.is_ac ? (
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
              ) : null}
            </div>
            <span
              className={`badge ${option.available_rooms_count > 0 && hasConfiguredPrice ? "badge-success" : "badge-warning"}`}
            >
              {option.available_rooms_count > 0 && hasConfiguredPrice ? (
                <CheckCircle2 size={12} aria-hidden="true" />
              ) : (
                <XCircle size={12} aria-hidden="true" />
              )}
              {availBadgeLabel}
            </span>
          </div>
          <h3>
            {option.name}
            {option.ac_label ? ` · ${option.ac_label}` : ""}
          </h3>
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

        {option.description ? <p className="room-card-desc">{option.description}</p> : null}

        {visibleAmenities.length > 0 ? (
          <div className="amenities-list" aria-label="Included category amenities">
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

        <div className="room-specs-row">
          <span className="room-spec-item">
            <Users size={15} aria-hidden="true" />
            Up to {option.max_occupancy} guest{option.max_occupancy === 1 ? "" : "s"}
          </span>
          <span className="room-spec-item">
            <Clock size={15} aria-hidden="true" />
            Min {option.min_booking_hours} hr{option.min_booking_hours === 1 ? "" : "s"}
          </span>
        </div>

        {isPackageMode && packages.length > 0 ? (
          <div className="pricing-tile">
            <div className="field-label">Duration Packages</div>
            <div className="amenities-list" style={{ marginTop: "6px" }}>
              {packages.slice(0, 4).map((pkg) => (
                <span key={pkg.id} className="amenity-chip">
                  {pkg.duration_hours}h · {formatInr(pkg.package_price)}
                  {pkg.is_special && pkg.special_name ? ` (${pkg.special_name})` : ""}
                </span>
              ))}
              {packages.length > 4 ? (
                <span className="amenity-chip amenity-chip-more">
                  +{packages.length - 4} more
                </span>
              ) : null}
            </div>
            {packages[0]?.extra_person_fee !== null && packages[0]?.extra_person_fee !== undefined ? (
              <div className="rate-subtext" style={{ marginTop: "6px" }}>
                Includes {packages[0].included_occupancy} guest
                {packages[0].included_occupancy === 1 ? "" : "s"} · Extra person{" "}
                {formatInr(packages[0].extra_person_fee)}
              </div>
            ) : null}
            {weekdayOffers.length > 0 ? (
              <div
                className="rate-subtext"
                style={{ marginTop: "4px", color: "var(--color-accent-text)" }}
              >
                Weekday offers (Non-AC):{" "}
                {weekdayOffers
                  .map(
                    (o) =>
                      `${o.weekday === 0 ? "Mon" : o.weekday === 3 ? "Thu" : "Special"} ${o.duration_hours}h ${formatInr(o.package_price)}${
                        o.special_inclusions ? ` (${o.special_inclusions})` : ""
                      }`
                  )
                  .join(" · ")}
              </div>
            ) : null}
          </div>
        ) : hourlyRate === null && fullDayRate === null ? (
          <div className="pricing-tile">
            <div className="field-label">Rates</div>
            <div className="rate-subtext">Price not configured</div>
          </div>
        ) : (
          <div className="pricing-grid">
            <div className="pricing-tile">
              <div className="field-label">Hourly rate</div>
              <div className="room-rate-value">
                {hourlyRate !== null ? (
                  <>
                    {formatInr(hourlyRate)} <span className="room-rate-unit">/ hr</span>
                  </>
                ) : (
                  <span className="rate-subtext">Price not configured</span>
                )}
              </div>
            </div>
            <div className="pricing-tile">
              <div className="field-label">Full-day rate</div>
              <div className="room-rate-value">
                {fullDayRate !== null ? (
                  <>
                    {formatInr(fullDayRate)} <span className="room-rate-unit">/ day</span>
                  </>
                ) : (
                  <span className="rate-subtext">Price not configured</span>
                )}
              </div>
            </div>
          </div>
        )}

        {availabilityChecked && option.estimated_total !== null && option.duration_units ? (
          <div className="pricing-tile">
            <div className="field-label">
              Calculated Total ({option.duration_units}{" "}
              {option.booking_type === "full_day" ? "day" : "hr"}
              {option.duration_units === 1 ? "" : "s"})
            </div>
            <div className="room-rate-value">{formatInr(option.estimated_total)}</div>
            {option.matched_package ? (
              <div className="rate-subtext">
                {option.matched_package.is_special &&
                option.matched_package.standard_package_price !== undefined &&
                option.matched_package.standard_package_price > option.matched_package.package_price ? (
                  <>
                    Standard {formatInr(option.matched_package.standard_package_price)} &middot; Offer{" "}
                    {formatInr(option.matched_package.package_price)}
                  </>
                ) : (
                  <>Package {formatInr(option.matched_package.package_price)}</>
                )}
                {option.matched_package.extra_person_count > 0
                  ? ` + ${option.matched_package.extra_person_count} extra guest(s) (${formatInr(option.matched_package.extra_person_fee_total)})`
                  : ""}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="room-card-footer">
          <span className="rate-subtext">
            {!hasConfiguredPrice
              ? "Booking unavailable"
              : availabilityChecked
                ? option.is_bookable
                  ? "Ready to book"
                  : !option.meets_occupancy
                    ? `Max ${option.max_occupancy} guest(s)`
                    : !option.meets_min_duration
                      ? `Min ${option.min_booking_hours} hr(s)`
                      : "Sold out for slot"
                : branch
                  ? branch.city
                  : "Category availability"}
          </span>
          {canBookNow ? (
            <ButtonLink
              to={targetUrl}
              variant="primary"
              size="sm"
              aria-label={`Select ${option.name}${option.ac_label ? ` ${option.ac_label}` : ""}`}
            >
              Select Category
              <ArrowRight size={15} aria-hidden="true" />
            </ButtonLink>
          ) : (
            <Button type="button" variant="secondary" size="sm" disabled>
              {!hasConfiguredPrice ? "Price not configured" : "Unavailable"}
            </Button>
          )}
        </div>
      </CardBody>
    </Card>
  );
}
