import { branchClearance, bypassOffsets, type BoardLink, type Box, type Point } from "./board-layout";

export type Wire = BoardLink & { sourceY?: number; targetY?: number };
type Segment = { vertical: boolean; at: number; low: number; high: number };
type Candidate = { points: Point[]; segments: Segment[]; cost: number };

function segment(a: Point, b: Point): Segment {
  const vertical = a.x === b.x, axis = vertical ? "y" : "x";
  return { vertical, at: vertical ? a.x : a.y, low: Math.min(a[axis], b[axis]), high: Math.max(a[axis], b[axis]) };
}

function interference(a: Segment, b: Segment) {
  if (a.vertical === b.vertical) {
    const length = Math.min(a.high, b.high) - Math.max(a.low, b.low);
    const separation = Math.abs(a.at - b.at);
    if (length <= 0 || separation >= 10) return 0;
    return (10 - separation) * (length + 8);
  }
  return a.at > b.low && a.at < b.high && b.at > a.low && b.at < a.high ? 145 : 0;
}

function hits(s: Segment, box: Box) {
  const [along, across, length, width] = s.vertical
    ? [box.y, box.x, box.height, box.width] : [box.x, box.y, box.width, box.height];
  return s.at > across - 8 && s.at < across + width + 8 && s.low < along + length + 8 && s.high > along - 8;
}

/** Sibling process edges fan out in destination order. A named data port
 * instead stays locked to its measured field, even if that field wraps. */
function endpoints(boxes: Map<string, Box>, links: Wire[], source: boolean) {
  const ends = new Map<string, Point>(), groups = new Map<string, Wire[]>();
  const side = source ? "source" : "target", remote = source ? "target" : "source";
  const mid = (id: string) => boxes.get(id)!.y + boxes.get(id)!.height / 2;
  for (const link of links) {
    if (!groups.has(link[side])) groups.set(link[side], []);
    groups.get(link[side])!.push(link);
  }
  for (const [id, group] of groups) {
    const box = boxes.get(id)!;
    group.sort((a, b) => mid(a[remote]) - mid(b[remote]));
    const pitch = Math.min(18, (box.height - 32) / Math.max(1, group.length - 1));
    group.forEach((link, i) => {
      const y = source ? link.sourceY : link.targetY;
      ends.set(link.id, { x: box.x + (source ? box.width : 0), y: y ?? mid(id) + pitch * (i - (group.length - 1) / 2) });
    });
  }
  return ends;
}

/** Generate compact orthogonal alternatives in the gaps beside the two
 * endpoints. Long wires may also use a clear channel between rows. */
function alternatives(boxes: Map<string, Box>, link: Wire, start: Point, end: Point, offsets: number[]) {
  const choices: Candidate[] = [], obstacles: Box[] = [];
  const source = boxes.get(link.source)!, target = boxes.get(link.target)!;
  let left = start.x, right = end.x;
  for (const [id, box] of boxes) {
    if (id === link.source || id === link.target) continue;
    obstacles.push(box);
    // A column may contain both a wide group and narrower siblings.
    if (box.x < start.x && box.x + box.width > source.x) left = Math.max(left, box.x + box.width);
    if (box.x < target.x + target.width && box.x + box.width > end.x) right = Math.min(right, box.x);
  }
  const gap = right - left;
  function add(points: Point[], extra = 0) {
    const segments = points.slice(1).map((p, i) => segment(points[i], p)).filter(s => s.high > s.low);
    let cost = extra + segments.length * 12;
    for (const s of segments) {
      cost += s.high - s.low;
      for (const box of obstacles) if (hits(s, box)) cost += 100000;
    }
    choices.push({ points, segments, cost });
  }
  // A downward link may use the empty band between stacked steps. Named
  // DAG ports still terminate at their fields, never the top of the card.
  const band = target.y - (source.y + source.height);
  if (gap < 0 && band >= 24 && source.x === target.x && source.width === target.width) {
    const y = source.y + source.height + band / 2;
    for (const inset of [18, 32, 46]) {
      add([start, { x: left + inset, y: start.y }, { x: left + inset, y },
        { x: right - inset, y }, { x: right - inset, y: end.y }, end]);
    }
    if (choices.some(choice => choice.cost < 100000)) return choices;
  }
  if (gap >= 30) {
    const middle = (left + right) / 2;
    const pitch = Math.min(13, (gap - 30) / 4);
    for (const i of [0, -1, 1, -2, 2]) {
      const x = middle + pitch * i;
      add([start, { x, y: start.y }, { x, y: end.y }, end], Math.abs(i));
      if (start.y === end.y) break;
    }
    if (choices.some(choice => choice.cost < 100000)) return choices;
  }
  const between = obstacles.filter(b => b.x < Math.max(left, right) && b.x + b.width > Math.min(left, right));
  if (gap < 30) between.push(source, target);
  const top = Math.min(...between.map(b => b.y), start.y, end.y);
  const bottom = Math.max(...between.map(b => b.y + b.height), start.y, end.y);
  const channels = new Set<number>();
  for (const offset of offsets) {
    channels.add(top - offset);
    channels.add(bottom + offset);
  }
  // Prefer unused gaps inside the occupied height over large detours.
  const ordered = between.sort((a, b) => a.y - b.y);
  let floor = -Infinity;
  for (const b of ordered) {
    if (Number.isFinite(floor) && b.y - floor >= 36) channels.add((b.y + floor) / 2);
    floor = Math.max(floor, b.y + b.height);
  }
  if (gap > 0) {
    // Do not let a detour cut across a narrower card in a mixed-width column.
    for (const b of between) {
      if (b.x > left && b.x + b.width < right) continue;
      channels.add(b.y - 24);
      channels.add(b.y + b.height + 24);
    }
  }
  for (const y of channels) {
    for (const a of [18, 32, 46]) for (const b of [18, 32, 46]) {
      if (gap >= 30 && gap < a + b + 12) continue;
      add([start, { x: left + a, y: start.y }, { x: left + a, y },
        { x: right - b, y }, { x: right - b, y: end.y }, end]);
    }
  }
  return choices;
}

