import type { ReactNode } from "react";

export type OperationsKpiAccent = "default" | "navy" | "gold";
export type OperationsKpiBadgeTone = "positive" | "warning" | "neutral";

export interface OperationsKpiItem {
  id: string;
  label: string;
  value: string | number;
  description?: string;
  icon?: ReactNode;
  accent?: OperationsKpiAccent;
  badgeLabel?: string;
  badgeTone?: OperationsKpiBadgeTone;
}

export interface OperationsKpiGridProps {
  items: readonly OperationsKpiItem[];
  columns?: 2 | 3 | 4;
  ariaLabel?: string;
}

function accentClassName(accent: OperationsKpiAccent | undefined): string {
  switch (accent) {
    case "navy":
      return "ops-kpi-card-navy";
    case "gold":
      return "ops-kpi-card-gold";
    default:
      return "";
  }
}

function trendToneClassName(tone: OperationsKpiBadgeTone | undefined): string {
  switch (tone) {
    case "positive":
      return "ops-trend-positive";
    case "warning":
      return "ops-trend-warning";
    default:
      return "ops-trend-neutral";
  }
}

export function OperationsKpiGrid({
  items,
  columns = 4,
  ariaLabel = "Operations summary metrics",
}: OperationsKpiGridProps) {
  if (items.length === 0) {
    return null;
  }

  const gridClass =
    columns === 2
      ? "ops-kpi-grid ops-kpi-grid-2"
      : columns === 3
        ? "ops-kpi-grid ops-kpi-grid-3"
        : "ops-kpi-grid";

  return (
    <div className={gridClass} role="region" aria-label={ariaLabel}>
      {items.map((item) => {
        const accentClass = accentClassName(item.accent);
        const cardClass = accentClass ? `ops-kpi-card ${accentClass}` : "ops-kpi-card";

        return (
          <article key={item.id} className={cardClass}>
            <div className="ops-kpi-header">
              <span className="ops-kpi-label">{item.label}</span>
              {item.icon ? (
                <span className="ops-kpi-icon" aria-hidden="true">
                  {item.icon}
                </span>
              ) : null}
            </div>

            <div className="ops-kpi-value">{item.value}</div>

            {item.description || item.badgeLabel ? (
              <div className="ops-kpi-footer">
                {item.description ? (
                  <span className="ops-kpi-meta">{item.description}</span>
                ) : (
                  <span />
                )}
                {item.badgeLabel ? (
                  <span className={`ops-trend ${trendToneClassName(item.badgeTone)}`}>
                    {item.badgeLabel}
                  </span>
                ) : null}
              </div>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}
