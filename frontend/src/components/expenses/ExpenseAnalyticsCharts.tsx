import { BarChart3, Layers, PieChart, TrendingUp, Wallet } from "lucide-react";
import { useMemo, useState } from "react";
import type { ExpenseSummaryResponse } from "../../types/api";
import { formatInr } from "../../utils/format.ts";
import { EmptyState } from "../common/StateFeedback.tsx";

export interface ExpenseAnalyticsChartsProps {
  summary: ExpenseSummaryResponse | null;
  isDemoMode?: boolean;
}

// Strict existing HotelHGrand palette tokens (variables.css)
const CHART_COLOR_TOKENS = [
  "var(--color-navy)",
  "var(--color-gold)",
  "var(--color-info)",
  "var(--color-success)",
  "var(--color-warning)",
  "var(--color-secondary)",
  "var(--palette-navy-deep, #0b1628)",
  "var(--color-danger)",
] as const;

function polarToCartesian(cx: number, cy: number, radius: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

function buildDonutArcPath(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startDeg: number,
  endDeg: number
): string {
  const safeEnd = endDeg - startDeg >= 359.99 ? startDeg + 359.99 : endDeg;
  const largeArc = safeEnd - startDeg > 180 ? 1 : 0;
  const p1 = polarToCartesian(cx, cy, outerR, safeEnd);
  const p2 = polarToCartesian(cx, cy, outerR, startDeg);
  const p3 = polarToCartesian(cx, cy, innerR, startDeg);
  const p4 = polarToCartesian(cx, cy, innerR, safeEnd);
  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 0 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 1 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    "Z",
  ].join(" ");
}

