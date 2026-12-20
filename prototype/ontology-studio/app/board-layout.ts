export type Point = { x: number; y: number };
export type Box = Point & { width: number; height: number };
type LayerItem = Pick<Box, "width" | "height"> & { id: string; level: number; parents: string[]; expandedGroup?: boolean; inputs?: string[]; outputs?: string[] };

/** Alternate forward and backward sweeps and keep the best ordering. Multiple
 * wires at a decision card use the order of its actual inputs and outputs. */
export function arrangeColumns(items: LayerItem[], columnGap = 84, rowGap = 52, rows = 1) {
  const byId = new Map(items.map(item => [item.id, item]));
  const levels = new Map<number, LayerItem[]>();
  const children = new Map(items.map(item => [item.id, [] as string[]]));
  for (const item of items) {
    if (!levels.has(item.level)) levels.set(item.level, []);
    levels.get(item.level)!.push(item);
    for (const parent of item.parents) children.get(parent)?.push(item.id);
  }
  const columns = [...levels].sort(([a], [b]) => a - b).map(([, column]) => column);
  const rank = new Map<string, number>();
  const index = (column: LayerItem[]) => column.forEach((item, i) => rank.set(item.id, (i + .5) / column.length));
  columns.forEach(index);
  const port = (id: string, other: string, output: boolean) => {
    const item = byId.get(id)!;
    const list = output ? item.outputs : item.inputs;
    const slot = list?.indexOf(other) ?? -1;
    const offset = !list || slot < 0 ? 0 : ((slot + .5) / list.length - .5) / levels.get(item.level)!.length;
    return rank.get(id)! + offset;
  };
  const boundaries = columns.map(column => column.flatMap(item => item.parents
    .filter(id => byId.get(id)?.level === item.level - 1)
    .map(id => ({ from: id, to: item.id }))));
  const cost = () => {
    let crosses = 0, length = 0;
    for (const boundary of boundaries) {
      const lines = boundary.map(({ from, to }) => [port(from, to, true), port(to, from, false)]);
      for (let i = 0; i < lines.length; i++) {
        const [x, y] = lines[i];
        length += Math.abs(x - y);
        for (let j = 0; j < i; j++) if ((x - lines[j][0]) * (y - lines[j][1]) < 0) crosses++;
      }
    }
    return crosses * (1 + items.length) + length;
  };
  let best = columns.map(column => [...column]), bestCost = cost();
  for (let pass = 0; pass < 6 && bestCost > 0; pass++) {
    const forward = pass % 2 === 0;
    let moved = false;
    for (const column of forward ? columns : [...columns].reverse()) {
      if (column.length < 2) continue;
      const anchors = new Map(column.map(item => {
        const neighbors = forward ? item.parents : children.get(item.id)!;
        const values = neighbors.filter(id => rank.has(id)).map(id => port(id, item.id, forward));
        return [item.id, values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : rank.get(item.id)!];
      }));
      column.sort((a, b) => anchors.get(a.id)! - anchors.get(b.id)!);
      moved ||= column.some((item, i) => rank.get(item.id) !== (i + .5) / column.length);
      index(column);
    }
    if (!moved && pass > 0) break;
    const score = cost();
    if (score < bestCost) { bestCost = score; best = columns.map(column => [...column]); }
  }
  // Fold only consecutive, connected single-card ranks. Parallel branches
  // retain their original crossing-minimised order, as do expanded groups.
  const packed: LayerItem[][] = [];
  for (let i = 0; i < best.length;) {
    const first = best[i];
    if (rows <= 1 || first.length !== 1 || first[0].expandedGroup) {
      packed.push(first);
      i++;
      continue;
    }
    let end = i + 1;
    while (end < best.length && best[end].length === 1 && !best[end][0].expandedGroup
      && best[end][0].parents.includes(best[end - 1][0].id)) end++;
    // Distribute short columns towards the middle, keeping the entry and
    // exit pairs aligned on either side of a five-step decision.
    const count = Math.ceil((end - i) / rows), start = i;
    for (let part = 1; part <= count; part++) {
      const next = start + Math.round((end - start) * part / count);
      packed.push(best.slice(i, next).flat());
      i = next;
    }
  }
  const heights = packed.map(column => column.reduce((sum, item) => sum + item.height, 0) + (column.length - 1) * rowGap);
  const tallest = Math.max(0, ...heights);
  const positions = new Map<string, Point>();
  let x = 0;
  packed.forEach((column, i) => {
    const width = Math.max(...column.map(item => item.width));
    let y = (tallest - heights[i]) / 2;
    for (const item of column) {
      positions.set(item.id, { x: x + (width - item.width) / 2, y });
      y += item.height + rowGap;
    }
    const outgoing = column.reduce((n, item) => n + children.get(item.id)!.length, 0);
    const incoming = packed[i + 1]?.reduce((n, item) => n + item.parents.length, 0) ?? 0;
    x += Math.max(columnGap, Math.min(164, 42 + 12 * Math.max(incoming, outgoing))) + width;
  });
  return positions;
}

