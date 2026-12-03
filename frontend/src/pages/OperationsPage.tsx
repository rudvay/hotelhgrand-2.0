import { Building2, ClipboardCheck } from "lucide-react";
import { ButtonLink } from "../components/common/Button";
import { Card, CardBody } from "../components/common/Card";
import { useAuth } from "../context/AuthContext";

export function OperationsPage() {
  const { user } = useAuth();
  const isOwner = user?.role === "owner";

  return (
    <section className="section">
      <div className="container">
        <header className="page-header">
          <div className="page-header-row">
            <div>
              <span className="eyebrow">Operations Foundation</span>
              <h1>Front-Desk &amp; Branch Operations</h1>
              <p className="page-subtitle">
                Authorized workspace route for HotelHGrand Owners and Branch Managers.
              </p>
            </div>
            {user ? (
              <span className="badge badge-gold">
                {isOwner
                  ? "Owner · All Branches"
                  : `Branch Manager${user.branch ? ` · ${user.branch.name}` : ""}`}
              </span>
            ) : null}
          </div>
        </header>

        <Card>
          <CardBody className="detail-card-body">
            <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
              <span className="state-panel-icon" aria-hidden="true">
                <ClipboardCheck size={22} />
              </span>
              <div>
                <h2 style={{ fontSize: "1.25rem", margin: 0 }}>
                  Operations Workspace Initialized
                </h2>
                <p style={{ margin: "4px 0 0", color: "var(--color-text-secondary)" }}>
                  Typed operations APIs, customer lookup, booking lifecycle actions, and role-scoped
                  routing are ready for Phase 5 interactive operations views.
                </p>
              </div>
            </div>

            {user?.role === "branch_manager" && user.branch ? (
              <p
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  margin: 0,
                  color: "var(--color-text-secondary)",
                }}
              >
                <Building2 size={16} aria-hidden="true" />
                <span>
                  Assigned property: <strong>{user.branch.name}</strong> ({user.branch.code})
                </span>
              </p>
            ) : null}

            <div className="auth-actions-row">
              <ButtonLink to="/manage/rooms" variant="primary">
                Open Room Inventory
              </ButtonLink>
              <ButtonLink to="/rooms" variant="secondary">
                Public Room Catalog
              </ButtonLink>
            </div>
          </CardBody>
        </Card>
      </div>
    </section>
  );
}
