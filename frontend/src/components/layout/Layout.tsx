import {
  BedDouble,
  Building2,
  ClipboardList,
  ExternalLink,
  Image as ImageIcon,
  LogOut,
  Moon,
  ReceiptIndianRupee,
  Settings,
  Sun,
  Users,
  Wallet,
} from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useHotelMedia } from "../../context/MediaContext";
import { useTheme } from "../../context/ThemeContext";
import { FloatingWhatsAppButton } from "../common/FloatingWhatsAppButton";
import { Footer } from "./Footer";
import { Navbar } from "./Navbar";

function SidebarIcon({ path }: { path: string }) {
  switch (path) {
    case "/manage/operations":
      return <ClipboardList size={17} aria-hidden="true" />;
    case "/manage/rooms":
      return <BedDouble size={17} aria-hidden="true" />;
    case "/manage/finance":
      return <Wallet size={17} aria-hidden="true" />;
    case "/manage/team":
      return <Users size={17} aria-hidden="true" />;
    case "/manage/media":
      return <ImageIcon size={17} aria-hidden="true" />;
    case "/manage/branches":
      return <Building2 size={17} aria-hidden="true" />;
    case "/manage/staff":
      return <Users size={17} aria-hidden="true" />;
    case "/manage/expenses":
      return <ReceiptIndianRupee size={17} aria-hidden="true" />;
    case "/manage/settings":
      return <Settings size={17} aria-hidden="true" />;
    default:
      return <ClipboardList size={17} aria-hidden="true" />;
  }
}

export function Layout({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isStaff, logout } = useAuth();
  const { logoUrl } = useHotelMedia();
  const { theme, toggleTheme } = useTheme();

  const isPrivateWorkspace =
    isStaff && user !== null && location.pathname.startsWith("/manage");
  const isStaffOrAdminRoute =
    location.pathname.startsWith("/manage") ||
    location.pathname.startsWith("/owner") ||
    location.pathname.startsWith("/manager");

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    // Public website uses Classic Luxury Light Theme exclusively.
    document.documentElement.setAttribute("data-theme", isPrivateWorkspace ? theme : "light");
  }, [isPrivateWorkspace, theme]);

  if (!isPrivateWorkspace) {
    return (
      <div className="app-shell">
        <Navbar />
        <main className="app-main">{children}</main>
        <Footer />
        {!isStaffOrAdminRoute ? <FloatingWhatsAppButton /> : null}
      </div>
    );
  }

  const isOwner = user.role === "owner";
  const opsLinks = [
    { to: "/manage/operations", label: "Operations" },
    { to: "/manage/rooms", label: "Manage Rooms" },
    { to: "/manage/finance", label: "Finance & P&L" },
    { to: "/manage/team", label: "Staff & Payroll" },
    { to: "/manage/media", label: isOwner ? "Branding & Photos" : "Branch Photos" },
  ];
  const adminLinks = isOwner
    ? [
        { to: "/manage/branches", label: "Manage Branches" },
        { to: "/manage/staff", label: "Staff Management" },
        { to: "/manage/expenses", label: "Expense Management" },
        { to: "/manage/settings", label: "Account Settings" },
      ]
    : [];

  const sidebarLinkClass = ({ isActive }: { isActive: boolean }) =>
    isActive ? "ops-sidebar-link ops-sidebar-link-active" : "ops-sidebar-link";

  const handleSignOut = async () => {
    await logout();
    navigate("/", { replace: true });
  };

  return (
    <div className="ops-shell">
      <aside className="ops-sidebar" aria-label="Dashboard navigation">
        <Link to="/manage/operations" className="ops-sidebar-brand">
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

        <nav className="ops-sidebar-nav" aria-label="Workspace sections">
          <div className="ops-sidebar-group">
            <div className="ops-sidebar-group-label">Front Desk &amp; Inventory</div>
            {opsLinks.map((item) => (
              <NavLink key={item.to} to={item.to} className={sidebarLinkClass}>
                <SidebarIcon path={item.to} />
                <span>{item.label}</span>
              </NavLink>
            ))}
          </div>

          {adminLinks.length > 0 ? (
            <div className="ops-sidebar-group">
              <div className="ops-sidebar-group-label">Executive Administration</div>
              {adminLinks.map((item) => (
                <NavLink key={item.to} to={item.to} className={sidebarLinkClass}>
                  <SidebarIcon path={item.to} />
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </div>
          ) : null}

          <div className="ops-sidebar-group">
            <div className="ops-sidebar-group-label">Guest Website</div>
            <Link to="/" className="ops-sidebar-link">
              <ExternalLink size={16} aria-hidden="true" />
              <span>Public Site</span>
            </Link>
          </div>
        </nav>

        <div className="ops-sidebar-footer">
          <div className="ops-sidebar-user">
            <span className="ops-sidebar-user-name">{user.full_name}</span>
            <span className="ops-sidebar-user-role">
              {isOwner
                ? "Owner · All Branches"
                : `Branch Manager${user.branch?.code ? ` · ${user.branch.code}` : ""}`}
            </span>
          </div>

          <div className="ops-sidebar-actions">
            <button
              type="button"
              className="btn btn-hero-ghost btn-sm"
              style={{ flex: 1 }}
              onClick={toggleTheme}
              aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            >
              {theme === "light" ? <Moon size={15} aria-hidden="true" /> : <Sun size={15} aria-hidden="true" />}
              <span>{theme === "light" ? "Dark" : "Light"}</span>
            </button>
            <button
              type="button"
              className="btn btn-hero-ghost btn-sm"
              style={{ flex: 1 }}
              onClick={handleSignOut}
              aria-label="Sign out"
            >
              <LogOut size={15} aria-hidden="true" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      </aside>

      <div className="ops-shell-content">
        <div className="ops-mobile-header">
          <Navbar />
        </div>
        <main className="ops-shell-main">{children}</main>
      </div>
    </div>
  );
}
