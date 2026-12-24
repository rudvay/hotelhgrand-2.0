import { Camera, CheckCircle2, ImagePlus, ShieldCheck, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../components/common/Button.tsx";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback.tsx";
import { useAuth } from "../context/AuthContext.tsx";
import { useHotelMedia } from "../context/MediaContext.tsx";
import { useAsyncData } from "../hooks/useAsyncData.ts";
import {
  deleteHotelGalleryItem,
  deleteHotelMediaSlot,
  fetchStaffMediaOverview,
  resolveBackendMediaUrl,
  uploadHotelMediaAsset,
} from "../services/mediaApi.ts";
import type { HotelMediaAsset, HotelMediaSlotType } from "../types/api";
import { HOTEL_BRAND_ASSETS, getBranchMedia, getCategoryRoomMedia } from "../utils/hotelMedia.ts";

interface PhotoSlotCardProps {
  title: string;
  subtitle: string;
  currentUrl: string | null;
  isCustom: boolean;
  slotType: Exclude<HotelMediaSlotType, "gallery">;
  branchId?: number | null;
  busyKey: string | null;
  onUpload: (slotType: Exclude<HotelMediaSlotType, "gallery">, file: File, branchId?: number | null) => void;
  onDelete: (slotType: Exclude<HotelMediaSlotType, "gallery">, branchId?: number | null) => void;
}

function PhotoSlotCard({
  title,
  subtitle,
  currentUrl,
  isCustom,
  slotType,
  branchId = null,
  busyKey,
  onUpload,
  onDelete,
}: PhotoSlotCardProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const opKey = `${slotType}:${branchId ?? "company"}`;
  const isBusy = busyKey === opKey;

  return (
    <div className="ops-section-card" style={{ padding: "16px", display: "flex", flexDirection: "column", gap: "12px" }}>
      <div className="override-card-top">
        <div>
          <strong style={{ fontSize: "0.975rem" }}>{title}</strong>
          <p className="rate-subtext" style={{ marginTop: "2px" }}>{subtitle}</p>
        </div>
        <span className={`badge ${isCustom ? "badge-success" : "badge-neutral"}`}>
          {isCustom ? "Custom Uploaded" : "Built-in Default"}
        </span>
      </div>

      <div
        style={{
          height: "170px",
          borderRadius: "10px",
          overflow: "hidden",
          border: "1px solid var(--color-border)",
          backgroundColor: "var(--color-surface-muted)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {currentUrl ? (
          <img
            src={currentUrl}
            alt={title}
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        ) : (
          <div style={{ textAlign: "center", padding: "16px", color: "var(--color-text-secondary)" }}>
            <Camera size={24} aria-hidden="true" />
            <div style={{ fontSize: "0.8125rem", marginTop: "6px" }}>No photo uploaded yet</div>
          </div>
        )}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) {
            onUpload(slotType, file, branchId);
          }
        }}
      />

      <div className="auth-actions-row">
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={Boolean(busyKey)}
          onClick={() => inputRef.current?.click()}
        >
          <Upload size={14} aria-hidden="true" />
          {isBusy ? "Uploading..." : isCustom ? "Replace Image" : "Upload Image"}
        </Button>
        {isCustom ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={Boolean(busyKey)}
            onClick={() => onDelete(slotType, branchId)}
          >
            <Trash2 size={14} aria-hidden="true" />
            Restore Default
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function MediaManagementPage() {
  const { user } = useAuth();
  const { refreshMedia } = useHotelMedia();
  const isOwner = user?.role === "owner";

  const { data: overview, loading, error, reload } = useAsyncData(
    (signal) => fetchStaffMediaOverview(signal),
    []
  );

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [galleryTitle, setGalleryTitle] = useState("");
  const [galleryCategory, setGalleryCategory] = useState<"ac" | "non_ac" | "interior">("interior");
  const [galleryBranchId, setGalleryBranchId] = useState<string>("");
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  const handleUploadSlot = async (
    slotType: Exclude<HotelMediaSlotType, "gallery">,
    file: File,
    branchId?: number | null
  ) => {
    const key = `${slotType}:${branchId ?? "company"}`;
    setBusyKey(key);
    setFeedback(null);
    try {
      const res = await uploadHotelMediaAsset({
        file,
        slotType,
        branchId,
      });
      await Promise.all([reload(), refreshMedia()]);
      setFeedback({ type: "success", text: res.message || "Image updated and live on website." });
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Unable to upload image.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteSlot = async (
    slotType: Exclude<HotelMediaSlotType, "gallery">,
    branchId?: number | null
  ) => {
    const key = `${slotType}:${branchId ?? "company"}`;
    setBusyKey(key);
    setFeedback(null);
    try {
      const res = await deleteHotelMediaSlot(slotType, branchId);
      await Promise.all([reload(), refreshMedia()]);
      setFeedback({ type: "success", text: res.message });
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Unable to delete image.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleUploadGallery = async (file: File) => {
    const targetBranchId = isOwner
      ? galleryBranchId
        ? Number(galleryBranchId)
        : null
      : overview?.permissions.assigned_branch_id ?? user?.branch_id ?? null;

    setBusyKey("gallery:upload");
    setFeedback(null);
    try {
      const res = await uploadHotelMediaAsset({
        file,
        slotType: "gallery",
        branchId: targetBranchId,
        title: galleryTitle || file.name,
        galleryCategory,
      });
      setGalleryTitle("");
      await Promise.all([reload(), refreshMedia()]);
      setFeedback({ type: "success", text: res.message || "Gallery photo added." });
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Unable to upload gallery photo.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteGallery = async (itemId: string) => {
    setBusyKey(`gallery:${itemId}`);
    setFeedback(null);
    try {
      const res = await deleteHotelGalleryItem(itemId);
      await Promise.all([reload(), refreshMedia()]);
      setFeedback({ type: "success", text: res.message });
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Unable to remove gallery photo.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const allGalleryItems: Array<HotelMediaAsset & { scopeLabel: string }> = [];
  if (overview) {
    for (const item of overview.company_gallery ?? []) {
      allGalleryItems.push({ ...item, scopeLabel: "Hotel H Grand (Company-Wide)" });
    }
    for (const grp of overview.branches ?? []) {
      for (const item of grp.gallery ?? []) {
        allGalleryItems.push({ ...item, scopeLabel: grp.branch.name });
      }
    }
  }

  return (
    <section className="section">
      <div className="container">
        <div className="section-header-row">
          <div className="section-header" style={{ marginBottom: 0 }}>
            <span className="eyebrow">
              {isOwner ? "Executive Branding & Media" : "Branch Photography"}
            </span>
            <h1>{isOwner ? "Branding & Photo Management" : "Branch Room & Gallery Photos"}</h1>
            <p style={{ maxWidth: "66ch" }}>
              {isOwner
                ? "Manage the website company logo, branch property photos, AC & Non-AC room imagery, and gallery photos across all branches. Changes publish immediately upon upload."
                : "Upload, replace, or remove AC room, Non-AC room, and gallery photographs for your assigned branch."}
            </p>
          </div>
          <span className={`badge ${isOwner ? "badge-gold" : "badge-navy"}`}>
            <ShieldCheck size={14} aria-hidden="true" />
            {isOwner ? "Owner · All Branches" : "Manager · Assigned Branch Only"}
          </span>
        </div>

        {feedback ? (
          <div
            className={`avail-banner ${
              feedback.type === "success" ? "avail-banner-success" : "avail-banner-error"
            }`}
            role={feedback.type === "error" ? "alert" : "status"}
            style={{ marginBottom: "18px" }}
          >
            {feedback.type === "success" ? <CheckCircle2 size={16} aria-hidden="true" /> : null}
            <span>{feedback.text}</span>
          </div>
        ) : null}

        {loading && !overview ? <LoadingState label="Loading media configuration..." /> : null}

        {!loading && error ? (
          <ErrorState title="Could not load media management" message={error} onRetry={reload} />
        ) : null}

        {overview ? (
          <div className="ops-dashboard-stack">
            {overview.permissions.can_manage_logo ? (
              <section className="ops-section-card" aria-labelledby="branding-logo-heading">
                <div className="ops-section-header">
                  <div className="ops-section-title-group">
                    <span className="eyebrow">Company Brand Identity</span>
                    <h2 id="branding-logo-heading" style={{ fontSize: "1.25rem" }}>
                      Website &amp; Company Logo
                    </h2>
                    <p className="ops-status-note">
                      PNG, JPG, or WEBP up to 5 MB (minimum 64×64px). Shown in navigation, footer,
                      and booking checkout.
                    </p>
                  </div>
                </div>
                <div style={{ maxWidth: "420px" }}>
                  <PhotoSlotCard
                    title="HotelHGrand Official Logo"
                    subtitle="Displayed across public site & executive portals"
                    currentUrl={
                      resolveBackendMediaUrl(overview.logo?.url) ?? HOTEL_BRAND_ASSETS.logo
                    }
                    isCustom={Boolean(overview.logo)}
                    slotType="logo"
                    busyKey={busyKey}
                    onUpload={handleUploadSlot}
                    onDelete={handleDeleteSlot}
                  />
                </div>
              </section>
            ) : null}

            {overview.branches.map((group) => {
              const b = group.branch;
              const defaultBranchMedia = getBranchMedia(b);
              const defaultAcMedia = getCategoryRoomMedia(true, b);
              const defaultNonAcMedia = getCategoryRoomMedia(false, b);

              return (
                <section key={b.id} className="ops-section-card" aria-label={`${b.name} photos`}>
                  <div className="ops-section-header">
                    <div className="ops-section-title-group">
                      <span className="eyebrow">{b.code} · {b.city}</span>
                      <h2 style={{ fontSize: "1.25rem" }}>{b.name} Room &amp; Property Photos</h2>
                      <p className="ops-status-note">
                        PNG, JPG, or WEBP up to 5 MB (minimum 320×200px). Existing image stays intact
                        if a replacement fails validation.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-3">
                    {overview.permissions.can_manage_branch_photo ? (
                      <PhotoSlotCard
                        title="Branch Property Photo"
                        subtitle="Displayed on Branches page & branch cards"
                        currentUrl={
                          resolveBackendMediaUrl(group.branch_photo?.url) ?? defaultBranchMedia.src
                        }
                        isCustom={Boolean(group.branch_photo)}
                        slotType="branch_photo"
                        branchId={b.id}
                        busyKey={busyKey}
                        onUpload={handleUploadSlot}
                        onDelete={handleDeleteSlot}
                      />
                    ) : null}

                    <PhotoSlotCard
                      title="AC Room Photo"
                      subtitle="Displayed on AC category listing & details"
                      currentUrl={resolveBackendMediaUrl(group.ac_room?.url) ?? defaultAcMedia.src}
                      isCustom={Boolean(group.ac_room)}
                      slotType="ac_room"
                      branchId={b.id}
                      busyKey={busyKey}
                      onUpload={handleUploadSlot}
                      onDelete={handleDeleteSlot}
                    />

                    <PhotoSlotCard
                      title="Non-AC Room Photo"
                      subtitle="Displayed on Non-AC category listing & details"
                      currentUrl={
                        resolveBackendMediaUrl(group.non_ac_room?.url) ?? defaultNonAcMedia.src
                      }
                      isCustom={Boolean(group.non_ac_room)}
                      slotType="non_ac_room"
                      branchId={b.id}
                      busyKey={busyKey}
                      onUpload={handleUploadSlot}
                      onDelete={handleDeleteSlot}
                    />
                  </div>
                </section>
              );
            })}

            <section className="ops-section-card" aria-labelledby="gallery-upload-heading">
              <div className="ops-section-header">
                <div className="ops-section-title-group">
                  <span className="eyebrow">Public Photo Gallery</span>
                  <h2 id="gallery-upload-heading" style={{ fontSize: "1.25rem" }}>
                    Gallery Photos
                  </h2>
                  <p className="ops-status-note">
                    {isOwner
                      ? "Add gallery photos for any branch or company-wide hospitality showcase."
                      : "Upload gallery photos scoped strictly to your assigned branch."}
                  </p>
                </div>
              </div>

              <div className="filters-grid" style={{ marginBottom: "18px" }}>
                <div className="field-group">
                  <label htmlFor="media-gallery-title" className="field-label">
                    Photo Title / Caption
                  </label>
                  <input
                    id="media-gallery-title"
                    type="text"
                    className="input"
                    placeholder="e.g., Executive AC Suite"
                    value={galleryTitle}
                    onChange={(e) => setGalleryTitle(e.target.value)}
                  />
                </div>

                <div className="field-group">
                  <label htmlFor="media-gallery-cat" className="field-label">
                    Category
                  </label>
                  <select
                    id="media-gallery-cat"
                    className="select"
                    value={galleryCategory}
                    onChange={(e) =>
                      setGalleryCategory(e.target.value as "ac" | "non_ac" | "interior")
                    }
                  >
                    <option value="ac">AC Room</option>
                    <option value="non_ac">Non-AC Room</option>
                    <option value="interior">Property / Interior</option>
                  </select>
                </div>

                {isOwner ? (
                  <div className="field-group">
                    <label htmlFor="media-gallery-branch" className="field-label">
                      Branch Assignment
                    </label>
                    <select
                      id="media-gallery-branch"
                      className="select"
                      value={galleryBranchId}
                      onChange={(e) => setGalleryBranchId(e.target.value)}
                    >
                      <option value="">Company-Wide Showcase</option>
                      {overview.branches.map((grp) => (
                        <option key={grp.branch.id} value={grp.branch.id}>
                          {grp.branch.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                <div className="filters-actions">
                  <input
                    ref={galleryInputRef}
                    type="file"
                    accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) {
                        void handleUploadGallery(file);
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="gold"
                    disabled={Boolean(busyKey)}
                    onClick={() => galleryInputRef.current?.click()}
                  >
                    <ImagePlus size={16} aria-hidden="true" />
                    {busyKey === "gallery:upload" ? "Uploading..." : "Upload Gallery Photo"}
                  </Button>
                </div>
              </div>

              {allGalleryItems.length === 0 ? (
                <EmptyState
                  icon={<Camera size={22} />}
                  title="No custom gallery photos uploaded yet"
                  message="Built-in verified property photography continues displaying on the public gallery until custom photos are added."
                />
              ) : (
                <div className="grid grid-3">
                  {allGalleryItems.map((item) => {
                    const resolved = resolveBackendMediaUrl(item.url);
                    return (
                      <div key={item.id} className="ops-section-card" style={{ padding: "12px" }}>
                        <div
                          style={{
                            height: "150px",
                            borderRadius: "8px",
                            overflow: "hidden",
                            marginBottom: "10px",
                          }}
                        >
                          {resolved ? (
                            <img
                              src={resolved}
                              alt={item.alt || item.title}
                              style={{ width: "100%", height: "100%", objectFit: "cover" }}
                            />
                          ) : null}
                        </div>
                        <div className="override-card-top">
                          <div>
                            <strong style={{ fontSize: "0.9rem" }}>{item.title || "Gallery Photo"}</strong>
                            <div className="rate-subtext">{item.scopeLabel}</div>
                          </div>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={Boolean(busyKey)}
                            onClick={() => void handleDeleteGallery(item.id)}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            Delete
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        ) : null}
      </div>
    </section>
  );
}
