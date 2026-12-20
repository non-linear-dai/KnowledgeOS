"use client";

import { useState, type KeyboardEvent, type MouseEvent } from "react";
import type { Edge } from "@xyflow/react";
import { ChevronRight, Trash2, X } from "lucide-react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";

type ConnectionSummary = {
  title: string;
  source: string;
  target: string;
  remove?: () => void;
};

/** Anchor to the chosen segment. Derive labels and permissions from the latest graph. */
export function useEdgeInspector<E extends Edge>(edges: E[], describe: (edge: E) => ConnectionSummary, inspect: (id: string) => void) {
  const [anchor, setAnchor] = useState<{ id: string; rect: DOMRect; element: Element } | null>(null);
  const edge = anchor && edges.find(item => item.id === anchor.id && !item.hidden);
  const info = edge && describe(edge);
  const close = () => setAnchor(null);
  function onClick(event: MouseEvent, edge: E) {
    if (event.shiftKey || event.metaKey || event.ctrlKey) return;
    setAnchor({ id: edge.id, rect: new DOMRect(event.clientX, event.clientY, 1, 1), element: event.currentTarget });
  }
  function onKey(event: KeyboardEvent) {
    const element = event.target;
    if (event.key !== "Enter" || !(element instanceof Element) || !element.matches(".react-flow__edge")) return;
    const id = element.getAttribute("data-id");
    if (!id) return;
    event.preventDefault();
    event.stopPropagation();
    const box = element.getBoundingClientRect();
    setAnchor({ id, rect: new DOMRect(box.x + box.width / 2, box.y + box.height / 2, 1, 1), element });
  }
  const panel = anchor && edge && info && <Popover open onOpenChange={visible => { if (!visible) close(); }}>
    <PopoverAnchor virtualRef={{ current: { getBoundingClientRect: () => anchor.rect } }} />
    <PopoverContent aria-label="连线详情" className="edge-inspector" collisionPadding={12} sideOffset={10}
      onEscapeKeyDown={event => { event.stopPropagation(); if (anchor.element instanceof SVGElement) anchor.element.focus({ preventScroll: true }); }}>
      <header><strong>{info.title}</strong><button type="button" aria-label="关闭连线详情" onClick={close}><X /></button></header>
      {(["source", "target"] as const).map(end =>
        <button type="button" key={end} onClick={() => { close(); inspect(edge[end]); }}>
          <span>{end === "source" ? "起点" : "终点"}</span><strong>{info[end]}</strong><ChevronRight />
        </button>)}
      {info.remove && <button type="button" className="edge-remove" onClick={() => { close(); info.remove?.(); }}>
        <Trash2 />移除此连接
      </button>}
    </PopoverContent>
  </Popover>;
  const displayedEdges = edge ? edges.map(item => item.id === edge.id ? {
    ...item, style: { ...item.style, strokeWidth: 3, opacity: 1 },
  } : item) : edges;
  return { onClick, onKey, close, panel, displayedEdges };
}
