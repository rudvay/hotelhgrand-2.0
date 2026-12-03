import { LogIn, LogOut, Menu, Moon, Sun, X } from "lucide-react";
import { useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useTheme } from "../../context/ThemeContext";
import { Button, ButtonLink } from "../common/Button";

const PUBLIC_NAV_ITEMS = [
  { to: "/", label: "Home", end: true },
  { to: "/branches", label: "Branches", end: false },
  { to: "/rooms", label: "Rooms", end: false },
];

const STAFF_NAV_ITEMS = [
  { to: "/manage/operations", label: "Operations", end: false },
  { to: "/manage/rooms", label: "Manage Rooms", end: false },
];

export function Navbar() {
  const { theme, toggleTheme } = useTheme();
  const { user, isStaff, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems = isStaff ? [...PUBLIC_NAV_ITEMS, ...STAFF_NAV_ITEMS] : PUBLIC_NAV_ITEMS;

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    isActive ? "nav-link nav-link-active" : "nav-link";

  const handleLogout = async () => {
    setMobileOpen(false);
    await logout();
    navigate("/", { replace: true });
  };

  return (
    <header className="site-header">
      <div className="container site-header-inner">
        <Link to="/" className="brand-mark" onClick={() => setMobileOpen(false)}>
          <span className="brand-crest" aria-hidden="true">
            HG
          </span>
          <span>
            Hotel<span className="brand-wordmark-accent">HGrand</span>
          </span>
        </Link>

        <nav className="nav-desktop" aria-label="Primary">
          {navItems.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={linkClass}>
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="header-actions">
          {user ? (
            <div className="header-user-controls">
              <span className="badge badge-gold header-role-badge">
                {user.role === "owner"
                  ? "Owner"
                  : user.role === "branch_manager"
                    ? `Manager${user.branch?.code ? ` · ${user.branch.code}` : ""}`
                    : "Customer"}
              </span>
              <Button variant="ghost" size="sm" onClick={handleLogout} aria-label="Sign out">
                <LogOut size={15} aria-hidden="true" />
                <span className="hide-sm-label">Sign out</span>
              </Button>
            </div>
          ) : (
            <ButtonLink to="/login" variant="secondary" size="sm" className="header-signin-btn">
              <LogIn size={15} aria-hidden="true" />
              <span>Staff Sign In</span>
            </ButtonLink>
          )}

          <button
            type="button"
            className="icon-btn"
            onClick={toggleTheme}
            aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            title={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
          >
            {theme === "light" ? <Moon size={18} aria-hidden="true" /> : <Sun size={18} aria-hidden="true" />}
          </button>

          <button
            type="button"
            className="icon-btn mobile-menu-toggle"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-expanded={mobileOpen}
            aria-controls="mobile-navigation"
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
          >
            {mobileOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {mobileOpen ? (
        <nav id="mobile-navigation" className="mobile-nav-panel" aria-label="Mobile">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={linkClass}
              onClick={() => setMobileOpen(false)}
            >
              {item.label}
            </NavLink>
          ))}
          <div className="mobile-nav-auth-row">
            {user ? (
              <Button variant="secondary" size="sm" onClick={handleLogout}>
                <LogOut size={15} aria-hidden="true" />
                Sign out ({user.full_name})
              </Button>
            ) : (
              <ButtonLink
                to="/login"
                variant="primary"
                size="sm"
                onClick={() => setMobileOpen(false)}
              >
                <LogIn size={15} aria-hidden="true" />
                Staff Sign In
              </ButtonLink>
            )}
          </div>
        </nav>
      ) : null}
    </header>
  );
}
