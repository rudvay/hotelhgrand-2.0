import { ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { useAuth } from "../../context/AuthContext";
import type { UserRole } from "../../types/api";
import { evaluateRouteAccess } from "../../utils/access";
import { ButtonLink } from "../common/Button";
import { LoadingState } from "../common/StateFeedback";
import { ForcePasswordChangePanel } from "./ForcePasswordChangePanel";

export function ProtectedRoute({
  allowedRoles,
  children,
}: {
  allowedRoles: readonly UserRole[];
  children: ReactNode;
}) {
  const { user, loading } = useAuth();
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

  if (decision === "unauthenticated" || decision === "forbidden") {
    const isOwnerOnlyRoute =
      allowedRoles.length === 1 && allowedRoles[0] === "owner";
    return (
      <section className="section">
        <div className="container">
          <div className="state-panel state-panel-danger" role="alert">
            <div className="state-panel-icon" aria-hidden="true">
              <ShieldAlert size={24} />
            </div>
            <h1>Access Restricted</h1>
            <p style={{ maxWidth: "54ch" }}>
              {decision === "forbidden"
                ? isOwnerOnlyRoute
                  ? `Staff and Branch Manager administration is restricted to authorized HotelHGrand Owner accounts. Your current account (${user?.role}) does not have permission to view this workspace.`
                  : `Internal hotel operations and room management are restricted to authorized management personnel. Your current account (${user?.role}) does not have permission to view this workspace.`
                : isOwnerOnlyRoute
                  ? "Staff and Branch Manager administration is restricted to authorized HotelHGrand Owner personnel."
                  : "Internal hotel operations and room management are restricted to authorized HotelHGrand personnel."}
            </p>
            <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", justifyContent: "center" }}>
              <ButtonLink to="/rooms" variant="primary">
                Browse Public Rooms
              </ButtonLink>
              <ButtonLink to="/" variant="secondary">
                Return Home
              </ButtonLink>
            </div>
          </div>
        </div>
      </section>
    );
  }

  if (user?.must_change_password) {
    return <ForcePasswordChangePanel user={user} />;
  }

  return <>{children}</>;
}
