import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  MapPin,
  Snowflake,
  Users,
  Wind,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { BookingCalendarPicker } from "../components/common/BookingCalendarPicker";
import { Button, ButtonLink } from "../components/common/Button";
import { Card, CardBody } from "../components/common/Card";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicCategoryDetail } from "../services/publicApi";
import type {
  BookingType,
  PublicCategoryDetail,
  PublicCategoryOption,
} from "../types/api";
import {
  computePackageBreakdownPreview,
  findMatchingPricingPackage,
  getConfiguredCategoryRateForBookingType,
  isCategoryOptionInPackageMode,
  isPublicCategoryOptionBookableWithPricing,
  sanitizePublicCategoryDescription,
  validateGuestAvailabilityInput,
  validateGuestCheckInLocal,
} from "../utils/availability";
import { formatInr } from "../utils/format";
import {
  buildCategoryBookingStepUrl,
  buildGuestCategoryBookingProceedState,
  isRouteStateForCategory,
  parseCategoryBookingSearchParams,
  sanitizeDraftGuestForm,
  type GuestBookingDetailsInput,
  type GuestBookingDraftRouteState,
} from "../utils/guestBooking";
import { formatBookingDateTime } from "../utils/operations";
import {
  addPropertyHoursLocal,
  formatNextPropertyMinuteLocal,
  parsePropertyDateTimeLocalToDate,
  subscribePropertyMinuteRollover,
} from "../utils/propertyTime";
import { useHotelMedia } from "../context/MediaContext";

export interface CategoryAvailabilityCardProps {
  categoryId: number;
  categoryName: string;
  variants: PublicCategoryOption[];
  selectedOption: PublicCategoryOption;
  onSelectAc: (isAc: boolean | null) => void;
  bookingType: BookingType;
  minPropertyDateTimeLocal: string;
  checkInLocal: string;
  durationInput: string;
  guestCount: string;
  checkInInlineError: string | null;
  checkingAvail: boolean;
  availError: string | null;
  verifiedOption: PublicCategoryOption | null;
  unavailableDates?: ReadonlySet<string> | readonly string[];
  backToCategoriesUrl: string;
  preservedDraftGuestForm?: GuestBookingDetailsInput;
  onBookingTypeChange: (value: BookingType) => void;
  onCheckInChange: (value: string) => void;
  onDurationChange: (value: string) => void;
  onGuestCountChange: (value: string) => void;
  onSubmit: (e: FormEvent) => void;
}