export type BoardSpace = Pick<Box, "width" | "height">;
const autoZoomLimit = 1.35;

/** Compare the actual bounds for a few column depths. Prefer fewer turns
 * when folding buys little extra scale, particularly on wide displays. */
export function fitColumns<T extends Box & { id: string; parent?: string | null }>(
  space: BoardSpace | undefined, build: (rows: number) => T[], maxRows = 4,
) {
  let best = build(1);
  if (!space || space.width <= 0 || space.height <= 0 || !best.length) return best;
  let score = 0;
  for (let rows = 1; rows <= Math.min(maxRows, best.length); rows++) {
    const layout = rows === 1 ? best : build(rows);
    const outer = layout.filter(box => !box.parent);
    const width = Math.max(...outer.map(box => box.x + box.width));
    const height = Math.max(...outer.map(box => box.y + box.height));
    const scale = Math.min(autoZoomLimit, space.width / width, space.height / height);
    if (scale > score * 1.06) { score = scale; best = layout; }
    if (score >= autoZoomLimit || height * score >= space.height) break;
  }
  return best;
}

export function arrangeDecision(items: LayerItem[], space: BoardSpace, focused = false) {
  const layout = fitColumns(space, rows => {
    const positions = arrangeColumns(items, 76, focused ? 96 : 52, rows);
    return items.map(item => ({ ...item, ...positions.get(item.id)! }));
  }, 3);
  return new Map(layout.map(({ id, x, y }) => [id, { x, y }]));
}

/** Shared allowance for routing and the inner margins of process groups. */
export function bypassOffsets(edgeCount: number) {
  const lanes = Math.min(10, Math.max(2, Math.ceil(Math.sqrt(edgeCount))));
  return Array.from({ length: lanes }, (_, i) => 24 + 16 * i);
}

export type BoardLink = { id: string; source: string; target: string };
export type Direction = "upstream" | "downstream";
export type FocusScope = { direction: Direction | "both"; depth: number | null };
export const fullScope: FocusScope = { direction: "both", depth: null };

/** Walk each direction independently. A sibling feeding the same join is
 * not a descendant. The visited set also handles temporarily invalid drafts. */
export function traceConnections(links: BoardLink[], selected: string[]) {
  const nodes = new Map<string, Direction>(), edges = new Map<string, Direction>();
  // Count hops to each edge, not the column of its endpoint. A direct
  // shortcut can reach the same card before a longer path reaches it.
  const depths = new Map<string, number>();
  const span = { upstream: 0, downstream: 0 };
  const boundary = { upstream: 0, downstream: 0 };
  const direct = new Set<string>(), neighbors = { upstream: new Set<string>(), downstream: new Set<string>() };
  if (selected.length) for (const direction of ["upstream", "downstream"] as const) {
    const [start, end] = direction === "upstream" ? ["target", "source"] as const : ["source", "target"] as const;
    const byStart = new Map<string, BoardLink[]>();
    for (const link of links) {
      if (!byStart.has(link[start])) byStart.set(link[start], []);
      byStart.get(link[start])!.push(link);
    }
    const queue = new Map(selected.map(id => [id, 0]));
    let nearestEnd = Infinity;
    for (const [id, distance] of queue) {
      const outgoing = byStart.get(id);
      if (!outgoing) {
        nearestEnd = Math.min(nearestEnd, distance);
        continue;
      }
      const depth = distance + 1;
      span[direction] = Math.max(span[direction], depth);
      for (const link of outgoing) {
        const other = link[end];
        edges.set(link.id, direction);
        depths.set(link.id, depth);
        if (distance === 0) {
          direct.add(link.id);
          if (!selected.includes(other)) neighbors[direction].add(other);
        }
        if (!queue.has(other)) { nodes.set(other, direction); queue.set(other, depth); }
      }
    }
    boundary[direction] = Number.isFinite(nearestEnd) ? nearestEnd : span[direction];
  }
  return { nodes, edges, direct, neighbors, depths, span, boundary };
}

