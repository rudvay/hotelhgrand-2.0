import {
  ArrowRight,
  Building2,
  Camera,
  Clock,
  Compass,
  MapPin,
  ShieldCheck,
  Snowflake,
  Sparkles,
  Tag,
  Users,
  Utensils,
  Wind,
} from "lucide-react";
import heroLobbyImg from "../assets/hero-lobby.jpg";
import suiteAmbienceImg from "../assets/suite-ambience.jpg";
import { BranchCard } from "../components/common/BranchCard";
import { ButtonLink } from "../components/common/Button";
import { Card, CardBody } from "../components/common/Card";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicBranches } from "../services/publicApi";

const NON_AC_RATES = [
  { duration: "1 Hour", price: "₹999" },
  { duration: "2 Hours", price: "₹599" },
  { duration: "4 Hours", price: "₹699" },
  { duration: "6 Hours", price: "₹799" },
  { duration: "12 Hours", price: "₹999" },
  { duration: "24 Hours", price: "₹1,299" },
];

const AC_RATES = [
  { duration: "2 Hours", price: "₹699" },
  { duration: "4 Hours", price: "₹799" },
  { duration: "6 Hours", price: "₹999" },
  { duration: "12 Hours", price: "₹1,399" },
  { duration: "24 Hours", price: "₹1,599" },
];

const HOSPITALITY_PILLARS = [
  {
    icon: Clock,
    title: "Flexible Hourly & Full-Day",
    description:
      "Reserve 1h, 2h, 4h, 6h, 12h, or 24h stay packages tailored to transit rests, meetings, or overnight stays.",
  },
  {
    icon: ShieldCheck,
    title: "Live Verified Availability",
    description:
      "Every time slot is verified directly against live property inventory with automatic category room assignment.",
  },
  {
    icon: Sparkles,
    title: "Prepared & Hygienic Rooms",
    description:
      "Operational housekeeping checks track cleaning readiness before any physical room is assigned to a guest.",
  },
  {
    icon: Tag,
    title: "Transparent Fixed Tariffs",
    description:
      "No hidden surcharges — clear AC and Non-AC duration rates, 2-guest base occupancy, and explicit extra-guest pricing.",
  },
  {
    icon: Building2,
    title: "Four Connected Locations",
    description:
      "Strategically located properties in Hastinapuram, Panjagutta, Hayathnagar, and LB Nagar across Hyderabad.",
  },
  {
    icon: MapPin,
    title: "Direct Branch Support",
    description:
      "Connect immediately with your chosen branch desk via phone, WhatsApp, or verified Google Maps directions.",
  },
];

const GALLERY_PREPARED_BRANCHES = [
  { name: "Hastinapuram", code: "HGR-HYD-01", note: "AC & Non-AC Category Gallery Slot" },
  { name: "Panjagutta", code: "HGR-HYD-02", note: "AC & Non-AC Category Gallery Slot" },
  { name: "Hayathnagar", code: "HGR-HYD-03", note: "AC & Non-AC Category Gallery Slot" },
  { name: "LB Nagar", code: "HGR-HYD-04", note: "AC & Non-AC Category Gallery Slot" },
];

