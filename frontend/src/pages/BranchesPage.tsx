import { useMemo, useState } from "react";
import { Building2, Search, X } from "lucide-react";
import { BranchLocationsMap } from "../components/branches/BranchLocationsMap";
import { BranchCard } from "../components/common/BranchCard";
import { Button } from "../components/common/Button";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicBranches } from "../services/publicApi";
import type { PublicBranch } from "../types/api";

function matchesBranchQuery(branch: PublicBranch, normalizedQuery: string): boolean {
  if (!normalizedQuery) {
    return true;
  }
  const haystack = [
    branch.name,
    branch.code,
    branch.address ?? "",
    branch.city,
    branch.state ?? "",
    branch.country,
    branch.postal_code ?? "",
    branch.phone ?? "",
  ]
    .join(" ")
    .toLowerCase();

  return haystack.includes(normalizedQuery);
}

export function BranchesPage() {
  const [searchQuery, setSearchQuery] = useState("");
  const { data: branches, loading, error, reload } = useAsyncData(
    (signal) => fetchPublicBranches(signal),
    []
  );

  const trimmedQuery = searchQuery.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();

  const filteredBranches = useMemo(() => {
    if (!branches) {
      return [];
    }
    return branches.filter((branch) => matchesBranchQuery(branch, normalizedQuery));
  }, [branches, normalizedQuery]);

  const totalCount = branches?.length ?? 0;

  return (
    <>
      <section className="page-hero-band">
        <div className="container">
          <div className="section-header" style={{ marginBottom: 0 }}>
            <span className="eyebrow" style={{ color: "var(--color-accent-on-dark)" }}>
              Branch Discovery
            </span>
            <h1>HotelHGrand Properties</h1>
            <p>
              Search active HotelHGrand locations across Hyderabad, connect directly via Call or
              WhatsApp, view Google Maps directions, and explore published room categories.
            </p>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          {loading ? <LoadingState label="Loading active branches..." /> : null}

        {!loading && error ? (
          <ErrorState title="Unable to load branches" message={error} onRetry={reload} />
        ) : null}

        {!loading && !error && branches && branches.length === 0 ? (
          <EmptyState
            icon={<Building2 size={24} />}
            title="No active branches found"
            message="There are currently no active hotel branches returned by the server."
          />
        ) : null}

        {!loading && !error && branches && branches.length > 0 ? (
          <>
            <BranchLocationsMap branches={branches} />

            <div className="branch-toolbar" role="search" aria-label="Filter HotelHGrand branches">
              <div className="field-group branch-search-field">
                <label className="field-label" htmlFor="branch-search-input">
                  Search by branch name or location
                </label>
                <div className="search-input-wrap">
                  <Search size={17} className="search-input-icon" aria-hidden="true" />
                  <input
                    id="branch-search-input"
                    type="text"
                    className="input search-input-control"
                    placeholder="Try Hastinapuram, Panjagutta, Hayathnagar, LB Nagar..."
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    aria-describedby="branch-results-count"
                  />
                  {searchQuery ? (
                    <button
                      type="button"
                      className="search-clear-btn"
                      onClick={() => setSearchQuery("")}
                      aria-label="Clear branch search"
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </div>

              <div id="branch-results-count" className="branch-count-meta" aria-live="polite">
                <Building2 size={16} aria-hidden="true" />
                <span>
                  {normalizedQuery
                    ? `Showing ${filteredBranches.length} of ${totalCount} ${totalCount === 1 ? "branch" : "branches"}`
                    : `${totalCount} active ${totalCount === 1 ? "branch" : "branches"}`}
                </span>
              </div>
            </div>

            {filteredBranches.length === 0 ? (
              <EmptyState
                icon={<Search size={24} />}
                title="No matching branches found"
                message={`No active properties matched "${trimmedQuery}". Try a different branch name, city, state, address, or branch code.`}
                action={
                  <Button variant="secondary" onClick={() => setSearchQuery("")}>
                    Clear search
                  </Button>
                }
              />
            ) : (
              <div className="grid grid-2">
                {filteredBranches.map((branch) => (
                  <BranchCard key={branch.id} branch={branch} />
                ))}
              </div>
            )}
          </>
        ) : null}
        </div>
      </section>
    </>
  );
}
