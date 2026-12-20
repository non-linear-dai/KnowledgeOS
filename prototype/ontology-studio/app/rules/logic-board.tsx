"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Background, BackgroundVariant, ControlButton, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useStore, useUpdateNodeInternals, type Connection, type Edge, type Node, type NodeProps, type NodeChange, type ReactFlowInstance } from "@xyflow/react";
import { Box, Calculator, CheckCircle2, ChevronRight, Focus, GitBranch, GripVertical, LayoutGrid, Minus, Plus, Table2, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { OntologyDefinition } from "../studio-data";
import { arrangeDecision, focusBranches, focusOrigin, relationClass, traceConnections, wireEmphasis } from "../board-layout";
import { routeWires } from "../wire-routing";
import { selectionAfterChanges } from "../canvas-state";
import { useEdgeInspector } from "../edge-inspector";
import { BranchButtons, type BranchActions } from "../branch-buttons";
import { BoardNavigator } from "../board-navigator";
import { boardEdgeTypes } from "../board-edge";
import { CardJump, CardStepper, NeighborLinks, useBoardSpace, useBoardViewport } from "../board-navigation";
import { MeasurementBoundary } from "../measurement-boundary";
import { logicKindLabels, object, records, type LogicAsset, type LogicDocument, type LogicKind } from "./logic-api";
import { addGraphAsset, addScenarioField, assertPortCompatibility, assetLabel, bindGraph, businessSummary, completeScenario, definitionFor, deleteGraphNode, deleteScenarioField, fieldLabel, flattenValues, graphOrder, inputPorts, outputPorts, pathLabel, portUnit, sourceLabel, type Port } from "./logic-visual";
import { BusinessData, BusinessValues, valueHints } from "./business-values";
import { BusinessFormula, BusinessMetadata, BusinessRule, BusinessTable } from "./business-editor";
import { LogicToolHint } from "./logic-tool-hint";

type CardData = BranchActions & { level: number; label: string; kind: string; detail: string; inputs: Port[]; outputs: Port[]; editable: boolean; status?: "complete" | "check" };
type CardNode = Node<CardData, "business">;
const handleKey = (port: Port) => encodeURIComponent(JSON.stringify(port.path));
function StepIcon({ kind }: { kind: string }) {
  const Icon = kind === "input" ? Box : kind === "output" ? CheckCircle2
    : kind === "decision_table" ? Table2 : kind === "model" ? Calculator : GitBranch;
  return <Icon size={18} aria-hidden="true" />;
}

function Card({ id, data, selected }: NodeProps<CardNode>) {
  return <><article className="logic-board-card" data-kind={data.kind} data-selected={selected} data-title={data.label} data-status={data.status} data-testid={`logic-card-${id}`}>
  <div className="logic-board-card-title" title={data.detail}>
    <span><StepIcon kind={data.kind} /></span>
    <div>
      <small>{data.kind === "input" ? "业务输入" : data.kind === "output" ? "业务输出" : logicKindLabels[data.kind as LogicKind]}</small>
      <strong>{data.label}</strong>
    </div>
    <GripVertical className="logic-card-grip" size={14} />
  </div>
  <p>{data.detail}</p>
  {data.inputs.length > 0 && <div className="logic-port-heading">输入 <span>{data.inputs.length}</span></div>}
  {data.inputs.map(port => <div className="logic-board-port logic-board-target" key={port.key}><Handle id={port.key} type="target" position={Position.Left} isConnectable={data.editable} aria-label={`${data.label}的${port.label}输入`} /><span>{port.label}</span>{port.unit && <small>{portUnit(port.unit)}</small>}</div>)}
  {data.outputs.length > 0 && <div className="logic-port-heading">输出 <span>{data.outputs.length}</span></div>}
  {data.outputs.map(port => <div className="logic-board-port logic-board-source" key={port.key}><span>{port.label}</span>{port.unit && <small>{portUnit(port.unit)}</small>}<Handle id={handleKey(port)} type="source" position={Position.Right} isConnectable={data.editable} aria-label={`${data.label}的${port.label}输出`} /></div>)}
  {data.status && <div className="logic-board-node-status">{data.status === "complete" ? "✓ 本次试算已完成" : "请检查输入或判断条件"}</div>}
</article>{data.branches && <BranchButtons label={data.label} branches={data.branches} onBranch={data.onBranch} />}</>; }
const nodeTypes = { business: Card };
const boardLayouts = new Map<string, Record<string, { x: number; y: number }>>();

export function LogicBoard(props: { boardId: string; kind: LogicKind; value: LogicDocument; assets: LogicAsset[]; definitions: OntologyDefinition[]; editable: boolean; onChange: (value: LogicDocument) => void; scenario: Record<string, unknown>; onScenarioChange: (value: Record<string, unknown>) => void; result?: Record<string, unknown> | null }) { return <ReactFlowProvider><MeasurementBoundary><BoardContent {...props} /></MeasurementBoundary></ReactFlowProvider>; }

function BoardContent({ boardId, kind, value, assets, definitions, editable, onChange, scenario, onScenarioChange, result }: Parameters<typeof LogicBoard>[0]) {
  const dragStart = useRef<{ asset: LogicAsset; x: number; y: number; moved: boolean } | null>(null), lastDrop = useRef(0);
  const [inputName, setInputName] = useState(""), [inputType, setInputType] = useState("number"), [inputUnit, setInputUnit] = useState("");
  const [dragGhost, setDragGhost] = useState<{ label: string; x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null), [paletteOpen, setPaletteOpen] = useState(false), [search, setSearch] = useState(""), [message, setMessage] = useState("");
  const [flow, setFlow] = useState<ReactFlowInstance<CardNode> | null>(null);
  const [sizes, setSizes] = useState(new Map<string, { width: number; height: number }>());
  const [layoutRevision, setLayoutRevision] = useState(0);
  const paneClick = useRef(false);
  const [marked, setMarked] = useState<string[]>([]);
  const [hovered, setHovered] = useState<string | null>(null);
  const [positions, setPositions] = useState(() => boardLayouts.get(boardId) ?? {});
  useEffect(() => { boardLayouts.set(boardId, positions); }, [boardId, positions]);
  const container = useRef<HTMLDivElement>(null), graph = kind === "decision_model", logicNodes = useMemo(() => records(value.nodes), [value.nodes]);
  const hints = valueHints(kind, value, assets, definitions);
  const filledScenario = completeScenario(kind, value, assets, definitions, scenario);
  const scenePorts = flattenValues(filledScenario).slice(0, 60).map(port => ({ ...port, label: hints[port.path.join("/")]?.label ?? pathLabel(port.path, definitions), ...(hints[port.path.join("/")] ? { type: hints[port.path.join("/")].type === "number" && port.type === "scalar" ? "number" : port.type, unit: port.unit ?? hints[port.path.join("/")].unit } : {}) }));
  const sceneSignature = JSON.stringify(scenePorts);
  const title = (node: Record<string, unknown>) => String(node.label ?? (assets.find(asset => asset.ref === node.ref) ? assetLabel(assets.find(asset => asset.ref === node.ref)!) : fieldLabel(String(node.id), definitions)));
  const nodePorts = (node: Record<string, unknown>) => inputPorts(node.kind as LogicKind, definitionFor(node, assets), object(node.bindings), definitions);
  const resultLabels = object(value.output_labels);
  const valueSignature = JSON.stringify(value), assetsSignature = JSON.stringify(assets), resultSignature = JSON.stringify(result?.nodes);
  const baseNodes = useMemo((): CardNode[] => {
    if (!graph) return [
      { id: "$input", type: "business" as const, position: { x: 0, y: 0 }, data: { level: 0, label: "输入条件", kind: "input", detail: "点击查看或维护参与判断的业务字段", inputs: [], outputs: [{ key: "input", path: [], label: `${records(value.inputs).length} 项业务字段`, type: "object" }], editable: false } },
      { id: "$logic", type: "business" as const, position: { x: 0, y: 0 }, data: { level: 1, label: kind === "decision_table" ? "条件与结果" : kind === "model" ? "计算方式" : "判断条件", kind, detail: businessSummary(kind, value), inputs: [{ key: "input", path: [], label: "读取业务输入", type: "object" }], outputs: [{ key: "result", path: [], label: "得出结果", type: "object" }], editable: false } },
      { id: "$output", type: "business" as const, position: { x: 0, y: 0 }, data: { level: 2, label: "输出结果", kind: "output", detail: kind === "decision_table" ? records(value.outputs).map(column => fieldLabel(String(column.id), definitions, column.label)).join("、") : kind === "model" ? `结果单位：${value.output_unit}` : kind === "business_rule" ? "合格候选与逐项解释" : "合法 / 不合法 / 信息不足", inputs: [{ key: "result", path: [], label: "业务结论", type: "object" }], outputs: [], editable: false } },
    ];
    let order: string[]; try { order = graphOrder(value); } catch { order = logicNodes.map(node => String(node.id)); }
    const levels: Record<string, number> = {};
    for (const id of order) { const node = logicNodes.find(node => node.id === id)!; levels[id] = 1 + Math.max(0, ...Object.values(object(node.bindings)).map(object).filter(binding => binding.source === "node").map(binding => levels[String(binding.node)] ?? 0)); }
    const maximum = Math.max(0, ...Object.values(levels));
    return [
      { id: "$input", type: "business" as const, position: { x: 0, y: 0 }, data: { level: 0, label: "场景输入", kind: "input", detail: "在此填写试算条件", inputs: [], outputs: scenePorts, editable } },
      ...order.map(id => { const node = logicNodes.find(node => node.id === id)!, definition = definitionFor(node, assets), level = levels[id];
        const outcome = object(object(result?.nodes)[id]); return { id, type: "business" as const, position: { x: 0, y: 0 }, data: { level, label: title(node), kind: String(node.kind), detail: businessSummary(node.kind as LogicKind, definition), inputs: nodePorts(node), outputs: outputPorts(node.kind as LogicKind, definition, definitions), editable, status: outcome.status ? outcome.status === "complete" ? "complete" as const : "check" as const : undefined } }; }),
      { id: "$output", type: "business" as const, position: { x: 0, y: 0 }, data: { level: maximum + 1, label: "最终结果", kind: "output", detail: "汇总各步骤的业务结果", inputs: Object.keys(object(value.outputs)).map(key => ({ key, path: [], label: fieldLabel(key, definitions, resultLabels[key]), type: "any" })), outputs: [], editable } },
    ];
  // Port metadata is deliberately independent of the entered values, so typing does not reset the view.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, valueSignature, assetsSignature, sceneSignature, editable, resultSignature]);
  const links = useMemo((): Edge[] => !graph ? [{ id: "input", source: "$input", target: "$logic", sourceHandle: handleKey(baseNodes[0].data.outputs[0]), targetHandle: "input", markerEnd: { type: MarkerType.ArrowClosed } }, { id: "output", source: "$logic", target: "$output", sourceHandle: handleKey(baseNodes[1].data.outputs[0]), targetHandle: "result", markerEnd: { type: MarkerType.ArrowClosed } }] : [
    ...logicNodes.flatMap(node => Object.entries(object(node.bindings)).filter(([, binding]) => ["facts", "node"].includes(String(object(binding).source))).map(([key, raw]) => { const binding = object(raw); return { id: `in:${node.id}:${key}`, source: binding.source === "facts" ? "$input" : String(binding.node), target: String(node.id), sourceHandle: encodeURIComponent(JSON.stringify(binding.path ?? [])), targetHandle: key, markerEnd: { type: MarkerType.ArrowClosed }, data: { target: String(node.id), key } }; })),
    ...Object.entries(object(value.outputs)).filter(([, binding]) => ["facts", "node"].includes(String(object(binding).source))).map(([key, raw]) => { const binding = object(raw); return { id: `out:${key}`, source: binding.source === "facts" ? "$input" : String(binding.node), target: "$output", sourceHandle: encodeURIComponent(JSON.stringify(binding.path ?? [])), targetHandle: key, markerEnd: { type: MarkerType.ArrowClosed }, data: { target: "$output", key } }; }),
  ], [baseNodes, graph, logicNodes, value.outputs]);
  const trace = useMemo(() => traceConnections(links, marked), [links, marked]);
  const layers = useMemo(() => baseNodes.map(({ id, data }) => ({
    id, level: data.level, parents: links.filter(link => link.target === id).map(link => link.source),
    inputs: data.inputs.flatMap(input => links.filter(link => link.target === id && link.targetHandle === input.key).map(link => link.source)),
    outputs: data.outputs.flatMap(output => links.filter(link => link.source === id && link.sourceHandle === handleKey(output)).map(link => link.target)),
    width: sizes.get(id)?.width ?? 240,
    height: sizes.get(id)?.height ?? 140 + (data.inputs.length + data.outputs.length) * 34,
  })), [baseNodes, links, sizes]);
  const space = useBoardSpace();
  const automatic = useMemo(() => arrangeDecision(layers, space), [layers, space]);
  function changeNodes(changes: NodeChange<CardNode>[]) {
    if (!paneClick.current && changes.some(change => change.type === "select")) {
      setMarked(current => selectionAfterChanges(current, changes));
      // Keep the inspector's space reserved between pointer-down and click.
      const next = selectionAfterChanges(marked, changes);
      setSelected(graph && selected && next.length === 1 ? next[0] : null);
    }
    const dimensions = changes.filter(change => change.type === "dimensions");
    const moves = changes.filter(change => change.type === "position");
    if (dimensions.length) setSizes(current => {
      const next = new Map(current);
      for (const change of dimensions) if (change.dimensions) next.set(change.id, change.dimensions);
      return next;
    });
    if (moves.length) setPositions(current => {
      const next = { ...Object.fromEntries(automatic), ...current };
      for (const change of moves) if (change.position) next[change.id] = change.position;
      return next;
    });
  }
  const cards = baseNodes.map(node => ({ ...node, selected: marked.includes(node.id), className: relationClass(trace, node.id, marked), measured: sizes.get(node.id),
    ariaLabel: node.data.label, position: positions[node.id] ?? automatic.get(node.id)! }));
  const steps = cards.map(node => ({ id: node.id, label: node.data.label }));
  const index = steps.findIndex(step => step.id === selected);
  const clearSelection = () => { setSelected(null); setMarked([]); };
  const inspect = (id: string) => {
    setMarked([id]);
    setSelected(id); setPaletteOpen(false); setHovered(null);
    container.current?.querySelector(".business-board-inspector")?.scrollTo(0, 0);
  };
  const canvas = useRef<HTMLDivElement>(null);
  const structure = JSON.stringify(layers.map(({ id, level, parents, height }) => [id, level, parents, height]));
  const measurePorts = useUpdateNodeInternals();
  const portSignature = JSON.stringify(baseNodes.map(({ id, data }) =>
    [id, data.inputs.map(input => input.key), data.outputs.map(handleKey)]));
  const ready = cards.every(node => node.measured?.height);
  const current = graph && marked.length === 1 && cards.some(node => node.id === marked[0]) ? marked[0] : null;
  const { fitBoard, focus, anchor, scope, branches, onBranch } = useBoardViewport(flow, canvas, [structure, portSignature, layoutRevision].join("|"),
    { selection: selected ? [selected] : [], inspecting: !!selected, ready, boardKey: boardId, current, span: trace.span });
  const mask = useMemo(() => anchor ? focusBranches(anchor, trace, links, [], scope, branches) : null, [anchor, trace, links, scope, branches]);
  const visibleLinks = useMemo(() => mask ? links.filter(link => mask.edges.has(link.id)) : links, [mask, links]);
  // Project a compact layout without recording it in manual board positions.
  const compact = useMemo(() => {
    if (!mask || !anchor) return null;
    // Closing a branch must not unwrap the surviving columns and push
    // their end cards off-screen. Repack only for a new scope or expansion.
    const frame = branches.size
      ? focusBranches(anchor, trace, links, [], scope, new Map([...branches].filter(([, open]) => open)))
      : mask;
    const visible = layers.filter(layer => frame.nodes.has(layer.id)).map(layer => ({
      ...layer, parents: links.filter(link => frame.edges.has(link.id) && link.target === layer.id).map(link => link.source),
    }));
    const layout = arrangeDecision(visible, space, true);
    const origin = focusOrigin({ ...visible.find(item => item.id === anchor)!, ...layout.get(anchor)! });
    for (const [id, point] of layout) {
      if (!mask.nodes.has(id)) layout.delete(id);
      else { point.x -= origin.x; point.y -= origin.y; }
    }
    return layout;
  }, [layers, mask, links, anchor, space, branches, scope, trace]);
  const nodes = compact ? cards.map(node => ({ ...node, hidden: !compact.has(node.id),
    data: { ...node.data, branches: mask?.controls.get(node.id), onBranch },
    position: compact.get(node.id) ?? node.position })) : cards;
  const bounds = useMemo(() => new Map(layers.filter(layer => !compact || compact.has(layer.id)).map(layer =>
    [layer.id, { ...layer, ...(compact?.get(layer.id) ?? positions[layer.id] ?? automatic.get(layer.id)!) }])),
  [layers, positions, automatic, compact]);
  useEffect(() => {
    // Port identities can change without resizing their card. Measure again
    // after the controlled nodes have committed their dimensions.
    if (flow && ready) measurePorts(flow.getNodes().map(node => node.id));
  }, [flow, ready, measurePorts, portSignature]);
  // The store measures each handle relative to its card, independent of zoom.
  const ports = useStore(state => state.nodes.map(node => ({ id: node.id, bounds: state.nodeLookup.get(node.id)?.internals.handleBounds })),
    (a, b) => a.length === b.length && a.every((item, i) => item.id === b[i].id && item.bounds === b[i].bounds));
  const paths = useMemo(() => {
    const portMap = new Map(ports.map(port => [port.id, port.bounds]));
    function portY(id: string, side: "source" | "target", handle?: string | null) {
      const port = portMap.get(id)?.[side]?.find(item => item.id === handle);
      const box = bounds.get(id);
      return port && box ? box.y + port.y + port.height / 2 : undefined;
    }
    return routeWires(bounds, visibleLinks.map(link => ({
      ...link, sourceY: portY(link.source, "source", link.sourceHandle), targetY: portY(link.target, "target", link.targetHandle),
    })), mask?.controls);
  }, [bounds, visibleLinks, ports, mask]);
  const labels = new Map(nodes.map(node => [node.id, node.data.label]));
  const needsCheck = new Set(nodes.filter(node => node.data.status === "check").map(node => node.id));
  const edges: Edge[] = visibleLinks.map(link => {
    const warning = needsCheck.has(link.source);
    const emphasis = wireEmphasis(trace, link.id, marked.length > 0, warning);
    if (!marked.length && hovered && (link.source === hovered || link.target === hovered) && !warning) {
      emphasis.style.stroke = "var(--brand-blue)";
      emphasis.style.strokeWidth = 2;
    }
    return { ...link, ariaLabel: [labels.get(link.source), labels.get(link.target)].join(" → "), type: "board",
      ...emphasis, data: { ...link.data, points: paths.get(link.id) },
      markerEnd: { type: MarkerType.ArrowClosed, color: emphasis.style.stroke, width: 13, height: 13 } };
  });
  const commit = (action: () => LogicDocument) => { if (!editable) return; try { onChange(action()); setMessage(""); } catch (error) { setMessage(error instanceof Error ? error.message : "请检查连接"); } };
  function connect(connection: Connection) {
    if (!graph || !editable || !connection.sourceHandle || !connection.targetHandle) return;
    const source = nodes.find(node => node.id === connection.source)?.data.outputs.find(port => handleKey(port) === connection.sourceHandle), target = nodes.find(node => node.id === connection.target)?.data.inputs.find(port => port.key === connection.targetHandle);
    if (!source || !target || connection.target === "$input") return;
    commit(() => { assertPortCompatibility(source, target, definitions); return bindGraph(value, connection.target!, connection.targetHandle!, { source: connection.source === "$input" ? "facts" : "node", ...(connection.source === "$input" ? {} : { node: connection.source }), path: source.path }); });
  }
  function addAsset(asset: LogicAsset, position?: { x: number; y: number }) { commit(() => { const next = addGraphAsset(value, asset); const added = records(next.nodes).at(-1); if (position && added) setPositions(current => ({ ...current, [String(added.id)]: position })); return next; }); setPaletteOpen(false); }
  const selectedNode = logicNodes.find(node => node.id === selected), selectedAsset = selectedNode ? assets.find(asset => asset.ref === selectedNode.ref) : undefined;
  const sources = [...scenePorts.map(port => ({ id: `facts:${handleKey(port)}`, port, binding: { source: "facts", path: port.path }, label: `场景输入 · ${port.label}` })), ...logicNodes.filter(node => node.id !== selected).flatMap(node => outputPorts(node.kind as LogicKind, definitionFor(node, assets), definitions).map(port => ({ id: `${node.id}:${handleKey(port)}`, port, binding: { source: "node", node: String(node.id), path: port.path }, label: `${title(node)} · ${port.label}${port.unit ? `（${portUnit(port.unit)}）` : ""}` })))];
  const mapping = (target: string, key: string, binding: unknown, label: string, port: Port) => {
    const current = object(binding), encoded = current.source === "facts" ? `facts:${encodeURIComponent(JSON.stringify(current.path ?? []))}` : current.source === "node" ? `${current.node}:${encodeURIComponent(JSON.stringify(current.path ?? []))}` : current.source === "literal" ? "$literal" : "";
    if (!editable) {
      const from = current.source === "facts" ? "$input" : current.source === "node" ? String(current.node) : null;
      const caption = sources.find(source => source.id === encoded)?.label ?? (encoded ? sourceLabel(binding, value, assets) : "尚未指定来源");
      return <div key={key}>
        <dt>{label}{port.unit && <small>{portUnit(port.unit)}</small>}</dt>
        <dd>{current.source === "literal" ? <BusinessData value={current.value} label="固定值" definitions={definitions} />
          : from && labels.has(from) ? <button type="button" onClick={() => inspect(from)} aria-label={`查看来源节点，${caption}`}>
            {caption}<ChevronRight size={15} aria-hidden="true" />
          </button> : caption}</dd>
      </div>;
    }
    return <div className="business-binding" key={key}><label className="business-value-field"><span>{label}{port.unit ? `（${portUnit(port.unit)}）` : ""}</span><select aria-label={`${label}数据来源`} value={encoded} onChange={event => { if (!event.target.value) commit(() => bindGraph(value, target, key)); else if (event.target.value === "$literal") commit(() => bindGraph(value, target, key, { source: "literal", value: port.type === "object" ? {} : port.type === "list" ? [] : "" })); else { const source = sources.find(source => source.id === event.target.value); if (source) commit(() => { assertPortCompatibility(source.port, port, definitions); return bindGraph(value, target, key, source.binding); }); } }}><option value="">请选择来源或拖动连线</option><option value="$literal">填写固定业务值</option>{sources.map(source => <option key={source.id} value={source.id}>{source.label}</option>)}{encoded && !sources.some(source => source.id === encoded) && encoded !== "$literal" && <option value={encoded}>{sourceLabel(binding, value, assets)}</option>}</select></label>{current.source === "literal" && <BusinessValues value={current.value} label={`${label}固定值`} definitions={definitions} onChange={next => commit(() => bindGraph(value, target, key, { source: "literal", value: next }))} allowStructure />}</div>;
  };
  const selectedStep = (selectedNode || selected === "$output") && !editable && graph ? cards.find(card => card.id === selected)?.data : undefined;
  const stepVersion = selectedNode && (selectedAsset?.version ?? definitionFor(selectedNode, assets).version);
  const connectionDetails = useEdgeInspector(edges, edge => {
    const from = nodes.find(node => node.id === edge.source)?.data;
    const to = nodes.find(node => node.id === edge.target)?.data;
    const key = edge.targetHandle;
    const output = from?.outputs.find(port => handleKey(port) === edge.sourceHandle);
    const input = to?.inputs.find(port => port.key === edge.targetHandle);
    return {
      title: "数据流向",
      source: [from?.label, output?.label].filter(Boolean).join(" · "),
      target: [to?.label, input?.label].filter(Boolean).join(" · "),
      remove: graph && editable && key ? () => commit(() => bindGraph(value, edge.target, key)) : undefined,
    };
  }, inspect);
  return <div className="business-board" ref={container} onKeyDownCapture={event => {
    connectionDetails.onKey(event);
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
    if (event.key === "Escape" && (marked.length || paletteOpen)) {
      event.stopPropagation(); setPaletteOpen(false); clearSelection();
    } else if (event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key)) {
      const next = steps[index + (event.key === "ArrowUp" ? -1 : 1)];
      if (next) { event.preventDefault(); event.stopPropagation(); inspect(next.id); }
    } else if (event.key === "Enter" && target.matches(".react-flow__node") && target.dataset.id) {
      event.stopPropagation(); event.preventDefault(); inspect(target.dataset.id);
    }
  }}>
    {!paletteOpen && (!graph || logicNodes.length > 0) &&
      <CardJump items={steps} current={selected ?? ""} onPick={inspect} label="节点" />}
    <div className="business-board-toolbar" role="toolbar" aria-label="白板编排工具"><div>{graph && <LogicToolHint side="top" label={editable ? "添加已发布的业务逻辑" : "创建新版本后可添加逻辑"} disabled={!editable}><Button size="sm" variant="outline" disabled={!editable} onClick={() => { setPaletteOpen(!paletteOpen); clearSelection(); }}><Plus />添加逻辑</Button></LogicToolHint>}<LogicToolHint side="top" label="整理节点并适应白板"><Button size="sm" variant="ghost" onClick={() => { setPositions({}); setLayoutRevision(n => n + 1); }}><LayoutGrid />整理视图</Button></LogicToolHint></div></div>
    {message && <div className="business-board-message" role="alert">{message}<button aria-label="关闭连接提示" onClick={() => setMessage("")}><X size={14} /></button></div>}
    <div ref={canvas} className="business-board-canvas"><ReactFlow<CardNode> nodes={nodes} edges={connectionDetails.displayedEdges} nodeTypes={nodeTypes} panActivationKeyCode="Space" edgeTypes={boardEdgeTypes} onInit={setFlow} minZoom={.05} maxZoom={1.8} nodesDraggable={!compact} nodesConnectable={graph && editable} elementsSelectable deleteKeyCode={null} onNodesChange={changeNodes} selectionKeyCode="Shift" multiSelectionKeyCode={["Meta", "Control", "Shift"]}
      onNodeClick={(event, node) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) inspect(node.id); }}
      onNodeMouseEnter={(_, node) => setHovered(node.id)} onNodeMouseLeave={() => setHovered(null)} onPaneClick={() => {
        if (focus?.active) {
          paneClick.current = true;
          queueMicrotask(() => { paneClick.current = false; });
        } else clearSelection();
        setPaletteOpen(false);
      }} onConnect={connect} onEdgeClick={connectionDetails.onClick} onMoveStart={connectionDetails.close} onDragOver={event => { if (graph && editable) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } }} onDrop={event => { if (!flow || !graph || !editable) return; event.preventDefault(); const ref = event.dataTransfer.getData("application/x-knowledgeos-logic"); const asset = assets.find(asset => asset.ref === ref); if (asset) addAsset(asset, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })); }} aria-label="规则与决策白板"><Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--grid)" /><BoardNavigator focus={focus} onAlign={moves => setPositions(current => ({ ...Object.fromEntries(automatic), ...current, ...Object.fromEntries(moves) }))} /><Controls position="bottom-left" showZoom={false} showFitView={false} showInteractive={false}><LogicToolHint label="放大白板"><ControlButton aria-label="放大白板" onClick={() => void flow?.zoomIn()}><Plus /></ControlButton></LogicToolHint><LogicToolHint label="缩小白板"><ControlButton aria-label="缩小白板" onClick={() => void flow?.zoomOut()}><Minus /></ControlButton></LogicToolHint><LogicToolHint label="适应白板"><ControlButton aria-label="适应白板" onClick={fitBoard}><Focus /></ControlButton></LogicToolHint></Controls></ReactFlow>{connectionDetails.panel}{!graph && <div className="business-board-bottom-note">选择卡片查看详情，按 Alt + ↑ / ↓ 切换节点。</div>}{graph && !logicNodes.length && <div className="business-board-empty"><GitBranch size={26} /><h3>从一个已发布的逻辑开始</h3><p>添加决策表、匹配规则、约束或计算，再连接它们的输入与输出。</p><Button size="sm" disabled={!editable} onClick={() => setPaletteOpen(true)}><Plus />选择可用逻辑</Button></div>}</div>
    {dragGhost && <div className="business-drag-ghost" style={{ left: dragGhost.x + 12, top: dragGhost.y + 12 }}><GitBranch size={16} />{dragGhost.label}</div>}
    {paletteOpen && <aside className="business-board-inspector" aria-label="可用业务逻辑"><header><div><strong>可用业务逻辑</strong><p>拖到白板，或点击添加</p></div><Button size="icon-sm" variant="ghost" aria-label="关闭逻辑库" onClick={() => setPaletteOpen(false)}><X /></Button></header><Input aria-label="搜索可用业务逻辑" placeholder="搜索业务名称…" value={search} onChange={event => setSearch(event.target.value)} /><div className="business-palette">{assets.filter(asset => asset.lifecycle === "active" && asset.kind !== "decision_model" && !asset.definition.governed_only && `${asset.label} ${assetLabel(asset)}`.toLowerCase().includes(search.toLowerCase())).map(asset => <button key={asset.ref} draggable={false} onPointerDown={event => { if (!editable) return; event.currentTarget.setPointerCapture(event.pointerId); dragStart.current = { asset, x: event.clientX, y: event.clientY, moved: false }; }} onPointerMove={event => { const current = dragStart.current; if (!current) return; if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > 7) { current.moved = true; setDragGhost({ label: assetLabel(current.asset), x: event.clientX, y: event.clientY }); } }} onPointerUp={event => { const current = dragStart.current; dragStart.current = null; setDragGhost(null); if (current?.moved) { lastDrop.current = performance.now(); const target = document.elementFromPoint(event.clientX, event.clientY), rect = container.current?.getBoundingClientRect(); if (flow && rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom && !target?.closest(".business-board-inspector")) addAsset(current.asset, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })); } }} onPointerCancel={() => { dragStart.current = null; setDragGhost(null); }} onClick={() => { if (performance.now() - lastDrop.current > 350) addAsset(asset); }}><span>{logicKindLabels[asset.kind]} · 版本 {asset.version}</span><strong>{assetLabel(asset)}</strong><small>{businessSummary(asset.kind, asset.definition)}</small><Plus size={15} /></button>)}</div></aside>}
    {selected && !paletteOpen && <aside className="business-board-inspector" data-wide={!graph && kind === "decision_table" && selected === "$logic"} aria-label="节点编制面板"><header>
      <CardStepper label="节点" index={index} items={steps} onPick={inspect} />
      <div className="step-identity">
        {selectedStep && <span><StepIcon kind={selectedStep.kind} /></span>}
        <strong>{selected === "$input" ? "输入条件" : selected === "$output" ? "输出结果" : graph && selectedNode ? title(selectedNode) : "规则编制"}</strong>
        <p>{selectedStep ? [selected === "$output" ? "业务输出" : logicKindLabels[selectedStep.kind as LogicKind], stepVersion && `v${stepVersion}`, "只读"].filter(Boolean).join(" · ")
          : editable ? "修改保留在当前草稿，验证后提交审核" : "当前为已登记版本，创建新版本后可修改"}</p>
      </div><Button size="icon-sm" variant="ghost" aria-label="关闭节点编制面板" onClick={clearSelection}><X /></Button></header>
      <NeighborLinks neighbors={trace.neighbors} labels={labels} onPick={inspect} />
      {selectedStep ? <div className="step-summary">
        {selectedAsset && assetLabel(selectedAsset) !== selectedStep.label && <p>使用逻辑 · {assetLabel(selectedAsset)}</p>}
        <section>
          <h3>{selected === "$output" ? "结果来源" : "输入来源"}</h3>
          {selectedStep.inputs.length ? <dl>{selectedStep.inputs.map(port =>
            mapping(String(selected), port.key, object(selected === "$output" ? value.outputs : selectedNode?.bindings)[port.key], port.label, port))}</dl> : <p>无输入项</p>}
        </section>
        {selected === "$output" ? result?.output != null && <section>
          <h3>试算结果</h3>
          <BusinessData value={result.output} definitions={definitions} labels={resultLabels as Record<string, string>} />
        </section> : <section>
          <h3>{selectedStep.kind === "model" ? "计算方式" : "逻辑说明"}</h3>
          <p>{selectedStep.detail}</p>
        </section>}
        {selectedStep.outputs.length > 0 && <section>
          <h3>输出</h3>
          {selectedStep.outputs.map(port => <p key={port.key}>{port.label}{port.unit && <small>{portUnit(port.unit)}</small>}</p>)}
        </section>}
      </div> : graph && selected === "$input" ? <><p className="logic-note">这里填写场景试算参数。企业事实仍通过权威来源维护。</p><BusinessValues value={filledScenario} label="场景输入" onChange={next => onScenarioChange(object(next))} definitions={definitions} hints={hints} />{editable && <section className="business-editor-section"><h3>添加场景输入字段</h3><label className="business-value-field"><span>业务名称</span><Input aria-label="新增场景输入名称" value={inputName} onChange={event => setInputName(event.target.value)} placeholder="例如：第二道工序基准工时" /></label><label className="business-value-field"><span>值类型</span><select aria-label="新增场景输入类型" value={inputType} onChange={event => setInputType(event.target.value)}><option value="number">数值</option><option value="string">文本</option><option value="boolean">是否</option><option value="date">日期</option></select></label>{inputType === "number" && <label className="business-value-field"><span>单位</span><select aria-label="新增场景输入单位" value={inputUnit} onChange={event => setInputUnit(event.target.value)}><option value="">不带物理单位</option>{definitions.filter(item => item.kind === "unit").map(item => <option key={item.id} value={item.id.replace(/^unit:/, "")}>{item.label}</option>)}</select></label>}<Button size="sm" variant="outline" disabled={!inputName.trim()} onClick={() => { commit(() => addScenarioField(value, inputName, inputType, inputUnit)); setInputName(""); }}><Plus />添加输入字段</Button>{records(value.input_fields).map(field => <div className="business-input-setting" key={String(field.id)}><span>{String(field.label)}</span><Button size="icon-sm" variant="ghost" aria-label={`删除输入${field.label}`} onClick={() => { commit(() => { const next = deleteScenarioField(value, String(field.id)); const nextScenario = { ...scenario }; delete nextScenario[String(field.id)]; onScenarioChange(nextScenario); return next; }); }}><Trash2 /></Button></div>)}</section>}</> : <fieldset key={selected} disabled={!editable} className="business-inspector-fields">
      {!graph ? <><details className="business-metadata-fold"><summary>名称与业务说明</summary><BusinessMetadata value={value} onChange={onChange} /></details>{kind === "decision_table" ? <BusinessTable value={value} definitions={definitions} onChange={onChange} section={selected === "$input" ? "input" : selected === "$output" ? "output" : "logic"} /> : kind === "model" ? <BusinessFormula value={value} definitions={definitions} onChange={onChange} /> : <BusinessRule kind={kind} value={value} definitions={definitions} onChange={onChange} />}</> : selected === "$output" ? <><p className="logic-note">给最终结果命名，并选择来自哪个业务步骤。</p>{Object.entries(object(value.outputs)).map(([key, binding]) => <section className="business-output-setting" key={key}><label className="business-value-field"><span>结果名称</span><Input aria-label={`${fieldLabel(key, definitions, resultLabels[key])}结果名称`} value={fieldLabel(key, definitions, resultLabels[key])} onChange={event => onChange({ ...value, output_labels: { ...resultLabels, [key]: event.target.value } })} /></label>{mapping("$output", key, binding, fieldLabel(key, definitions, resultLabels[key]), { key, path: [], label: key, type: "any" })}<Button size="sm" variant="ghost" onClick={() => commit(() => bindGraph(value, "$output", key))}><Trash2 />移除此结果</Button></section>)}<Button size="sm" variant="outline" onClick={() => { let number = 1; while (`result_${number}` in object(value.outputs)) number++; onChange({ ...value, outputs: { ...object(value.outputs), [`result_${number}`]: {} }, output_labels: { ...resultLabels, [`result_${number}`]: `业务结果${number}` } }); }}><Plus />添加最终结果</Button>{result?.output != null && <BusinessData value={result.output} definitions={definitions} labels={resultLabels as Record<string, string>} />}</> : selectedNode ? <><label className="business-value-field"><span>步骤名称</span><Input aria-label="步骤名称" value={title(selectedNode)} onChange={event => onChange({ ...value, nodes: logicNodes.map(node => node.id === selected ? { ...node, label: event.target.value } : node) })} /></label><p className="business-reference-name">{selectedAsset ? assetLabel(selectedAsset) : title(selectedNode)}</p><label className="business-value-field"><span>使用的逻辑版本</span><select aria-label="使用的逻辑版本" value={String(selectedNode.ref)} onChange={event => onChange({ ...value, nodes: logicNodes.map(node => node.id === selected ? { ...node, ref: event.target.value } : node) })}>{!selectedAsset && <option value={String(selectedNode.ref)}>已保存版本 {definitionFor(selectedNode, assets).version}</option>}{assets.filter(asset => asset.kind === selectedNode.kind && asset.id === definitionFor(selectedNode, assets).id && asset.lifecycle === "active").map(asset => <option key={asset.ref} value={asset.ref}>{assetLabel(asset)} · 版本 {asset.version}</option>)}</select></label><p className="logic-note">先选择数据来源，也可以关闭面板后从白板端口连线。</p>{nodePorts(selectedNode).map(port => mapping(String(selected), port.key, object(selected === "$output" ? value.outputs : selectedNode?.bindings)[port.key], port.label, port))}<Button size="sm" variant="ghost" onClick={() => { try { const next = deleteGraphNode(value, String(selected)); onChange(next); clearSelection(); setMessage(""); } catch (error) { setMessage(String((error as Error).message)); } }}><Trash2 />删除此步骤</Button></> : null}
      </fieldset>}
    </aside>}
  </div>;
}