export function CategoryAvailabilityCard({
  categoryId,
  categoryName,
  variants,
  selectedOption,
  onSelectAc,
  bookingType,
  minPropertyDateTimeLocal,
  checkInLocal,
  durationInput,
  guestCount,
  checkInInlineError,
  checkingAvail,
  availError,
  verifiedOption,
  unavailableDates,
  backToCategoriesUrl,
  preservedDraftGuestForm,
  onBookingTypeChange,
  onCheckInChange,
  onDurationChange,
  onGuestCountChange,
  onSubmit,
}: CategoryAvailabilityCardProps) {
  const minHours = Math.max(1, selectedOption.min_booking_hours || 1);
  const maxOccupancy = selectedOption.max_occupancy || null;
  const isPackageMode = isCategoryOptionInPackageMode(selectedOption);
  const packages = selectedOption.pricing_packages ?? [];
  const configuredRate = getConfiguredCategoryRateForBookingType(selectedOption, bookingType);
  const parsedDuration = Number(durationInput);
  const parsedGuestCount = Number(guestCount);
  const totalRequestedHours = Number.isInteger(parsedDuration) && parsedDuration >= 1
    ? (bookingType === "full_day" ? parsedDuration * 24 : parsedDuration)
    : 0;
  const matchedPkg = isPackageMode
    ? findMatchingPricingPackage(selectedOption, totalRequestedHours, checkInLocal)
    : null;
  const effectivePackagesForSelectedDay = useMemo(() => {
    if (!isPackageMode) {
      return [];
    }
    return packages.map(
      (pkg) =>
        findMatchingPricingPackage(selectedOption, pkg.duration_hours, checkInLocal) ?? pkg
    );
  }, [isPackageMode, packages, selectedOption, checkInLocal]);
  const pkgBreakdown = matchedPkg
    ? computePackageBreakdownPreview(matchedPkg, Number.isInteger(parsedGuestCount) ? parsedGuestCount : 1)
    : null;

  const computedCheckOutLocal = useMemo(() => {
    if (!Number.isInteger(parsedDuration) || parsedDuration < 1) {
      return "";
    }
    const hoursToAdd = bookingType === "full_day" ? parsedDuration * 24 : parsedDuration;
    return addPropertyHoursLocal(checkInLocal, hoursToAdd);
  }, [bookingType, checkInLocal, parsedDuration]);

  const guestCountExceedsMax =
    maxOccupancy !== null &&
    Number.isInteger(parsedGuestCount) &&
    parsedGuestCount > maxOccupancy;

  const previewTotal = guestCountExceedsMax
    ? null
    : isPackageMode
      ? pkgBreakdown?.totalAmount ?? null
      : configuredRate !== null &&
          Number.isInteger(parsedDuration) &&
          parsedDuration >= (bookingType === "hourly" ? minHours : 1)
        ? Math.round(configuredRate * parsedDuration * 100) / 100
        : null;

  const hasAnyPricing = isPackageMode
    ? packages.length > 0 || selectedOption.is_price_configured
    : selectedOption.is_price_configured && configuredRate !== null;

  if (!hasAnyPricing) {
    return (
      <Card className="avail-card">
        <CardBody className="detail-card-body">
          <div className="avail-header">
            <CalendarClock size={20} className="avail-header-icon" aria-hidden="true" />
            <h2>Price not configured</h2>
          </div>
          <div className="avail-banner avail-banner-warning" role="status">
            <div className="avail-banner-title">
              <XCircle size={18} aria-hidden="true" />
              Price not configured for {categoryName}
              {selectedOption.ac_label ? ` (${selectedOption.ac_label})` : ""}.
            </div>
            <p style={{ fontSize: "0.875rem", color: "var(--color-text)" }}>
              Online booking is disabled until verified branch pricing is configured.
            </p>
          </div>
          <div className="avail-cta-row">
            <ButtonLink to={backToCategoriesUrl} variant="primary" size="sm">
              Browse Room Categories
            </ButtonLink>
          </div>
        </CardBody>
      </Card>
    );
  }

  return (
    <Card className="avail-card">
      <CardBody className="detail-card-body">
        <div className="avail-header">
          <CalendarClock size={20} className="avail-header-icon" aria-hidden="true" />
          <h2>Select Time &amp; Book</h2>
        </div>
        <p style={{ fontSize: "0.9375rem" }}>
          Choose your stay duration in <strong>{categoryName}</strong>. A physical room matching
          your category selection is allocated automatically on confirmation.
        </p>

        {variants.length > 1 ? (
          <div className="field-group">
            <span className="field-label">Room classification</span>
            <div className="detail-badges-row" role="group" aria-label="AC classification">
              {variants.map((variant) => {
                const isSelected = variant.is_ac === selectedOption.is_ac;
                return (
                  <Button
                    key={variant.option_key}
                    type="button"
                    variant={isSelected ? "primary" : "secondary"}
                    size="sm"
                    onClick={() => onSelectAc(variant.is_ac)}
                    aria-pressed={isSelected}
                  >
                    {variant.is_ac ? (
                      <Snowflake size={14} aria-hidden="true" />
                    ) : (
                      <Wind size={14} aria-hidden="true" />
                    )}
                    {variant.ac_label ?? "Standard"}
                  </Button>
                );
              })}
            </div>
          </div>
        ) : null}

        <form onSubmit={onSubmit} className="avail-form" noValidate>
          <div className="field-group">
            <label htmlFor="cat-stay-type" className="field-label">
              Stay option
            </label>
            <select
              id="cat-stay-type"
              className="select"
              value={bookingType}
              onChange={(e) => onBookingTypeChange(e.target.value as BookingType)}
              aria-describedby="cat-stay-type-hint"
            >
              <option value="hourly">Hourly stay</option>
              <option value="full_day">Full-day stay (24h increments)</option>
            </select>
            <p id="cat-stay-type-hint" className="field-hint">
              {bookingType === "hourly"
                ? `Minimum ${minHours} hour${minHours === 1 ? "" : "s"} required.`
                : "Exact 24-hour day increments required."}
            </p>
          </div>

          <div className="field-group">
            <label htmlFor="cat-check-in-date-trigger" className="field-label">
              Check-in date &amp; time (IST · Asia/Kolkata)
            </label>
            <BookingCalendarPicker
              idPrefix="cat-check-in"
              value={checkInLocal}
              minDateTimeLocal={minPropertyDateTimeLocal}
              onChange={onCheckInChange}
              unavailableDates={unavailableDates}
              defaultOpen
              invalid={Boolean(checkInInlineError)}
              describedBy={checkInInlineError ? "cat-check-in-error" : "cat-check-in-hint"}
            />
            <p id="cat-check-in-hint" className="field-hint">
              Earliest selectable IST minute: {minPropertyDateTimeLocal.replace("T", " ")} IST
            </p>
            {checkInInlineError ? (
              <p id="cat-check-in-error" className="booking-field-error" role="alert">
                {checkInInlineError}
              </p>
            ) : null}
          </div>

          <div className="field-group">
            <label htmlFor="cat-duration" className="field-label">
              {bookingType === "hourly" ? "Required duration (hours)" : "Required duration (days)"}
            </label>
            <input
              id="cat-duration"
              type="number"
              min={bookingType === "hourly" ? minHours : 1}
              max={bookingType === "hourly" ? 240 : 30}
              step={1}
              className="input"
              value={durationInput}
              onChange={(e) => onDurationChange(e.target.value)}
              required
            />
            {computedCheckOutLocal ? (
              <p className="field-hint">
                Computed Check-out:{" "}
                <strong>{formatBookingDateTime(`${computedCheckOutLocal}:00+05:30`)} IST</strong>
              </p>
            ) : null}
          </div>

          <div className="field-group">
            <label htmlFor="cat-guest-count" className="field-label">
              Guests
            </label>
            <input
              id="cat-guest-count"
              type="number"
              min={1}
              max={maxOccupancy ?? 10}
              step={1}
              className="input"
              value={guestCount}
              onChange={(e) => onGuestCountChange(e.target.value)}
              required
            />
            {maxOccupancy !== null ? (
              <p className="field-hint">
                Maximum occupancy: {maxOccupancy} guest{maxOccupancy === 1 ? "" : "s"}.
              </p>
            ) : null}
          </div>

          {isPackageMode && packages.length > 0 ? (
            <div className="field-group">
              <span className="field-label">Configured Stay Packages</span>
              <div className="detail-badges-row" role="group" aria-label="Duration packages">
                {effectivePackagesForSelectedDay.map((pkg) => {
                  const isPkgActive = totalRequestedHours === pkg.duration_hours;
                  return (
                    <Button
                      key={pkg.id}
                      type="button"
                      variant={isPkgActive ? "primary" : "secondary"}
                      size="sm"
                      onClick={() => {
                        if (pkg.duration_hours % 24 === 0 && bookingType === "full_day") {
                          onDurationChange(String(pkg.duration_hours / 24));
                        } else {
                          onBookingTypeChange("hourly");
                          onDurationChange(String(pkg.duration_hours));
                        }
                      }}
                    >
                      {pkg.duration_hours}h · {formatInr(pkg.package_price)}
                      {pkg.is_special && pkg.special_name ? ` (${pkg.special_name})` : ""}
                    </Button>
                  );
                })}
              </div>
              {matchedPkg === null && totalRequestedHours > 0 ? (
                <p className="booking-field-error" role="alert">
                  No pricing package is configured for a {totalRequestedHours}-hour stay. Choose one of the packages above.
                </p>
              ) : null}
            </div>
          ) : null}

          {previewTotal !== null ? (
            <div className="pricing-tile">
              <div className="field-label">Calculated Stay Total</div>
              <div className="room-rate-value">
                {formatInr(previewTotal)}{" "}
                <span className="room-rate-unit">
                  {pkgBreakdown && matchedPkg
                    ? `(Package ${matchedPkg.duration_hours}h: ${formatInr(pkgBreakdown.basePackagePrice)}${
                        pkgBreakdown.extraPersonCount > 0
                          ? ` + ${pkgBreakdown.extraPersonCount} extra guest fee: ${formatInr(
                              pkgBreakdown.extraPersonFeeTotal
                            )}`
                          : ""
                      })`
                    : configuredRate !== null
                      ? `(${parsedDuration} × ${formatInr(configuredRate)} ${
                          bookingType === "hourly" ? "/ hr" : "/ day"
                        })`
                      : ""}
                </span>
              </div>
              {matchedPkg?.is_special && matchedPkg.special_name ? (
                <div className="rate-subtext" style={{ marginTop: "4px" }}>
                  {matchedPkg.standard_package_price !== undefined &&
                  matchedPkg.standard_package_price > matchedPkg.package_price
                    ? `Standard ${formatInr(matchedPkg.standard_package_price)} · `
                    : ""}
                  Offer: {matchedPkg.special_name} ({formatInr(matchedPkg.package_price)})
                  {matchedPkg.special_inclusions ? ` · ${matchedPkg.special_inclusions}` : ""}
                </div>
              ) : null}
            </div>
          ) : null}

          <Button
            type="submit"
            variant="primary"
            disabled={checkingAvail || Boolean(checkInInlineError) || (isPackageMode && matchedPkg === null)}
          >
            {checkingAvail ? "Checking availability..." : "Check Availability & Book"}
          </Button>
        </form>

        {availError ? (
          <div className="avail-banner avail-banner-error" role="alert">
            {availError}
          </div>
        ) : null}

        {verifiedOption && !checkInInlineError ? (
          isPublicCategoryOptionBookableWithPricing(verifiedOption, bookingType) ? (
            <div className="avail-banner avail-banner-success" role="status">
              <div className="avail-banner-title">
                <CheckCircle2 size={18} aria-hidden="true" />
                {verifiedOption.available_rooms_count} room
                {verifiedOption.available_rooms_count === 1 ? "" : "s"} available for selected slot
              </div>
              <div style={{ color: "var(--color-text)" }}>
                Total price ({verifiedOption.duration_units}{" "}
                {bookingType === "hourly" ? "hr" : "day"}
                {verifiedOption.duration_units === 1 ? "" : "s"}):{" "}
                <strong>{formatInr(verifiedOption.estimated_total!)}</strong>
              </div>
              <div className="avail-cta-row">
                <ButtonLink
                  to={buildCategoryBookingStepUrl(categoryId, {
                    isAc: verifiedOption.is_ac,
                    bookingType,
                    checkInLocal,
                    checkOutLocal: computedCheckOutLocal,
                    guestCountInput: guestCount,
                  })}
                  state={buildGuestCategoryBookingProceedState({
                    categoryId,
                    backTo: backToCategoriesUrl,
                    draftGuestForm: preservedDraftGuestForm,
                    schedule: {
                      isAc: verifiedOption.is_ac,
                      bookingType,
                      checkInLocal,
                      checkOutLocal: computedCheckOutLocal,
                      guestCountInput: guestCount,
                    },
                  })}
                  variant="gold"
                  size="sm"
                >
                  Continue to Guest Details
                  <ArrowRight size={15} aria-hidden="true" />
                </ButtonLink>
              </div>
            </div>
          ) : (
            <div className="avail-banner avail-banner-warning" role="status">
              <div className="avail-banner-title">
                <XCircle size={18} aria-hidden="true" />
                {verifiedOption.is_price_configured
                  ? "No rooms available for this time window"
                  : "Price not configured"}
              </div>
              <p style={{ fontSize: "0.875rem" }}>
                {verifiedOption.is_price_configured
                  ? "Try an alternate check-in date/time, duration, AC option, or guest count."
                  : "Online booking is unavailable until category rates are configured."}
              </p>
            </div>
          )
        ) : null}
      </CardBody>
    </Card>
  );
}

