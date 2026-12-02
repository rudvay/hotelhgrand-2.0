import { Link } from "react-router-dom";

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <div>
          <div style={{ fontWeight: 700, fontFamily: "var(--font-display)" }}>
            HotelHGrand Hospitality
          </div>
          <p style={{ fontSize: "0.875rem" }}>
            Flexible hourly and full-day stays across HotelHGrand properties.
          </p>
        </div>

        <nav className="footer-links" aria-label="Footer">
          <Link to="/">Home</Link>
          <Link to="/branches">Branches</Link>
          <Link to="/rooms">Rooms</Link>
        </nav>
      </div>
    </footer>
  );
}
