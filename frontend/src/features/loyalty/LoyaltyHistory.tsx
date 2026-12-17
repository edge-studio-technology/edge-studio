import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { getLoyaltyHistory } from "./loyaltyApi";
import { formatLp, formatUtc, historyLabel } from "./loyaltyFormat";
import { LoyaltyLoadMessage } from "./LoyaltyLoadMessage";
import { useLoyaltyResource } from "./useLoyaltyResource";

const PAGE_SIZES = [20, 50, 100];

/** FR-41: every LP entry, newest first, with what it was, its status, multipliers and amount. */
export function LoyaltyHistory() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const history = useLoyaltyResource(() => getLoyaltyHistory(page, pageSize), `${page}:${pageSize}`);

  if (history.state === "loading") return <p className="type-meta text-text-tertiary m-0">Loading LP history…</p>;
  if (history.state === "failed") return <LoyaltyLoadMessage failure={history.failure} onRetry={history.reload} />;
  const { items, total, totalPages } = history.data;
  if (!total) return <p className="type-meta text-text-tertiary m-0">No LP yet. Entries appear here once you earn LP.</p>;

  return (
    <div className="gap-detail-next grid">
      <div className="overflow-x-auto">
        <table className="type-meta w-full" aria-label="LP history">
          <thead className="text-text-tertiary text-left">
            <tr>
              <th className="py-1 pr-4 font-medium">Date</th>
              <th className="py-1 pr-4 font-medium">What</th>
              <th className="py-1 pr-4 font-medium">Status</th>
              <th className="py-1 pr-4 font-medium">Multipliers</th>
              <th className="py-1 text-right font-medium">LP</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const label = historyLabel(item);
              const multipliers = Object.entries(item.multipliers)
                .filter(([name]) => name !== "tenureDays")
                .map(([name, value]) => `${name} ×${String(value)}`)
                .join(", ");
              return (
                <tr key={item.id} className="border-t border-stroke-secondary">
                  <td className="py-1 pr-4 whitespace-nowrap">{formatUtc(item.at)}</td>
                  <td className="py-1 pr-4">{label.what}</td>
                  <td className="py-1 pr-4">{label.status}</td>
                  <td className="text-text-tertiary py-1 pr-4">{multipliers || "—"}</td>
                  <td className="py-1 text-right tabular-nums">{formatLp(item.lp)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="type-meta flex flex-wrap items-center justify-end gap-detail-next">
        <label className="flex items-center gap-2">
          Per page
          <select
            value={pageSize}
            onChange={(event) => {
              setPageSize(Number(event.target.value));
              setPage(1);
            }}
            className="rounded-sm border border-stroke-secondary bg-transparent px-1"
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <Button type="button" variant="ghost" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
          Previous
        </Button>
        <span>
          Page {Math.min(page, totalPages)} of {totalPages}
        </span>
        <Button type="button" variant="ghost" size="sm" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
}
