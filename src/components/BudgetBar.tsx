"use client";

import { useEffect, useState } from "react";

const COLOR = { low: "var(--bar-low)", medium: "var(--bar-med)", high: "var(--bar-high)" };

export function BudgetBar({ pct, label }: { pct: number; label: string }) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const id = requestAnimationFrame(() => setWidth(pct));
    return () => cancelAnimationFrame(id);
  }, [pct]);
  const tone = pct >= 90 ? "high" : pct >= 70 ? "medium" : "low";
  return (
    <div
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      className="mt-2.5 h-1.5 w-full overflow-hidden rounded-[3px] bg-[var(--track-bg)]"
    >
      <div className="progress-fill h-full rounded-full" style={{ width: `${width}%`, backgroundColor: COLOR[tone] }} />
    </div>
  );
}
