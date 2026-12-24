import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { fetchPublicMediaManifest, resolveBackendMediaUrl } from "../services/mediaApi.ts";
import type { HotelMediaAsset, PublicMediaManifest } from "../types/api";
import {
  HOTEL_BRAND_ASSETS,
  HOTEL_GALLERY_ITEMS,
  getBranchMedia,
  getCategoryRoomMedia,
  type BranchVisualAsset,
  type HotelGalleryItem,
} from "../utils/hotelMedia.ts";

interface MediaContextValue {
  manifest: PublicMediaManifest | null;
  logoUrl: string;
  resolveBranchPhoto: (branch?: { id?: number | null; name?: string | null; code?: string | null } | null) => BranchVisualAsset;
  resolveCategoryPhoto: (
    isAc: boolean | null | undefined,
    branch?: { id?: number | null; name?: string | null; code?: string | null } | null
  ) => { src: string; alt: string };
  galleryItems: readonly HotelGalleryItem[];
  refreshMedia: () => Promise<void>;
}

const DEFAULT_MEDIA_VALUE: MediaContextValue = {
  manifest: null,
  logoUrl: HOTEL_BRAND_ASSETS.logo,
  resolveBranchPhoto: (branch) => getBranchMedia(branch),
  resolveCategoryPhoto: (isAc, branch) => getCategoryRoomMedia(isAc, branch),
  galleryItems: HOTEL_GALLERY_ITEMS,
  refreshMedia: async () => undefined,
};

const MediaContext = createContext<MediaContextValue>(DEFAULT_MEDIA_VALUE);

function mapAssetToGalleryItem(
  asset: HotelMediaAsset,
  branchLabel: string
): HotelGalleryItem | null {
  const url = resolveBackendMediaUrl(asset.card_url ?? asset.url);
  if (!url) {
    return null;
  }
  return {
    id: asset.id,
    src: url,
    alt: asset.alt || asset.title || `${branchLabel} gallery photo`,
    title: asset.title || `${branchLabel} Photo`,
    branchLabel,
    category: asset.category ?? "interior",
  };
}

export function MediaProvider({ children }: { children: ReactNode }) {
  const [manifest, setManifest] = useState<PublicMediaManifest | null>(null);

  const refreshMedia = useCallback(async () => {
    try {
      const next = await fetchPublicMediaManifest();
      setManifest(next);
    } catch {
      // Fall back cleanly to built-in verified assets if offline/test context
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchPublicMediaManifest(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          setManifest(next);
        }
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
    };
  }, []);

  const value = useMemo<MediaContextValue>(() => {
    const customLogo = resolveBackendMediaUrl(manifest?.logo?.url);
    const logoUrl = customLogo ?? HOTEL_BRAND_ASSETS.logo;

    const resolveBranchPhoto = (
      branch?: { id?: number | null; name?: string | null; code?: string | null } | null
    ): BranchVisualAsset => {
      const fallback = getBranchMedia(branch);
      const override =
        branch?.id !== undefined && branch?.id !== null
          ? manifest?.branches?.[String(branch.id)]?.branch_photo
          : null;
      const overrideUrl = resolveBackendMediaUrl(override?.card_url ?? override?.url);
      if (overrideUrl) {
        return {
          src: overrideUrl,
          alt: override?.alt || fallback.alt,
          caption: override?.title || fallback.caption,
          isAuthenticPropertyPhoto: true,
        };
      }
      return fallback;
    };

    const resolveCategoryPhoto = (
      isAc: boolean | null | undefined,
      branch?: { id?: number | null; name?: string | null; code?: string | null } | null
    ): { src: string; alt: string } => {
      const fallback = getCategoryRoomMedia(isAc, branch);
      const branchOverrides =
        branch?.id !== undefined && branch?.id !== null
          ? manifest?.branches?.[String(branch.id)]
          : null;
      const slot = isAc === false ? branchOverrides?.non_ac_room : branchOverrides?.ac_room;
      const overrideUrl = resolveBackendMediaUrl(slot?.card_url ?? slot?.url);
      if (overrideUrl) {
        return {
          src: overrideUrl,
          alt: slot?.alt || fallback.alt,
        };
      }
      return fallback;
    };

    const customGallery: HotelGalleryItem[] = [];
    if (manifest) {
      for (const item of manifest.company_gallery ?? []) {
        const mapped = mapAssetToGalleryItem(item, "Hotel H Grand");
        if (mapped) customGallery.push(mapped);
      }
      for (const [, bucket] of Object.entries(manifest.branches ?? {})) {
        for (const item of bucket?.gallery ?? []) {
          const mapped = mapAssetToGalleryItem(item, "Branch Gallery");
          if (mapped) customGallery.push(mapped);
        }
      }
    }

    const seenTitles = new Set(customGallery.map((item) => item.title.trim().toLowerCase()));
    const remainingBuiltins = HOTEL_GALLERY_ITEMS.filter(
      (item) => !seenTitles.has(item.title.trim().toLowerCase())
    );

    return {
      manifest,
      logoUrl,
      resolveBranchPhoto,
      resolveCategoryPhoto,
      galleryItems:
        customGallery.length > 0
          ? [...customGallery, ...remainingBuiltins]
          : HOTEL_GALLERY_ITEMS,
      refreshMedia,
    };
  }, [manifest, refreshMedia]);

  return <MediaContext.Provider value={value}>{children}</MediaContext.Provider>;
}

export function useHotelMedia(): MediaContextValue {
  return useContext(MediaContext);
}
