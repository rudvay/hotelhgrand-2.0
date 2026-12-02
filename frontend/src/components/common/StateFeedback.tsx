import { AlertCircle, Building2, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "./Button";

export function LoadingState({ label = "Loading..." }: { label?: string }) {
  return (
    <div className="state-panel" role="status" aria-live="polite">
      <div className="spinner" aria-hidden="true" />
      <p>{label}</p>
    </div>
  );
}

export function ErrorState({
  title = "Unable to load data",
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="state-panel state-panel-danger" role="alert">
      <div className="state-panel-icon" aria-hidden="true">
        <AlertCircle size={24} />
      </div>
      <h3>{title}</h3>
      <p style={{ maxWidth: "52ch" }}>{message}</p>
      {onRetry ? (
        <Button variant="secondary" onClick={onRetry}>
          <RefreshCw size={16} aria-hidden="true" />
          Try again
        </Button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  title,
  message,
  icon,
  action,
}: {
  title: string;
  message: string;
  icon?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="state-panel">
      <div className="state-panel-icon" aria-hidden="true">
        {icon ?? <Building2 size={24} />}
      </div>
      <h3>{title}</h3>
      <p style={{ maxWidth: "52ch" }}>{message}</p>
      {action ?? null}
    </div>
  );
}
