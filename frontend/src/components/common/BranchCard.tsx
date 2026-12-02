import { ArrowRight, Mail, MapPin, Phone } from "lucide-react";
import type { PublicBranch } from "../../types/api";
import { ButtonLink } from "./Button";
import { Card, CardBody } from "./Card";

export function BranchCard({ branch }: { branch: PublicBranch }) {
  const locationParts = [branch.city, branch.state, branch.country].filter(Boolean);

  return (
    <Card interactive>
      <CardBody style={{ display: "flex", flexDirection: "column", gap: "16px", height: "100%" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px" }}>
          <div>
            <span className="badge badge-gold">{branch.code}</span>
            <h3 style={{ marginTop: "10px" }}>{branch.name}</h3>
          </div>
        </div>

        <div className="meta-list" style={{ flex: 1 }}>
          <div className="meta-item">
            <MapPin size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
            <span>
              {branch.address}, {locationParts.join(", ")}
              {branch.postal_code ? ` - ${branch.postal_code}` : ""}
            </span>
          </div>
          <div className="meta-item">
            <Phone size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
            <span>{branch.phone}</span>
          </div>
          {branch.email ? (
            <div className="meta-item">
              <Mail size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
              <span>{branch.email}</span>
            </div>
          ) : null}
        </div>

        <div>
          <ButtonLink to={`/rooms?branch_id=${branch.id}`} variant="primary" size="sm">
            Explore rooms
            <ArrowRight size={15} aria-hidden="true" />
          </ButtonLink>
        </div>
      </CardBody>
    </Card>
  );
}
