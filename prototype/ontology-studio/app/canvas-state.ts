import type { Node, NodeChange } from "@xyflow/react";
import type { DefinitionKind, DependencyEdge, Lifecycle, OntologyDefinition } from "./studio-data";

export type DefinitionFilters = { search: string; kind: "all" | DefinitionKind; lifecycle: "all" | Lifecycle; storage: string };

export function matchesDefinitionFilters(definition: OntologyDefinition, filters: DefinitionFilters): boolean {
  const query = filters.search.trim().toLowerCase();
  return (!query || `${definition.id} ${definition.label} ${definition.description}`.toLowerCase().includes(query))
    && (filters.kind === "all" || definition.kind === filters.kind)
    && (filters.lifecycle === "all" || definition.lifecycle === filters.lifecycle)
    && (filters.storage === "all" || definition.config.storage_mode === filters.storage);
}

/** A temporary, compact result layout; the authored board positions stay intact. */
export function layoutFilteredNodes<T extends Node>(nodes: T[], area: { width: number; height: number }, positions: Record<string, { x: number; y: number }> = {}): T[] {
  let columns = 1, bestScale = 0;
  for (let count = 1; count <= nodes.length; count++) {
    const rows = Math.ceil(nodes.length / count);
    const scale = Math.min(area.width / (count * 280 - 32), area.height / (rows * 192 - 32));
    if (scale > bestScale) { bestScale = scale; columns = count; }
  }
  return nodes.map((node, index) => ({ ...node, position: positions[node.id] ?? { x: (index % columns) * 280, y: Math.floor(index / columns) * 192 } }));
}

/** Fit the projected nodes into the unobscured canvas, without a clipping zoom floor. */
export function canvasViewportForNodes(nodes: Node[], area: { x: number; y: number; width: number; height: number }, maxZoom = .9, fill = .9) {
  if (!nodes.length || area.width <= 0 || area.height <= 0) return null;
  const left = Math.min(...nodes.map(node => node.position.x));
  const top = Math.min(...nodes.map(node => node.position.y));
  const right = Math.max(...nodes.map(node => node.position.x + (node.measured?.width ?? node.width ?? node.initialWidth ?? 248)));
  const bottom = Math.max(...nodes.map(node => node.position.y + (node.measured?.height ?? node.height ?? node.initialHeight ?? 160)));
  const zoom = Math.min(maxZoom, area.width * fill / Math.max(1, right - left), area.height * fill / Math.max(1, bottom - top));
  return { x: area.x + area.width / 2 - (left + right) / 2 * zoom, y: area.y + area.height / 2 - (top + bottom) / 2 * zoom, zoom };
}

export const definitionCardSize = { width: 248, height: 160 };
const columnStep = definitionCardSize.width + 64;
const minRowStep = definitionCardSize.height + 28;
const focusZoomLimit = 1.35;
const focusFill = .97;
const maxRowStep = definitionCardSize.height + 68;

/** Long links must leave their row/column before passing an intervening card. */
export function relationshipPorts(from: {x: number; y: number}, to: {x: number; y: number}) {
  const dx = to.x - from.x, dy = to.y - from.y;
  if (dx === 0 && Math.abs(dy) > maxRowStep + 1) {
    const side = from.x === 0 ? "right" : "left";
    return { sourceSide: side, targetSide: side } as const;
  }
  if (Math.abs(dx) > columnStep + 1) {
    if (dy === 0) {
      const side = from.y === 0 ? "bottom" : "top";
      return { sourceSide: side, targetSide: side } as const;
    }
    return { sourceSide: dx > 0 ? "right" : "left", targetSide: dy > 0 ? "top" : "bottom", bridge: true } as const;
  }
  return null;
}

export function relationshipViewport(nodes: Node[], area: { x: number; y: number; width: number; height: number }) {
  // A single row or column has no interior gap to route a bypass through.
  if (nodes.length > 2) {
    if (nodes.every(node => node.position.x === nodes[0].position.x)) {
      area = { ...area, width: area.width * definitionCardSize.width / (definitionCardSize.width + 32) };
    } else if (nodes.every(node => node.position.y === nodes[0].position.y)) {
      area = { ...area, height: area.height * definitionCardSize.height / (definitionCardSize.height + 20) };
    }
  }
  return canvasViewportForNodes(nodes, area, focusZoomLimit, focusFill);
}