/** Plan the whole scope together, then reconsider early decisions once the
 * other wires are known. Never let selection/hover change the chosen path. */
export function routeWires(boxes: Map<string, Box>, wires: Wire[], controls?: ReadonlyMap<string, unknown>) {
  const links = wires.filter(link => boxes.has(link.source) && boxes.has(link.target));
  const starts = endpoints(boxes, links, true), ends = endpoints(boxes, links, false);
  // Reserve the space above buttons only for routing. Keep the actual
  // card bounds for port coordinates and the order of fan-out connections.
  const obstacles = controls ? new Map([...boxes].map(([id, box]) => [id, controls.has(id)
    ? { ...box, y: box.y - branchClearance, height: box.height + branchClearance } : box])) : boxes;
  const span = (wire: Wire) => Math.abs(starts.get(wire.id)!.x - ends.get(wire.id)!.x);
  links.sort((a, b) => span(a) - span(b));
  // Consecutive process operations have no named ports. A straight central
  // arrow leaves both upper corners available for branch toggles.
  const offsets = bypassOffsets(links.length);
  const entries = links.map(link => {
    const from = boxes.get(link.source)!, to = boxes.get(link.target)!;
    if (link.sourceY == null && link.targetY == null && from.x === to.x && from.width === to.width
      && to.y - from.y - from.height >= 24 && links.filter(edge => edge.source === link.source && edge.target === link.target).length === 1) {
      const x = from.x + from.width / 2;
      const points = [{ x, y: from.y + from.height }, { x, y: to.y }];
      const line = segment(points[0], points[1]);
      if (![...obstacles].some(([id, box]) => id !== link.source && id !== link.target && hits(line, box))) {
        return { id: link.id, choices: [{ points, segments: [line], cost: 0 }] };
      }
    }
    return { id: link.id, choices: alternatives(obstacles, link, starts.get(link.id)!, ends.get(link.id)!, offsets) };
  });
  return chooseRoutes(entries);
}

function chooseRoutes(entries: { id: string; choices: Candidate[] }[]) {
  const plans = new Map<string, Candidate>();
  for (const pass of [entries, [...entries].reverse()]) {
    for (const { id, choices } of pass) {
      let bestCost = Infinity;
      for (const candidate of choices) {
        let cost = candidate.cost;
        for (const [other, plan] of plans) {
          if (other === id) continue;
          if (cost >= bestCost) break;
          for (const a of candidate.segments) for (const b of plan.segments) cost += interference(a, b);
        }
        if (cost < bestCost) { bestCost = cost; plans.set(id, candidate); }
      }
    }
  }
  return new Map([...plans].map(([id, plan]) => [id, plan.points]));
}

type Side = "top" | "bottom" | "left" | "right";
type RelationshipWire = BoardLink & {
  sourceSide: Side; targetSide: Side;
  sourceOffset: number; targetOffset: number;
};

