import { BedDouble, RotateCcw } from "lucide-react";
import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../components/common/Button";
import { RoomCard } from "../components/common/RoomCard";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicBranches, fetchPublicRooms } from "../services/publicApi";

function parsePositiveId(raw: string | null): number | null {
  if (!raw) {
    return null;
  }
  const num = Number(raw);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

export function RoomsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const branchId = parsePositiveId(searchParams.get("branch_id"));
  const categoryId = parsePositiveId(searchParams.get("category_id"));

  const branchesState = useAsyncData((signal) => fetchPublicBranches(signal), []);
  const roomsState = useAsyncData(
    (signal) =>
      fetchPublicRooms(
        {
          branch_id: branchId,
          category_id: categoryId,
        },
        signal
      ),
    [branchId, categoryId]
  );

  const categoriesFromRooms = useMemo(() => {
    const map = new Map<number, string>();
    for (const room of roomsState.data ?? []) {
      if (room.category) {
        map.set(room.category.id, room.category.name);
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [roomsState.data]);

  const updateFilter = (key: "branch_id" | "category_id", value: string) => {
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
            Browse active rooms and transparent hourly or full-day category rates. Select any room
            to verify availability for your specific check-in and check-out times.
          </p>
        </div>

        <div className="filter-bar" role="region" aria-label="Room filters">
          <div className="field-group">
            <label htmlFor="branch-filter" className="field-label">
              Branch
            </label>
            <select
              id="branch-filter"
              className="select"
              value={branchId ? String(branchId) : ""}
              onChange={(e) => updateFilter("branch_id", e.target.value)}
            >
              <option value="">All active branches</option>
              {(branchesState.data ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.city})
                </option>
              ))}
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
              {categoriesFromRooms.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field-group">
            <span className="field-label">Showing</span>
            <div style={{ minHeight: "44px", display: "flex", alignItems: "center", fontWeight: 600 }}>
              {roomsState.loading ? "Checking..." : `${roomsState.data?.length ?? 0} room(s)`}
            </div>
          </div>

          <Button
            variant="ghost"
            onClick={resetFilters}
            disabled={!branchId && !categoryId}
            aria-label="Clear room filters"
          >
            <RotateCcw size={16} aria-hidden="true" />
            Reset
          </Button>
        </div>

        {roomsState.loading ? <LoadingState label="Loading rooms..." /> : null}

        {!roomsState.loading && roomsState.error ? (
          <ErrorState
            title="Unable to load rooms"
            message={roomsState.error}
            onRetry={roomsState.reload}
          />
        ) : null}

        {!roomsState.loading && !roomsState.error && roomsState.data && roomsState.data.length === 0 ? (
          <EmptyState
            icon={<BedDouble size={24} />}
            title="No rooms match your selection"
            message="No active rooms were returned for the selected filters. Try clearing filters or checking another branch."
            action={
              branchId || categoryId ? (
                <Button variant="secondary" onClick={resetFilters}>
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        ) : null}

        {!roomsState.loading && !roomsState.error && roomsState.data && roomsState.data.length > 0 ? (
          <div className="grid grid-3">
            {roomsState.data.map((room) => (
              <RoomCard key={room.id} room={room} />
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
