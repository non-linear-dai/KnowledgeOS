"use client";

import { useStore } from "@xyflow/react";
import { Minus, Plus } from "lucide-react";
import type { Branch } from "./board-layout";

export type BranchActions = { branches?: Branch[]; onBranch?: (branch: Branch) => void };

/** Attach controls to the card without changing its measured size or ports.
 * Counteract canvas zoom so the buttons remain usable in overview mode. */
export function BranchButtons({ label, branches, onBranch }: BranchActions & { label: string }) {
  const zoom = useStore(state => state.transform[2]);
  const compact = zoom < .55;
  return branches?.map(branch => {
    const { direction, expanded, hidden } = branch;
    const side = direction === "upstream" ? "上游" : "下游";
    const action = (expanded ? "收起" : "展开") + side;
    const count = hidden ? `，已隐藏 ${hidden} 个节点` : "";
    return <button key={direction} type="button" className="branch-toggle nodrag nopan"
      data-direction={direction} data-compact={compact} aria-expanded={expanded}
      aria-label={`${label}，${action}${count}`} title={action + count}
      style={{ transform: `scale(${1 / Math.max(zoom, .26)})` }}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}
      onClick={event => { event.stopPropagation(); onBranch?.(branch); }}>
      {expanded ? <Minus size={14} /> : <Plus size={14} />}
      {!compact && <span>{side}</span>}
      {hidden > 0 && <strong>{hidden}</strong>}
    </button>;
  });
}
