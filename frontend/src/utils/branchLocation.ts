import type { PublicBranch } from "../types/api";

export interface BranchCoordinates {
  latitude: number;
  longitude: number;
}

export function getAuthoritativeMapsUrl(branch: Pick<PublicBranch, "google_maps_url">): string | null {
  const raw = branch.google_maps_url?.trim();
  if (!raw || !/^https?:\/\/\S+$/i.test(raw)) {
    return null;
  }
  return raw;
}

export function extractGoogleMapsCid(url: string | null | undefined): string | null {
  if (!url) {
    return null;
  }
  const match = /[?&]cid=(\d+)/i.exec(url);
  return match ? match[1] : null;
}

export function getBranchCoordinates(
  branch: Pick<PublicBranch, "latitude" | "longitude" | "google_maps_url">
): BranchCoordinates | null {
  if (
    typeof branch.latitude === "number" &&
    Number.isFinite(branch.latitude) &&
    typeof branch.longitude === "number" &&
    Number.isFinite(branch.longitude)
  ) {
    return { latitude: branch.latitude, longitude: branch.longitude };
  }

  const mapsUrl = getAuthoritativeMapsUrl(branch);
  if (mapsUrl) {
    const match = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(mapsUrl);
    if (match) {
      const latitude = Number(match[1]);
      const longitude = Number(match[2]);
      if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
        return { latitude, longitude };
      }
    }
  }

  return null;
}

export function formatBranchCoordinates(coords: BranchCoordinates | null): string | null {
  if (!coords) {
    return null;
  }
  return `${coords.latitude.toFixed(7)}, ${coords.longitude.toFixed(7)}`;
}

export function getGoogleMapsEmbedUrl(
  branch: Pick<PublicBranch, "latitude" | "longitude" | "google_maps_url" | "name">
): string | null {
  const mapsUrl = getAuthoritativeMapsUrl(branch);
  const cid = extractGoogleMapsCid(mapsUrl);
  if (cid) {
    return `https://maps.google.com/maps?cid=${encodeURIComponent(cid)}&output=embed`;
  }
  const coords = getBranchCoordinates(branch);
  if (coords) {
    return `https://maps.google.com/maps?q=${coords.latitude},${coords.longitude}&z=16&output=embed`;
  }
  return null;
}

export function formatBranchFullAddress(
  branch: Pick<PublicBranch, "address" | "city" | "state" | "country" | "postal_code">
): string {
  const cleanAddress = branch.address?.trim() || null;
  const parts = [cleanAddress, branch.city, branch.state, branch.country].filter(Boolean);
  const base = parts.join(", ");
  if (!base) {
    return branch.postal_code ? branch.postal_code : "";
  }
  return branch.postal_code ? `${base} - ${branch.postal_code}` : base;
}

export function formatTelHref(rawPhone: string | null | undefined): string | null {
  if (!rawPhone) {
    return null;
  }
  const cleaned = rawPhone.replace(/[^\d+]/g, "");
  return cleaned || null;
}

export function formatWhatsAppHref(rawPhone: string | null | undefined): string | null {
  if (!rawPhone) {
    return null;
  }
  const digits = rawPhone.replace(/\D/g, "");
  if (digits.length === 10) {
    return `https://wa.me/91${digits}`;
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    return `https://wa.me/${digits}`;
  }
  return null;
}