export function CategoryDetailsPricingGrid({
  category,
  option,
}: {
  category: PublicCategoryDetail;
  option: PublicCategoryOption;
}) {
  const isPackageMode = isCategoryOptionInPackageMode(option);
  const packages = option.pricing_packages ?? [];
  const weekdayOffers = option.weekday_offers ?? [];
  const hourlyRate = option.hourly_rate ?? category.base_hourly_rate;
  const fullDayRate = option.full_day_rate ?? category.base_full_day_rate;

  if (isPackageMode && packages.length > 0) {
    return (
      <div style={{ display: "grid", gap: "var(--space-4)" }}>
        <div className="pricing-grid">
          {packages.map((pkg) => (
            <div key={pkg.id} className="pricing-tile">
              <div className="field-label">
                {pkg.duration_hours} Hour{pkg.duration_hours === 1 ? "" : "s"} Package
                {pkg.is_special && pkg.special_name ? ` · ${pkg.special_name}` : ""}
              </div>
              <div className="room-rate-value" style={{ fontSize: "1.4rem" }}>
                {formatInr(pkg.package_price)}
              </div>
              <div className="rate-subtext">
                Includes {pkg.included_occupancy} guest{pkg.included_occupancy === 1 ? "" : "s"}
                {pkg.max_occupancy ? ` (max ${pkg.max_occupancy})` : ""}
                {pkg.extra_person_fee !== null ? ` · Extra person: ${formatInr(pkg.extra_person_fee)}` : ""}
              </div>
              {pkg.special_inclusions ? (
                <div className="rate-subtext">{pkg.special_inclusions}</div>
              ) : null}
            </div>
          ))}
        </div>

        {weekdayOffers.length > 0 ? (
          <div className="avail-banner avail-banner-success" role="note">
            <div className="avail-banner-title">Weekday Specials (Non-AC Only · IST)</div>
            <div style={{ display: "grid", gap: "6px", fontSize: "0.875rem", color: "var(--color-text)" }}>
              {weekdayOffers.map((offer) => (
                <div key={offer.id}>
                  <strong>
                    {offer.weekday === 0 ? "Monday" : offer.weekday === 3 ? "Thursday" : "Special"} (
                    {offer.duration_hours} hr{offer.duration_hours === 1 ? "" : "s"})
                  </strong>
                  : {formatInr(offer.package_price)}
                  {offer.standard_package_price !== undefined &&
                  offer.standard_package_price > offer.package_price
                    ? ` (Standard: ${formatInr(offer.standard_package_price)})`
                    : ""}
                  {offer.special_inclusions ? ` · ${offer.special_inclusions}` : ""}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="pricing-grid">
      <div className="pricing-tile">
        <div className="field-label">Hourly Price</div>
        {hourlyRate !== null ? (
          <>
            <div className="room-rate-value" style={{ fontSize: "1.5rem" }}>
              {formatInr(hourlyRate)} <span className="room-rate-unit">/ hr</span>
            </div>
            <div className="rate-subtext">
              Min {option.min_booking_hours} hour{option.min_booking_hours === 1 ? "" : "s"}
            </div>
          </>
        ) : (
          <div className="rate-subtext" style={{ marginTop: "6px" }}>
            Price not configured
          </div>
        )}
      </div>

      <div className="pricing-tile">
        <div className="field-label">Full-Day Rate</div>
        {fullDayRate !== null ? (
          <>
            <div className="room-rate-value" style={{ fontSize: "1.5rem" }}>
              {formatInr(fullDayRate)} <span className="room-rate-unit">/ day</span>
            </div>
            <div className="rate-subtext">24-hour stay increments</div>
          </>
        ) : (
          <div className="rate-subtext" style={{ marginTop: "6px" }}>
            Price not configured
          </div>
        )}
      </div>
    </div>
  );
}

export function CategoryDetailsPage() {
  const { resolveCategoryPhoto } = useHotelMedia();
  const { categoryId } = useParams<{ categoryId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const routeState = (location.state as GuestBookingDraftRouteState | null) ?? null;

  const parsedCategoryId = categoryId && /^\d+$/.test(categoryId) ? Number(categoryId) : null;
  const parsedScheduleFromUrl = parseCategoryBookingSearchParams(location.search);

  const rawIsAcParam = searchParams.get("is_ac");
  const initialIsAc: boolean | null =
    rawIsAcParam === "true" ? true : rawIsAcParam === "false" ? false : null;

  const backFromState =
    routeState?.backTo &&
    (routeState.backTo.startsWith("/categories") || routeState.backTo.startsWith("/rooms"))
      ? routeState.backTo
      : null;

  const [selectedAc, setSelectedAc] = useState<boolean | null>(initialIsAc);
  const [minPropertyDateTimeLocal, setMinPropertyDateTimeLocal] = useState<string>(() =>
    formatNextPropertyMinuteLocal()
  );
  const [bookingType, setBookingType] = useState<BookingType>(
    parsedScheduleFromUrl?.bookingType ?? "hourly"
  );
  const [checkInLocal, setCheckInLocal] = useState<string>(
    () => parsedScheduleFromUrl?.checkInLocal ?? formatNextPropertyMinuteLocal()
  );
  const [durationInput, setDurationInput] = useState<string>(() => {
    if (parsedScheduleFromUrl) {
      const ci = parsePropertyDateTimeLocalToDate(parsedScheduleFromUrl.checkInLocal);
      const co = parsePropertyDateTimeLocalToDate(parsedScheduleFromUrl.checkOutLocal);
      if (ci && co && co.getTime() > ci.getTime()) {
        const diffHours = Math.round((co.getTime() - ci.getTime()) / 3600000);
        if (diffHours >= 1) {
          return parsedScheduleFromUrl.bookingType === "full_day"
            ? String(Math.max(1, Math.round(diffHours / 24)))
            : String(diffHours);
        }
      }
    }
    return "2";
  });
  const [guestCount, setGuestCount] = useState<string>(
    parsedScheduleFromUrl?.guestCountInput ?? "1"
  );
  const [checkInInlineError, setCheckInInlineError] = useState<string | null>(() =>
    parsedScheduleFromUrl?.checkInLocal
      ? validateGuestCheckInLocal(parsedScheduleFromUrl.checkInLocal)
      : null
  );
  const [checkingAvail, setCheckingAvail] = useState(false);
  const [availError, setAvailError] = useState<string | null>(null);
  const [verifiedOption, setVerifiedOption] = useState<PublicCategoryOption | null>(null);
  const [slotUnavailableDates, setSlotUnavailableDates] = useState<string[]>([]);
  const availAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      availAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    setVerifiedOption(null);
    setAvailError(null);
    setSlotUnavailableDates([]);
    if (rawIsAcParam === "true") setSelectedAc(true);
    else if (rawIsAcParam === "false") setSelectedAc(false);
    else setSelectedAc(null);
  }, [parsedCategoryId, rawIsAcParam]);

  useEffect(() => {
    const updateMin = (nextMinLocal: string, nowMs: number) => {
      setMinPropertyDateTimeLocal(nextMinLocal);
      const nextErr = checkInLocal.trim() ? validateGuestCheckInLocal(checkInLocal, nowMs) : null;
      setCheckInInlineError(nextErr);
      if (nextErr) {
        setVerifiedOption(null);
      }
    };
    return subscribePropertyMinuteRollover({
      onMinuteChange: (nextMinLocal, nowMs) => updateMin(nextMinLocal, nowMs),
    });
  }, [checkInLocal]);

  const {
    data: detail,
    loading,
    error,
    reload,
  } = useAsyncData(
    async (signal) => {
      if (parsedCategoryId === null) {
        throw new Error("Invalid room category identifier.");
      }
      return fetchPublicCategoryDetail(parsedCategoryId, undefined, signal);
    },
    [parsedCategoryId]
  );

  const variants = detail?.variants ?? [];
  const selectedOption =
    variants.find((v) => v.is_ac === selectedAc) ?? variants[0] ?? null;

  useEffect(() => {
    if (selectedOption && selectedAc === null && selectedOption.is_ac !== null) {
      setSelectedAc(selectedOption.is_ac);
    }
  }, [selectedAc, selectedOption]);

  useEffect(() => {
    if (!selectedOption) return;
    if (!parsedScheduleFromUrl) {
      setDurationInput(String(Math.max(1, selectedOption.min_booking_hours || 2)));
    }
  }, [selectedOption?.option_key]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSelectAc = useCallback(
    (nextAc: boolean | null) => {
      setSelectedAc(nextAc);
      setVerifiedOption(null);
      setAvailError(null);
      setSlotUnavailableDates([]);
      const next = new URLSearchParams(searchParams);
      if (typeof nextAc === "boolean") {
        next.set("is_ac", nextAc ? "true" : "false");
      } else {
        next.delete("is_ac");
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  const handleAvailabilitySubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail || !selectedOption) return;

    const minHours = Math.max(1, selectedOption.min_booking_hours || 1);
    const parsedDuration = Number(durationInput);
    if (!Number.isInteger(parsedDuration) || parsedDuration < 1) {
      setAvailError(
        bookingType === "hourly"
          ? `Please enter a whole number of hours (minimum ${minHours}).`
          : "Please enter a whole number of 24-hour days."
      );
      return;
    }

    const checkOutLocal = addPropertyHoursLocal(
      checkInLocal,
      bookingType === "full_day" ? parsedDuration * 24 : parsedDuration
    );
    const validation = validateGuestAvailabilityInput({
      bookingType,
      checkInLocal,
      checkOutLocal,
      guestCountInput: guestCount,
      minBookingHours: minHours,
      maxOccupancy: selectedOption.max_occupancy,
    });
    if (!validation.ok) {
      setAvailError(validation.error);
      setVerifiedOption(null);
      return;
    }

    availAbortRef.current?.abort();
    const controller = new AbortController();
    availAbortRef.current = controller;

    setCheckingAvail(true);
    setAvailError(null);

    try {
      const response = await fetchPublicCategoryDetail(
        detail.category.id,
        {
          is_ac: selectedOption.is_ac,
          booking_type: bookingType,
          check_in_at: validation.checkInIso,
          check_out_at: validation.checkOutIso,
          guest_count: validation.guestCount,
        },
        controller.signal
      );
      if (controller.signal.aborted) return;
      const matched =
        response.variants.find((v) => v.is_ac === selectedOption.is_ac) ??
        response.variants[0] ??
        null;
      setVerifiedOption(matched);
      const checkedDateKey = checkInLocal.slice(0, 10);
      if (matched && checkedDateKey) {
        if (matched.is_price_configured && matched.available_rooms_count === 0) {
          setSlotUnavailableDates((prev) =>
            prev.includes(checkedDateKey) ? prev : [...prev, checkedDateKey]
          );
        } else {
          setSlotUnavailableDates((prev) => prev.filter((d) => d !== checkedDateKey));
        }
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setVerifiedOption(null);
      setAvailError(err instanceof Error ? err.message : "Could not check category availability.");
    } finally {
      if (!controller.signal.aborted) {
        setCheckingAvail(false);
      }
    }
  };

  if (parsedCategoryId === null) {
    return (
      <section className="section">
        <div className="container">
          <EmptyState
            title="Invalid room category"
            message="The requested category link is not valid."
            action={
              <ButtonLink to="/categories" variant="primary">
                Browse Categories
              </ButtonLink>
            }
          />
        </div>
      </section>
    );
  }

  if (loading) {
    return (
      <section className="section">
        <div className="container">
          <LoadingState label="Loading room category details..." />
        </div>
      </section>
    );
  }

  if (error || !detail || !selectedOption) {
    return (
      <section className="section">
        <div className="container">
          <ErrorState
            title="Could not load room category"
            message={error ?? "This room category is unavailable or could not be found."}
            onRetry={reload}
          />
        </div>
      </section>
    );
  }

  const { category } = detail;
  const branch = category.branch;
  const backToCategoriesUrl =
    backFromState ?? `/categories?branch_id=${category.branch_id}`;
  const preservedDraftGuestForm = isRouteStateForCategory(routeState, category.id)
    ? sanitizeDraftGuestForm(routeState?.draftGuestForm)
    : undefined;

  return (
    <section className="section">
      <div className="container">
        <div className="detail-back-row">
          <ButtonLink to={backToCategoriesUrl} variant="ghost" size="sm">
            <ArrowLeft size={16} aria-hidden="true" />
            Back to Categories
          </ButtonLink>
        </div>

        <nav className="booking-stepper" aria-label="Booking journey steps">
          <span className="booking-step-pill booking-step-done">1. Branch &amp; Category</span>
          <span className="booking-step-pill booking-step-active">2. Slot &amp; Duration</span>
          <span className="booking-step-pill">3. Guest Details</span>
          <span className="booking-step-pill">4. Review &amp; Confirm</span>
        </nav>

        <div className="detail-layout">
          <div className="detail-main-col">
            <Card>
              <CardBody className="detail-card-body">
                <div className="detail-badges-row">
                  <span className="badge badge-gold">{category.name}</span>
                  {selectedOption.ac_label ? (
                    <span
                      className={`badge ${selectedOption.is_ac ? "badge-ac" : "badge-non-ac"}`}
                    >
                      {selectedOption.is_ac ? (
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
                  ) : null}
                  <span
                    className={`badge ${selectedOption.available_rooms_count > 0 && selectedOption.is_price_configured ? "badge-success" : "badge-warning"}`}
                  >
                    {selectedOption.available_rooms_count} room
                    {selectedOption.available_rooms_count === 1 ? "" : "s"} currently open
                  </span>
                </div>

                <div>
                  <h1>
                    {category.name}
                    {selectedOption.ac_label ? ` · ${selectedOption.ac_label}` : ""}
                  </h1>
                  {branch ? (
                    <p style={{ marginTop: "10px", fontSize: "1rem" }}>
                      <MapPin
                        size={16}
                        style={{ verticalAlign: "text-bottom", marginRight: "6px" }}
                        aria-hidden="true"
                      />
                      {branch.name} &middot; {branch.city}
                      {branch.state ? `, ${branch.state}` : ""}
                    </p>
                  ) : null}
                </div>

                <figure className="detail-media-frame" style={{ margin: 0 }}>
                  <img
                    src={resolveCategoryPhoto(selectedOption.is_ac, branch).src}
                    alt={resolveCategoryPhoto(selectedOption.is_ac, branch).alt}
                  />
                  <figcaption className="media-caption">
                    {branch?.name ?? "HotelHGrand"} &middot;{" "}
                    {selectedOption.ac_label || category.name} interior preview
                  </figcaption>
                </figure>

                <p>
                  {sanitizePublicCategoryDescription(category.description) ??
                    "Refined HotelHGrand category accommodation."}
                </p>

                <CategoryDetailsPricingGrid category={category} option={selectedOption} />

                <div className="room-specs-row">
                  <span className="room-spec-item">
                    <Users size={15} aria-hidden="true" />
                    Max {selectedOption.max_occupancy} guest
                    {selectedOption.max_occupancy === 1 ? "" : "s"}
                  </span>
                  <span className="room-spec-item">
                    <Clock size={15} aria-hidden="true" />
                    Min {selectedOption.min_booking_hours} hour
                    {selectedOption.min_booking_hours === 1 ? "" : "s"}
                  </span>
                </div>

                {selectedOption.amenities.length > 0 ? (
                  <div>
                    <h2 style={{ fontSize: "1.125rem", marginBottom: "12px" }}>
                      Category Amenities
                    </h2>
                    <div className="amenities-list">
                      {selectedOption.amenities.map((amenity) => (
                        <span key={amenity} className="amenity-chip">
                          <Check size={13} aria-hidden="true" />
                          {amenity}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                {branch ? (
                  <div className="detail-branch-box">
                    <div>
                      <div className="field-label">Property Details</div>
                      <strong>{branch.name}</strong>
                      <p className="rate-subtext">
                        {[branch.address, branch.city].filter(Boolean).join(", ")}
                        {branch.phone ? ` · ${branch.phone}` : ""}
                      </p>
                    </div>
                    <Link to={`/categories?branch_id=${branch.id}`} className="btn btn-secondary btn-sm">
                      Branch Categories
                    </Link>
                  </div>
                ) : null}
              </CardBody>
            </Card>
          </div>

          <aside>
            <CategoryAvailabilityCard
              categoryId={category.id}
              categoryName={category.name}
              variants={variants}
              selectedOption={selectedOption}
              onSelectAc={handleSelectAc}
              bookingType={bookingType}
              minPropertyDateTimeLocal={minPropertyDateTimeLocal}
              checkInLocal={checkInLocal}
              durationInput={durationInput}
              guestCount={guestCount}
              checkInInlineError={checkInInlineError}
              checkingAvail={checkingAvail}
              availError={availError}
              verifiedOption={verifiedOption}
              unavailableDates={slotUnavailableDates}
              backToCategoriesUrl={backToCategoriesUrl}
              preservedDraftGuestForm={preservedDraftGuestForm}
              onBookingTypeChange={(nextType) => {
                setBookingType(nextType);
                setVerifiedOption(null);
                setAvailError(null);
                setSlotUnavailableDates([]);
              }}
              onCheckInChange={(val) => {
                const prevTime = checkInLocal.slice(11, 16);
                const nextTime = val.slice(11, 16);
                if (prevTime !== nextTime) {
                  setSlotUnavailableDates([]);
                }
                setCheckInLocal(val);
                setCheckInInlineError(validateGuestCheckInLocal(val));
                setVerifiedOption(null);
                setAvailError(null);
              }}
              onDurationChange={(val) => {
                setDurationInput(val);
                setVerifiedOption(null);
                setAvailError(null);
                setSlotUnavailableDates([]);
              }}
              onGuestCountChange={(val) => {
                setGuestCount(val);
                setVerifiedOption(null);
                setAvailError(null);
                setSlotUnavailableDates([]);
              }}
              onSubmit={handleAvailabilitySubmit}
            />
          </aside>
        </div>
      </div>
    </section>
  );
}