function port(box: Box, side: Side, offset: number) {
  const { x, y, width, height } = box;
  if (side === "left" || side === "right") {
    return { x: x + (side === "left" ? -3 : width + 3), y: y + height / 2 + offset };
  }
  return { x: x + width / 2 + offset, y: y + (side === "top" ? -3 : height + 3) };
}

/** Ontology edges can enter from either direction. Try parallel tracks
 * inside each gutter and score them together, without changing the ports. */
export function routeRelationshipWires(boxes: Map<string, Box>, wires: RelationshipWire[]) {
  const degree = new Map<string, number>();
  for (const wire of wires) for (const id of [wire.source, wire.target]) {
    degree.set(id, (degree.get(id) ?? 0) + 1);
  }
  const entries = wires.map(wire => {
    const start = port(boxes.get(wire.source)!, wire.sourceSide, wire.sourceOffset);
    const end = port(boxes.get(wire.target)!, wire.targetSide, wire.targetOffset);
    const choices: Candidate[] = [];
    function add(...turns: Point[]) {
      const points = [start, ...turns, end];
      const segments = points.slice(1).map((p, i) => segment(points[i], p)).filter(s => s.high > s.low);
      let cost = 0;
      for (const s of segments) {
        cost += s.high - s.low;
        for (const [id, box] of boxes) {
          if (id !== wire.source && id !== wire.target && hits(s, box)) cost += 100000;
        }
      }
      choices.push({ points, segments, cost });
    }
    const horizontal = wire.sourceSide === "left" || wire.sourceSide === "right";
    const verticalEnd = wire.targetSide === "top" || wire.targetSide === "bottom";
    if (horizontal && verticalEnd) {
      // Cross intermediate columns in the gap just before the destination.
      for (const dx of [28, 10, 48, 19, 38]) for (const dy of [11, 21]) {
        const x = start.x + (wire.sourceSide === "right" ? dx : -dx);
        const y = end.y + (wire.targetSide === "top" ? -dy : dy);
        add({ x, y: start.y }, { x, y }, { x: end.x, y });
      }
    } else {
      const axis = horizontal ? "x" : "y";
      const same = wire.sourceSide === wire.targetSide;
      const direction = wire.sourceSide === "right" || wire.sourceSide === "bottom" ? 1 : -1;
      const gap = Math.abs(end[axis] - start[axis]);
      // Give short runs the track nearest the leaf. Longer runs in the
      // same fan can then pass between that track and the hub.
      const bias = Math.sign(degree.get(wire.target)! - degree.get(wire.source)!);
      const order = !horizontal || !bias ? [0, -1, 1, -2, 2] : [-2, -1, 0, 1, 2].map(n => n * bias);
      const tracks = same ? (horizontal ? [10, 20, 26] : [10, 16])
        : order.map(i => gap / 2 + i * Math.max(0, Math.min(10, (gap - 16) / 4)));
      for (const distance of tracks) {
        const at = start[axis] + direction * distance;
        add({ ...start, [axis]: at }, { ...end, [axis]: at });
        if (!same && (horizontal ? start.y === end.y : start.x === end.x)) break;
      }
    }
    return { id: wire.id, choices };
  });
  // Reserve the shortest, most constrained connections first.
  entries.sort((a, b) => a.choices.length - b.choices.length || a.choices[0].cost - b.choices[0].cost);
  return chooseRoutes(entries);
}

/** Radius is capped by both adjacent legs, including very close port rows. */
export function roundedWire(points: Point[]) {
  const turns = points.filter((p, i) => !i || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
  const path = [`M${turns[0].x} ${turns[0].y}`];
  for (let i = 1; i < turns.length - 1; i++) {
    const prev = turns[i - 1], p = turns[i], next = turns[i + 1];
    if ((prev.x === p.x && p.x === next.x) || (prev.y === p.y && p.y === next.y)) continue;
    const radius = Math.min(9, Math.hypot(p.x - prev.x, p.y - prev.y) / 2, Math.hypot(p.x - next.x, p.y - next.y) / 2);
    const toward = (q: Point) => `${p.x + Math.sign(q.x - p.x) * radius} ${p.y + Math.sign(q.y - p.y) * radius}`;
    path.push(`L${toward(prev)} Q${p.x} ${p.y} ${toward(next)}`);
  }
  const last = turns.at(-1)!;
  path.push(`L${last.x} ${last.y}`);
  return path.join(" ");
}
