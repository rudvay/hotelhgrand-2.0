import { Building2, CalendarClock, Layers, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import {
  BookingCalendarPanel,
  BookingCalendarPicker,
  combinePropertyDateAndTime,
  splitPropertyDateTimeLocal,
} from "../components/common/BookingCalendarPicker";
import { Button } from "../components/common/Button";
import { Card, CardBody } from "../components/common/Card";
import { CategoryCard } from "../components/common/CategoryCard";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicBranches, fetchPublicCategories } from "../services/publicApi";
import type { AcFilterValue, BookingType } from "../types/api";
import {
  validateGuestAvailabilityInput,
  validateGuestCheckInLocal,
} from "../utils/availability";
import { formatBookingDateTime } from "../utils/operations";
import {
  addPropertyHoursLocal,
  formatNextPropertyMinuteLocal,
  subscribePropertyMinuteRollover,
} from "../utils/propertyTime";

export function CategoriesPage() {
  const [searchParams, setSearchParams] = useSearchParams();

  const branchParam = searchParams.get("branch_id") ?? "";
  const categoryParam = searchParams.get("category_id") ?? "";
  const acParam = (searchParams.get("ac") ?? "all") as AcFilterValue;

  const branchId = /^\d+$/.test(branchParam) ? Number(branchParam) : undefined;
  const categoryId = /^\d+$/.test(categoryParam) ? Number(categoryParam) : undefined;
  const acFilter: AcFilterValue =
    acParam === "ac" || acParam === "non_ac" ? acParam : "all";
  const isAcQuery = acFilter === "ac" ? true : acFilter === "non_ac" ? false : undefined;

  const [minPropertyDateTimeLocal, setMinPropertyDateTimeLocal] = useState<string>(() =>
    formatNextPropertyMinuteLocal()
  );
  const [checkInLocal, setCheckInLocal] = useState<string>(() => formatNextPropertyMinuteLocal());
  const [durationHours, setDurationHours] = useState<string>("2");
  const [guestCount, setGuestCount] = useState<string>("1");
  const [bookingType, setBookingType] = useState<BookingType>("hourly");
  const [calendarOpen, setCalendarOpen] = useState<boolean>(false);
  const [slotError, setSlotError] = useState<string | null>(null);
  const [checkInInlineError, setCheckInInlineError] = useState<string | null>(null);
  const [activeSlot, setActiveSlot] = useState<{
    checkInIso: string;
    checkOutIso: string;
    checkInLocal: string;
    checkOutLocal: string;
    guestCount: number;
    bookingType: BookingType;
  } | null>(null);

  useEffect(() => {
    const updateMin = (nextMinLocal: string, nowMs: number) => {
      setMinPropertyDateTimeLocal(nextMinLocal);
      setCheckInInlineError(
        checkInLocal.trim() ? validateGuestCheckInLocal(checkInLocal, nowMs) : null
      );
    };
    return subscribePropertyMinuteRollover({
      onMinuteChange: (nextMinLocal, nowMs) => updateMin(nextMinLocal, nowMs),
    });
  }, [checkInLocal]);

  const parsedDuration = Number(durationHours);
  const computedCheckOutLocal = useMemo(() => {
    if (!Number.isInteger(parsedDuration) || parsedDuration < 1) {
      return "";
    }
    const hoursToAdd = bookingType === "full_day" ? parsedDuration * 24 : parsedDuration;
    return addPropertyHoursLocal(checkInLocal, hoursToAdd);
  }, [bookingType, checkInLocal, parsedDuration]);

  const {
    data: branches,
    loading: branchesLoading,
    error: branchesError,
  } = useAsyncData((signal) => fetchPublicBranches(signal), []);

  const {
    data: categoriesResponse,
    loading: categoriesLoading,
    error: categoriesError,
    reload: reloadCategories,
  } = useAsyncData(
    (signal) =>
      fetchPublicCategories(
        {
          branch_id: branchId,
          category_id: categoryId,
          is_ac: isAcQuery,
          booking_type: activeSlot?.bookingType ?? bookingType,
          check_in_at: activeSlot?.checkInIso,
          check_out_at: activeSlot?.checkOutIso,
          guest_count: activeSlot?.guestCount,
        },
        signal
      ),
    [
      branchId,
      categoryId,
      isAcQuery,
      activeSlot?.checkInIso,
      activeSlot?.checkOutIso,
      activeSlot?.guestCount,
      activeSlot?.bookingType,
    ]
  );

  const uniqueCategoryFilterItems = useMemo(() => {
    if (!categoriesResponse?.categories) {
      return [];
    }
    const map = new Map<number, string>();
    for (const opt of categoriesResponse.categories) {
      if (!map.has(opt.category_id)) {
        const label =
          !branchId && opt.branch?.name ? `${opt.name} (${opt.branch.name})` : opt.name;
        map.set(opt.category_id, label);
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [categoriesResponse, branchId]);

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (!value || value === "all") {
      next.delete(key);
    } else {
      next.set(key, value);
    }
    if (key === "branch_id") {
      next.delete("category_id");
    }
    setSearchParams(next);
  };

  const resetFilters = () => {
    setSearchParams(new URLSearchParams());
    setActiveSlot(null);
    setSlotError(null);
  };

  const handleCheckSlotSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSlotError(null);

    const nextMinErr = validateGuestCheckInLocal(checkInLocal);
    if (nextMinErr) {
      setCheckInInlineError(nextMinErr);
      setSlotError(nextMinErr);
      return;
    }

    if (!Number.isInteger(parsedDuration) || parsedDuration < 1) {
      setSlotError(
        bookingType === "hourly"
          ? "Please enter a valid whole-hour stay duration (at least 1 hour)."
          : "Please enter a valid number of 24-hour days (at least 1 day)."
      );
      return;
    }

    const validation = validateGuestAvailabilityInput({
      bookingType,
      checkInLocal,
      checkOutLocal: computedCheckOutLocal,
      guestCountInput: guestCount,
      minBookingHours: 1,
    });
    if (!validation.ok) {
      setSlotError(validation.error);
      return;
    }

    setActiveSlot({
      checkInIso: validation.checkInIso,
      checkOutIso: validation.checkOutIso,
      checkInLocal,
      checkOutLocal: computedCheckOutLocal,
      guestCount: validation.guestCount,
      bookingType,
    });
  };

  const selectedBranch = branches?.find((b) => b.id === branchId) ?? null;
  const options = categoriesResponse?.categories ?? [];
  const totalCount = options.length;

  return (
    <>
      <section className="page-hero-band">
        <div className="container">
          <div className="section-header" style={{ marginBottom: 0 }}>
            <span className="eyebrow" style={{ color: "var(--color-accent-on-dark)" }}>
              Room Categories
            </span>
            <h1>
              {selectedBranch ? `Room Categories · ${selectedBranch.name}` : "Explore Room Categories"}
            </h1>
            <p>
              Select a property branch and browse available AC and Non-AC categories with package
              pricing and live slot availability counts. Physical rooms are automatically assigned on
              confirmation.
            </p>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <nav className="booking-stepper" aria-label="Booking journey steps">
            <span className="booking-step-pill booking-step-active">1. Branch &amp; Category</span>
            <span className="booking-step-pill">2. Slot &amp; Duration</span>
            <span className="booking-step-pill">3. Guest Details</span>
            <span className="booking-step-pill">4. Review &amp; Confirm</span>
          </nav>

          <div className="filters-panel" role="search" aria-label="Filter room categories">
          <div className="filters-grid">
            <div className="field-group">
              <label htmlFor="filter-branch" className="field-label">
                Branch
              </label>
              <select
                id="filter-branch"
                className="select"
                value={branchId ? String(branchId) : ""}
                onChange={(e) => updateParam("branch_id", e.target.value)}
                disabled={branchesLoading}
              >
                <option value="">All active branches</option>
                {branches?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.city})
                  </option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="filter-category" className="field-label">
                Category
              </label>
              <select
                id="filter-category"
                className="select"
                value={categoryId ? String(categoryId) : ""}
                onChange={(e) => updateParam("category_id", e.target.value)}
              >
                <option value="">All categories</option>
                {uniqueCategoryFilterItems.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="filter-ac" className="field-label">
                Air Conditioning
              </label>
              <select
                id="filter-ac"
                className="select"
                value={acFilter}
                onChange={(e) => updateParam("ac", e.target.value)}
              >
                <option value="all">AC &amp; Non-AC</option>
                <option value="ac">AC only</option>
                <option value="non_ac">Non-AC only</option>
              </select>
            </div>

            <div className="filters-actions">
              <Button
                variant="secondary"
                onClick={resetFilters}
                disabled={!branchId && !categoryId && acFilter === "all" && !activeSlot}
              >
                <RotateCcw size={15} aria-hidden="true" />
                Reset
              </Button>
            </div>
          </div>

          {branchesError ? (
            <p className="rate-subtext" style={{ color: "var(--color-danger)", marginTop: "10px" }}>
              Could not load branch filter options: {branchesError}
            </p>
          ) : null}
        </div>

        <Card style={{ marginBottom: "28px" }}>
          <CardBody className="detail-card-body">
            <div className="avail-header" style={{ marginBottom: "12px" }}>
              <CalendarClock size={20} className="avail-header-icon" aria-hidden="true" />
              <h2 style={{ fontSize: "1.125rem" }}>Check Availability for Your Time Window</h2>
            </div>
            <form onSubmit={handleCheckSlotSubmit} className="filters-grid filters-grid-availability" noValidate>
              <div className="field-group">
                <label htmlFor="browse-stay-type" className="field-label">
                  Stay option
                </label>
                <select
                  id="browse-stay-type"
                  className="select"
                  value={bookingType}
                  onChange={(e) => {
                    setBookingType(e.target.value as BookingType);
                    setActiveSlot(null);
                  }}
                >
                  <option value="hourly">Hourly stay</option>
                  <option value="full_day">Full-day stay (24h)</option>
                </select>
              </div>

              <div className="field-group field-group-checkin">
                <label htmlFor="browse-check-in-date-trigger" className="field-label">
                  Check-in (IST)
                </label>
                <BookingCalendarPicker
                  idPrefix="browse-check-in"
                  value={checkInLocal}
                  minDateTimeLocal={minPropertyDateTimeLocal}
                  open={calendarOpen}
                  onOpenChange={setCalendarOpen}
                  hideInlinePanel
                  invalid={Boolean(checkInInlineError)}
                  onChange={(val) => {
                    setCheckInLocal(val);
                    setCheckInInlineError(validateGuestCheckInLocal(val));
                    setActiveSlot(null);
                  }}
                />
              </div>

              <div className="field-group">
                <label htmlFor="browse-duration" className="field-label">
                  {bookingType === "hourly" ? "Duration (Hours)" : "Duration (Days)"}
                </label>
                <input
                  id="browse-duration"
                  type="number"
                  min={1}
                  max={bookingType === "hourly" ? 240 : 30}
                  step={1}
                  className="input"
                  value={durationHours}
                  onChange={(e) => {
                    setDurationHours(e.target.value);
                    setActiveSlot(null);
                  }}
                />
              </div>

              <div className="field-group">
                <label htmlFor="browse-guests" className="field-label">
                  Guests
                </label>
                <input
                  id="browse-guests"
                  type="number"
                  min={1}
                  max={10}
                  step={1}
                  className="input"
                  value={guestCount}
                  onChange={(e) => {
                    setGuestCount(e.target.value);
                    setActiveSlot(null);
                  }}
                />
              </div>

              <div className="filters-actions">
                <Button type="submit" variant="primary" disabled={Boolean(checkInInlineError)}>
                  Check Availability
                </Button>
              </div>
            </form>

            {calendarOpen ? (
              <div className="booking-calendar-drawer">
                <BookingCalendarPanel
                  idPrefix="browse-check-in"
                  selectedDateKey={splitPropertyDateTimeLocal(checkInLocal, minPropertyDateTimeLocal).dateKey}
                  minDateKey={minPropertyDateTimeLocal.slice(0, 10)}
                  onSelectDateKey={(nextDateKey) => {
                    const { timePart } = splitPropertyDateTimeLocal(
                      checkInLocal,
                      minPropertyDateTimeLocal
                    );
                    const nextVal = combinePropertyDateAndTime(
                      nextDateKey,
                      timePart,
                      minPropertyDateTimeLocal
                    );
                    setCheckInLocal(nextVal);
                    setCheckInInlineError(validateGuestCheckInLocal(nextVal));
                    setActiveSlot(null);
                    setCalendarOpen(false);
                  }}
                />
              </div>
            ) : null}

            {checkInInlineError || slotError ? (
              <p className="booking-field-error" role="alert" style={{ marginTop: "10px" }}>
                {checkInInlineError ?? slotError}
              </p>
            ) : computedCheckOutLocal ? (
              <p className="field-hint" style={{ marginTop: "10px" }}>
                Check-out in IST: {formatBookingDateTime(`${computedCheckOutLocal}:00+05:30`)} IST
                {activeSlot
                  ? ` · Showing slot availability and calculated prices for ${activeSlot.guestCount} guest(s).`
                  : " · Click Check Availability to verify slot availability and total price."}
              </p>
            ) : null}
          </CardBody>
        </Card>

        {!categoriesLoading && !categoriesError ? (
          <div className="results-toolbar">
            <div className="results-count" aria-live="polite">
              <Layers size={16} aria-hidden="true" />
              <span>
                {totalCount} category {totalCount === 1 ? "option" : "options"}
                {selectedBranch ? ` at ${selectedBranch.name}` : ""}
              </span>
            </div>
            {selectedBranch ? (
              <span className="badge badge-navy">
                <Building2 size={13} aria-hidden="true" />
                {selectedBranch.code}
              </span>
            ) : null}
          </div>
        ) : null}

        {categoriesLoading ? <LoadingState label="Loading room categories..." /> : null}

        {!categoriesLoading && categoriesError ? (
          <ErrorState
            title="Could not load room categories"
            message={categoriesError}
            onRetry={reloadCategories}
          />
        ) : null}

        {!categoriesLoading && !categoriesError && options.length === 0 ? (
          <EmptyState
            icon={<Layers size={24} />}
            title="No room categories matched your filters"
            message={
              branchId || categoryId || acFilter !== "all"
                ? "Try resetting your filters or selecting another branch."
                : "Room categories will appear here once configured by hotel management."
            }
            action={
              branchId || categoryId || acFilter !== "all" ? (
                <Button variant="secondary" onClick={resetFilters}>
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        ) : null}

        {!categoriesLoading && !categoriesError && options.length > 0 ? (
          <div className="grid grid-3">
            {options.map((opt) => (
              <CategoryCard
                key={opt.option_key}
                option={opt}
                availabilityChecked={Boolean(categoriesResponse?.availability_checked)}
                bookingType={activeSlot?.bookingType ?? bookingType}
                checkInLocal={activeSlot?.checkInLocal}
                checkOutLocal={activeSlot?.checkOutLocal}
                guestCountInput={activeSlot ? String(activeSlot.guestCount) : guestCount}
              />
            ))}
          </div>
        ) : null}
        </div>
      </section>
    </>
  );
}
