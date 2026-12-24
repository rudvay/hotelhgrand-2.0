import { ArrowRight, Building2, Camera, ExternalLink, Mail, MapPin, MessageCircle, Navigation, Phone } from "lucide-react";
import type { PublicBranch } from "../../types/api";
import {
  formatBranchCoordinates,
  formatBranchFullAddress,
  formatTelHref,
  formatWhatsAppHref,
  getAuthoritativeMapsUrl,
  getBranchCoordinates,
} from "../../utils/branchLocation.ts";
import { useHotelMedia } from "../../context/MediaContext.tsx";
import { ButtonLink } from "./Button.tsx";
import { Card, CardBody } from "./Card.tsx";

export function BranchCard({ branch }: { branch: PublicBranch }) {
  const cityState = [branch.city, branch.state].filter(Boolean).join(", ");
  const fullAddress = formatBranchFullAddress(branch);
  const phone = branch.phone?.trim() || null;
  const telHref = formatTelHref(phone);
  const whatsAppHref = formatWhatsAppHref(branch.whatsapp ?? phone);
  const mapsUrl = getAuthoritativeMapsUrl(branch);
  const coordsLabel = formatBranchCoordinates(getBranchCoordinates(branch));
  const { resolveBranchPhoto } = useHotelMedia();
  const media = resolveBranchPhoto(branch);

  return (
    <Card interactive>
      <div className="branch-card-media">
        {media.src ? (
          <img src={media.src} alt={media.alt} loading="lazy" />
        ) : (
          <div className="branch-card-media-placeholder">
            <Camera size={24} aria-hidden="true" />
            <strong style={{ fontSize: "0.95rem" }}>{branch.name}</strong>
            <span style={{ fontSize: "0.78rem" }}>
              Property photography will be published once verified branch photos are added
            </span>
          </div>
        )}
      </div>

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
          {fullAddress ? (
            <div className="meta-item">
              <MapPin size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
              <span>{fullAddress}</span>
            </div>
          ) : null}
          {coordsLabel ? (
            <div className="meta-item">
              <Navigation size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
              <span>GPS: {coordsLabel}</span>
            </div>
          ) : null}
          {phone && telHref ? (
            <div className="meta-item">
              <Phone size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
              <a className="branch-contact-link" href={`tel:${telHref}`}>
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

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "8px",
            marginTop: "12px",
          }}
        >
          {telHref ? (
            <a
              className="btn btn-secondary btn-sm"
              href={`tel:${telHref}`}
              aria-label={`Call ${branch.name}`}
            >
              <Phone size={14} aria-hidden="true" />
              Call
            </a>
          ) : null}
          {whatsAppHref ? (
            <a
              className="btn btn-secondary btn-sm"
              href={whatsAppHref}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`WhatsApp ${branch.name}`}
            >
              <MessageCircle size={14} aria-hidden="true" />
              WhatsApp
            </a>
          ) : null}
          {mapsUrl ? (
            <a
              className="btn btn-secondary btn-sm"
              href={mapsUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Get Directions to ${branch.name}`}
            >
              <ExternalLink size={14} aria-hidden="true" />
              Get Directions
            </a>
          ) : null}
        </div>

        <div className="branch-card-footer">
          <ButtonLink
            to={`/categories?branch_id=${branch.id}`}
            variant="secondary"
            size="sm"
            aria-label={`View rooms at ${branch.name}`}
          >
            View Rooms
          </ButtonLink>
          <ButtonLink
            to={`/categories?branch_id=${branch.id}`}
            variant="primary"
            size="sm"
            aria-label={`Book stay at ${branch.name}`}
          >
            Book Now
            <ArrowRight size={15} aria-hidden="true" />
          </ButtonLink>
        </div>
      </CardBody>
    </Card>
  );
}