/** Pan only as far as necessary to keep a selection outside a floating panel.
 * Ignore unusable bounds while a workspace is hidden or being resized. */
export function revealCard(view: Point & { zoom: number }, card: Box, area: Box) {
  if (area.width < 180 || area.height < 120) return view;
  const adjust = (origin: number, start: number, size: number, low: number, space: number) => {
    const distance = origin + start * view.zoom - low;
    const room = Math.max(0, space - size * view.zoom);
    return distance < 0 ? origin - distance : distance > room ? origin - distance + room : origin;
  };
  return { zoom: view.zoom, x: adjust(view.x, card.x, card.width, area.x, area.width),
    y: adjust(view.y, card.y, card.height, area.y, area.height) };
}

/** Long routes start at the first operation instead of the geometric middle
 * of the longest group. Keep enough scale to read and operate a card. */
export function routeViewport(boxes: Box[], area: Box, anchor?: Box) {
  if (!boxes.length || area.width < 180 || area.height < 120) return null;
  const left = Math.min(...boxes.map(box => box.x));
  const top = Math.min(...boxes.map(box => box.y));
  const width = Math.max(...boxes.map(box => box.x + box.width)) - left;
  const height = Math.max(...boxes.map(box => box.y + box.height)) - top;
  const minZoom = Math.min(.86, area.width / 284);
  const zoom = Math.max(minZoom, Math.min(1, area.width / width, area.height / height));
  const view = {
    x: area.x + Math.max(0, (area.width - width * zoom) / 2) - left * zoom,
    y: area.y + Math.max(0, (area.height - height * zoom) / 2) - top * zoom,
    zoom,
  };
  return anchor ? revealCard(view, anchor, area) : view;
}

type AlignmentCard = Box & { id: string; parentId?: string; selected?: boolean };

/** Work in one coordinate system. Keep the order and existing whitespace on
 * the long axis. Reject the whole move if it would cover another card. */
export function alignSelection(cards: AlignmentCard[]): Map<string, Point> | string {
  const chosen = cards.filter(card => card.selected);
  if (chosen.length < 2) return "请先框选至少两张卡片";
  const parentId = chosen[0].parentId;
  if (chosen.some(card => card.parentId !== parentId)) return "请选中同一层级、同一阶段的卡片";
  const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
  const row = spread(chosen.map(c => c.x + c.width / 2)) >= spread(chosen.map(c => c.y + c.height / 2));
  const axis = row ? "x" : "y", cross = row ? "y" : "x";
  const start = Math.min(...chosen.map(c => c[cross]));
  const obstacles = cards.filter(c => !c.selected && c.parentId === parentId);
  const group = parentId ? cards.find(c => c.id === parentId) : null;
  const moves = new Map<string, Point>();
  let cursor = -Infinity;
  for (const card of chosen.sort((a, b) => a[axis] - b[axis])) {
    const position = Math.max(cursor, card[axis]);
    const x = row ? position : start, y = row ? start : position;
    cursor = position + (row ? card.width : card.height) + 24;
    if (group && (x < 0 || y < 64 || x + card.width > group.width || y + card.height > group.height - 30)) {
      return "阶段内空间不足，请减少所选工序或整理视图";
    }
    if (x === card.x && y === card.y) continue;
    if (obstacles.some(c => x < c.x + c.width && x + card.width > c.x && y < c.y + c.height && y + card.height > c.y)) {
      return "对齐会遮挡其他卡片，请调整选择范围";
    }
    moves.set(card.id, { x, y });
  }
  return moves;
}

export type Trace = ReturnType<typeof traceConnections>;

// Leave enough space for counter-scaled branch buttons at overview zoom.
export const branchClearance = 60;
export type Branch = { key: string; direction: Direction; expanded: boolean; hidden: number };
export type BranchOverrides = ReadonlyMap<string, boolean>;
type Child = { id: string; parent?: string | null };

/** Walk outwards from the selection. Closing a branch stops traversal at
 * that node, so joins reached from another open path remain visible. */
