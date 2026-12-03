import { ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import type { UserRole } from "../../types/api";
import { evaluateRouteAccess } from "../../utils/access";
import { ButtonLink } from "../common/Button";
import { LoadingState } from "../common/StateFeedback";

export function ProtectedRoute({
  allowedRoles,
  children,
}: {
  allowedRoles: readonly UserRole[];
  children: ReactNode;
}) {
  const { user, loading } = useAuth();
  const location = useLocation();
  const decision = evaluateRouteAccess(user, loading, allowedRoles);

  if (decision === "loading") {
    return (
      <section className="section">
        <div className="container">
          <LoadingState label="Verifying your session..." />
        </div>
      </section>
    );
  }

  if (decision === "unauthenticated") {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }

  if (decision === "forbidden") {
    return (
      <section className="section">
        <div className="container">
          <div className="state-panel state-panel-danger" role="alert">
            <div className="state-panel-icon" aria-hidden="true">
              <ShieldAlert size={24} />
            </div>
            <h1>Access Restricted</h1>
            <p style={{ maxWidth: "54ch" }}>
              Internal hotel operations and room management are restricted to HotelHGrand Owners and
              Branch Managers. Your current account ({user?.role}) does not have permission to view
              this workspace.
            </p>
            <ButtonLink to="/rooms" variant="primary">
              Browse Customer Room Catalog
            </ButtonLink>
          </div>
        </div>
      </section>
    );
  }

  return <>{children}</>;
}
