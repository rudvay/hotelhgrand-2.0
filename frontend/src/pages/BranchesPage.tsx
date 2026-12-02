import { Building2 } from "lucide-react";
import { BranchCard } from "../components/common/BranchCard";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicBranches } from "../services/publicApi";

export function BranchesPage() {
  const { data: branches, loading, error, reload } = useAsyncData(
    (signal) => fetchPublicBranches(signal),
    []
  );

  return (
    <section className="section">
      <div className="container">
        <div className="section-header">
          <span className="eyebrow">Branch Discovery</span>
          <h1>HotelHGrand Properties</h1>
          <p style={{ maxWidth: "64ch" }}>
            Select an active HotelHGrand branch to inspect available room categories, rates, and
            real-time stay windows.
          </p>
        </div>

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
          <div className="grid grid-2">
            {branches.map((branch) => (
              <BranchCard key={branch.id} branch={branch} />
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
