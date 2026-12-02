import { AlertTriangle, BedDouble, Building2, RefreshCw, RotateCcw } from "lucide-react";
import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { Button, ButtonLink } from "../components/common/Button";
import { RoomCard } from "../components/common/RoomCard";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicBranches, fetchPublicRooms } from "../services/publicApi";
import type { AcFilterValue } from "../types/api";
import { acFilterToQueryParam } from "../utils/roomForm";

function parsePositiveId(raw: string | null): number | null {
  if (!raw) {
    return null;
  }
  const num = Number(raw);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

function parseAcFilter(raw: string | null): AcFilterValue {
  if (raw === "true") {
    return "ac";
  }
  if (raw === "false") {
    return "non_ac";
  }
  return "all";
}

export function RoomsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const branchId = parsePositiveId(searchParams.get("branch_id"));
  const categoryId = parsePositiveId(searchParams.get("category_id"));
  const acFilter = parseAcFilter(searchParams.get("is_ac"));
  const isAcParam = acFilterToQueryParam(acFilter);

  const branchesState = useAsyncData((signal) => fetchPublicBranches(signal), []);

  // Unfiltered branch-scoped rooms provide stable category options even when category/AC filters are active.
  const branchRoomsState = useAsyncData(
    (signal) => fetchPublicRooms({ branch_id: branchId }, signal),
    [branchId]
  );

  // Filtered query runs whenever a category or AC filter is active.
  const hasSecondaryFilter = categoryId !== null || isAcParam !== null;
  const filteredRoomsState = useAsyncData(
    (signal) =>
      hasSecondaryFilter
        ? fetchPublicRooms(
            { branch_id: branchId, category_id: categoryId, is_ac: isAcParam },
            signal
          )
        : Promise.resolve(null),
    [branchId, categoryId, isAcParam]
  );

  const activeRooms = hasSecondaryFilter ? filteredRoomsState.data : branchRoomsState.data;
  const roomsLoading = hasSecondaryFilter ? filteredRoomsState.loading : branchRoomsState.loading;
  const roomsError = hasSecondaryFilter ? filteredRoomsState.error : branchRoomsState.error;
  const reloadRooms = () => {
    branchRoomsState.reload();
    if (hasSecondaryFilter) {
      filteredRoomsState.reload();
    }
  };

  const categoryOptions = useMemo(() => {
    const map = new Map<number, string>();
    for (const room of branchRoomsState.data ?? []) {
      if (room.category) {
        map.set(room.category.id, room.category.name);
      }
    }
    for (const room of filteredRoomsState.data ?? []) {
      if (room.category && !map.has(room.category.id)) {
        map.set(room.category.id, room.category.name);
      }
    }
    if (categoryId !== null && !map.has(categoryId)) {
      map.set(categoryId, `Category #${categoryId}`);
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [branchRoomsState.data, filteredRoomsState.data, categoryId]);

  const selectedBranch = useMemo(
    () => (branchId !== null ? branchesState.data?.find((b) => b.id === branchId) ?? null : null),
    [branchesState.data, branchId]
  );

  const updateFilter = (key: "branch_id" | "category_id" | "is_ac", value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) {
      next.set(key, value);
    } else {
      next.delete(key);
    }
    if (key === "branch_id") {
      next.delete("category_id");
    }
    setSearchParams(next);
  };

  const resetFilters = () => {
    setSearchParams({});
  };

  return (
    <section className="section">
      <div className="container">
        <div className="section-header">
          <span className="eyebrow">Room Catalog</span>
          <h1>Explore Rooms &amp; Categories</h1>
          <p style={{ maxWidth: "68ch" }}>
            Browse active rooms, AC/Non-AC options, amenities, and transparent hourly or full-day
            rates. Select any room to verify availability for your specific check-in and check-out
            times.
          </p>
        </div>

        <div className="filter-bar filter-bar-catalog" role="region" aria-label="Room filters">
          <div className="field-group">
            <label htmlFor="branch-filter" className="field-label">
              Branch
            </label>
            <select
              id="branch-filter"
              className="select"
              value={branchId ? String(branchId) : ""}
              onChange={(e) => updateFilter("branch_id", e.target.value)}
              disabled={branchesState.loading && !branchesState.data}
            >
              <option value="">All active branches</option>
              {(branchesState.data ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.city})
                </option>
              ))}
              {branchId !== null && !branchesState.loading && !selectedBranch ? (
                <option value={branchId}>Branch #{branchId}</option>
              ) : null}
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="category-filter" className="field-label">
              Category
            </label>
            <select
              id="category-filter"
              className="select"
              value={categoryId ? String(categoryId) : ""}
              onChange={(e) => updateFilter("category_id", e.target.value)}
            >
              <option value="">All categories</option>
              {categoryOptions.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="ac-filter" className="field-label">
              Climate Control
            </label>
            <select
              id="ac-filter"
              className="select"
              value={isAcParam === null ? "" : String(isAcParam)}
              onChange={(e) => updateFilter("is_ac", e.target.value)}
            >
              <option value="">All rooms (AC &amp; Non-AC)</option>
              <option value="true">AC rooms</option>
              <option value="false">Non-AC rooms</option>
            </select>
          </div>

          <div className="field-group">
            <span className="field-label">Showing</span>
            <div className="catalog-showing-value" aria-live="polite">
              {roomsLoading ? "Checking..." : `${activeRooms?.length ?? 0} room(s)`}
            </div>
          </div>

          <Button
            variant="ghost"
            onClick={resetFilters}
            disabled={!branchId && !categoryId && acFilter === "all"}
            aria-label="Clear room filters"
          >
            <RotateCcw size={16} aria-hidden="true" />
            Reset
          </Button>
        </div>

        {!branchesState.loading && branchesState.error ? (
          <div className="filter-alert-banner" role="alert">
            <div className="branch-context-meta">
              <AlertTriangle size={18} aria-hidden="true" />
              <span>Could not load branch filter list: {branchesState.error}</span>
            </div>
            <Button variant="secondary" size="sm" onClick={branchesState.reload}>
              <RefreshCw size={14} aria-hidden="true" />
              Retry branches
            </Button>
          </div>
        ) : null}

        {branchId !== null ? (
          <div className="branch-context-banner" role="region" aria-label="Selected branch">
            <div className="branch-context-meta">
              <Building2 size={17} aria-hidden="true" />
              {selectedBranch ? (
                <>
                  <span className="badge badge-gold">{selectedBranch.code}</span>
                  <span>
                    Filtering rooms for <strong>{selectedBranch.name}</strong> ({selectedBranch.city})
                  </span>
                </>
              ) : (
                <span>
                  Filtering rooms for <strong>Branch #{branchId}</strong>
                </span>
              )}
            </div>
            <ButtonLink to="/branches" variant="ghost" size="sm">
              Browse all branches
            </ButtonLink>
          </div>
        ) : null}

        {roomsLoading ? <LoadingState label="Loading rooms..." /> : null}

        {!roomsLoading && roomsError ? (
          <ErrorState
            title="Unable to load rooms"
            message={roomsError}
            onRetry={reloadRooms}
          />
        ) : null}

        {!roomsLoading && !roomsError && activeRooms && activeRooms.length === 0 ? (
          <EmptyState
            icon={<BedDouble size={24} />}
            title="No rooms match your selection"
            message="No active rooms were returned for the selected filters. Try clearing filters or checking another branch."
            action={
              branchId || categoryId || acFilter !== "all" ? (
                <Button variant="secondary" onClick={resetFilters}>
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        ) : null}

        {!roomsLoading && !roomsError && activeRooms && activeRooms.length > 0 ? (
          <div className="grid grid-3">
            {activeRooms.map((room) => (
              <RoomCard key={room.id} room={room} />
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
