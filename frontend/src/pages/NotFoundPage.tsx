import { Compass } from "lucide-react";
import { ButtonLink } from "../components/common/Button";
import { EmptyState } from "../components/common/StateFeedback";

export function NotFoundPage() {
  return (
    <section className="section">
      <div className="container">
        <EmptyState
          icon={<Compass size={26} />}
          title="Page not found"
          message="The page you requested does not exist on HotelHGrand."
          action={
            <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", justifyContent: "center" }}>
              <ButtonLink to="/" variant="primary">
                Return Home
              </ButtonLink>
              <ButtonLink to="/branches" variant="secondary">
                Browse Branches
              </ButtonLink>
            </div>
          }
        />
      </div>
    </section>
  );
}
