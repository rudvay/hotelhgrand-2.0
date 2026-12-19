import {
  ArrowRight,
  BedDouble,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  ExternalLink,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  ShieldCheck,
  Snowflake,
  Sparkles,
  Tag,
  Users,
  Utensils,
  Wifi,
  Wind,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button, ButtonLink } from "../components/common/Button";
import { Card, CardBody } from "../components/common/Card";
import { ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicBranches, fetchPublicCategories } from "../services/publicApi";
import type { PublicBranch, PublicCategoryOption, PublicPricingPackage } from "../types/api";
import { formatInr } from "../utils/format";
import {
  HOTEL_BRAND_ASSETS,
  HOTEL_GALLERY_ITEMS,
  type HotelGalleryItem,
} from "../utils/hotelMedia";
import { useScrollReveal } from "../utils/scrollReveal";

const VERIFIED_FACILITIES = [
  {
    code: "01",
    icon: Clock,
    title: "Flexible Hourly & Full-Day",
    description:
      "Reserve 1h, 2h, 4h, 6h, 12h, or 24h stay packages tailored to short city transit, work stopovers, or overnight rest.",
  },
  {
    code: "02",
    icon: Snowflake,
    title: "AC & Non-AC Comfort Rooms",
    description:
      "Choose air-conditioned or well-ventilated Non-AC private rooms across active Hyderabad properties.",
  },
  {
    code: "03",
    icon: Sparkles,
    title: "Clean, Prepared Interiors",
    description:
      "Housekeeping turnover readiness is tracked before any physical room is assigned internally to arriving guests.",
  },
  {
    code: "04",
    icon: ShieldCheck,
    title: "24/7 Front Desk & Arrival Support",
    description:
      "Round-the-clock desk availability with direct phone, WhatsApp, and verified branch directions.",
  },
  {
    code: "05",
    icon: Wifi,
    title: "Essential Room Amenities",
    description:
      "Category accommodations feature practical guest essentials such as Wi-Fi, TV, attached bath, and parking where listed.",
  },
  {
    code: "06",
    icon: Tag,
    title: "Transparent Fixed Tariffs",
    description:
      "Published duration packages cover 2 guests per room with explicit ₹300 extra-guest pricing up to 4 guests maximum.",
  },
];

type GalleryCategoryFilter = "all" | HotelGalleryItem["category"];

function summarizeCategoryVariantGroup(
  options: PublicCategoryOption[],
  isAcTarget: boolean
): {
  availableRoomsCount: number;
  branchCount: number;
  standardPackages: PublicPricingPackage[];
  startingPrice: number | null;
} {
  const matching = options.filter((opt) =>
    isAcTarget ? opt.is_ac === true : opt.is_ac === false
  );
  const availableRoomsCount = matching.reduce(
    (sum, opt) => sum + Math.max(0, opt.available_rooms_count || 0),
    0
  );
  const branchIds = new Set(matching.map((opt) => opt.branch_id));

  const pkgByHours = new Map<number, PublicPricingPackage>();
  let lowestRate: number | null = null;

  for (const opt of matching) {
    const pkgs = opt.pricing_packages ?? [];
    for (const pkg of pkgs) {
      if (!pkg.is_special) {
        if (!pkgByHours.has(pkg.duration_hours)) {
          pkgByHours.set(pkg.duration_hours, pkg);
        }
        if (lowestRate === null || pkg.package_price < lowestRate) {
          lowestRate = pkg.package_price;
        }
      }
    }
    if (pkgs.length === 0 && typeof opt.hourly_rate === "number" && opt.hourly_rate > 0) {
      if (lowestRate === null || opt.hourly_rate < lowestRate) {
        lowestRate = opt.hourly_rate;
      }
    }
  }

  const standardPackages = Array.from(pkgByHours.values()).sort(
    (a, b) => a.duration_hours - b.duration_hours
  );

  return {
    availableRoomsCount,
    branchCount: branchIds.size,
    standardPackages,
    startingPrice: lowestRate,
  };
}