export function ExpenseAnalyticsCharts({
  summary,
  isDemoMode = false,
}: ExpenseAnalyticsChartsProps) {
  const [hoveredCat, setHoveredCat] = useState<string | null>(null);
  const [hoveredBranch, setHoveredBranch] = useState<string | null>(null);
  const [hoveredMonth, setHoveredMonth] = useState<string | null>(null);
  const [hoveredType, setHoveredType] = useState<string | null>(null);
  const [hoveredPm, setHoveredPm] = useState<string | null>(null);
  const [hoveredStack, setHoveredStack] = useState<{ month: string; category: string; amount: number } | null>(
    null
  );

  const byCategory = summary?.by_category ?? [];
  const byBranch = summary?.by_branch ?? [];
  const byPaymentMethod = summary?.by_payment_method ?? [];
  const monthlyTrend = summary?.monthly_trend ?? [];
  const monthlyMatrix = summary?.monthly_category_matrix ?? [];
  const totalExpenses = summary?.total_expenses ?? 0;

  const categorySlices = useMemo(() => {
    if (totalExpenses <= 0) return [];
    let angle = 0;
    return byCategory.map((item, idx) => {
      const pct = (item.total_amount / totalExpenses) * 100;
      const sweep = (item.total_amount / totalExpenses) * 360;
      const startDeg = angle;
      const endDeg = angle + sweep;
      angle = endDeg;
      return {
        ...item,
        pct,
        color: CHART_COLOR_TOKENS[idx % CHART_COLOR_TOKENS.length],
        path: buildDonutArcPath(80, 80, 68, 42, startDeg, endDeg),
      };
    });
  }, [byCategory, totalExpenses]);

  const typeSlices = useMemo(() => {
    const branchTotal = summary?.type_comparison.branch_total ?? 0;
    const companyTotal = summary?.type_comparison.company_wide_total ?? 0;
    const sum = branchTotal + companyTotal;
    if (sum <= 0) return [];
    const items = [
      {
        key: "branch",
        label: "Branch Expenses",
        amount: branchTotal,
        pct: summary?.type_comparison.branch_percentage ?? 0,
        color: "var(--color-navy)",
      },
      {
        key: "company_wide",
        label: "Company-Wide",
        amount: companyTotal,
        pct: summary?.type_comparison.company_wide_percentage ?? 0,
        color: "var(--color-gold)",
      },
    ].filter((i) => i.amount > 0);
    let angle = 0;
    return items.map((item) => {
      const sweep = (item.amount / sum) * 360;
      const startDeg = angle;
      const endDeg = angle + sweep;
      angle = endDeg;
      return {
        ...item,
        path: buildDonutArcPath(80, 80, 68, 42, startDeg, endDeg),
      };
    });
  }, [summary]);

  const stackedCategories = useMemo(() => {
    const set = new Set<string>();
    for (const row of monthlyMatrix) {
      for (const cat of Object.keys(row.categories)) {
        set.add(cat);
      }
    }
    return Array.from(set);
  }, [monthlyMatrix]);

  const maxBranchAmt = byBranch.reduce((max, b) => Math.max(max, b.total_amount), 0);
  const maxPmAmt = byPaymentMethod.reduce((max, p) => Math.max(max, p.total_amount), 0);
  const maxMonthAmt = monthlyTrend.reduce((max, m) => Math.max(max, m.total_amount), 0);
  const maxMatrixAmt = monthlyMatrix.reduce((max, m) => Math.max(max, m.total_amount), 0);

  if (!summary || summary.record_count === 0) {
    return (
      <section className="ops-section-card" aria-label="Expense analytics empty state">
        <EmptyState
          icon={<BarChart3 size={24} />}
          title="No expense analytics in current selection"
          message="Adjust your scope/filters or record expenses to visualize category, branch, monthly trend, payment method, and allocation charts."
        />
      </section>
    );
  }

  const activeCategoryHover = categorySlices.find((s) => s.category === hoveredCat) ?? null;
  const activeTypeHover = typeSlices.find((s) => s.key === hoveredType) ?? null;

  return (
    <div className="exp-charts-grid" aria-label="Expense analytics charts">
      {/* 1. Category-wise expense distribution (Doughnut) */}
      <section className="exp-chart-card" aria-labelledby="exp-chart-category">
        <div className="exp-chart-header">
          <div>
            <span className="eyebrow">Category Distribution</span>
            <h2 id="exp-chart-category" style={{ fontSize: "1.125rem", marginTop: "4px" }}>
              Category-Wise Expenses
            </h2>
          </div>
          <div className="ops-inline-badges">
            {isDemoMode ? <span className="badge badge-warning">DEMO DATA</span> : null}
            <span className="badge badge-navy">{byCategory.length} categories</span>
          </div>
        </div>

        <div className="exp-donut-layout">
          <div className="exp-svg-chart-wrap" style={{ maxWidth: "180px" }}>
            <svg viewBox="0 0 160 160" role="img" aria-label="Category-wise expense doughnut chart">
              {categorySlices.map((slice) => (
                <path
                  key={slice.category}
                  d={slice.path}
                  fill={slice.color}
                  stroke="var(--color-surface)"
                  strokeWidth="2"
                  style={{
                    cursor: "pointer",
                    opacity: hoveredCat && hoveredCat !== slice.category ? 0.45 : 1,
                    transition: "opacity 160ms ease",
                  }}
                  onMouseEnter={() => setHoveredCat(slice.category)}
                  onMouseLeave={() => setHoveredCat(null)}
                >
                  <title>{`${slice.category}: ${formatInr(slice.total_amount)} (${slice.pct.toFixed(1)}%)`}</title>
                </path>
              ))}
              <text x="80" y="75" textAnchor="middle" fill="var(--color-text-secondary)" fontSize="9" fontWeight="600">
                {activeCategoryHover ? activeCategoryHover.category.slice(0, 14) : "TOTAL"}
              </text>
              <text x="80" y="91" textAnchor="middle" fill="var(--color-text)" fontSize="11" fontWeight="700">
                {formatInr(activeCategoryHover ? activeCategoryHover.total_amount : totalExpenses)}
              </text>
            </svg>
          </div>

          <div className="exp-legend-table">
            {categorySlices.map((slice) => (
              <div
                key={slice.category}
                className="exp-legend-row-item"
                onMouseEnter={() => setHoveredCat(slice.category)}
                onMouseLeave={() => setHoveredCat(null)}
              >
                <span className="exp-legend-item">
                  <span className="exp-legend-swatch" style={{ backgroundColor: slice.color }} aria-hidden="true" />
                  <span>{slice.category}</span>
                </span>
                <span className="exp-bar-value">
                  {formatInr(slice.total_amount)}{" "}
                  <span className="ops-cell-secondary">({slice.pct.toFixed(1)}%)</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 2. Branch-wise expense comparison (Bar chart) */}
      <section className="exp-chart-card" aria-labelledby="exp-chart-branch">
        <div className="exp-chart-header">
          <div>
            <span className="eyebrow">Property Spend Comparison</span>
            <h2 id="exp-chart-branch" style={{ fontSize: "1.125rem", marginTop: "4px" }}>
              Branch-Wise Expense Comparison
            </h2>
          </div>
          <div className="ops-inline-badges">
            {isDemoMode ? <span className="badge badge-warning">DEMO DATA</span> : null}
            <span className="badge badge-gold">Branch-only totals</span>
          </div>
        </div>

        {byBranch.length === 0 ? (
          <EmptyState
            icon={<BarChart3 size={22} />}
            title="No branch-scoped expenses in this view"
            message="Company-wide expenses are central overhead and are never automatically allocated to branches."
          />
        ) : (
          <div className="exp-svg-chart-wrap">
            <svg
              viewBox={`0 0 360 ${Math.max(150, byBranch.length * 42 + 16)}`}
              role="img"
              aria-label="Branch-wise expense comparison bar chart"
            >
              {byBranch.map((item, idx) => {
                const y = 12 + idx * 42;
                const barWidth = maxBranchAmt > 0 ? Math.max(8, (item.total_amount / maxBranchAmt) * 185) : 0;
                const isHover = hoveredBranch === item.branch_name;
                return (
                  <g
                    key={item.branch_id}
                    style={{ cursor: "pointer" }}
                    onMouseEnter={() => setHoveredBranch(item.branch_name)}
                    onMouseLeave={() => setHoveredBranch(null)}
                  >
                    <title>{`${item.branch_name}: ${formatInr(item.total_amount)} (${item.count} records)`}</title>
                    <text x="4" y={y + 16} fill="var(--color-text)" fontSize="11" fontWeight="600">
                      {item.branch_name}
                    </text>
                    <rect
                      x="105"
                      y={y + 4}
                      width="185"
                      height="16"
                      rx="6"
                      fill="var(--color-surface-muted)"
                    />
                    <rect
                      x="105"
                      y={y + 4}
                      width={barWidth}
                      height="16"
                      rx="6"
                      fill={isHover ? "var(--color-navy)" : "var(--color-gold)"}
                    />
                    <text x="296" y={y + 16} fill="var(--color-text)" fontSize="10.5" fontWeight="700">
                      {formatInr(item.total_amount)}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        )}
      </section>

      {/* 3. Monthly expense trend (Line chart) */}
      <section className="exp-chart-card" aria-labelledby="exp-chart-trend">
        <div className="exp-chart-header">
          <div>
            <span className="eyebrow">Chronological Spend</span>
            <h2 id="exp-chart-trend" style={{ fontSize: "1.125rem", marginTop: "4px" }}>
              Monthly Expense Trend
            </h2>
          </div>
          <div className="ops-inline-badges">
            {isDemoMode ? <span className="badge badge-warning">DEMO DATA</span> : null}
            <TrendingUp size={18} aria-hidden="true" />
          </div>
        </div>

        <div className="exp-svg-chart-wrap">
          {(() => {
            const width = 380;
            const height = 165;
            const padL = 48;
            const padR = 20;
            const padT = 22;
            const padB = 30;
            const plotW = width - padL - padR;
            const plotH = height - padT - padB;
            const safeMax = Math.max(1, maxMonthAmt * 1.12);
            const pts = monthlyTrend.map((m, idx) => {
              const x =
                monthlyTrend.length === 1
                  ? padL + plotW / 2
                  : padL + (idx / (monthlyTrend.length - 1)) * plotW;
              const y = padT + plotH - (m.total_amount / safeMax) * plotH;
              return { ...m, x, y };
            });
            const polyline = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
            const areaPath =
              pts.length > 1
                ? `M ${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} ` +
                  pts.map((p) => `L ${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ") +
                  ` L ${pts[pts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
                : "";
            return (
              <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Monthly expense trend line chart">
                <line x1={padL} y1={padT + plotH} x2={width - padR} y2={padT + plotH} stroke="var(--color-border-strong)" />
                <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="var(--color-border-strong)" />
                {areaPath ? <path d={areaPath} fill="var(--color-primary-soft)" /> : null}
                {pts.length > 1 ? (
                  <polyline
                    fill="none"
                    stroke="var(--color-navy)"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={polyline}
                  />
                ) : null}
                {pts.map((pt) => {
                  const active = hoveredMonth === pt.month;
                  return (
                    <g
                      key={pt.month}
                      style={{ cursor: "pointer" }}
                      onMouseEnter={() => setHoveredMonth(pt.month)}
                      onMouseLeave={() => setHoveredMonth(null)}
                    >
                      <title>{`${pt.label}: ${formatInr(pt.total_amount)} (${pt.count} records)`}</title>
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={active ? 6 : 4.5}
                        fill="var(--color-gold)"
                        stroke="var(--color-navy)"
                        strokeWidth="2"
                      />
                      <text x={pt.x} y={pt.y - 9} textAnchor="middle" fill="var(--color-text)" fontSize="9.5" fontWeight="700">
                        {formatInr(pt.total_amount)}
                      </text>
                      <text x={pt.x} y={height - 10} textAnchor="middle" fill="var(--color-text-secondary)" fontSize="9.5">
                        {pt.label.replace(" (Demo)", "")}
                      </text>
                    </g>
                  );
                })}
              </svg>
            );
          })()}
        </div>
      </section>

      {/* 4. Branch vs Company-Wide Distribution (Doughnut) */}
      <section className="exp-chart-card" aria-labelledby="exp-chart-comparison">
        <div className="exp-chart-header">
          <div>
            <span className="eyebrow">Scope Allocation</span>
            <h2 id="exp-chart-comparison" style={{ fontSize: "1.125rem", marginTop: "4px" }}>
              Branch vs. Company-Wide Distribution
            </h2>
          </div>
          <div className="ops-inline-badges">
            {isDemoMode ? <span className="badge badge-warning">DEMO DATA</span> : null}
            <PieChart size={18} aria-hidden="true" />
          </div>
        </div>

        <div className="exp-donut-layout">
          <div className="exp-svg-chart-wrap" style={{ maxWidth: "180px" }}>
            <svg viewBox="0 0 160 160" role="img" aria-label="Branch versus company-wide doughnut chart">
              {typeSlices.map((slice) => (
                <path
                  key={slice.key}
                  d={slice.path}
                  fill={slice.color}
                  stroke="var(--color-surface)"
                  strokeWidth="2"
                  style={{
                    cursor: "pointer",
                    opacity: hoveredType && hoveredType !== slice.key ? 0.45 : 1,
                  }}
                  onMouseEnter={() => setHoveredType(slice.key)}
                  onMouseLeave={() => setHoveredType(null)}
                >
                  <title>{`${slice.label}: ${formatInr(slice.amount)} (${slice.pct.toFixed(1)}%)`}</title>
                </path>
              ))}
              <text x="80" y="75" textAnchor="middle" fill="var(--color-text-secondary)" fontSize="9" fontWeight="600">
                {activeTypeHover ? activeTypeHover.label.slice(0, 12) : "SPLIT"}
              </text>
              <text x="80" y="91" textAnchor="middle" fill="var(--color-text)" fontSize="11" fontWeight="700">
                {activeTypeHover
                  ? `${activeTypeHover.pct.toFixed(1)}%`
                  : formatInr(totalExpenses)}
              </text>
            </svg>
          </div>

          <div className="exp-legend-table">
            <div className="exp-legend-row-item">
              <span className="exp-legend-item">
                <span className="exp-legend-swatch exp-legend-swatch-navy" aria-hidden="true" />
                <span>Branch Expenses ({summary.type_comparison.branch_percentage}%)</span>
              </span>
              <span className="exp-bar-value">{formatInr(summary.type_comparison.branch_total)}</span>
            </div>
            <div className="exp-legend-row-item">
              <span className="exp-legend-item">
                <span className="exp-legend-swatch exp-legend-swatch-gold" aria-hidden="true" />
                <span>Company-Wide ({summary.type_comparison.company_wide_percentage}%)</span>
              </span>
              <span className="exp-bar-value">{formatInr(summary.type_comparison.company_wide_total)}</span>
            </div>
            <p className="ops-status-note" style={{ marginTop: "6px" }}>
              Company-wide costs stay strictly separate from individual branch P&amp;L.
            </p>
          </div>
        </div>
      </section>

      {/* 5. Payment-Method Distribution */}
      <section className="exp-chart-card" aria-labelledby="exp-chart-payment-method">
        <div className="exp-chart-header">
          <div>
            <span className="eyebrow">Settlement Channels</span>
            <h2 id="exp-chart-payment-method" style={{ fontSize: "1.125rem", marginTop: "4px" }}>
              Payment-Method Distribution
            </h2>
          </div>
          <div className="ops-inline-badges">
            {isDemoMode ? <span className="badge badge-warning">DEMO DATA</span> : null}
            <Wallet size={18} aria-hidden="true" />
          </div>
        </div>

        <div className="exp-bar-list">
          {byPaymentMethod.map((item, idx) => {
            const pct = maxPmAmt > 0 ? Math.max(4, (item.total_amount / maxPmAmt) * 100) : 0;
            const share = totalExpenses > 0 ? (item.total_amount / totalExpenses) * 100 : 0;
            const isHover = hoveredPm === item.payment_method;
            return (
              <div
                key={item.payment_method}
                className="exp-bar-row"
                onMouseEnter={() => setHoveredPm(item.payment_method)}
                onMouseLeave={() => setHoveredPm(null)}
                title={`${item.payment_method}: ${formatInr(item.total_amount)} (${share.toFixed(1)}%)`}
              >
                <div className="exp-bar-meta">
                  <span className="exp-bar-label">
                    {item.payment_method}{" "}
                    <span className="ops-cell-secondary">
                      ({item.count} · {share.toFixed(1)}%)
                    </span>
                  </span>
                  <span className="exp-bar-value">{formatInr(item.total_amount)}</span>
                </div>
                <div className="exp-bar-track" aria-hidden="true">
                  <div
                    style={{
                      width: `${pct}%`,
                      height: "100%",
                      borderRadius: "var(--radius-pill)",
                      backgroundColor: isHover
                        ? "var(--color-gold)"
                        : CHART_COLOR_TOKENS[idx % CHART_COLOR_TOKENS.length],
                      transition: "width var(--transition-base)",
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 6. Monthly Category Comparison (Stacked Bar) */}
      <section className="exp-chart-card" aria-labelledby="exp-chart-stacked">
        <div className="exp-chart-header">
          <div>
            <span className="eyebrow">Category Composition Over Time</span>
            <h2 id="exp-chart-stacked" style={{ fontSize: "1.125rem", marginTop: "4px" }}>
              Monthly Category Comparison
            </h2>
          </div>
          <div className="ops-inline-badges">
            {isDemoMode ? <span className="badge badge-warning">DEMO DATA</span> : null}
            <Layers size={18} aria-hidden="true" />
          </div>
        </div>

        <div className="exp-svg-chart-wrap">
          {(() => {
            const width = 380;
            const height = 180;
            const padL = 32;
            const padR = 16;
            const padT = 20;
            const padB = 30;
            const plotW = width - padL - padR;
            const plotH = height - padT - padB;
            const safeMax = Math.max(1, maxMatrixAmt * 1.12);
            const colWidth = Math.min(46, Math.max(20, plotW / Math.max(1, monthlyMatrix.length) - 18));

            return (
              <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Monthly category stacked bar chart">
                <line x1={padL} y1={padT + plotH} x2={width - padR} y2={padT + plotH} stroke="var(--color-border-strong)" />
                {monthlyMatrix.map((row, mIdx) => {
                  const slotW = plotW / Math.max(1, monthlyMatrix.length);
                  const x = padL + mIdx * slotW + (slotW - colWidth) / 2;
                  let currentY = padT + plotH;
                  return (
                    <g key={row.month}>
                      {stackedCategories.map((cat, cIdx) => {
                        const val = row.categories[cat] ?? 0;
                        if (val <= 0) return null;
                        const segH = Math.max(2, (val / safeMax) * plotH);
                        currentY -= segH;
                        const color = CHART_COLOR_TOKENS[cIdx % CHART_COLOR_TOKENS.length];
                        return (
                          <rect
                            key={`${row.month}-${cat}`}
                            x={x}
                            y={currentY}
                            width={colWidth}
                            height={segH}
                            fill={color}
                            stroke="var(--color-surface)"
                            strokeWidth="1"
                            style={{ cursor: "pointer" }}
                            onMouseEnter={() =>
                              setHoveredStack({ month: row.label, category: cat, amount: val })
                            }
                            onMouseLeave={() => setHoveredStack(null)}
                          >
                            <title>{`${row.label} · ${cat}: ${formatInr(val)}`}</title>
                          </rect>
                        );
                      })}
                      <text
                        x={x + colWidth / 2}
                        y={Math.max(12, currentY - 6)}
                        textAnchor="middle"
                        fill="var(--color-text)"
                        fontSize="9"
                        fontWeight="700"
                      >
                        {formatInr(row.total_amount)}
                      </text>
                      <text
                        x={x + colWidth / 2}
                        y={height - 10}
                        textAnchor="middle"
                        fill="var(--color-text-secondary)"
                        fontSize="9"
                      >
                        {row.label}
                      </text>
                    </g>
                  );
                })}
              </svg>
            );
          })()}
        </div>

        <div className="exp-legend-row" style={{ marginTop: "4px" }}>
          {stackedCategories.map((cat, idx) => (
            <span key={cat} className="exp-legend-item">
              <span
                className="exp-legend-swatch"
                style={{ backgroundColor: CHART_COLOR_TOKENS[idx % CHART_COLOR_TOKENS.length] }}
                aria-hidden="true"
              />
              {cat}
            </span>
          ))}
        </div>
        {hoveredStack ? (
          <div className="ops-status-note">
            <strong>{hoveredStack.month}</strong> · {hoveredStack.category}:{" "}
            <strong>{formatInr(hoveredStack.amount)}</strong>
          </div>
        ) : null}
      </section>
    </div>
  );
}
