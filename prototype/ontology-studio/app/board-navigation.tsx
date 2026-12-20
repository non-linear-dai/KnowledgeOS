"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useStore, type Edge, type Node, type ReactFlowInstance, type Viewport } from "@xyflow/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { StepButtons } from "./step-buttons";
import { branchViewport, diagramViewport, fullScope, type Branch, type BranchOverrides, revealCard, type FocusScope, type Box, type Point, type Trace, type Direction } from "./board-layout";

export function CardStepper({ label, index, items, onPick }: {
  label: string; index: number; items: { id: string; label: string }[]; onPick: (id: string) => void;
}) {
  return <StepButtons label={label} index={index} total={items.length}
    previous={items[index - 1]?.label} next={items[index + 1]?.label}
    onStep={direction => onPick(items[index + direction].id)} />;
}

/** Read the rendered panel inset after React Flow has applied node changes.
 * Selection and panel transitions are the only triggers, so drag and zoom
 * remain under the user's control. */
export function useRevealCard<N extends Node, E extends Edge>(
  flow: ReactFlowInstance<N, E> | null, canvas: RefObject<HTMLElement | null>,
  id: string | null, panelSelector: string, layoutKey = "", focusMode = false,
) {
  const wasFocused = useRef(focusMode);
  useEffect(() => {
    // The focus transition owns the viewport in both directions. A delayed
    // reveal here would cancel restoration halfway through its animation.
    const restoring = wasFocused.current && !focusMode;
    wasFocused.current = focusMode;
    if (!flow || !id || focusMode || restoring) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const root = canvas.current, node = flow.getInternalNode(id);
        if (!root?.clientWidth || !node || node.hidden || node.dragging) return;
        const panel = root.closest(".studio-workspace, #template-workspace, .business-board")?.querySelector<HTMLElement>(panelSelector);
        const panelLeft = panel?.offsetWidth ? panel.getBoundingClientRect().left - root.getBoundingClientRect().left : root.clientWidth;
        // With a full overlay, position the requested card for the return to the diagram.
        const right = panelLeft < 290 ? root.clientWidth : panelLeft;
        const view = flow.getViewport();
        const next = revealCard(view, { ...node.internals.positionAbsolute,
          width: node.measured.width ?? node.width ?? 248, height: node.measured.height ?? node.height ?? 160 },
          { x: 82, y: 68, width: right - 110, height: root.clientHeight - 146 });
        if (next.x !== view.x || next.y !== view.y) {
          void flow.setViewport(next, { duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 170 });
        }
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [flow, canvas, id, panelSelector, layoutKey, focusMode]);
}

/** One fixed target for moving through a long diagram without a trip to
 * the directory. The select also provides native type-ahead navigation. */
export function CardJump({ items, current, onPick, label }: {
  items: { id: string; label: string; parent?: string | null }[]; current: string; onPick: (id: string) => void; label: string;
}) {
  const index = items.findIndex(item => item.id === current);
  const names = new Map(items.map(item => [item.id, item.label]));
  if (items.length < 2) return null;
  return <div className="board-actions board-jump" role="group" aria-label={`${label}导航`}>
    <button type="button" disabled={index < 1} aria-label={`定位上一个${label}`} onClick={() => onPick(items[index - 1].id)}><ChevronLeft /></button>
    <select value={current} aria-label={`快速定位${label}`} onChange={event => onPick(event.target.value)}>
      <option value="" disabled>定位{label} · {items.length} 项</option>
      {items.map((item, i) => <option key={item.id} value={item.id}>{i + 1}　{item.parent ? `${names.get(item.parent)} / ` : ""}{item.label}</option>)}
    </select>
    <button type="button" disabled={index === items.length - 1} aria-label={`定位下一个${label}`} onClick={() => onPick(items[index + 1].id)}><ChevronRight /></button>
  </div>;
}

// React Flow observes the usable pane after the inspector takes its space.
// Do not feed zoom or pan back into the layout calculation.
export function useBoardSpace() {
  const width = useStore(state => state.width);
  const height = useStore(state => state.height);
  return useMemo(() => ({
    width: width - (width < 600 ? 92 : 106),
    height: height - (height < 460 ? 168 : 174),
  }), [width, height]);
}

const noBranches: BranchOverrides = new Map();

/** The canvas element itself excludes the inspector. Use one camera update for
 * initial measurement, navigation, panel changes, and subsequent board resizes. */
export function useBoardViewport<N extends Node>(
  flow: ReactFlowInstance<N> | null, root: RefObject<HTMLElement | null>, layoutKey: string,
  { selection, inspecting, ready, boardKey, current, span }: {
    selection: string[]; inspecting: boolean; ready: boolean; boardKey: string; current: string | null; span: Trace["span"];
  },
) {
  // Take one snapshot per visit, even when browsing other branches or
  // adjusting zoom while focused. Never restore a different document's view.
  const original = useRef<{ key: string; view: Viewport } | null>(null);
  const [session, setSession] = useState<{
    key: string; scope: FocusScope; anchor: string; branches: BranchOverrides; expanding?: boolean;
  } | null>(null);
  const active = session?.key === boardKey && !!current;
  if (session && !active) setSession(null);
  else if (active && session.anchor !== current) setSession({ ...session, anchor: current, branches: noBranches });
  const branches = active ? session.branches : noBranches;
  const onBranch = useCallback((branch: Branch) => {
    setSession(previous => {
      if (!previous) return previous;
      const next = new Map(previous.branches);
      next.set(branch.key, !branch.expanded);
      return { ...previous, branches: next, expanding: !branch.expanded };
    });
  }, []);
  const scope = active ? session.scope : fullScope;
  const focus = current && flow && ready ? {
    active, scope, span,
    update: (next: FocusScope) => setSession({ key: boardKey, scope: next, anchor: current, branches: noBranches }),
    toggle() {
      if (!active) original.current = { key: boardKey, view: flow.getViewport() };
      setSession(active ? null : { key: boardKey, scope: fullScope, anchor: current, branches: noBranches });
    },
  } : undefined;
  const anchor = active ? current : null;
  const selectionKey = JSON.stringify(selection);
  // React Flow already observes the renderer. Avoid re-registering another
  // observer on its parent during a size notification when panels open.
  const size = useStore(state => state.width + "x" + state.height);
  const fit = useCallback((all = false, local = false) => {
    if (!flow || !root.current?.clientWidth || !ready) return;
    const parent = root.current;
    const nested = !!parent.closest(".change-template-canvas");
    const left = nested ? 18 : parent.clientWidth < 600 ? 68 : 82;
    const short = parent.clientHeight < 460;
    const top = (nested ? 16 : short ? 62 : 68) + (anchor ? short ? 22 : 30 : 0);
    const navigator = parent.querySelector(anchor ? ".focus-scope" : ".board-navigator")?.getBoundingClientRect();
    const controls = navigator ? parent.getBoundingClientRect().bottom - navigator.top + 8 : 0;
    const bottom = Math.max(nested ? 54 : short ? 60 : parent.clientWidth < 620 ? 110 : 70, controls);
    const area = { x: left, y: top, width: parent.clientWidth - left - (nested ? 18 : 24), height: parent.clientHeight - top - bottom };
    const cards = new Map<string, Box>();
    for (const node of flow.getNodes()) {
      if (node.hidden) continue;
      const position = flow.getInternalNode(node.id)?.internals.positionAbsolute;
      if (position) cards.set(node.id, { ...position, width: node.width ?? node.measured?.width ?? 240,
        height: node.height ?? node.measured?.height ?? 132 });
    }
    const links = flow.getEdges().filter(edge => !edge.hidden);
    const routes = new Map(links.map(link => [link.id, (link.data?.points ?? []) as Point[]]));
    if (local) {
      const points = [...routes.values()].flat();
      for (const card of cards.values()) points.push(card, { x: card.x + card.width, y: card.y + card.height });
      if (!points.length || area.width < 80 || area.height < 60) return;
      const x = Math.min(...points.map(point => point.x)), y = Math.min(...points.map(point => point.y));
      const view = flow.getViewport();
      const next = branchViewport(view, area, { x, y, width: Math.max(...points.map(p => p.x)) - x,
        height: Math.max(...points.map(p => p.y)) - y });
      if (next.zoom !== view.zoom || next.x !== view.x || next.y !== view.y) {
        void flow.setViewport(next, { duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 100 });
      }
      return;
    }
    const ids: string[] = anchor ? [anchor] : JSON.parse(selectionKey);
    // Selecting an operation also selects the stage for framing purposes.
    // Its outer wires are attached to the container, not the operation.
    if (inspecting && !anchor && !all) {
      for (const id of [...ids]) {
        const parentId = flow.getNode(id)?.parentId;
        if (parentId && cards.has(parentId) && !ids.includes(parentId)) ids.push(parentId);
      }
    }
    const next = diagramViewport(area, cards, links, routes, ids, all ? "fit" : anchor ? "focus" : inspecting ? "inspect" : "entry");
    if (!next) return;
    if (!all && !anchor && !inspecting && ids.length === 1 && cards.has(ids[0])) {
      // With the inspector closed, browsing a long route need only reveal that card.
      const view = revealCard(next, cards.get(ids[0])!, area);
      void flow.setViewport(view, { duration: 0 });
    } else {
      void flow.setViewport(next, { duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 170 });
    }
  }, [flow, root, ready, selectionKey, inspecting, anchor]);
  useEffect(() => {
    if (!ready || !flow) return;
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
      const saved = original.current;
      if (!anchor && saved) {
        original.current = null;
        if (saved.key === boardKey) {
          // A short transition interrupts any still-running animated fit.
          void flow.setViewport(saved.view, { duration: 1 });
          return;
        }
      }
      fit();
    }); });
    return () => cancelAnimationFrame(frame);
  }, [size, flow, layoutKey, fit, ready, anchor, boardKey, scope]);
  useEffect(() => {
    if (!branches.size || !session?.expanding) return;
    const frame = requestAnimationFrame(() => fit(false, true));
    return () => cancelAnimationFrame(frame);
  }, [branches, session?.expanding, fit]);
  return { fitBoard: () => fit(true), focus, anchor, scope, branches, onBranch };
}

