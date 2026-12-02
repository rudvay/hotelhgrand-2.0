import { ArrowRight, Building2, Clock, Compass, ShieldCheck } from "lucide-react";
import heroLobbyImg from "../assets/hero-lobby.jpg";
import suiteAmbienceImg from "../assets/suite-ambience.jpg";
import { BranchCard } from "../components/common/BranchCard";
import { ButtonLink } from "../components/common/Button";
import { Card, CardBody } from "../components/common/Card";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicBranches } from "../services/publicApi";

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
            <span className="eyebrow" style={{ color: "#dec08c", marginBottom: "16px" }}>
              Contemporary Indian Hospitality
            </span>
            <h1>Refined Stays, Crafted for Every Hour and Every Day</h1>
            <p className="hero-subtitle" style={{ marginTop: "16px" }}>
              Discover active HotelHGrand properties with clear hourly and full-day category pricing,
              structured property information, and live server-verified availability checks.
            </p>
            <div className="hero-actions">
              <ButtonLink to="/branches" variant="gold">
                Explore Branches
                <ArrowRight size={17} aria-hidden="true" />
              </ButtonLink>
              <ButtonLink to="/rooms" variant="secondary" className="btn-hero-ghost">
                Browse Rooms
              </ButtonLink>
            </div>
          </div>

          <figure className="hero-media-frame" style={{ margin: 0 }}>
            <img
              src={heroLobbyImg}
              alt="Illustrative luxury hotel lobby with deep navy seating and warm gold architectural lighting"
            />
            <figcaption className="media-caption">
              Illustrative HotelHGrand hospitality ambience
            </figcaption>
          </figure>
        </div>
      </section>

      <section className="section section-tinted">
        <div className="container">
          <div className="intro-split">
            <div>
              <div className="section-header" style={{ marginBottom: "24px" }}>
                <span className="eyebrow">The HotelHGrand Experience</span>
                <h2>Hospitality Built Around Flexibility and Clarity</h2>
                <p style={{ maxWidth: "60ch" }}>
                  HotelHGrand brings structured property discovery, transparent hourly and full-day
                  stay options, and live availability verification together in one consistent guest
                  experience across active locations.
                </p>
              </div>

              <div className="grid grid-3" style={{ gap: "16px" }}>
                <Card>
                  <CardBody className="pillar-card-body">
                    <div className="state-panel-icon" aria-hidden="true">
                      <Clock size={20} />
                    </div>
                    <h3 style={{ fontSize: "1.0625rem" }}>Hourly &amp; Full-Day Stays</h3>
                    <p style={{ fontSize: "0.9375rem" }}>
                      Support for short transit windows as well as 24-hour multi-day stay options.
                    </p>
                  </CardBody>
                </Card>

                <Card>
                  <CardBody className="pillar-card-body">
                    <div className="state-panel-icon" aria-hidden="true">
                      <ShieldCheck size={20} />
                    </div>
                    <h3 style={{ fontSize: "1.0625rem" }}>Verified Availability</h3>
                    <p style={{ fontSize: "0.9375rem" }}>
                      Time-slot checks are validated directly against the booking availability API.
                    </p>
                  </CardBody>
                </Card>

                <Card>
                  <CardBody className="pillar-card-body">
                    <div className="state-panel-icon" aria-hidden="true">
                      <Building2 size={20} />
                    </div>
                    <h3 style={{ fontSize: "1.0625rem" }}>Consistent Standards</h3>
                    <p style={{ fontSize: "0.9375rem" }}>
                      Clear occupancy limits, minimum stay rules, and direct branch contact details.
                    </p>
                  </CardBody>
                </Card>
              </div>
            </div>

            <figure className="intro-media-frame" style={{ margin: 0 }}>
              <img
                src={suiteAmbienceImg}
                alt="Illustrative HotelHGrand suite ambience with upholstered navy headboard and natural daylight"
              />
              <figcaption className="intro-media-caption">
                Illustrative HotelHGrand suite ambience (visual presentation only)
              </figcaption>
            </figure>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="section-header-row">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <span className="eyebrow">Our Locations</span>
              <h2>Active HotelHGrand Branches</h2>
              {!loading && !error && branches ? (
                <p>
                  {activeBranchCount} active {activeBranchCount === 1 ? "branch" : "branches"}{" "}
                  currently published by the server.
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

      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          <div className="discovery-panel">
            <div>
              <span className="eyebrow" style={{ color: "#dec08c", marginBottom: "12px" }}>
                <Compass size={14} aria-hidden="true" />
                Guest Discovery
              </span>
              <h2>Explore Properties or Inspect Room Categories</h2>
              <p style={{ marginTop: "12px", maxWidth: "56ch" }}>
                Start with our branch directory to search active locations and contact details, or
                open the room catalog to inspect published categories, pricing rules, and live
                time-slot availability when room inventory is published.
              </p>
            </div>

            <div className="discovery-actions">
              <ButtonLink to="/branches" variant="gold">
                Explore All Branches
                <ArrowRight size={17} aria-hidden="true" />
              </ButtonLink>
              <ButtonLink to="/rooms" variant="secondary" className="btn-hero-ghost">
                Browse Rooms
              </ButtonLink>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
