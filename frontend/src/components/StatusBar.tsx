import type { ReactNode } from "react";
import type { Tone } from "../app/types";
import { cx } from "../lib/cx";
import { Clock } from "./ui/Clock";
import { Pill } from "./Pill";
import { SpinnerAlt } from "./ui/SpinnerAlt";
import { Tooltip } from "./ui/Tooltip";

export type StatusBarItem = {
  id: string;
  label: string;
  tone: Tone;
  /** Shows a spinner in place of the status dot. */
  busy?: boolean;
  detailTitle?: ReactNode;
  detailBody?: ReactNode;
};

export function StatusBar({ items, className }: { items: StatusBarItem[]; className?: string }) {
  return (
    <div
      className={cx(
        "bg-surface-primary border-stroke-secondary p-margin-tight gap-detail-close z-20 flex w-full shrink-0 flex-wrap items-start justify-between border-b shadow-[0_8px_16px_rgba(15,23,42,0.06)]",
        className,
      )}
      role="status"
      aria-label="System status"
    >
      <div className="gap-detail-tight flex flex-wrap items-center">
        {items.map((item) => {
          const pill = (
            <Pill tone={item.tone} indicator={!item.busy} className="cursor-pointer">
              {item.busy ? (
                <span className="gap-detail-tight inline-flex items-center">
                  <SpinnerAlt className="!size-3" />
                  {item.label}
                </span>
              ) : (
                item.label
              )}
            </Pill>
          );

          if (item.detailTitle == null) {
            return <span key={item.id}>{pill}</span>;
          }

          return (
            <Tooltip
              key={item.id}
              title={item.detailTitle}
              body={item.detailBody}
              placement="bottom"
            >
              {pill}
            </Tooltip>
          );
        })}
      </div>
      <Clock />
    </div>
  );
}