export function focusBranches(anchor: string, trace: Trace, links: BoardLink[], steps: Child[] = [],
  scope: FocusScope = fullScope, overrides: BranchOverrides = new Map(), folded: string[] = []) {
  const nodes = new Set([anchor]), edges = new Set<string>();
  const controls = new Map<string, Branch[]>();
  const parent = steps.find(step => step.id === anchor)?.parent;
  if (parent) nodes.add(parent);
  const children = new Map<string, string[]>();
  for (const step of steps) {
    if (!step.parent || step.parent === parent) continue;
    if (!children.has(step.parent)) children.set(step.parent, []);
    children.get(step.parent)!.push(step.id);
  }
  for (const direction of ["upstream", "downstream"] as const) {
    if (scope.direction !== "both" && scope.direction !== direction) continue;
    const [from, to] = direction === "upstream" ? ["target", "source"] as const : ["source", "target"] as const;
    const next = new Map<string, BoardLink[]>();
    for (const link of links) {
      if (trace.edges.get(link.id) !== direction) continue;
      if (!next.has(link[from])) next.set(link[from], []);
      next.get(link[from])!.push(link);
    }
    // The stage boundary is traversable from each local entry/exit, but
    // the actual wire remains attached to the container, never its children.
    const outer = parent && next.get(parent);
    if (outer) {
      const local = new Set(steps.filter(step => step.parent === parent).map(step => step.id));
      for (const id of local) {
        if (!next.has(id) && (id === anchor || trace.nodes.get(id) === direction)) next.set(id, outer);
      }
    }
    const closed = new Map<string, Branch>();
    const queue = new Set([anchor]);
    for (const id of queue) {
      const outgoing = next.get(id);
      if (!outgoing) continue;
      const key = direction + ":" + id;
      const expanded = overrides.get(key) ?? (scope.depth === null || trace.depths.get(outgoing[0].id)! <= scope.depth);
      const branch = { key, direction, expanded, hidden: 0 };
      if (!controls.has(id)) controls.set(id, []);
      controls.get(id)!.push(branch);
      if (!expanded) { closed.set(id, branch); continue; }
      for (const link of outgoing) {
        edges.add(link.id);
        nodes.add(link[to]);
        queue.add(link[to]);
      }
    }
    // Count distinct hidden cards, excluding visible joins and stopping at
    // them so a different branch's collapsed descendants are not counted.
    for (const [id, branch] of closed) {
      const hidden = new Set<string>();
      const visit = (source: string) => {
        for (const link of next.get(source) ?? []) if (!nodes.has(link[to])) hidden.add(link[to]);
      };
      visit(id);
      for (const item of hidden) {
        visit(item);
        if (!folded.includes(item)) branch.hidden += children.get(item)?.length ?? 0;
      }
      branch.hidden += hidden.size;
    }
  }
  // A stage reached from outside stays a unit, including its internal wires.
  const included = new Set<string>();
  for (const [stage, ids] of children) if (nodes.has(stage)) {
    for (const id of ids) { nodes.add(id); included.add(id); }
  }
  for (const link of links) {
    if (included.has(link.source) && included.has(link.target)) edges.add(link.id);
  }
  return { nodes, edges, controls };
}

export function focusMask(anchor: string, trace: Trace, links: BoardLink[], steps: Child[] = [], scope: FocusScope = fullScope) {
  const { nodes, edges } = focusBranches(anchor, trace, links, steps, scope);
  return { nodes, edges };
}

/** Align the center of the focused card with the same flow coordinate
 * across temporary layouts. Children keep their parent-relative positions. */
export function focusOrigin(box: Box, parent?: Point) {
  return { x: box.x + box.width / 2 + (parent?.x ?? 0), y: box.y + box.height / 2 + (parent?.y ?? 0) };
}

/** The anchor is at world (0, 0). Keep its screen position and scale
 * whenever possible, then pan only enough to reveal the added branch. */
