import { ArrowRight, ExternalLink, MapPin, MessageCircle, Navigation, Phone } from "lucide-react";
import { useMemo, useState } from "react";
import type { PublicBranch } from "../../types/api";
import {
  extractGoogleMapsCid,
  formatBranchCoordinates,
  formatBranchFullAddress,
  formatTelHref,
  formatWhatsAppHref,
  getAuthoritativeMapsUrl,
  getBranchCoordinates,
  getGoogleMapsEmbedUrl,
} from "../../utils/branchLocation.ts";
import { ButtonLink } from "../common/Button.tsx";
import { Card, CardBody } from "../common/Card.tsx";

export interface BranchLocationsMapProps {
  branches: readonly PublicBranch[];
  initialBranchId?: number | null;
}

export function BranchLocationsMap({ branches, initialBranchId = null }: BranchLocationsMapProps) {
  const [selectedId, setSelectedId] = useState<number | null>(initialBranchId);

  const selectedBranch = useMemo(() => {
    if (branches.length === 0) {
      return null;
    }
    if (selectedId !== null) {
      const found = branches.find((b) => b.id === selectedId);
      if (found) {
        return found;
      }
    }
    return branches[0];
  }, [branches, selectedId]);

  if (!selectedBranch) {
    return null;
  }

  const mapsUrl = getAuthoritativeMapsUrl(selectedBranch);
  const embedUrl = getGoogleMapsEmbedUrl(selectedBranch);
  const cid = extractGoogleMapsCid(mapsUrl);
  const coords = getBranchCoordinates(selectedBranch);
  const coordsLabel = formatBranchCoordinates(coords);
  const fullAddress = formatBranchFullAddress(selectedBranch);
  const telHref = formatTelHref(selectedBranch.phone);
  const whatsAppHref = formatWhatsAppHref(selectedBranch.whatsapp ?? selectedBranch.phone);

  return (
    <section
      className="branch-map-section"
      aria-label="Interactive Branch Locations Map"
    >
      <div className="branch-map-header">
        <div>
          <span className="eyebrow">Authoritative Branch Locations</span>
          <h2 style={{ marginTop: "6px" }}>Verified Google Maps &amp; Directions</h2>
          <p style={{ marginTop: "6px", maxWidth: "64ch" }}>
            Select any HotelHGrand marker or property tab below to inspect its verified address,
            Google Maps Place reference, and direct entrance navigation.
          </p>
        </div>
        {mapsUrl ? (
          <a
            href={mapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-gold btn-sm"
            aria-label={`Open ${selectedBranch.name} on Google Maps`}
          >
            <Navigation size={15} aria-hidden="true" />
            Navigate to {selectedBranch.name}
          </a>
        ) : null}
      </div>

      <div className="branch-map-tabs" role="tablist" aria-label="Select HotelHGrand branch marker">
        {branches.map((branch) => {
          const isSelected = branch.id === selectedBranch.id;
          return (
            <button
              key={branch.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              className={isSelected ? "branch-map-tab branch-map-tab-active" : "branch-map-tab"}
              onClick={() => setSelectedId(branch.id)}
            >
              <MapPin size={15} aria-hidden="true" />
              <span>{branch.name}</span>
              <span className="branch-map-tab-code">{branch.code}</span>
            </button>
          );
        })}
      </div>

      <div className="branch-map-grid">
        <div className="branch-map-canvas-wrap">
          {embedUrl ? (
            <div className="branch-map-iframe-box">
              <iframe
                key={embedUrl}
                title={`HotelHGrand ${selectedBranch.name} verified Google Maps location`}
                src={embedUrl}
                loading="lazy"
                referrerPolicy="no-referrer-when-downgrade"
                allowFullScreen
              />
            </div>
          ) : (
            <div className="branch-map-fallback-box">
              <MapPin size={28} aria-hidden="true" />
              <strong>{selectedBranch.name}</strong>
              <p>{fullAddress || `${selectedBranch.city}, ${selectedBranch.country}`}</p>
            </div>
          )}
        </div>

        <Card className="branch-map-detail-card">
          <CardBody className="branch-card-body">
            <div className="branch-card-header">
              <div className="branch-card-top">
                <span className="badge badge-gold">{selectedBranch.code}</span>
                {cid ? <span className="badge badge-navy">CID {cid}</span> : null}
              </div>
              <h3>HOTEL H GRAND · {selectedBranch.name}</h3>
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
                  <span>Coordinates: {coordsLabel}</span>
                </div>
              ) : null}
              {selectedBranch.phone && telHref ? (
                <div className="meta-item">
                  <Phone size={16} style={{ flexShrink: 0, marginTop: "3px" }} aria-hidden="true" />
                  <a className="branch-contact-link" href={`tel:${telHref}`}>
                    {selectedBranch.phone}
                  </a>
                </div>
              ) : null}
            </div>

            <div className="branch-map-action-row">
              {mapsUrl ? (
                <a
                  href={mapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-primary btn-sm"
                  aria-label={`Open ${selectedBranch.name} in Google Maps`}
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  Open in Google Maps
                </a>
              ) : null}
              {telHref ? (
                <a
                  href={`tel:${telHref}`}
                  className="btn btn-secondary btn-sm"
                  aria-label={`Call ${selectedBranch.name}`}
                >
                  <Phone size={14} aria-hidden="true" />
                  Call Desk
                </a>
              ) : null}
              {whatsAppHref ? (
                <a
                  href={whatsAppHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-secondary btn-sm"
                  aria-label={`WhatsApp ${selectedBranch.name}`}
                >
                  <MessageCircle size={14} aria-hidden="true" />
                  WhatsApp
                </a>
              ) : null}
            </div>

            <div className="branch-card-footer">
              <ButtonLink
                to={`/categories?branch_id=${selectedBranch.id}`}
                variant="gold"
                size="sm"
              >
                Book {selectedBranch.name} Rooms
                <ArrowRight size={15} aria-hidden="true" />
              </ButtonLink>
            </div>
          </CardBody>
        </Card>
      </div>
    </section>
  );
}
