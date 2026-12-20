"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { applyNodeChanges, Background, BackgroundVariant, ControlButton, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider,
  type Connection, type Edge, type Node, type NodeProps, type ReactFlowInstance } from "@xyflow/react";
import { Copy, Focus, GitBranch, Layers3, Plus, SlidersHorizontal, ChevronDown, ChevronRight } from "lucide-react";
import { relationClass, wireEmphasis, type BoardSpace, type Box } from "../board-layout";
import { routeWires } from "../wire-routing";
import { useEdgeInspector } from "../edge-inspector";
import { BranchButtons, type BranchActions } from "../branch-buttons";
import { BoardNavigator } from "../board-navigator";
import { boardEdgeTypes } from "../board-edge";
import { useBoardSpace, useBoardViewport } from "../board-navigation";
import { focusedRoute, layoutRoute, routeLinks, routeTrace } from "./route-editing";
import { MeasurementBoundary } from "../measurement-boundary";
import type { ExpertTemplate, OperationSummary } from "./template-api";

type StageData = BranchActions & {
  label: string; detail: string; basis: string; isGroup: boolean; editable: boolean; conditional: boolean;
  count?: number; collapsed: boolean; childCount: number; onToggleGroup: (id: string) => void;
  decision: boolean; inactive: boolean;
  layoutSpace: BoardSpace;
  boardPosition?: { x: number; y: number }; visibleCount?: number;
  onRename: (id: string, label: string) => void; onAppend: (id: string) => void;
  onInside: (id: string) => void; onDuplicate: (id: string) => void;
  onInspect: (id: string) => void;
};
type StageNode = Node<StageData, "stage">;
export type RouteFlow = ReactFlowInstance<StageNode>;
export type RoutePositions = {
  space?: BoardSpace;
  points: Record<string, { x: number; y: number; parent: string | null }>;
};

const basisNames = new Map([["piece", "按件"], ["batch", "按批"], ["time", "按时长"], ["cycle", "按加工次数"], ["face", "按面"]]);

function Stage({ id, data, selected }: NodeProps<StageNode>) {
  const { isGroup, editable, collapsed } = data;
  return <><div data-testid={`route-card-${id}`} className="stage-card" data-group={isGroup} data-expanded={isGroup && !collapsed} data-title={data.label} data-tested={data.count !== undefined}
    data-selected={selected} data-inactive={data.inactive}>
    <Handle type="target" position={Position.Left} isConnectable={editable} />
    <Handle type="source" position={Position.Right} isConnectable={editable} />
    <header>
      <span className="stage-symbol">{isGroup ? <Layers3 /> : <GitBranch />}</span>
      <input aria-label={`工序名称 ${id}`} title={data.label} className="nodrag" value={data.label}
        readOnly={!editable} onFocus={() => data.onInspect(id)} onChange={event => data.onRename(id, event.target.value)} />
      {isGroup && <button className="nodrag" aria-label={`${collapsed ? "展开" : "折叠"}阶段 ${id}`}
        onClick={event => { event.stopPropagation(); data.onToggleGroup(id); }}>
        {data.visibleCount !== undefined && data.visibleCount < data.childCount ? data.visibleCount + "/" : ""}{data.childCount} 道工序 {collapsed ? <ChevronRight /> : <ChevronDown />}
      </button>}
    </header>
    <p title={data.detail}>{!isGroup && <span>标准工序</span>}{data.detail}</p>
    {!isGroup && <div className="stage-key"><span>工序编号</span><code title={id}>{id}</code></div>}
    <footer>
      <div className="stage-badges">
        {data.conditional && <span className="stage-condition">{data.decision ? "决策" : "条件"}</span>}
        {isGroup ? !collapsed ? <span>全部完成后汇合</span> : !editable && <span>点击箭头展开工序</span> : <span title={data.basis}>{basisNames.get(data.basis) || data.basis}</span>}
        {data.count !== undefined && <span className="stage-result">{data.count === 0 ? "跳过" : `× ${data.count}`}</span>}
      </div>
      {editable && <div onClick={event => event.stopPropagation()} className="card-actions nodrag">
        {isGroup && <button aria-label={`添加组内工序 ${id}`} title="添加组内工序" onClick={() => data.onInside(id)}><Plus />组内工序</button>}
        <button aria-label={`追加下一工序 ${id}`} title="追加下一工序 · N" onClick={() => data.onAppend(id)}><Plus /></button>
        <button aria-label={`复制工序 ${id}`} title="复制 · ⌘D" onClick={() => data.onDuplicate(id)}><Copy /></button>
        <button aria-label={`工序属性 ${id}`} title="查看工序属性" onClick={() => data.onInspect(id)}><SlidersHorizontal /></button>
      </div>}
    </footer>
  </div>{data.branches && <BranchButtons label={data.label} branches={data.branches} onBranch={data.onBranch} />}</>;
}

