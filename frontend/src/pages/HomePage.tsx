import { ArrowRight, Building2, Clock, ShieldCheck } from "lucide-react";
import heroLobbyImg from "../assets/hero-lobby.jpg";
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
              Discover HotelHGrand properties with transparent hourly and full-day rates,
              consistent room standards, and live server-verified availability.
            </p>
            <div className="hero-actions">
              <ButtonLink to="/branches" variant="gold">
                Explore Branches
                <ArrowRight size={17} aria-hidden="true" />
              </ButtonLink>
              <ButtonLink
                to="/rooms"
                variant="secondary"
                className="btn-hero-ghost"
              >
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

      <section className="section">
        <div className="container">
          <div className="grid grid-3">
            <Card>
              <CardBody style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                <div className="state-panel-icon" aria-hidden="true">
                  <Clock size={22} />
                </div>
                <h3>Hourly &amp; Full-Day Stays</h3>
                <p>
                  Choose short transit stays or multi-day visits with clear per-hour and full-day
                  category pricing.
                </p>
              </CardBody>
            </Card>
            <Card>
              <CardBody style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                <div className="state-panel-icon" aria-hidden="true">
                  <ShieldCheck size={22} />
                </div>
                <h3>Verified Slot Availability</h3>
                <p>
                  Availability is queried directly from the backend booking engine rather than
                  relying on static room status labels.
                </p>
              </CardBody>
            </Card>
            <Card>
              <CardBody style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                <div className="state-panel-icon" aria-hidden="true">
                  <Building2 size={22} />
                </div>
                <h3>Multi-City Consistency</h3>
                <p>
                  Explore active HotelHGrand locations, compare room categories, and inspect real
                  occupancy and rate rules.
                </p>
              </CardBody>
            </Card>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          <div className="section-header-row">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <span className="eyebrow">Our Locations</span>
              <h2>Active HotelHGrand Branches</h2>
            </div>
            <ButtonLink to="/branches" variant="secondary" size="sm">
              View all branches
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
    </>
  );
}