function formatTelHref(rawPhone: string | null | undefined): string | null {
  if (!rawPhone) return null;
  const cleaned = rawPhone.replace(/[^\d+]/g, "");
  return cleaned || null;
}

function formatWhatsAppHref(rawPhone: string | null | undefined): string | null {
  if (!rawPhone) return null;
  const digits = rawPhone.replace(/\D/g, "");
  if (digits.length === 10) return `https://wa.me/91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return `https://wa.me/${digits}`;
  return null;
}

export function HomePage() {
  const {
    data: branches,
    loading: branchesLoading,
    error: branchesError,
    reload: reloadBranches,
  } = useAsyncData((signal) => fetchPublicBranches(signal), []);

  const {
    data: categoriesResponse,
    loading: categoriesLoading,
    error: categoriesError,
    reload: reloadCategories,
  } = useAsyncData((signal) => fetchPublicCategories({}, signal), []);

  const [galleryFilter, setGalleryFilter] = useState<GalleryCategoryFilter>("all");
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [selectedContactBranchId, setSelectedContactBranchId] = useState<number | null>(null);

  const aboutReveal = useScrollReveal<HTMLElement>();
  const roomsReveal = useScrollReveal<HTMLElement>();
  const facilitiesReveal = useScrollReveal<HTMLElement>();
  const galleryReveal = useScrollReveal<HTMLElement>();
  const contactReveal = useScrollReveal<HTMLElement>();

  const activeBranches: PublicBranch[] = branches ?? [];
  const activeBranchCount = activeBranches.length;
  const allCategoryOptions: PublicCategoryOption[] = categoriesResponse?.categories ?? [];

  const nonAcSummary = useMemo(
    () => summarizeCategoryVariantGroup(allCategoryOptions, false),
    [allCategoryOptions]
  );
  const acSummary = useMemo(
    () => summarizeCategoryVariantGroup(allCategoryOptions, true),
    [allCategoryOptions]
  );

  const filteredGallery = useMemo(() => {
    if (galleryFilter === "all") return [...HOTEL_GALLERY_ITEMS];
    return HOTEL_GALLERY_ITEMS.filter((item) => item.category === galleryFilter);
  }, [galleryFilter]);

  const activeLightboxItem =
    lightboxIndex !== null && lightboxIndex >= 0 && lightboxIndex < filteredGallery.length
      ? filteredGallery[lightboxIndex]
      : null;

  useEffect(() => {
    if (lightboxIndex === null) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLightboxIndex(null);
      } else if (event.key === "ArrowRight") {
        setLightboxIndex((prev) =>
          prev === null ? null : (prev + 1) % Math.max(1, filteredGallery.length)
        );
      } else if (event.key === "ArrowLeft") {
        setLightboxIndex((prev) =>
          prev === null
            ? null
            : (prev - 1 + Math.max(1, filteredGallery.length)) %
              Math.max(1, filteredGallery.length)
        );
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [filteredGallery.length, lightboxIndex]);

  const selectedContactBranch = useMemo(() => {
    if (activeBranches.length === 0) return null;
    if (selectedContactBranchId !== null) {
      const found = activeBranches.find((b) => b.id === selectedContactBranchId);
      if (found) return found;
    }
    return activeBranches[0];
  }, [activeBranches, selectedContactBranchId]);

  const selectedContactPhone = selectedContactBranch?.phone?.trim() || null;
  const selectedTelHref = formatTelHref(selectedContactPhone);
  const selectedWhatsAppHref = formatWhatsAppHref(
    selectedContactBranch?.whatsapp ?? selectedContactPhone
  );
  const selectedMapsUrl =
    selectedContactBranch?.google_maps_url &&
    /^https?:\/\//i.test(selectedContactBranch.google_maps_url.trim())
      ? selectedContactBranch.google_maps_url.trim()
      : null;

  return (
    <>
      {/* 1. Full-Screen Cinematic Hospitality Hero */}
      <section className="hero-band">
        <div className="hero-backdrop" aria-hidden="true">
          <img src={HOTEL_BRAND_ASSETS.heroBackdrop} alt="" className="hero-backdrop-img" />
          <div className="hero-backdrop-overlay" />
        </div>

        <div className="container hero-grid">
          <div className="hero-editorial-window">
            <div className="reveal-mask">
              <span
                className="eyebrow reveal-slide"
                style={{ color: "var(--color-accent-on-dark)", marginBottom: "16px" }}
              >
                HotelHGrand · Curated Urban Hospitality
              </span>
            </div>
            <div className="reveal-mask">
              <h1 className="reveal-slide reveal-slide-delay-1">
                Experience Comfort. Discover Luxury.
              </h1>
            </div>
            <div className="reveal-mask">
              <p
                className="hero-subtitle reveal-slide reveal-slide-delay-2"
                style={{ marginTop: "18px" }}
              >
                Unwind in clean, private AC and Non-AC rooms on your schedule with flexible 1-hour
                to 24-hour packages across Hyderabad and live availability verified at booking.
              </p>
            </div>
            <div className="hero-actions">
              <ButtonLink to="/categories" variant="primary" className="pill-cta-animated">
                Book Now
                <ArrowRight size={17} aria-hidden="true" />
              </ButtonLink>
              <ButtonLink
                to="/#rooms"
                variant="secondary"
                className="btn-hero-ghost pill-cta-animated"
              >
                Explore Rooms
              </ButtonLink>
            </div>

            <div className="hero-stats-grid" aria-label="Property highlights">
              <div className="hero-stat-card">
                <span className="hero-highlight-value">
                  {branchesLoading ? "..." : `${activeBranchCount || 4} Locations`}
                </span>
                <span className="hero-highlight-label">Across Hyderabad</span>
              </div>
              <div className="hero-stat-card">
                <span className="hero-highlight-value">1h – 24h</span>
                <span className="hero-highlight-label">Hourly &amp; Full-Day Stays</span>
              </div>
              <div className="hero-stat-card">
                <span className="hero-highlight-value">AC &amp; Non-AC</span>
                <span className="hero-highlight-label">Private Categories</span>
              </div>
              <div className="hero-stat-card">
                <span className="hero-highlight-value">2 Included · Max 4</span>
                <span className="hero-highlight-label">+₹300 per Extra Guest</span>
              </div>
            </div>
          </div>

          <figure className="hero-media-frame" style={{ margin: 0 }}>
            <img
              src="/assets/ac-room-hastinapuram.jpg"
              alt="HotelHGrand private AC room accommodation in Hyderabad"
            />
            <figcaption className="media-caption">
              HotelHGrand · Flexible Hourly Luxury in Hyderabad
            </figcaption>
          </figure>
        </div>
      </section>

      {/* 2. About Chapter */}
      <section
        id="about"
        ref={aboutReveal.ref}
        className={`section section-muted-band reveal-block ${aboutReveal.isVisible ? "is-visible" : ""}`}
      >
        <div className="container about-section-grid">
          <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
            <div className="section-header" style={{ marginBottom: 0 }}>
              <span className="eyebrow">About HotelHGrand</span>
              <h2>A Calm Pause in the Pace of Hyderabad</h2>
            </div>
            <p>
              HotelHGrand reimagines city hospitality with flexible hourly and full-day stays tailored
              for transit rest, focused stopovers between meetings, and unhurried private stays
              without paying unnecessary full-day tariffs.
            </p>
            <p>
              Every category is prepared with crisp linens and tracked housekeeping readiness between
              guest departures and arrivals, supported by straightforward tariffs and round-the-clock
              branch desk coordination.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", marginTop: "6px" }}>
              <ButtonLink to="/categories" variant="primary" size="sm" className="pill-cta-animated">
                Book Now
                <ArrowRight size={15} aria-hidden="true" />
              </ButtonLink>
              <ButtonLink to="/#rooms" variant="secondary" size="sm" className="pill-cta-animated">
                Explore Rooms
              </ButtonLink>
            </div>
          </div>

          <div className="about-photo-pair">
            <figure className="about-photo-card">
              <img
                src={HOTEL_BRAND_ASSETS.aboutReception}
                alt="HotelHGrand Hayathnagar welcome reception desk"
                loading="lazy"
              />
              <figcaption className="about-photo-caption">
                Welcome Reception · 24/7 Guest Support
              </figcaption>
            </figure>
            <figure className="about-photo-card">
              <img
                src={HOTEL_BRAND_ASSETS.aboutInterior}
                alt="HotelHGrand clean furnished guest room interior"
                loading="lazy"
              />
              <figcaption className="about-photo-caption">
                Prepared Private Guest Rooms
              </figcaption>
            </figure>
          </div>
        </div>
      </section>

      {/* 3. Image-Led Rooms Chapter (Asymmetric Editorial Spreads) */}
      <section
        id="rooms"
        ref={roomsReveal.ref}
        className={`section reveal-block ${roomsReveal.isVisible ? "is-visible" : ""}`}
      >
        <div className="container">
          <div className="section-header-row">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <span className="eyebrow">Our Rooms</span>
              <h2>AC &amp; Non-AC Room Categories</h2>
              <p style={{ maxWidth: "64ch" }}>
                Real-time category availability counts and hourly packages fetched directly from the
                backend. Branch selection and room readiness verification happen seamlessly inside the
                booking flow without exposing physical room numbers.
              </p>
            </div>
            <ButtonLink to="/categories" variant="primary" size="sm" className="pill-cta-animated">
              Check Live Slot Availability
              <ArrowRight size={15} aria-hidden="true" />
            </ButtonLink>
          </div>

          {categoriesLoading ? <LoadingState label="Loading live room categories and rates..." /> : null}
          {!categoriesLoading && categoriesError ? (
            <ErrorState
              title="Could not load live room availability"
              message={categoriesError}
              onRetry={reloadCategories}
            />
          ) : null}

          {!categoriesLoading && !categoriesError ? (
            <div className="room-editorial-stack">
              {/* AC Rooms Spread */}
              <article className="room-editorial-spread">
                <div className="room-editorial-visual">
                  <img
                    src="/assets/ac-room-hastinapuram.jpg"
                    alt="HotelHGrand AC double bedroom interior"
                    loading="lazy"
                  />
                </div>
                <div className="room-editorial-content">
                  <div>
                    <div className="room-editorial-header" style={{ marginBottom: "12px" }}>
                      <div className="detail-badges-row">
                        <span className="badge badge-ac">
                          <Snowflake size={12} aria-hidden="true" />
                          AC Rooms
                        </span>
                        <span className="badge badge-success">
                          <CheckCircle2 size={12} aria-hidden="true" />
                          {acSummary.availableRoomsCount} room
                          {acSummary.availableRoomsCount === 1 ? "" : "s"} open
                        </span>
                      </div>
                      {acSummary.startingPrice !== null ? (
                        <span className="badge badge-gold">
                          From {formatInr(acSummary.startingPrice)}
                        </span>
                      ) : null}
                    </div>
                    <h3>Climate-Controlled AC Accommodation</h3>
                    <p style={{ marginTop: "8px", fontSize: "0.95rem" }}>
                      Quiet, temperature-controlled private rooms across{" "}
                      {acSummary.branchCount || activeBranchCount || 4} Hyderabad properties for
                      restorative hourly or 24-hour stays.
                    </p>
                  </div>

                  {acSummary.standardPackages.length > 0 ? (
                    <div className="rate-pill-grid" aria-label="Live AC hourly rates">
                      {acSummary.standardPackages.map((pkg) => (
                        <div key={pkg.id} className="rate-pill-box">
                          <span className="rate-pill-dur">{pkg.duration_hours} Hours</span>
                          <span className="rate-pill-price">
                            {formatInr(pkg.package_price)}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="pricing-tile">
                      <span className="rate-subtext">
                        Select a branch and check-in time in booking to view live AC packages.
                      </span>
                    </div>
                  )}

                  <div className="room-card-footer">
                    <span className="rate-subtext">2 guests included · Max 4 (+₹300/extra)</span>
                    <ButtonLink
                      to="/categories?ac=ac"
                      variant="primary"
                      size="sm"
                      className="pill-cta-animated"
                    >
                      Book Now
                      <ArrowRight size={14} aria-hidden="true" />
                    </ButtonLink>
                  </div>
                </div>
              </article>

              {/* Non-AC Rooms Spread */}
              <article className="room-editorial-spread room-editorial-spread-reverse">
                <div className="room-editorial-visual">
                  <img
                    src="/assets/non-ac-room-hastinapuram.jpg"
                    alt="HotelHGrand Non-AC double bedroom interior"
                    loading="lazy"
                  />
                </div>
                <div className="room-editorial-content">
                  <div>
                    <div className="room-editorial-header" style={{ marginBottom: "12px" }}>
                      <div className="detail-badges-row">
                        <span className="badge badge-non-ac">
                          <Wind size={12} aria-hidden="true" />
                          Non-AC Rooms
                        </span>
                        <span className="badge badge-success">
                          <CheckCircle2 size={12} aria-hidden="true" />
                          {nonAcSummary.availableRoomsCount} room
                          {nonAcSummary.availableRoomsCount === 1 ? "" : "s"} open
                        </span>
                      </div>
                      {nonAcSummary.startingPrice !== null ? (
                        <span className="badge badge-gold">
                          From {formatInr(nonAcSummary.startingPrice)}
                        </span>
                      ) : null}
                    </div>
                    <h3>Non-AC Comfort Accommodation</h3>
                    <p style={{ marginTop: "8px", fontSize: "0.95rem" }}>
                      Well-ventilated private rooms across{" "}
                      {nonAcSummary.branchCount || activeBranchCount || 4} branches, eligible for
                      Monday ₹99 (1h) and Thursday ₹299 (2h) Non-AC weekday specials.
                    </p>
                  </div>

                  {nonAcSummary.standardPackages.length > 0 ? (
                    <div className="rate-pill-grid" aria-label="Live Non-AC hourly rates">
                      {nonAcSummary.standardPackages.map((pkg) => (
                        <div key={pkg.id} className="rate-pill-box">
                          <span className="rate-pill-dur">
                            {pkg.duration_hours} Hour{pkg.duration_hours === 1 ? "" : "s"}
                          </span>
                          <span className="rate-pill-price">
                            {formatInr(pkg.package_price)}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="pricing-tile">
                      <span className="rate-subtext">
                        Select a branch and check-in time in booking to view live Non-AC packages.
                      </span>
                    </div>
                  )}

                  <div className="room-card-footer">
                    <span className="rate-subtext">2 guests included · Max 4 (+₹300/extra)</span>
                    <ButtonLink
                      to="/categories?ac=non_ac"
                      variant="primary"
                      size="sm"
                      className="pill-cta-animated"
                    >
                      Book Now
                      <ArrowRight size={14} aria-hidden="true" />
                    </ButtonLink>
                  </div>
                </div>
              </article>
            </div>
          ) : null}

          {/* Non-AC Weekday Offers & Approved Occupancy Policy */}
          <div className="offers-grid" style={{ marginTop: "28px" }}>
            <article className="offer-card offer-card-featured">
              <div>
                <div className="detail-badges-row" style={{ marginBottom: "12px" }}>
                  <span className="badge badge-gold">Every Monday</span>
                  <span className="badge badge-non-ac">Non-AC Rooms Only</span>
                </div>
                <div className="offer-price-row">
                  <h3>Monday 1-Hour Express Stay</h3>
                  <span className="offer-price-value">₹99</span>
                </div>
                <p style={{ marginTop: "8px", fontSize: "0.9375rem" }}>
                  Standard Non-AC 1-hour package at ₹99 when check-in falls on Monday (Asia/Kolkata
                  time). Offer applies strictly to Non-AC categories.
                </p>
              </div>
              <div className="room-card-footer">
                <span className="rate-subtext">Applies exclusively to Non-AC rooms</span>
                <ButtonLink to="/categories?ac=non_ac" variant="secondary" size="sm">
                  Book Non-AC
                </ButtonLink>
              </div>
            </article>

            <article className="offer-card offer-card-featured">
              <div>
                <div className="detail-badges-row" style={{ marginBottom: "12px" }}>
                  <span className="badge badge-gold">Every Thursday</span>
                  <span className="badge badge-non-ac">Non-AC Rooms Only</span>
                </div>
                <div className="offer-price-row">
                  <h3>Thursday 2-Hour Feast Stay</h3>
                  <span className="offer-price-value">₹299</span>
                </div>
                <p style={{ marginTop: "8px", fontSize: "0.9375rem" }}>
                  2-hour Non-AC stay for ₹299 including complimentary{" "}
                  <strong>Chicken Biryani &amp; Cool Drink</strong> when check-in falls on Thursday.
                  Offer applies strictly to Non-AC categories.
                </p>
              </div>
              <div className="room-card-footer">
                <span className="badge badge-success">
                  <Utensils size={12} aria-hidden="true" />
                  Non-AC Offer · Includes Biryani &amp; Cool Drink
                </span>
                <ButtonLink to="/categories?ac=non_ac" variant="secondary" size="sm">
                  Book Non-AC
                </ButtonLink>
              </div>
            </article>
          </div>

          <div className="occupancy-policy-strip">
            <div className="meta-item">
              <Users size={16} aria-hidden="true" />
              <span>
                <strong>Occupancy Policy:</strong> Published tariffs cover 2 guests. Additional
                guests are ₹300 per person up to a maximum of 4 guests per room.
              </span>
            </div>
            <span className="badge badge-neutral">Server-Verified Pricing</span>
          </div>
        </div>
      </section>

      {/* 4. Facilities Chapter */}
      <section
        id="facilities"
        ref={facilitiesReveal.ref}
        className={`section section-muted-band reveal-block ${facilitiesReveal.isVisible ? "is-visible" : ""}`}
      >
        <div className="container">
          <div className="section-header">
            <span className="eyebrow">Facilities &amp; Guest Comfort</span>
            <h2>Thoughtful Amenities Across Every Stay</h2>
            <p style={{ maxWidth: "62ch" }}>
              Verified property comforts and dependable front-desk operations designed around clear
              hourly hospitality.
            </p>
          </div>

          <div className="grid grid-3">
            {VERIFIED_FACILITIES.map((facility) => {
              const Icon = facility.icon;
              return (
                <Card key={facility.title} interactive>
                  <CardBody className="pillar-card-body">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "12px",
                      }}
                    >
                      <div className="pillar-icon-badge" aria-hidden="true">
                        <Icon size={20} />
                      </div>
                      <span className="facility-index-num" aria-hidden="true">
                        {facility.code}
                      </span>
                    </div>
                    <h3 style={{ fontSize: "1.125rem" }}>{facility.title}</h3>
                    <p style={{ fontSize: "0.9375rem" }}>{facility.description}</p>
                  </CardBody>
                </Card>
              );
            })}
          </div>
        </div>
      </section>

      {/* 5. Photographic Gallery Chapter */}
      <section
        id="gallery"
        ref={galleryReveal.ref}
        className={`section reveal-block ${galleryReveal.isVisible ? "is-visible" : ""}`}
      >
        <div className="container">
          <div className="section-header-row">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <span className="eyebrow">Photo Gallery</span>
              <h2>Authentic Rooms &amp; Property Interiors</h2>
              <p style={{ maxWidth: "62ch" }}>
                Genuine HotelHGrand room photographs, welcome receptions, and interiors across our
                Hyderabad properties.
              </p>
            </div>
          </div>

          <div className="gallery-filter-bar" role="group" aria-label="Filter gallery images">
            {(
              [
                { id: "all", label: "All Photos" },
                { id: "ac", label: "AC Rooms" },
                { id: "non_ac", label: "Non-AC Rooms" },
                { id: "interior", label: "Receptions & Interiors" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={
                  galleryFilter === tab.id
                    ? "gallery-filter-btn gallery-filter-btn-active"
                    : "gallery-filter-btn"
                }
                aria-pressed={galleryFilter === tab.id}
                onClick={() => {
                  setGalleryFilter(tab.id);
                  setLightboxIndex(null);
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="hhg-gallery-grid">
            {filteredGallery.map((item, idx) => (
              <article key={item.id} className="hhg-photo-card">
                <button
                  type="button"
                  className="hhg-photo-trigger"
                  onClick={() => setLightboxIndex(idx)}
                  aria-label={`View larger photograph: ${item.title}`}
                >
                  <div className="hhg-photo-frame">
                    <img src={item.src} alt={item.alt} loading="lazy" />
                  </div>
                  <div className="hhg-photo-caption">
                    <span className="badge badge-gold" style={{ alignSelf: "flex-start" }}>
                      {item.branchLabel}
                    </span>
                    <strong>{item.title}</strong>
                  </div>
                </button>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* Lightbox Dialog */}
      {activeLightboxItem ? (
        <div
          className="gallery-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={activeLightboxItem.title}
          onClick={() => setLightboxIndex(null)}
        >
          <div className="gallery-lightbox-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="gallery-lightbox-media">
              <img src={activeLightboxItem.src} alt={activeLightboxItem.alt} />
            </div>
            <div className="gallery-lightbox-footer">
              <div>
                <strong>{activeLightboxItem.title}</strong>
                <div className="rate-subtext">{activeLightboxItem.branchLabel}</div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setLightboxIndex((prev) =>
                      prev === null
                        ? 0
                        : (prev - 1 + filteredGallery.length) % filteredGallery.length
                    )
                  }
                  aria-label="Previous gallery image"
                >
                  <ChevronLeft size={16} aria-hidden="true" />
                  Prev
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setLightboxIndex((prev) =>
                      prev === null ? 0 : (prev + 1) % filteredGallery.length
                    )
                  }
                  aria-label="Next gallery image"
                >
                  Next
                  <ChevronRight size={16} aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => setLightboxIndex(null)}
                  aria-label="Close photo preview"
                >
                  <X size={16} aria-hidden="true" />
                  Close
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* 6. Contact & Direct Property Assistance Chapter */}
      <section
        id="contact"
        ref={contactReveal.ref}
        className={`section section-muted-band reveal-block ${contactReveal.isVisible ? "is-visible" : ""}`}
      >
        <div className="container">
          <div className="section-header">
            <span className="eyebrow">Contact Us</span>
            <h2>Direct Desk Support &amp; Directions</h2>
            <p style={{ maxWidth: "64ch" }}>
              Select a Hyderabad property below to access verified branch phone, WhatsApp, email,
              and Google Maps navigation.
            </p>
          </div>

          {branchesLoading ? <LoadingState label="Loading verified branch contacts..." /> : null}
          {!branchesLoading && branchesError ? (
            <ErrorState
              title="Could not load branch contact records"
              message={branchesError}
              onRetry={reloadBranches}
            />
          ) : null}

          {!branchesLoading && !branchesError && selectedContactBranch ? (
            <div className="contact-hub-grid">
              <Card>
                <CardBody>
                  <div className="contact-branch-tabs" role="tablist" aria-label="Select property contact">
                    {activeBranches.map((branch) => {
                      const isSelected = branch.id === selectedContactBranch.id;
                      return (
                        <button
                          key={branch.id}
                          type="button"
                          role="tab"
                          aria-selected={isSelected}
                          className={
                            isSelected
                              ? "contact-branch-tab contact-branch-tab-active"
                              : "contact-branch-tab"
                          }
                          onClick={() => setSelectedContactBranchId(branch.id)}
                        >
                          {branch.name}
                        </button>
                      );
                    })}
                  </div>

                  <div className="contact-info-list">
                    {selectedContactPhone && selectedTelHref ? (
                      <div className="contact-info-item">
                        <div className="contact-info-icon" aria-hidden="true">
                          <Phone size={18} />
                        </div>
                        <div>
                          <div className="field-label">Phone</div>
                          <a className="branch-contact-link" href={`tel:${selectedTelHref}`}>
                            <strong>{selectedContactPhone}</strong>
                          </a>
                        </div>
                      </div>
                    ) : null}

                    {selectedWhatsAppHref ? (
                      <div className="contact-info-item">
                        <div className="contact-info-icon" aria-hidden="true">
                          <MessageCircle size={18} />
                        </div>
                        <div>
                          <div className="field-label">WhatsApp</div>
                          <a
                            className="branch-contact-link"
                            href={selectedWhatsAppHref}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <strong>Chat with {selectedContactBranch.name} on WhatsApp</strong>
                          </a>
                        </div>
                      </div>
                    ) : null}

                    {selectedContactBranch.email ? (
                      <div className="contact-info-item">
                        <div className="contact-info-icon" aria-hidden="true">
                          <Mail size={18} />
                        </div>
                        <div>
                          <div className="field-label">Email</div>
                          <a
                            className="branch-contact-link"
                            href={`mailto:${selectedContactBranch.email}`}
                          >
                            <strong>{selectedContactBranch.email}</strong>
                          </a>
                        </div>
                      </div>
                    ) : null}

                    <div className="contact-info-item">
                      <div className="contact-info-icon" aria-hidden="true">
                        <MapPin size={18} />
                      </div>
                      <div>
                        <div className="field-label">Address</div>
                        <span>
                          {[
                            selectedContactBranch.address,
                            selectedContactBranch.city,
                            selectedContactBranch.state,
                            selectedContactBranch.country,
                          ]
                            .filter(Boolean)
                            .join(", ")}
                          {selectedContactBranch.postal_code
                            ? ` - ${selectedContactBranch.postal_code}`
                            : ""}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="contact-actions-row">
                    {selectedTelHref ? (
                      <a
                        href={`tel:${selectedTelHref}`}
                        className="btn btn-primary btn-sm pill-cta-animated"
                        aria-label={`Call ${selectedContactBranch.name}`}
                      >
                        <Phone size={15} aria-hidden="true" />
                        Call Desk
                      </a>
                    ) : null}
                    {selectedWhatsAppHref ? (
                      <a
                        href={selectedWhatsAppHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-secondary btn-sm"
                      >
                        <MessageCircle size={15} aria-hidden="true" />
                        WhatsApp
                      </a>
                    ) : null}
                    {selectedMapsUrl ? (
                      <a
                        href={selectedMapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-secondary btn-sm"
                      >
                        <ExternalLink size={15} aria-hidden="true" />
                        Directions
                      </a>
                    ) : null}
                    <ButtonLink
                      to={`/categories?branch_id=${selectedContactBranch.id}`}
                      variant="secondary"
                      size="sm"
                    >
                      <BedDouble size={15} aria-hidden="true" />
                      View Rooms
                    </ButtonLink>
                  </div>
                </CardBody>
              </Card>

              <div className="discovery-panel">
                <div>
                  <span
                    className="eyebrow"
                    style={{ color: "var(--color-accent-on-dark)", marginBottom: "12px" }}
                  >
                    <Compass size={14} aria-hidden="true" />
                    Seamless Guest Booking
                  </span>
                  <h2>Reserve {selectedContactBranch.name} Online</h2>
                  <p style={{ marginTop: "12px", maxWidth: "56ch" }}>
                    Select your preferred branch and AC or Non-AC category, pick your check-in
                    window, and complete online payment directly with zero registration required.
                  </p>
                </div>

                <div className="discovery-actions">
                  <ButtonLink
                    to={`/categories?branch_id=${selectedContactBranch.id}`}
                    variant="primary"
                    className="pill-cta-animated"
                  >
                    Book Now
                    <ArrowRight size={17} aria-hidden="true" />
                  </ButtonLink>
                  <ButtonLink
                    to="/categories"
                    variant="secondary"
                    className="btn-hero-ghost pill-cta-animated"
                  >
                    Explore Rooms
                  </ButtonLink>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </section>
    </>
  );
}
