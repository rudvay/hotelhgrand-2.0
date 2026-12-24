import { Clock, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { useHotelMedia } from "../../context/MediaContext";

const PROPERTY_LINKS = [
  { id: 1, name: "Hastinapuram" },
  { id: 2, name: "Panjagutta" },
  { id: 3, name: "Hayathnagar" },
  { id: 4, name: "LB Nagar" },
];

export function Footer() {
  const { logoUrl } = useHotelMedia();
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="site-footer-grid">
          <div>
            <Link to="/" className="brand-mark" style={{ marginBottom: "10px" }}>
              <span className="brand-crest">
                <img
                  src={logoUrl}
                  alt="HotelHGrand logo"
                  className="brand-crest-img"
                />
              </span>
              <span>
                Hotel<span className="brand-wordmark-accent">HGrand</span>
              </span>
            </Link>
            <p style={{ fontSize: "0.875rem", maxWidth: "36ch", marginTop: "8px" }}>
              Modern hospitality offering flexible 1-hour to 24-hour AC and Non-AC stays across
              Hyderabad.
            </p>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "8px",
                marginTop: "14px",
              }}
            >
              <span className="badge badge-navy">
                <Clock size={12} aria-hidden="true" />
                24/7 Front Desk
              </span>
              <span className="badge badge-neutral">
                <ShieldCheck size={12} aria-hidden="true" />
                Verified Availability
              </span>
            </div>
          </div>

          <div>
            <div className="footer-col-title">Navigation</div>
            <nav className="footer-col-list" aria-label="Footer">
              <Link to="/">Home</Link>
              <Link to="/#about">About</Link>
              <Link to="/branches">Branches &amp; Map</Link>
              <Link to="/categories">Rooms &amp; Book Now</Link>
              <Link to="/bookings/lookup">Retrieve Booking</Link>
              <Link to="/#facilities">Facilities</Link>
              <Link to="/#gallery">Gallery</Link>
              <Link to="/#contact">Contact</Link>
            </nav>
          </div>

          <div>
            <div className="footer-col-title">Book by Property</div>
            <div className="footer-col-list">
              {PROPERTY_LINKS.map((branch) => (
                <Link key={branch.id} to={`/categories?branch_id=${branch.id}`}>
                  {branch.name}
                </Link>
              ))}
            </div>
          </div>

          <div>
            <div className="footer-col-title">Stay Highlights</div>
            <ul
              className="footer-col-list"
              style={{ listStyle: "none", padding: 0, margin: 0 }}
            >
              <li>Flexible Stays: 1h, 2h, 4h, 6h, 12h &amp; 24h</li>
              <li>2 Guests Included (+₹300/Extra, Max 4)</li>
              <li>Monday ₹99 (1h) &amp; Thursday ₹299 (2h) Non-AC</li>
              <li>Direct Branch Phone, WhatsApp &amp; Maps</li>
            </ul>
          </div>
        </div>

        <div className="footer-bottom-bar">
          <span>&copy; {new Date().getFullYear()} HotelHGrand Hospitality. All rights reserved.</span>
          <span>Flexible Hourly &amp; Full-Day Urban Stays</span>
        </div>
      </div>
    </footer>
  );
}