type Relationship = Pick<DependencyEdge, "source" | "target">;
type Slot = { x: number; y: number };

/** Try local swaps before applying temporary drag overrides. Keep the focus
 * anchor, grid size and type columns stable. Links with a shared end are a
 * fan, not a crossing. A plain star needs no ordering pass. */
function orderRelationshipSlots(slots: Map<string, Slot>, edges: Relationship[], anchor: string, grouped: boolean) {
  const links = edges.filter(e => slots.has(e.source) && slots.has(e.target));
  const branches = links.filter(e => e.source !== anchor && e.target !== anchor);
  if (!branches.length) return;
  const candidates = new Set(branches.flatMap(e => [e.source, e.target]));
  const ids = [...slots.keys()].filter(id => id !== anchor);
  function score() {
    let cost = 0;
    const spans: { left: Slot; right: Slot }[] = [];
    for (const { source, target } of links) {
      const a = slots.get(source)!, b = slots.get(target)!;
      const [left, right] = a.x < b.x ? [a, b] : [b, a];
      const rows = Math.abs(a.y - b.y), cols = right.x - left.x;
      // Keep a relation close to its opposite concept, ideally a direct step.
      const weight = source === anchor || target === anchor ? 1 : 3;
      cost += weight * (rows + cols + (cols && rows ? 1 : 0) + (cols === 0 && rows > 1 ? 2 : 0));
      if (!cols) continue;
      for (const span of spans) {
        if (span.left.x === left.x && span.right.x === right.x &&
            (span.left.y - left.y) * (span.right.y - right.y) < 0) cost += 12;
      }
      spans.push({ left, right });
    }
    return cost;
  }
  let best = score();
  // Try placing a whole group of relations together first. Swapping one
  // member alone can create a crossing and prevent a better group order.
  if (grouped) {
    const initial = new Map(slots);
    const degree = new Map<string, number>();
    for (const { source, target } of branches) {
      for (const id of [source, target]) degree.set(id, (degree.get(id) ?? 0) + 1);
    }
    const priority = new Map(degree);
    for (const { source, target } of branches) {
      const size = Math.max(degree.get(source)!, degree.get(target)!);
      for (const id of [source, target]) priority.set(id, Math.max(priority.get(id)!, size));
    }
    for (const x of new Set([...slots.values()].map(slot => slot.x))) {
      const column = ids.filter(id => initial.get(id)!.x === x);
      const ordered = [...column].sort((a, b) => (priority.get(b) ?? 0) - (priority.get(a) ?? 0));
      ordered.forEach((id, i) => slots.set(id, initial.get(column[i])!));
    }
    const cost = score();
    if (cost < best) best = cost;
    else for (const [id, pos] of initial) slots.set(id, pos);
  }
  // Bound work when focusing very large registries.
  let remaining = Math.max(1, Math.floor(200000 / (links.length * links.length)));
  for (let pass = 0; pass < 3; pass++) {
    let improved = false;
    for (const id of candidates) for (const other of ids) {
      const a = slots.get(id)!, b = slots.get(other)!;
      if (a === b || (grouped && a.x !== b.x)) continue;
      if (--remaining < 0) return;
      slots.set(id, b); slots.set(other, a);
      const cost = score();
      if (cost < best) { best = cost; improved = true; }
      else { slots.set(id, a); slots.set(other, b); }
    }
    if (!improved) break;
  }
}

/** Keep type columns when they fit, otherwise balance the columns around the
 * selected card. Work only with the projected positions, never the saved grid. */