export function branchViewport(view: Point & { zoom: number }, area: Box, content: Box) {
  const fit = Math.min(area.width / content.width, area.height / content.height);
  // Allow a small amount of extra zoom-out if it avoids shifting the
  // anchor. Bound it so an expansion near the perimeter stays readable.
  const pinned = Math.min(
    (view.x - area.x) / -content.x, (area.x + area.width - view.x) / (content.x + content.width),
    (view.y - area.y) / -content.y, (area.y + area.height - view.y) / (content.y + content.height),
  );
  const zoom = Math.min(view.zoom, Math.max(.22, fit * .86, Math.min(fit, pinned)));
  function adjust(value: number, start: number, size: number, low: number, room: number) {
    const min = low - start * zoom, max = low + room - (start + size) * zoom;
    return min <= max ? Math.max(min, Math.min(max, value)) : value;
  }
  return { zoom, x: adjust(view.x, content.x, content.width, area.x, area.width),
    y: adjust(view.y, content.y, content.height, area.y, area.height) };
}

export function relationClass(trace: Trace, id: string, selected: string[]) {
  if (!selected.length || selected.includes(id)) return "";
  const direction = trace.nodes.get(id);
  if (!direction) return "flow-muted";
  return "flow-" + direction + (trace.neighbors[direction].has(id) ? " flow-neighbor" : "");
}

export function wireEmphasis(trace: Trace, id: string, focusing: boolean, warning = false, skipped = false, selected = false) {
  const direction = trace.edges.get(id), direct = trace.direct.has(id) || selected;
  const stroke = warning ? "var(--warning)" : selected ? "var(--brand-blue)" : direction === "upstream"
    ? "var(--upstream)" : direction ? "var(--brand-blue)" : focusing ? "var(--wire-muted)" : "var(--wire)";
  return {
    zIndex: warning || direct ? 2 : direction ? 1 : 0,
    className: warning ? "flow-warning" : direct && !skipped ? "flow-current" : undefined,
    style: { stroke, strokeDasharray: skipped ? "4 5" : undefined, strokeWidth: direct ? 2.7 : direction ? 2 : 1.5 },
  };
}

/** Include complete incident paths, including the portions outside card bounds.
 * Extremely long graphs retain a readable local view around the active card. */
export function diagramViewport(area: Box, cards: Map<string, Box>, links: BoardLink[], routes: Map<string, Point[]>,
  selection: string[], mode: "entry" | "fit" | "inspect" | "focus"): (Point & { zoom: number }) | null {
  if (!cards.size || area.width < 80 || area.height < 70) return null;
  const chosen = new Set(selection.filter(id => cards.has(id)));
  const focus = mode === "inspect" && chosen.size > 0;
  const visible = new Set(chosen);
  const points: Point[] = [];
  for (const link of links) {
    if (focus && !chosen.has(link.source) && !chosen.has(link.target)) continue;
    visible.add(link.source);
    visible.add(link.target);
    points.push(...(routes.get(link.id) ?? []));
  }
  for (const [id, box] of cards) {
    if (!focus || visible.has(id)) points.push(box, { x: box.x + box.width, y: box.y + box.height });
  }
  const x = Math.min(...points.map(p => p.x)), y = Math.min(...points.map(p => p.y));
  const width = Math.max(...points.map(p => p.x)) - x, height = Math.max(...points.map(p => p.y)) - y;
  const zoom = Math.min(autoZoomLimit, area.width / width, area.height / height);
  const anchor = cards.get(selection[0]);
  // Fit the entire filtered branch unless its labels would become illegible.
  // For a very long path, frame the nearest connections around the anchor.
  // The explicit fit button always retains the full overview.
  if (mode === "focus" && anchor && zoom < .22 && cards.size > 5) {
    return diagramViewport(area, cards, links, routes, selection, "inspect");
  }
  // Keep a stable overview across neighboring selections when the complete
  // graph fits at a comparable scale. Otherwise prioritize incident paths.
  if (focus && cards.size > visible.size) {
    const whole = diagramViewport(area, cards, links, routes, [], "fit");
    if (whole && whole.zoom >= Math.max(.57, Math.min(1, zoom) * .7)) return whole;
  }
  if (mode === "entry" && zoom < .63) {
    const first = [...cards.values()].sort((a, b) => a.x - b.x || a.y - b.y)[0];
    return routeViewport([...cards.values()], area, anchor ?? first);
  }
  const scale = focus && anchor ? Math.max(zoom, Math.min(.18, area.width / anchor.width, area.height / anchor.height)) : zoom;
  const view = { x: area.x + (area.width - width * scale) / 2 - x * scale,
    y: area.y + (area.height - height * scale) / 2 - y * scale, zoom: scale };
  return anchor && focus ? revealCard(view, anchor, area) : view;
}
