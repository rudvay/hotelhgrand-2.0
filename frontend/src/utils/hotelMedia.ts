export interface HotelGalleryItem {
  id: string;
  src: string;
  alt: string;
  title: string;
  branchLabel: string;
  category: "ac" | "non_ac" | "interior";
}

export interface BranchVisualAsset {
  src: string | null;
  alt: string;
  caption: string;
  isAuthenticPropertyPhoto: boolean;
}

export const HOTEL_BRAND_ASSETS = {
  logo: "/assets/hotelhgrand-logo.jpg",
  heroBackdrop: "/assets/hero-hotelhgrand.webp",
  aboutReception: "/assets/reception-hayathnagar.jpg",
  aboutInterior: "/assets/interior-room-suite.jpg",
} as const;

export const HOTEL_GALLERY_ITEMS: readonly HotelGalleryItem[] = [
  {
    id: "ac-hastinapuram",
    src: "/assets/ac-room-hastinapuram.jpg",
    alt: "Hotel H Grand Hastinapuram AC double room with clean linens and split air-conditioning",
    title: "AC Guest Room — Hastinapuram",
    branchLabel: "Hastinapuram",
    category: "ac",
  },
  {
    id: "non-ac-hastinapuram",
    src: "/assets/non-ac-room-hastinapuram.jpg",
    alt: "Hotel H Grand Hastinapuram Non-AC double room interior",
    title: "Non-AC Guest Room — Hastinapuram",
    branchLabel: "Hastinapuram",
    category: "non_ac",
  },
  {
    id: "ac-panjagutta",
    src: "/assets/ac-room-panjagutta.jpg",
    alt: "Hotel H Grand Panjagutta AC double room with television and ambient lighting",
    title: "AC Guest Room — Panjagutta",
    branchLabel: "Panjagutta",
    category: "ac",
  },
  {
    id: "non-ac-panjagutta",
    src: "/assets/non-ac-room-panjagutta.jpg",
    alt: "Hotel H Grand Panjagutta Non-AC double bedroom interior",
    title: "Non-AC Guest Room — Panjagutta",
    branchLabel: "Panjagutta",
    category: "non_ac",
  },
  {
    id: "ac-hayathnagar",
    src: "/assets/ac-room-hayathnagar.jpg",
    alt: "Hotel H Grand Hayathnagar AC double guest room",
    title: "AC Guest Room — Hayathnagar",
    branchLabel: "Hayathnagar",
    category: "ac",
  },
  {
    id: "non-ac-hayathnagar",
    src: "/assets/non-ac-room-hayathnagar.jpg",
    alt: "Hotel H Grand Hayathnagar Non-AC double guest room",
    title: "Non-AC Guest Room — Hayathnagar",
    branchLabel: "Hayathnagar",
    category: "non_ac",
  },
  {
    id: "reception-hastinapuram",
    src: "/assets/reception-hastinapuram.jpg",
    alt: "Hotel H Grand Hastinapuram wooden reception front desk and lobby",
    title: "Reception & Lobby — Hastinapuram",
    branchLabel: "Hastinapuram",
    category: "interior",
  },
  {
    id: "reception-hayathnagar",
    src: "/assets/reception-hayathnagar.jpg",
    alt: "Hotel H Grand Hayathnagar welcome reception desk and signage",
    title: "Welcome Reception — Hayathnagar",
    branchLabel: "Hayathnagar",
    category: "interior",
  },
  {
    id: "interior-suite",
    src: "/assets/interior-room-suite.jpg",
    alt: "Hotel H Grand furnished double room interior",
    title: "Guest Room Interior",
    branchLabel: "Hotel H Grand",
    category: "interior",
  },
  {
    id: "interior-classic",
    src: "/assets/interior-room-classic.jpg",
    alt: "Hotel H Grand double room bedding and wall decor",
    title: "Classic Room Interior",
    branchLabel: "Hotel H Grand",
    category: "interior",
  },
  {
    id: "interior-panjagutta",
    src: "/assets/interior-room-panjagutta.jpg",
    alt: "Hotel H Grand Panjagutta branch guest room interior",
    title: "Property Interior — Panjagutta",
    branchLabel: "Panjagutta",
    category: "interior",
  },
];

function matchBranchSlug(
  branch?: { name?: string | null; code?: string | null } | null
): string {
  const combined = `${branch?.code ?? ""} ${branch?.name ?? ""}`.toLowerCase();
  if (combined.includes("hastinapuram") || combined.includes("hyd-01")) {
    return "hastinapuram";
  }
  if (combined.includes("panjagutta") || combined.includes("hyd-02")) {
    return "panjagutta";
  }
  if (combined.includes("hayathnagar") || combined.includes("hyd-03")) {
    return "hayathnagar";
  }
  if (combined.includes("lb nagar") || combined.includes("lbnagar") || combined.includes("hyd-04")) {
    return "lb_nagar";
  }
  return "other";
}

export function getBranchMedia(
  branch?: { name?: string | null; code?: string | null } | null
): BranchVisualAsset {
  const slug = matchBranchSlug(branch);
  switch (slug) {
    case "hastinapuram":
      return {
        src: "/assets/reception-hastinapuram.jpg",
        alt: "Hotel H Grand Hastinapuram front desk and lobby",
        caption: "Hastinapuram Property",
        isAuthenticPropertyPhoto: true,
      };
    case "panjagutta":
      return {
        src: "/assets/interior-room-panjagutta.jpg",
        alt: "Hotel H Grand Panjagutta guest room interior",
        caption: "Panjagutta Property",
        isAuthenticPropertyPhoto: true,
      };
    case "hayathnagar":
      return {
        src: "/assets/reception-hayathnagar.jpg",
        alt: "Hotel H Grand Hayathnagar welcome reception lounge",
        caption: "Hayathnagar Property",
        isAuthenticPropertyPhoto: true,
      };
    default:
      // No standalone LB Nagar exterior/room photograph is published on hotelhgrand.in yet.
      return {
        src: null,
        alt: `${branch?.name ?? "Hotel H Grand"} branch hospitality overview`,
        caption: branch?.name ? `${branch.name} · Branch Photos Updating Soon` : "Hotel H Grand",
        isAuthenticPropertyPhoto: false,
      };
  }
}

export function getCategoryRoomMedia(
  isAc: boolean | null | undefined,
  branch?: { name?: string | null; code?: string | null } | null
): { src: string; alt: string } {
  const slug = matchBranchSlug(branch);
  if (isAc === false) {
    if (slug === "panjagutta") {
      return {
        src: "/assets/non-ac-room-panjagutta.jpg",
        alt: "Hotel H Grand Panjagutta Non-AC room interior",
      };
    }
    if (slug === "hayathnagar") {
      return {
        src: "/assets/non-ac-room-hayathnagar.jpg",
        alt: "Hotel H Grand Hayathnagar Non-AC room interior",
      };
    }
    return {
      src: "/assets/non-ac-room-hastinapuram.jpg",
      alt: `Hotel H Grand${branch?.name ? ` ${branch.name}` : ""} Non-AC room interior`,
    };
  }

  if (slug === "panjagutta") {
    return {
      src: "/assets/ac-room-panjagutta.jpg",
      alt: "Hotel H Grand Panjagutta AC room interior",
    };
  }
  if (slug === "hayathnagar") {
    return {
      src: "/assets/ac-room-hayathnagar.jpg",
      alt: "Hotel H Grand Hayathnagar AC room interior",
    };
  }
  return {
    src: "/assets/ac-room-hastinapuram.jpg",
    alt: `Hotel H Grand${branch?.name ? ` ${branch.name}` : ""} AC room interior`,
  };
}