export function layoutRelatedNodes<T extends Node>(
  nodes: T[], kindOf: (node: T) => string, kindOrder: readonly string[], selectedId: string | null,
  area: { width: number; height: number }, positions: Record<string, { x: number; y: number }>,
  edges: Relationship[],
): T[] {
  const selected = nodes.find(node => node.id === selectedId);
  if (!selected) return nodes;
  const groups = new Map<string, T[]>();
  for (const node of nodes) {
    const kind = kindOf(node);
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind)!.push(node);
  }
  const ordered = [...groups].sort(([a], [b]) => kindOrder.indexOf(a) - kindOrder.indexOf(b));
  const scale = (cols: number, rows: number) => Math.min(
    area.width * focusFill / ((cols - 1) * columnStep + definitionCardSize.width),
    area.height * focusFill / ((rows - 1) * minRowStep + definitionCardSize.height),
  );
  let count = 1;
  for (let i = count + 1; i <= nodes.length; i++) {
    if (scale(i, Math.ceil(nodes.length / i)) > scale(count, Math.ceil(nodes.length / count))) count = i;
  }
  const rows = Math.ceil(nodes.length / count);
  const maxGroup = Math.max(...ordered.map(([, group]) => group.length));
  const keepGroups = ordered.length === count && scale(count, maxGroup) >= scale(count, rows) * .96
    && ordered[Math.floor(count / 2)][1].some(node => node.id === selectedId);
  let columns: T[][];
  if (keepGroups) {
    columns = ordered.map(([, group]) => group.filter(node => node.id !== selectedId));
  } else {
    // In a narrow two-column view place each relation beside its other
    // endpoint in reading order, so those short links can run vertically.
    const others = ordered.flatMap(([, group]) => group).filter(node => node.id !== selectedId);
    const pending = new Map(others.map(node => [node.id, node]));
    const neighbors = new Map<string, string[]>();
    if (count === 2) for (const { source, target } of edges) {
      if (!pending.has(source) || !pending.has(target)) continue;
      for (const [a, b] of [[source, target], [target, source]]) {
        if (!neighbors.has(a)) neighbors.set(a, []);
        neighbors.get(a)!.push(b);
      }
    }
    const sequence: T[] = [];
    for (const node of others) {
      if (!pending.delete(node.id)) continue;
      sequence.push(node);
      for (const id of neighbors.get(node.id) ?? []) {
        const adjacent = pending.get(id);
        if (adjacent) { sequence.push(adjacent); pending.delete(id); }
      }
    }
    columns = Array.from({ length: count }, (_, i) => {
      const size = Math.floor(nodes.length / count) + Number(i < nodes.length % count);
      return sequence.splice(0, size - Number(i === Math.floor(count / 2)));
    });
  }
  const center = columns[Math.floor(count / 2)];
  center.splice(Math.floor(center.length / 2), 0, selected);
  const tallest = Math.max(...columns.map(column => column.length));
  const zoom = Math.min(focusZoomLimit, scale(count, tallest));
  const rowStep = tallest < 2 ? minRowStep : Math.max(minRowStep, Math.min(maxRowStep,
    (area.height * focusFill / zoom - definitionCardSize.height) / (tallest - 1)));
  const slots = new Map<string, Slot>();
  columns.forEach((column, x) => column.forEach((node, y) => {
    const offset = (tallest - column.length) / 2;
    slots.set(node.id, { x, y: y + (count > 2 ? Math.floor(offset) : offset) });
  }));
  orderRelationshipSlots(slots, edges, selected.id, keepGroups);
  return nodes.map(node => {
    const slot = slots.get(node.id)!;
    return { ...node, position: positions[node.id] ?? { x: slot.x * columnStep, y: slot.y * rowStep } };
  });
}

export function focusedDefinitionEdges(selectedId: string | null, definitions: OntologyDefinition[], edges: DependencyEdge[]): DependencyEdge[] {
  if (!selectedId) return [];
  const included = new Set(edges.filter((edge) => edge.source === selectedId || edge.target === selectedId).map((edge) => edge.id));
  if (definitions.find((item) => item.id === selectedId)?.kind === "concept") {
    for (const relation of definitions) {
      if (relation.kind !== "relation") continue;
      (relation.endpoints ?? []).forEach((endpoint, index) => {
        if (endpoint.sourceConceptId === selectedId) included.add(`relation-target-${relation.id}-${index}`);
        if (endpoint.targetConceptId === selectedId) included.add(`relation-source-${relation.id}-${index}`);
      });
    }
  }
  return edges.filter((edge) => included.has(edge.id));
}