export function HomePage() {
  const { data: branches, loading, error, reload } = useAsyncData(
    (signal) => fetchPublicBranches(signal),
    []
  );

  const activeBranchCount = branches?.length ?? 0;

  return (
    <>
      <section className="hero-band">
        <div className="container hero-grid">
          <div>
            <span
              className="eyebrow"
              style={{ color: "var(--color-accent-on-dark)", marginBottom: "16px" }}
            >
              Contemporary Indian Hospitality
            </span>
            <h1>Refined Stays, Crafted for Every Hour and Every Day</h1>
            <p className="hero-subtitle" style={{ marginTop: "16px" }}>
              Discover HotelHGrand across Hyderabad with flexible 1-hour to 24-hour AC and Non-AC
              room categories, transparent fixed rates, and instant server-verified availability.
            </p>
            <div className="hero-actions">
              <ButtonLink to="/categories" variant="gold">
                Book Your Stay
                <ArrowRight size={17} aria-hidden="true" />
              </ButtonLink>
              <ButtonLink to="/branches" variant="secondary" className="btn-hero-ghost">
                Explore Branches
              </ButtonLink>
            </div>

            <div className="hero-highlights-strip" aria-label="Property highlights">
              <div className="hero-highlight-item">
                <span className="hero-highlight-value">4 Branches</span>
                <span className="hero-highlight-label">Across Hyderabad</span>
              </div>
              <div className="hero-highlight-item">
                <span className="hero-highlight-value">1h – 24h</span>
                <span className="hero-highlight-label">Flexible Duration Packages</span>
              </div>
              <div className="hero-highlight-item">
                <span className="hero-highlight-value">AC &amp; Non-AC</span>
                <span className="hero-highlight-label">Standard Categories</span>
              </div>
              <div className="hero-highlight-item">
                <span className="hero-highlight-value">Up to 4 Guests</span>
                <span className="hero-highlight-label">2 Included · +₹300/Extra</span>
              </div>
            </div>
          </div>

          <figure className="hero-media-frame" style={{ margin: 0 }}>
            <img
              src={heroLobbyImg}
              alt="Illustrative HotelHGrand hospitality lounge with warm amber architectural lighting"
            />
            <figcaption className="media-caption">
              Illustrative HotelHGrand hospitality ambience
            </figcaption>
          </figure>
        </div>
      </section>

      <section className="section section-muted-band">
        <div className="container">
          <div className="section-header">
            <span className="eyebrow">Why HotelHGrand</span>
            <h2>Hospitality Built Around Flexibility and Clarity</h2>
            <p style={{ maxWidth: "62ch" }}>
              Whether you need a quiet daytime rest, a short business stopover, or a full-day
              stay, every property follows transparent booking rules and responsive desk support.
            </p>
          </div>

          <div className="grid grid-3">
            {HOSPITALITY_PILLARS.map((pillar) => {
              const Icon = pillar.icon;
              return (
                <Card key={pillar.title}>
                  <CardBody className="pillar-card-body">
                    <div className="pillar-icon-badge" aria-hidden="true">
                      <Icon size={20} />
                    </div>
                    <h3 style={{ fontSize: "1.0625rem" }}>{pillar.title}</h3>
                    <p style={{ fontSize: "0.9375rem" }}>{pillar.description}</p>
                  </CardBody>
                </Card>
              );
            })}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="section-header-row">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <span className="eyebrow">Room Categories &amp; Standard Tariffs</span>
              <h2>Clear AC &amp; Non-AC Duration Packages</h2>
              <p style={{ maxWidth: "62ch" }}>
                Uniform standard packages published across our four Hyderabad branches. Select any
                category to check real-time availability for your preferred slot.
              </p>
            </div>
            <ButtonLink to="/categories" variant="primary" size="sm">
              Check Live Availability
              <ArrowRight size={15} aria-hidden="true" />
            </ButtonLink>
          </div>

          <div className="ac-showcase-grid">
            <Card interactive>
              <CardBody className="room-card-body">
                <div className="room-card-top">
                  <span className="badge badge-non-ac">
                    <Wind size={12} aria-hidden="true" />
                    Non-AC
                  </span>
                  <span className="badge badge-gold">Starting ₹599 (2h)</span>
                </div>
                <h3>Standard Non-AC Rooms</h3>
                <p style={{ fontSize: "0.9375rem" }}>
                  Comfortable private rooms across 1-hour to 24-hour packages, eligible for Monday
                  and Thursday weekday offers.
                </p>
                <div className="rate-pill-grid" aria-label="Standard Non-AC rates">
                  {NON_AC_RATES.map((rate) => (
                    <div key={rate.duration} className="rate-pill-box">
                      <span className="rate-pill-dur">{rate.duration}</span>
                      <span className="rate-pill-price">{rate.price}</span>
                    </div>
                  ))}
                </div>
                <div className="room-card-footer">
                  <span className="rate-subtext">2 guests included · Max 4 guests</span>
                  <ButtonLink to="/categories?ac=non_ac" variant="secondary" size="sm">
                    Browse Non-AC
                    <ArrowRight size={14} aria-hidden="true" />
                  </ButtonLink>
                </div>
              </CardBody>
            </Card>

            <Card interactive>
              <CardBody className="room-card-body">
                <div className="room-card-top">
                  <span className="badge badge-ac">
                    <Snowflake size={12} aria-hidden="true" />
                    AC
                  </span>
                  <span className="badge badge-gold">Starting ₹699 (2h)</span>
                </div>
                <h3>Standard AC Rooms</h3>
                <p style={{ fontSize: "0.9375rem" }}>
                  Climate-controlled stays starting from 2-hour packages up to 24-hour full-day
                  reservations.
                </p>
                <div className="rate-pill-grid" aria-label="Standard AC rates">
                  {AC_RATES.map((rate) => (
                    <div key={rate.duration} className="rate-pill-box">
                      <span className="rate-pill-dur">{rate.duration}</span>
                      <span className="rate-pill-price">{rate.price}</span>
                    </div>
                  ))}
                </div>
                <div className="room-card-footer">
                  <span className="rate-subtext">2 guests included · Max 4 guests</span>
                  <ButtonLink to="/categories?ac=ac" variant="primary" size="sm">
                    Browse AC
                    <ArrowRight size={14} aria-hidden="true" />
                  </ButtonLink>
                </div>
              </CardBody>
            </Card>
          </div>
        </div>
      </section>

      <section className="section section-muted-band">
        <div className="container">
          <div className="section-header-row">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <span className="eyebrow">Golden Hours &amp; Weekly Value</span>
              <h2>Weekday Non-AC Special Offers</h2>
              <p style={{ maxWidth: "60ch" }}>
                Automatically applied on eligible check-in weekdays for Non-AC stays across all four
                HotelHGrand locations.
              </p>
            </div>
            <ButtonLink to="/categories?ac=non_ac" variant="gold" size="sm">
              Book Weekday Offer
              <ArrowRight size={15} aria-hidden="true" />
            </ButtonLink>
          </div>

          <div className="offers-grid">
            <article className="offer-card offer-card-featured">
              <div>
                <div className="detail-badges-row" style={{ marginBottom: "12px" }}>
                  <span className="badge badge-gold">Every Monday</span>
                  <span className="badge badge-non-ac">Non-AC Only</span>
                </div>
                <div className="offer-price-row">
                  <h3>Monday 1-Hour Express Stay</h3>
                  <span className="offer-price-value">₹99</span>
                </div>
                <p style={{ marginTop: "8px", fontSize: "0.9375rem" }}>
                  Standard Non-AC 1-hour stay at just ₹99 (standard ₹999) when your check-in falls
                  on Monday in Asia/Kolkata time.
                </p>
              </div>
              <div className="room-card-footer">
                <span className="rate-subtext">Valid across all 4 branches</span>
                <ButtonLink to="/categories?ac=non_ac" variant="secondary" size="sm">
                  Select Branch
                </ButtonLink>
              </div>
            </article>

            <article className="offer-card offer-card-featured">
              <div>
                <div className="detail-badges-row" style={{ marginBottom: "12px" }}>
                  <span className="badge badge-gold">Every Thursday</span>
                  <span className="badge badge-non-ac">Non-AC Only</span>
                </div>
                <div className="offer-price-row">
                  <h3>Thursday 2-Hour Feast Stay</h3>
                  <span className="offer-price-value">₹299</span>
                </div>
                <p style={{ marginTop: "8px", fontSize: "0.9375rem" }}>
                  2-hour Non-AC stay for ₹299 (standard ₹599) including complimentary{" "}
                  <strong>Chicken Biryani &amp; Cool Drink</strong>.
                </p>
              </div>
              <div className="room-card-footer">
                <span className="badge badge-success">
                  <Utensils size={12} aria-hidden="true" />
                  Includes Biryani &amp; Cool Drink
                </span>
                <ButtonLink to="/categories?ac=non_ac" variant="secondary" size="sm">
                  Select Branch
                </ButtonLink>
              </div>
            </article>
          </div>

          <div className="occupancy-policy-strip">
            <div className="meta-item">
              <Users size={16} aria-hidden="true" />
              <span>
                <strong>Occupancy Policy:</strong> Base tariff covers 2 guests. Additional guests
                are ₹300 per person up to a maximum of 4 guests per room.
              </span>
            </div>
            <span className="badge badge-neutral">Server-Verified Pricing</span>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="section-header-row">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <span className="eyebrow">Our Locations &amp; Direct Contacts</span>
              <h2>Active HotelHGrand Branches</h2>
              {!loading && !error && branches ? (
                <p>
                  {activeBranchCount} active {activeBranchCount === 1 ? "branch" : "branches"}{" "}
                  with direct Call, WhatsApp, and Google Maps directions.
                </p>
              ) : null}
            </div>
            <ButtonLink to="/branches" variant="secondary" size="sm">
              Explore All Branches
              <ArrowRight size={15} aria-hidden="true" />
            </ButtonLink>
          </div>

          {loading ? <LoadingState label="Loading HotelHGrand branches..." /> : null}
          {!loading && error ? (
            <ErrorState title="Could not load branches" message={error} onRetry={reload} />
          ) : null}
          {!loading && !error && branches && branches.length === 0 ? (
            <EmptyState
              title="No active branches published yet"
              message="Active HotelHGrand branches will appear here once configured in the backend."
            />
          ) : null}
          {!loading && !error && branches && branches.length > 0 ? (
            <div className="grid grid-2">
              {branches.map((branch) => (
                <BranchCard key={branch.id} branch={branch} />
              ))}
            </div>
          ) : null}
        </div>
      </section>

      <section className="section section-muted-band">
        <div className="container">
          <div className="section-header-row">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <span className="eyebrow">Ambience &amp; Property Showcase</span>
              <h2>Designed Spaces &amp; Prepared Branch Galleries</h2>
              <p style={{ maxWidth: "62ch" }}>
                Visual ambience alongside structured branch gallery slots prepared for verified
                branch-specific AC and Non-AC photography.
              </p>
            </div>
          </div>

          <div className="hhg-gallery-grid">
            <article className="hhg-photo-card">
              <div className="hhg-photo-frame">
                <img
                  src={heroLobbyImg}
                  alt="Illustrative HotelHGrand reception lounge ambience"
                />
              </div>
              <div className="hhg-photo-caption">
                <span className="badge badge-gold" style={{ alignSelf: "flex-start" }}>
                  Illustrative Ambience
                </span>
                <strong>Lobby &amp; Arrival Lounge</strong>
                <span className="rate-subtext">Visual hospitality presentation</span>
              </div>
            </article>

            <article className="hhg-photo-card">
              <div className="hhg-photo-frame">
                <img
                  src={suiteAmbienceImg}
                  alt="Illustrative HotelHGrand guest bedroom ambience"
                />
              </div>
              <div className="hhg-photo-caption">
                <span className="badge badge-gold" style={{ alignSelf: "flex-start" }}>
                  Illustrative Ambience
                </span>
                <strong>Guest Room Comfort</strong>
                <span className="rate-subtext">Visual hospitality presentation</span>
              </div>
            </article>

            {GALLERY_PREPARED_BRANCHES.map((slot) => (
              <article key={slot.code} className="hhg-photo-card">
                <div className="hhg-photo-frame">
                  <div className="hhg-photo-placeholder">
                    <Camera size={24} aria-hidden="true" />
                    <strong style={{ fontSize: "0.95rem" }}>{slot.name}</strong>
                    <span style={{ fontSize: "0.8rem" }}>{slot.note}</span>
                  </div>
                </div>
                <div className="hhg-photo-caption">
                  <span className="badge badge-neutral" style={{ alignSelf: "flex-start" }}>
                    {slot.code}
                  </span>
                  <strong>{slot.name} Property Gallery</strong>
                  <span className="rate-subtext">Prepared for verified branch room photos</span>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="discovery-panel">
            <div>
              <span
                className="eyebrow"
                style={{ color: "var(--color-accent-on-dark)", marginBottom: "12px" }}
              >
                <Compass size={14} aria-hidden="true" />
                Instant Online Reservation
              </span>
              <h2>Ready to Check Live Slot Availability?</h2>
              <p style={{ marginTop: "12px", maxWidth: "56ch" }}>
                Choose your preferred Hyderabad property, pick AC or Non-AC room categories, select
                check-in time and duration, and confirm your booking in under two minutes without
                creating an account.
              </p>
            </div>

            <div className="discovery-actions">
              <ButtonLink to="/categories" variant="gold">
                Book Your Stay
                <ArrowRight size={17} aria-hidden="true" />
              </ButtonLink>
              <ButtonLink to="/branches" variant="secondary" className="btn-hero-ghost">
                Explore All Branches
              </ButtonLink>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