const nodeTypes = { stage: Stage };

export function RouteCanvas(props: Parameters<typeof RouteCanvasContent>[0]) {
  return <ReactFlowProvider><MeasurementBoundary><RouteCanvasContent {...props} /></MeasurementBoundary></ReactFlowProvider>;
}

function RouteCanvasContent({ inspectorOpen, template, operations, editable, selectedIds, selectedEdges, layoutRevision, restoredPositions, counts, resolvedOperations, collapsedGroups, onToggleGroup, onInspect, onSelect, onRename, onAppend,
  onInside, onDuplicate, onConnect, onDeleteEdge, onMove, onDragStart, onDragEnd, onBeforeAlign, onDropOperation, onFlow, onWorkspaceFocus }: {
  inspectorOpen?: boolean; template: ExpertTemplate; operations: OperationSummary[]; editable: boolean; selectedIds: string[]; selectedEdges: string[]; layoutRevision: number;
  collapsedGroups: string[]; onToggleGroup: (id: string) => void;
  counts?: Record<string, number>;
  resolvedOperations?:Record<string,string[]>;
  restoredPositions: RoutePositions | null;
  onSelect: (ids: string[], edges: string[]) => void; onRename: (id: string, label: string) => void;
  onAppend: (id: string) => void; onInside: (id: string) => void; onDuplicate: (id: string) => void;
  onInspect: (id: string) => void;
  onWorkspaceFocus: () => void;
  onConnect: (connection: Connection) => void; onDeleteEdge: (from: string, to: string) => void;
  onMove: (id: string, parent: string | null) => void;
  onDragStart: () => void; onDragEnd: () => void; onBeforeAlign?: () => void;
  onDropOperation: (ref: string, parent: string | null) => string | undefined; onFlow: (instance: ReactFlowInstance<StageNode>) => void;
}) {
  const space = useBoardSpace();
  // Keep the enclosing group dimensions paired with manually placed children.
  const [manual, setManual] = useState<{ revision: number; space: typeof space } | null>(null);
  const layoutSpace = manual?.revision === layoutRevision ? manual.space : restoredPositions?.space ?? space;
  const pinLayout = () => setManual({ revision: layoutRevision, space: layoutSpace });
  const boxes = useMemo(() => layoutRoute(template, collapsedGroups, undefined, layoutSpace), [template, collapsedGroups, layoutSpace]);
  const [nodes, setNodes] = useState<StageNode[]>([]);
  const revision = useRef(layoutRevision);
  const selection = useRef(selectedIds);
  const edgeSelection = useRef(selectedEdges);
  const paneFocusInProgress = useRef(false);
  const [flow, setFlow] = useState<RouteFlow | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dropPositions = useRef(new Map<string, { x: number; y: number }>());
  const structureKey = boxes.map((box) => `${box.id}:${box.parent}`).join("|");
  const graphKey = `${collapsedGroups.join(",")}|${structureKey}|${template.edges.map((edge) => `${edge.from}>${edge.to}`).join("|")}`;
  const lastGraph = useRef("");
  const lastLayout = useRef(layoutSpace);
  useEffect(() => { selection.current = selectedIds; edgeSelection.current = selectedEdges; }, [selectedIds, selectedEdges]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const restore = revision.current !== layoutRevision;
      const reset = restore || lastGraph.current !== graphKey || lastLayout.current !== layoutSpace;
      lastLayout.current = layoutSpace;
      if (restore) {
        dropPositions.current.clear();
        if (restoredPositions?.space) setManual({ revision: layoutRevision, space: restoredPositions.space });
      }
      const projected = boxes.map((box): StageNode => {
        const group = template.groups.find((item) => item.id === box.id), step = template.steps.find((item) => item.id === box.id);
        const operation = operations.find((item) => item.id === step?.operation_ref);
        const saved = restore && restoredPositions?.points[box.id]?.parent === box.parent ? restoredPositions.points[box.id] : null;
        return { id: box.id, type: "stage", ariaLabel: group?.label ?? step!.label, position: saved ? { x: saved.x, y: saved.y } : dropPositions.current.get(box.id) ?? { x: box.x, y: box.y }, parentId: box.parent ?? undefined,
          width: box.width, height: box.height, hidden: Boolean(box.parent && collapsedGroups.includes(box.parent)),
          style: { width: box.width, height: box.height }, selected: selectedIds.includes(box.id), draggable: editable,
          connectable: editable, zIndex: box.parent ? 2 : group ? 0 : 1,
          data: { layoutSpace, collapsed: collapsedGroups.includes(box.id), childCount: template.steps.filter(step => step.parent === box.id).length, onToggleGroup, label: group?.label ?? step!.label, isGroup: Boolean(group), editable,
            detail: group ? group.group_mode==='conditional'?group.when||group.decision_binding?'按条件启用 · 整组执行一次':'整组执行一次':`${group.execution_mode==='sequential'?'逐个顺序加工':'逐个独立加工'} · 重复组` : resolvedOperations?.[step!.id]?.map(ref=>operations.find(o=>o.id===ref)?.label??"未找到标准工序").join(' / ')||operation?.label||"未找到标准工序",
            basis: step?.cost_basis ?? "", conditional: Boolean(group?.when ?? step?.when ?? group?.decision_binding ?? step?.decision_binding),
            decision:Boolean(group?.decision_binding??step?.decision_binding),
            inactive:Boolean(counts&&(step?(counts[step.id]??0)===0:template.steps.filter(s=>s.parent===group?.id).every(s=>(counts[s.id]??0)===0))),
            count: counts && step ? counts[step.id] ?? 0 : undefined,
            onRename, onAppend, onInside, onDuplicate, onInspect } };
      });
      setNodes((current) => projected.map((item) => {
        const previous = current.find((node) => node.id === item.id);
        return previous && !reset && previous.parentId === item.parentId
          ? { ...previous, ...item, position: previous.position, measured: previous.measured } : item;
      }));
      revision.current = layoutRevision; lastGraph.current = graphKey; dropPositions.current.clear();
    });
    return () => cancelAnimationFrame(frame);
  // Callbacks carry current template state, while positions stay local to the whiteboard.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template, operations, editable, selectedIds, layoutRevision, restoredPositions, counts, resolvedOperations, collapsedGroups, layoutSpace]);

  const current = selectedIds.length === 1 && boxes.some(box => box.id === selectedIds[0] &&
    !(box.parent && collapsedGroups.includes(box.parent))) ? selectedIds[0] : null;
  const trace = useMemo(() => routeTrace(template, selectedIds), [template, selectedIds]);
  const { fitBoard, focus, anchor, scope, branches, onBranch } = useBoardViewport(flow, containerRef, graphKey + ":" + layoutRevision,
    { selection: inspectorOpen || selectedIds.length === 1 ? selectedIds : [], inspecting: Boolean(inspectorOpen),
      ready: nodes.length > 0, boardKey: template.id + "@" + template.version, current, span: trace.span });

  const projection = useMemo(() => anchor ? focusedRoute(template, anchor, trace, collapsedGroups, scope, branches, space) : null,
    [anchor, template, trace, collapsedGroups, scope, branches, space]);
  const visibleNodes = useMemo(() => nodes.map(node => {
    const groupDirection = projection && node.parentId && trace.nodes.get(node.parentId);
    const container = node.data.isGroup && !node.data.collapsed && !trace.nodes.has(node.id);
    const child = node.parentId && selectedIds.includes(node.parentId);
    const className = groupDirection ? "flow-" + groupDirection : container || child ? "" : relationClass(trace, node.id, selectedIds);
    if (!projection) return { ...node, className };
    const box = projection.boxes.get(node.id);
    if (!box) return { ...node, hidden: true };
    // Keep the original coordinates available to undo/redo snapshots.
    return { ...node, className, draggable: false, position: { x: box.x, y: box.y },
      width: box.width, height: box.height, style: { width: box.width, height: box.height },
      data: { ...node.data, branches: projection.controls.get(node.id), onBranch, boardPosition: node.position, visibleCount: projection.counts.get(node.id) } };
  }), [nodes, projection, trace, selectedIds, onBranch]);

  const { paths, links } = useMemo(() => {
    const visible = visibleNodes.filter(node => !node.hidden);
    const scopes = new Map<string | undefined, Map<string, Box>>();
    for (const node of visible) {
      const parent = visible.find(item => item.id === node.parentId);
      if (!scopes.has(node.parentId)) scopes.set(node.parentId, new Map());
      scopes.get(node.parentId)!.set(node.id, { width: node.width!, height: node.height!,
        x: node.position.x + (parent?.position.x ?? 0), y: node.position.y + (parent?.position.y ?? 0) });
    }
    const links = routeLinks(projection?.edges ?? template.edges);
    const paths = new Map([...scopes.values()].flatMap(scope => [...routeWires(scope, links, projection?.controls)]));
    return { paths, links: links.filter(link => paths.has(link.id)) };
  }, [template.edges, projection, visibleNodes]);
  const labels = new Map(nodes.map(node => [node.id, node.data.label]));
  const edges: Edge[] = links.map(link => {
    const selected = selectedEdges.includes(link.id);
    const skipped = nodes.some(node => (node.id === link.source || node.id === link.target) && node.data.inactive);
    const emphasis = wireEmphasis(trace, link.id, !projection && selectedIds.length > 0, false, skipped, selected);
    return { ...link, ariaLabel: [labels.get(link.source), labels.get(link.target)].join(" → "), type: "board",
      ...emphasis, data: { points: paths.get(link.id) },
      markerEnd: { type: MarkerType.ArrowClosed, color: emphasis.style.stroke, width: 13, height: 13 },
      interactionWidth: 20, focusable: true, selected };
  });

  const connectionDetails = useEdgeInspector(edges, edge => ({
    title: "工序先后关系",
    source: nodes.find(node => node.id === edge.source)!.data.label,
    target: nodes.find(node => node.id === edge.target)!.data.label,
    remove: editable ? () => onDeleteEdge(edge.source, edge.target) : undefined,
  }), onInspect);
  return <div ref={containerRef} className="h-full w-full" onKeyDownCapture={event => {
    connectionDetails.onKey(event);
    const target = event.target as HTMLElement;
    if (event.key === "Enter" && target.matches(".react-flow__node") && target.dataset.id) {
      event.stopPropagation(); event.preventDefault(); onInspect(target.dataset.id);
    }
  }}><ReactFlow<StageNode> nodes={visibleNodes} edges={connectionDetails.displayedEdges} nodeTypes={nodeTypes} panActivationKeyCode="Space" edgeTypes={boardEdgeTypes}
    minZoom={.05} maxZoom={1.8} onInit={(instance) => { setFlow(instance); onFlow(instance); }} onNodesChange={(changes) => {
      if (paneFocusInProgress.current) changes = changes.filter((change) => change.type !== "select");
      // Dimension notifications run inside ResizeObserver. Commit them in the
      // next frame so measuring nodes cannot trigger another layout in its callback.
      const dimensions = changes.filter((change) => change.type === "dimensions");
      const immediate = changes.filter((change) => change.type !== "dimensions");
      if (immediate.length) setNodes((current) => applyNodeChanges(immediate, current));
      if (dimensions.length) requestAnimationFrame(() => setNodes((current) => applyNodeChanges(dimensions, current)));
      const selected = changes.filter((change) => change.type === "select");
      if (selected.length) {
        const ids = new Set(selection.current);
        for (const change of selected) if (change.selected) ids.add(change.id); else ids.delete(change.id);
        selection.current = [...ids]; onSelect(selection.current, edgeSelection.current);
      }
    }}
    onEdgesChange={(changes) => {
      if (paneFocusInProgress.current) changes = changes.filter((change) => change.type !== "select");
      const selected = changes.filter((change) => change.type === "select");
      if (selected.length) {
        const ids = new Set(edgeSelection.current);
        for (const change of selected) if (change.selected) ids.add(change.id); else ids.delete(change.id);
        edgeSelection.current = [...ids]; onSelect(selection.current, edgeSelection.current);
      }
    }}
    onConnect={onConnect} onEdgeClick={connectionDetails.onClick}
    onPaneClick={() => { paneFocusInProgress.current = true; queueMicrotask(() => { paneFocusInProgress.current = false; }); if (!focus?.active) onWorkspaceFocus(); }}
    onMoveStart={(event) => { connectionDetails.close(); if (event && !focus?.active) onWorkspaceFocus(); }}
    onNodeClick={(event, node) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) requestAnimationFrame(() => onInspect(node.id)); }}
    onNodeDoubleClick={(_, node) => onInspect(node.id)}
    onNodeDragStart={() => { if (editable) { pinLayout(); onDragStart(); } }}
    onNodeDragStop={(_, node) => {
      if (!editable) return;
      if (template.groups.some((group) => group.id === node.id)) { onDragEnd(); return; }
      const oldParent = nodes.find((item) => item.id === node.parentId);
      const center = { x: node.position.x + (oldParent?.position.x ?? 0) + node.width! / 2, y: node.position.y + (oldParent?.position.y ?? 0) + node.height! / 2 };
      const group = visibleNodes.find((item) => !item.hidden && item.data.isGroup && center.x > item.position.x && center.x < item.position.x + Number(item.style?.width)
        && center.y > item.position.y + 64 && center.y < item.position.y + Number(item.style?.height) - 30);
      const parent = group?.id ?? null;
      if (parent !== (node.parentId ?? null)) { dropPositions.current.delete(node.id); onMove(node.id, parent); }
      onDragEnd();
    }}
    onDragOver={(event) => { if (editable) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } }}
    onDrop={(event) => {
      if (!editable || !flow) return; event.preventDefault();
      const ref = event.dataTransfer.getData("application/knowledgeos-operation"); if (!ref) return;
      const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const group = visibleNodes.find((node) => !node.hidden && node.data.isGroup && point.x > node.position.x && point.x < node.position.x + Number(node.style?.width)
        && point.y > node.position.y + 64 && point.y < node.position.y + Number(node.style?.height) - 30);
      const id = onDropOperation(ref, group?.id ?? null);
      if (id) {
        pinLayout();
        dropPositions.current.set(id, { x: point.x - (group?.position.x ?? 0), y: point.y - (group?.position.y ?? 0) });
      }
    }}
    selectionOnDrag={false} panOnDrag={[0, 1]} panOnScroll selectionKeyCode="Shift" multiSelectionKeyCode={["Meta", "Control", "Shift"]}
    nodesConnectable={editable} deleteKeyCode={null}
    className="route-board" aria-label="工艺编排白板">
    <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--grid)" />
    <BoardNavigator focus={focus} onAlign={editable ? moves => {
      pinLayout(); onBeforeAlign?.();
      setNodes(current => current.map(node => {
        const position = moves.get(node.id);
        return position ? { ...node, position } : node;
      }));
    } : undefined} />
    <Controls showInteractive={false} showFitView={false} position="bottom-left">
      <ControlButton className="react-flow__controls-fitview" aria-label="适应白板" title="显示全部工序与连线" onClick={fitBoard}><Focus /></ControlButton>
    </Controls>
  </ReactFlow>{connectionDetails.panel}</div>;
}