/** Single neighbors are one-click actions. Branches expose every name in
 * the same place without leaving the inspector or moving the toolbar. */
export function NeighborLinks({ neighbors, labels, onPick, stageDirections }: {
  stageDirections?: Set<Direction>;
  neighbors: Trace["neighbors"]; labels: Map<string, string>; onPick: (id: string) => void;
}) {
  if (!neighbors.upstream.size && !neighbors.downstream.size) return null;
  return <nav className="board-neighbors" aria-label="上下游关系">
    {(["upstream", "downstream"] as const).map(direction => {
      const ids = [...neighbors[direction]].filter(id => labels.has(id));
      const label = (stageDirections?.has(direction) ? "阶段" : "") + (direction === "upstream" ? "上游" : "下游");
      return <div key={direction} data-direction={direction} data-empty={!ids.length}>
        <span>{direction === "upstream" ? "← " + label : label + " →"}</span>
        {ids.length > 1 ? <select aria-label={`查看${label}节点`} value="" onChange={e => onPick(e.target.value)}>
          <option value="" disabled>{ids.length} 个节点</option>
          {ids.map(id => <option key={id} value={id}>{labels.get(id)}</option>)}
        </select> : ids.length ? <button type="button" title={labels.get(ids[0])}
          aria-label={`查看${label} · ${labels.get(ids[0])}`} onClick={() => onPick(ids[0])}>{labels.get(ids[0])}</button> : <small>无</small>}
      </div>;
    })}
  </nav>;
}
