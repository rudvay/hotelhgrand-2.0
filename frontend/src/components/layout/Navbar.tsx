import { ArrowRight, LogOut, Menu, Moon, Sun, X } from "lucide-react";
import { useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useTheme, type ThemeMode } from "../../context/ThemeContext";
import type { AuthUser } from "../../types/api";
import { Button, ButtonLink } from "../common/Button";

export const PUBLIC_NAV_ITEMS = [
  { to: "/", label: "Home", end: true },
  { to: "/branches", label: "Branches", end: false },
  { to: "/categories", label: "Room Categories", end: false },
];

export const STAFF_NAV_ITEMS = [
  { to: "/manage/operations", label: "Operations", end: false },
  { to: "/manage/rooms", label: "Manage Rooms", end: false },
];

export const OWNER_NAV_ITEMS = [
  { to: "/manage/branches", label: "Manage Branches", end: false },
  { to: "/manage/staff", label: "Staff Management", end: false },
  { to: "/manage/expenses", label: "Expense Management", end: false },
  { to: "/manage/settings", label: "Account Settings", end: false },
];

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
  const resolvedIsOwner = isOwner ?? user?.role === "owner";
  const navItems = getNavItemsForRole(isStaff, resolvedIsOwner);
  const linkClass = ({ isActive }: { isActive: boolean }) =>
    isActive ? "nav-link nav-link-active" : "nav-link";

  return (
    <header className="site-header">
      <div className="container site-header-inner">
        <Link to="/" className="brand-mark" onClick={onCloseMobile}>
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
          {!isStaff ? (
            <ButtonLink
              to="/categories"
              variant="gold"
              size="sm"
              className="header-cta-desktop"
              onClick={onCloseMobile}
            >
              Book Your Stay
              <ArrowRight size={14} aria-hidden="true" />
            </ButtonLink>
          ) : null}

          {user && isStaff ? (
            <div className="header-user-controls">
              <span className="badge badge-gold header-role-badge">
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

          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            title={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
          >
            {theme === "light" ? <Moon size={18} aria-hidden="true" /> : <Sun size={18} aria-hidden="true" />}
          </button>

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

      {mobileOpen ? (
        <nav id="mobile-navigation" className="mobile-nav-panel" aria-label="Mobile">
          {navItems.map((item) => (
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
          {!isStaff ? (
            <div className="mobile-nav-auth-row">
              <ButtonLink to="/categories" variant="gold" size="sm" onClick={onCloseMobile}>
                Book Your Stay
                <ArrowRight size={14} aria-hidden="true" />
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
