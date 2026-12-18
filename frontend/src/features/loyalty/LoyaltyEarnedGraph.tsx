import { useMemo, useState, type KeyboardEvent } from "react";
import { Button } from "../../components/ui/Button";
import { axisSteps, formatLp, formatUtcDate, SOURCES } from "./loyaltyFormat";
import type { LoyaltyEarnings, LpSource } from "./loyaltyTypes";

const GRAPH_HEIGHT = 220;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function periodLabel(start: string, unit: LoyaltyEarnings["unit"]): string {
  if (unit === "month") return `${MONTHS[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}`;
  return unit === "week" ? `Week of ${formatUtcDate(start)}` : formatUtcDate(start);
}

/** FR-166: LP earned as stacked columns by source, with a By source table that doubles as the legend. */
export function LoyaltyEarnedGraph({ earnings }: { earnings: LoyaltyEarnings }) {
  const present = SOURCES.filter((entry) => (earnings.totals[entry.source] ?? 0) !== 0);
  const [hidden, setHidden] = useState<Set<LpSource>>(new Set());
  const [active, setActive] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const visible = present.filter((entry) => !hidden.has(entry.source));

  const columns = useMemo(
    () =>
      earnings.buckets.map((bucket) => {
        const parts = visible.map((entry) => ({ ...entry, lp: Math.max(0, bucket.bySource[entry.source] ?? 0) })).filter((part) => part.lp > 0);
        return { start: bucket.start, parts, total: parts.reduce((sum, part) => sum + part.lp, 0) };
      }),
    [earnings.buckets, visible],
  );
  const steps = axisSteps(Math.max(0, ...columns.map((column) => column.total)));
  const top = steps[steps.length - 1];
  const visibleTotal = visible.reduce((sum, entry) => sum + (earnings.totals[entry.source] ?? 0), 0);

  const toggle = (source: LpSource) =>
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(source)) next.delete(source);
      else next.add(source);
      return next;
    });

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const step = event.key === "ArrowRight" ? 1 : -1;
    setActive((current) => Math.min(columns.length - 1, Math.max(0, (current ?? 0) + step)));
  };
  const described = active === null ? null : columns[active];

  return (
    <div className="gap-detail-next grid">
      <div className="gap-detail-next grid @3xl:grid-cols-[1fr_260px]">
        <div className="grid gap-detail-close">
          <div className="flex" style={{ height: GRAPH_HEIGHT }}>
            <div className="type-meta text-text-tertiary relative mr-2 w-10 shrink-0" aria-hidden>
              {steps.map((value) => (
                <span key={value} className="absolute right-0 -translate-y-1/2" style={{ bottom: `${(value / top) * 100}%` }}>
                  {value.toLocaleString("en-US")}
                </span>
              ))}
            </div>
            <div
              role="group"
              aria-label={`LP earned per ${earnings.unit}. Use the arrow keys to read each ${earnings.unit}.`}
              tabIndex={0}
              onFocus={() => setActive((current) => current ?? 0)}
              onBlur={() => setActive(null)}
              onKeyDown={onKeyDown}
              className="flex min-w-0 flex-1 items-end gap-px border-b border-stroke-secondary focus-visible:outline-2 focus-visible:outline-stroke-active"
            >
              {columns.map((column, index) => (
                <div
                  key={column.start}
                  className={`flex min-w-0 flex-1 flex-col-reverse gap-[2px] ${active === index ? "opacity-100" : active === null ? "" : "opacity-60"}`}
                  style={{ height: `${(column.total / top) * 100}%` }}
                  onMouseEnter={() => setActive(index)}
                  onMouseLeave={() => setActive(null)}
                >
                  {column.parts.map((part) => (
                    <div key={part.source} style={{ flexGrow: part.lp, backgroundColor: part.colour }} />
                  ))}
                </div>
              ))}
            </div>
          </div>
          <p className="type-meta text-text-tertiary m-0 min-h-5" aria-live="polite">
            {described
              ? `${periodLabel(described.start, earnings.unit)}: ${formatLp(described.total)}${described.parts.length ? ` (${described.parts.map((part) => `${part.name} ${formatLp(part.lp)}`).join(", ")})` : ""}`
              : ""}
          </p>
        </div>

        <table className="type-meta w-full self-start" aria-label="By source">
          <caption className="type-body text-text-primary text-left font-medium">By source</caption>
          <tbody>
            {present.map((entry) => {
              const shown = !hidden.has(entry.source);
              const lp = earnings.totals[entry.source] ?? 0;
              return (
                <tr key={entry.source} className="border-t border-stroke-secondary">
                  <td className="py-1">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={shown} disabled={shown && visible.length === 1} onChange={() => toggle(entry.source)} />
                      <span className="inline-block size-3 shrink-0 rounded-sm" style={{ backgroundColor: entry.colour }} aria-hidden />
                      {entry.name}
                    </label>
                  </td>
                  <td className="py-1 text-right tabular-nums">{shown && visibleTotal > 0 ? `${Math.round((lp / visibleTotal) * 100)}%` : ""}</td>
                  <td className="py-1 text-right tabular-nums">{formatLp(lp)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div>
        <Button type="button" variant="ghost" size="sm" onClick={() => setAsTable((current) => !current)}>
          {asTable ? "Hide table" : "Show as a table"}
        </Button>
      </div>
      {asTable ? (
        <div className="overflow-x-auto">
          <table className="type-meta w-full" aria-label="LP earned">
            <thead className="text-text-tertiary text-left">
              <tr>
                <th className="py-1 pr-4 font-medium">Period</th>
                {visible.map((entry) => (
                  <th key={entry.source} className="py-1 pr-4 text-right font-medium">
                    {entry.name}
                  </th>
                ))}
                <th className="py-1 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {columns.map((column) => (
                <tr key={column.start} className="border-t border-stroke-secondary">
                  <td className="py-1 pr-4">{periodLabel(column.start, earnings.unit)}</td>
                  {visible.map((entry) => (
                    <td key={entry.source} className="py-1 pr-4 text-right tabular-nums">
                      {formatLp(column.parts.find((part) => part.source === entry.source)?.lp ?? 0)}
                    </td>
                  ))}
                  <td className="py-1 text-right tabular-nums">{formatLp(column.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
