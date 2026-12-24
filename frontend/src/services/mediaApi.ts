import { API_BASE_URL, apiDelete, apiGet, apiPost } from "./api.ts";
import type {
  HotelMediaAsset,
  HotelMediaSlotType,
  PublicMediaManifest,
  StaffMediaOverview,
} from "../types/api";

const API_ORIGIN = API_BASE_URL.replace(/\/api$/, "");

export function resolveBackendMediaUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("/api/")) {
    return `${API_ORIGIN}${trimmed}`;
  }
  return trimmed;
}

export async function fetchPublicMediaManifest(signal?: AbortSignal): Promise<PublicMediaManifest> {
  const data = await apiGet<{ media: PublicMediaManifest }>("/public/media", { signal });
  return data.media;
}

export async function fetchStaffMediaOverview(signal?: AbortSignal): Promise<StaffMediaOverview> {
  const data = await apiGet<{ media: StaffMediaOverview }>("/media", {
    auth: true,
    signal,
  });
  return data.media;
}

export interface UploadHotelMediaParams {
  file: File;
  slotType: HotelMediaSlotType;
  branchId?: number | null;
  title?: string;
  alt?: string;
  galleryCategory?: "ac" | "non_ac" | "interior";
}

export async function uploadHotelMediaAsset({
  file,
  slotType,
  branchId,
  title,
  alt,
  galleryCategory,
}: UploadHotelMediaParams): Promise<{ message: string; asset: HotelMediaAsset }> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("slot_type", slotType);
  if (branchId !== undefined && branchId !== null) {
    formData.append("branch_id", String(branchId));
  }
  if (title?.trim()) {
    formData.append("title", title.trim());
  }
  if (alt?.trim()) {
    formData.append("alt", alt.trim());
  }
  if (galleryCategory) {
    formData.append("gallery_category", galleryCategory);
  }
  return apiPost<{ message: string; asset: HotelMediaAsset }>("/media/upload", formData, {
    auth: true,
  });
}

export async function deleteHotelMediaSlot(
  slotType: Exclude<HotelMediaSlotType, "gallery">,
  branchId?: number | null
): Promise<{ message: string }> {
  return apiDelete<{ message: string }>(`/media/slots/${encodeURIComponent(slotType)}`, {
    params: branchId !== undefined && branchId !== null ? { branch_id: branchId } : undefined,
    auth: true,
  });
}

export async function deleteHotelGalleryItem(itemId: string): Promise<{ message: string }> {
  return apiDelete<{ message: string }>(`/media/gallery/${encodeURIComponent(itemId)}`, {
    auth: true,
  });
}