export function focusedDefinitionIds(selectedId: string | null, definitions: OntologyDefinition[], edges: DependencyEdge[]): Set<string> {
  const ids = new Set<string>();
  if (!selectedId) return ids;
  ids.add(selectedId);
  for (const edge of focusedDefinitionEdges(selectedId, definitions, edges)) {
    ids.add(edge.source);
    ids.add(edge.target);
  }
  return ids;
}

/** Hover follows one visible edge, unlike concept focus which includes the
 * far end of each relation. Keep parallel links and both directions. */
export function directRelationships(id: string | null, edges: Pick<DependencyEdge, "id" | "source" | "target">[]) {
  if (!id) return null;
  const neighbors = new Set<string>(), links = new Set<string>();
  for (const edge of edges) {
    if (edge.source !== id && edge.target !== id) continue;
    neighbors.add(edge.source === id ? edge.target : edge.source);
    links.add(edge.id);
  }
  neighbors.delete(id);
  return links.size ? { id, neighbors, links } : null;
}

export function uniqueEdgesById<T extends { id: string }>(edges: T[]): T[] {
  const seen = new Set<string>();
  return edges.filter((edge) => {
    if (seen.has(edge.id)) return false;
    seen.add(edge.id);
    return true;
  });
}

export function reconcileCanvasNodes<T extends Node>(current: T[], projected: T[], resetLayout = false): T[] {
  const previous = new Map(current.map((node) => [node.id, node]));
  return projected.map((node) => {
    const old = previous.get(node.id);
    if (!old) return node;
    return {
      ...node,
      position: resetLayout ? node.position : old.position,
      measured: old.measured ?? node.measured,
      width: old.width ?? node.width,
      height: old.height ?? node.height,
      dragging: old.dragging,
    };
  });
}

export function layoutFocusedNodes<T extends Node>(
  nodes: T[],
  kindOf: (node: T) => string,
  kindOrder: readonly string[],
  selectedId: string | null,
  positions: Record<string, { x: number; y: number }> = {},
  centered = false,
): T[] {
  const kinds = [...new Set(nodes.map(kindOf))].sort((a, b) => {
    const aIndex = kindOrder.indexOf(a);
    const bIndex = kindOrder.indexOf(b);
    return (aIndex < 0 ? kindOrder.length : aIndex) - (bIndex < 0 ? kindOrder.length : bIndex) || a.localeCompare(b);
  });
  const columns = new Map(kinds.map((kind, index) => [kind, index]));
  const rowById = new Map<string, number>();
  const tallest = centered ? Math.max(...kinds.map(kind => nodes.filter(node => kindOf(node) === kind).length)) : 0;
  for (const kind of kinds) {
    const columnNodes = nodes.filter((node) => kindOf(node) === kind);
    columnNodes.sort((a, b) => Number(b.id === selectedId) - Number(a.id === selectedId));
    if (centered && columnNodes[0]?.id === selectedId) {
      const [primary] = columnNodes.splice(0, 1);
      columnNodes.splice(Math.floor(columnNodes.length / 2), 0, primary);
    }
    const offset = centered ? (tallest - columnNodes.length) / 2 : 0;
    columnNodes.forEach((node, index) => rowById.set(node.id, index + offset));
  }
  return nodes.map((node) => ({
    ...node,
    position: positions[node.id] ?? {
      x: 40 + (columns.get(kindOf(node)) ?? 0) * 312,
      y: 60 + (rowById.get(node.id) ?? 0) * 192,
    },
  }));
}

export function selectionAfterChanges(current: string[], changes: NodeChange[]): string[] {
  const selected = new Set(current);
  for (const change of changes) {
    if (change.type !== "select") continue;
    if (change.selected) selected.add(change.id);
    else selected.delete(change.id);
  }
  return [...selected];
}

/** Open at the first business column, with whole cards at reading size.
 * Explicit fit-to-view still includes the entire registry. */
export function registryEntryViewport(area: { x: number; width: number }, first: { x: number; y: number }, stride: number, width: number) {
  const available = Math.max(1, area.width - 24);
  const count = Math.max(1, Math.floor((available / .86 + stride - width) / stride));
  const span = width + (count - 1) * stride;
  const zoom = Math.min(1.05, available / span);
  return { x: area.x + (area.width - span * zoom) / 2 - first.x * zoom, y: 78 - first.y * zoom, zoom };
}
