import { ArrowRight, LogOut, Menu, Moon, Sun, X } from "lucide-react";
import { useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useHotelMedia } from "../../context/MediaContext";
import { useTheme, type ThemeMode } from "../../context/ThemeContext";
import type { AuthUser } from "../../types/api";
import { Button, ButtonLink } from "../common/Button";

export const PUBLIC_NAV_ITEMS = [
  { to: "/", label: "Home", end: true },
  { to: "/branches", label: "Branches", end: false },
  { to: "/categories", label: "Room Categories", end: false },
];

export const PUBLIC_HEADER_NAV_ITEMS = [
  { to: "/", label: "Home", ariaLabel: "Home", end: true },
  { to: "/#about", label: "About", ariaLabel: "About", end: false },
  { to: "/branches", label: "Branches", ariaLabel: "Branches and Locations", end: false },
  { to: "/categories", label: "Rooms", ariaLabel: "Rooms — Room Categories", end: false },
  { to: "/#facilities", label: "Facilities", ariaLabel: "Facilities", end: false },
  { to: "/#gallery", label: "Gallery", ariaLabel: "Gallery", end: false },
  { to: "/#contact", label: "Contact", ariaLabel: "Contact", end: false },
];

export const STAFF_NAV_ITEMS = [
  { to: "/manage/operations", label: "Operations", end: false },
  { to: "/manage/rooms", label: "Manage Rooms", end: false },
  { to: "/manage/media", label: "Photos & Gallery", end: false },
];

export const OWNER_NAV_ITEMS = [
  { to: "/manage/branches", label: "Manage Branches", end: false },
  { to: "/manage/staff", label: "Staff Management", end: false },
  { to: "/manage/expenses", label: "Expense Management", end: false },
  { to: "/manage/settings", label: "Account Settings", end: false },
];

export const OWNER_FINANCE_NAV_ITEMS = [
  { to: "/manage/expenses?view=overview", label: "Financial Overview", view: "overview" },
  { to: "/manage/expenses?view=expenses", label: "Expense Management", view: "expenses" },
  { to: "/manage/expenses?view=branches", label: "Branch Expenses", view: "branches" },
  { to: "/manage/expenses?view=company", label: "Company Expenses", view: "company" },
  { to: "/manage/expenses?view=analytics", label: "Expense Analytics", view: "analytics" },
  { to: "/manage/expenses?view=reports", label: "Financial Reports", view: "reports" },
] as const;

export function getNavItemsForRole(isStaff: boolean, isOwner = false) {
  if (!isStaff) {
    return PUBLIC_NAV_ITEMS;
  }
  return isOwner
    ? [...PUBLIC_NAV_ITEMS, ...STAFF_NAV_ITEMS, ...OWNER_NAV_ITEMS]
    : [...PUBLIC_NAV_ITEMS, ...STAFF_NAV_ITEMS];
}

export interface NavbarViewProps {
  theme: ThemeMode;
  user: AuthUser | null;
  isStaff: boolean;
  isOwner?: boolean;
  mobileOpen: boolean;
  onToggleTheme: () => void;
  onToggleMobile: () => void;
  onCloseMobile: () => void;
  onLogout: () => void;
}

