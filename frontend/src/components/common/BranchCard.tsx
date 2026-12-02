import { ArrowRight, Building2, Mail, MapPin, Phone } from "lucide-react";
import type { PublicBranch } from "../../types/api";
import { ButtonLink } from "./Button";
import { Card, CardBody } from "./Card";

export function BranchCard({ branch }: { branch: PublicBranch }) {
  const cityState = [branch.city, branch.state].filter(Boolean).join(", ");
  const fullLocationParts = [branch.city, branch.state, branch.country].filter(Boolean);
  const phone = branch.phone?.trim();

  return (
    <Card interactive>
      <CardBody className="branch-card-body">
        <div className="branch-card-header">
          <div className="branch-card-top">
            <span className="badge badge-gold">{branch.code}</span>
            {cityState ? (
              <span className="branch-location-tag">
                <Building2 size={14} aria-hidden="true" />
                {cityState}
              </span>
            ) : null}
          </div>
          <h3>{branch.name}</h3>
        </div>

        <div className="branch-card-divider" aria-hidden="true" />

        <div className="meta-list" style={{ flex: 1 }}>
          <div className="meta-item">
            <MapPin size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
            <span>
              {branch.address}, {fullLocationParts.join(", ")}
              {branch.postal_code ? ` - ${branch.postal_code}` : ""}
            </span>
          </div>
          {phone ? (
            <div className="meta-item">
              <Phone size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
              <a className="branch-contact-link" href={`tel:${phone}`}>
                {phone}
              </a>
            </div>
          ) : null}
          {branch.email ? (
            <div className="meta-item">
              <Mail size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
              <a className="branch-contact-link" href={`mailto:${branch.email}`}>
                {branch.email}
              </a>
            </div>
          ) : null}
        </div>

        <div className="branch-card-footer">
          <span style={{ fontSize: "0.8125rem", color: "var(--color-text-muted)" }}>
            {branch.country}
          </span>
          <ButtonLink
            to={`/rooms?branch_id=${branch.id}`}
            variant="primary"
            size="sm"
            aria-label={`Explore rooms at ${branch.name}`}
          >
            Explore rooms
            <ArrowRight size={15} aria-hidden="true" />
          </ButtonLink>
        </div>
      </CardBody>
    </Card>
  );
}