export function NavbarView({
  theme,
  user,
  isStaff,
  isOwner,
  mobileOpen,
  onToggleTheme,
  onToggleMobile,
  onCloseMobile,
  onLogout,
}: NavbarViewProps) {
  const { logoUrl } = useHotelMedia();
  const resolvedIsOwner = isOwner ?? user?.role === "owner";
  const staffNavItems = getNavItemsForRole(isStaff, resolvedIsOwner);
  const linkClass = ({ isActive }: { isActive: boolean }) =>
    isActive ? "nav-link nav-link-active" : "nav-link";

  return (
    <header className="site-header">
      <div className="container site-header-inner">
        <Link to="/" className="brand-mark" onClick={onCloseMobile}>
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

        <nav className="nav-desktop" aria-label="Primary">
          {!isStaff
            ? PUBLIC_HEADER_NAV_ITEMS.map((item) =>
                item.to.includes("#") ? (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-label={item.ariaLabel}
                    className="nav-link"
                  >
                    {item.label}
                  </Link>
                ) : (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    aria-label={item.ariaLabel}
                    className={linkClass}
                  >
                    {item.label}
                  </NavLink>
                )
              )
            : staffNavItems.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end} className={linkClass}>
                  {item.label}
                </NavLink>
              ))}
        </nav>

        <div className="header-actions">
          {!isStaff ? (
            <>
              <ButtonLink
                to="/categories"
                variant="gold"
                size="sm"
                className="header-cta-desktop pill-cta-animated"
                onClick={onCloseMobile}
              >
                Book Now
                <ArrowRight size={14} aria-hidden="true" />
              </ButtonLink>
              <ButtonLink
                to="/categories"
                variant="gold"
                size="sm"
                className="header-cta-mobile"
                onClick={onCloseMobile}
              >
                Book Now
              </ButtonLink>
            </>
          ) : null}

          {user && isStaff ? (
            <div className="header-user-controls">
              <span className="badge badge-navy header-role-badge">
                {user.role === "owner"
                  ? `Owner · ${user.full_name}`
                  : `Manager${user.branch?.code ? ` · ${user.branch.code}` : ""}`}
              </span>
              <Button variant="ghost" size="sm" onClick={onLogout} aria-label="Sign out">
                <LogOut size={15} aria-hidden="true" />
                <span className="hide-sm-label">Sign out</span>
              </Button>
            </div>
          ) : null}

          {isStaff ? (
            <button
              type="button"
              className="icon-btn"
              onClick={onToggleTheme}
              aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
              title={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            >
              {theme === "light" ? <Moon size={18} aria-hidden="true" /> : <Sun size={18} aria-hidden="true" />}
            </button>
          ) : null}

          <button
            type="button"
            className="icon-btn mobile-menu-toggle"
            onClick={onToggleMobile}
            aria-expanded={mobileOpen}
            aria-controls="mobile-navigation"
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
          >
            {mobileOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {isStaff && resolvedIsOwner ? (
        <div className="owner-finance-subnav-wrap">
          <nav className="container owner-finance-subnav" aria-label="Owner Finance Navigation">
            <span className="owner-finance-subnav-label">FINANCE</span>
            <div className="owner-finance-subnav-links">
              {OWNER_FINANCE_NAV_ITEMS.map((item) => (
                <Link key={item.view} to={item.to} className="owner-finance-subnav-link">
                  {item.label}
                </Link>
              ))}
            </div>
          </nav>
        </div>
      ) : null}

      {mobileOpen ? (
        <nav id="mobile-navigation" className="mobile-nav-panel" aria-label="Mobile">
          {!isStaff
            ? PUBLIC_HEADER_NAV_ITEMS.map((item) =>
                item.to.includes("#") ? (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-label={item.ariaLabel}
                    className="nav-link"
                    onClick={onCloseMobile}
                  >
                    {item.label}
                  </Link>
                ) : (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    aria-label={item.ariaLabel}
                    className={linkClass}
                    onClick={onCloseMobile}
                  >
                    {item.label}
                  </NavLink>
                )
              )
            : staffNavItems.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={linkClass}
                  onClick={onCloseMobile}
                >
                  {item.label}
                </NavLink>
              ))}
          {isStaff && resolvedIsOwner ? (
            <div className="mobile-finance-nav-group" role="region" aria-label="Owner Finance Navigation">
              <span className="owner-finance-subnav-label">FINANCE</span>
              {OWNER_FINANCE_NAV_ITEMS.map((item) => (
                <Link key={item.view} to={item.to} className="nav-link" onClick={onCloseMobile}>
                  {item.label}
                </Link>
              ))}
            </div>
          ) : null}
          {!isStaff ? (
            <div className="mobile-nav-auth-row" style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              <ButtonLink
                to="/categories"
                variant="gold"
                size="sm"
                className="pill-cta-animated"
                onClick={onCloseMobile}
              >
                Book Now
                <ArrowRight size={14} aria-hidden="true" />
              </ButtonLink>
              <ButtonLink
                to="/bookings/lookup"
                variant="secondary"
                size="sm"
                onClick={onCloseMobile}
              >
                Retrieve Booking
              </ButtonLink>
            </div>
          ) : null}
          {user && isStaff ? (
            <div className="mobile-nav-auth-row">
              <Button variant="secondary" size="sm" onClick={onLogout}>
                <LogOut size={15} aria-hidden="true" />
                Sign out ({user.full_name})
              </Button>
            </div>
          ) : null}
        </nav>
      ) : null}
    </header>
  );
}

export function Navbar() {
  const { theme, toggleTheme } = useTheme();
  const { user, isStaff, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLogout = async () => {
    setMobileOpen(false);
    await logout();
    navigate("/", { replace: true });
  };

  return (
    <NavbarView
      theme={theme}
      user={user}
      isStaff={isStaff}
      isOwner={user?.role === "owner"}
      mobileOpen={mobileOpen}
      onToggleTheme={toggleTheme}
      onToggleMobile={() => setMobileOpen((prev) => !prev)}
      onCloseMobile={() => setMobileOpen(false)}
      onLogout={handleLogout}
    />
  );
}
