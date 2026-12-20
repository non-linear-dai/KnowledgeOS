"use client";

import { SemanticAssistant, type AssistantTab } from "./semantic-assistant";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { MeasurementBoundary } from "./measurement-boundary";
import { NavigationToggle } from "./workspace-navigation-context";
import { WorkspaceTitleBar, isAssistantShortcut } from "./workspace-title-bar";
import { PanelTabs } from "./assistant/assistant-panel";
import { useCallback, useEffect, useEffectEvent, useMemo, useReducer, useRef, useState } from "react";
import {
  BaseEdge,
  applyNodeChanges,
  Background,
  Controls,
  ViewportPortal,
  Handle,
  getSmoothStepPath,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react";
import {
  AlertTriangle,
  ArrowRight,
  Braces,
  Check,
  CircleHelp,
  Code2,
  FileCode2,
  GitCompareArrows,
  GripVertical,
  Focus,
  LayoutGrid,
  Link2,
  ListChecks,
  MousePointer2,
  MoreHorizontal,
  Network,
  PanelLeftClose,
  PanelRightClose,
  PencilLine,
  Plus,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Scan,
  SlidersHorizontal,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlink,
  Undo2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspaceSession } from "./workspace-session";
import { ToolHint } from "./tool-hint";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { conceptOptions, currencyOptions, dimensionOptions, modelUnitOptions, outputPredicateOptions, physicalUnitOptions, type RegistryOption } from "./registered-options";
import {
  authorityOptions,
  freshnessOptions,
  initialEdges,
  kindMeta,
  provenanceOptions,
  type ChangeOperation,
  type ChangeOperationType,
  type ConfigValue,
  type ConceptBinding,
  type DefinitionKind,
  type Lifecycle,
  type OntologyDefinition,
  type RelationEndpoint,
  type RelationMode,
} from "./studio-data";
import { ControlCenter } from "./control-center";
import { assetLabel } from "./rules/logic-visual";
import { BusinessEditor } from "./business-editor";
import { rebaseDraft } from "./draft-state";
import { useEdgeInspector } from "./edge-inspector";
import { BoardNavigator } from "./board-navigator";
import { CardStepper, useRevealCard } from "./board-navigation";
import { roundedWire, routeRelationshipWires } from "./wire-routing";
import { directRelationships, definitionCardSize as nodeSize, relationshipPorts, relationshipViewport, layoutRelatedNodes, registryEntryViewport, canvasViewportForNodes, focusedDefinitionEdges, focusedDefinitionIds, layoutFilteredNodes, layoutFocusedNodes, matchesDefinitionFilters, reconcileCanvasNodes, selectionAfterChanges, uniqueEdgesById } from "./canvas-state";
import { initialWorkspaceLayout, visibleWorkspacePanels, workspaceLayoutReducer } from "./workspace-layout";
import { whiteboardDefinitions, whiteboardKinds } from "./whiteboard-scope";
import { domainDefinitionIds, workDomainLabel, workDomains } from "./work-domains";
import {
  loadStudioSnapshot,
  proposeChangeSet,
  previewModel,
  loadModelHistory,
  type ModelRevision,
  ApiError,
  type ApiConnectionState,
  type StudioMetadata,
} from "./knowledgeos-api";

type StudioNodeData = {
  definition: OntologyDefinition;
  links: string[];
  onShowRelated: (id: string) => void;
  onManageBindings: (id: string) => void;
  onManageEndpoints: (id: string) => void;
};
type StudioNode = Node<StudioNodeData, "studio">;
type EdgeSide = "left" | "right" | "top" | "bottom";
type StudioEdgeData = {
  sourceSide: EdgeSide;
  targetSide: EdgeSide;
  sourceOffset: number;
  targetOffset: number;
  path?: string;
};
type StudioEdge = Edge<StudioEdgeData, "dependency">;
type ModelContextRegistration = {
  registerTool: (
    tool: {
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
      annotations?: Record<string, boolean>;
      execute: (input: Record<string, unknown>) => unknown;
    },
    options?: { signal?: AbortSignal },
  ) => Promise<void>;
};

const editableKinds: DefinitionKind[] = ["concept", "relation", "predicate", "model", "business_constraint", "business_rule"];
const allKinds = whiteboardKinds;
const columns: Record<DefinitionKind, number> = { schema: 30, domain: 30, concept: 360, relation: 690, predicate: 1020, model: 1350, business_constraint: 1680, business_rule: 2010, unit: 2340, currency: 2670, policy: 3000, connector: 3330 };
const nodeLayout = { top: 84, verticalGap: 52 };
const handlePosition: Record<EdgeSide, Position> = { left: Position.Left, right: Position.Right, top: Position.Top, bottom: Position.Bottom };
type NodePositions = Record<string, { x: number; y: number }>;

function relationModeLabel(mode?: RelationMode) {
  return ({ simple: "简单边", reifiable: "可实体化", reified: "必须实体化" } as const)[mode ?? "simple"];
}

const lifecycleNames = { draft: "草稿", active: "已启用", deprecated: "已弃用", merged: "已合并", retired: "已退役" };
const linkNames = { governed_by: "受策略治理", applies_to: "适用判断类型", domain_scope: "领域入口概念", relation_source: "关系起点", relation_target: "关系目标", reifies_as: "实体化为节点", reification_property: "实体关系判断", requires_model: "需要确定性模型", model_input: "公式输入", model_output: "公式输出", model_scope: "适用概念", uses_relation: "使用关系", prioritizes: "优先判断", maps_to: "映射为", conforms_to: "符合契约", business_scope: "适用概念", business_input: "使用判断事实" } as const;

function displayName(definition: OntologyDefinition) {
  const id = definition.id.replace(/^model:/, "");
  return definition.kind === "model" && definition.label === id ? assetLabel({ id, label: definition.label }) : definition.label;
}

function DefinitionNode({ data, selected }: NodeProps<StudioNode>) {
  const { definition, links, onShowRelated, onManageBindings, onManageEndpoints } = data;
  const meta = kindMeta[definition.kind];
  const summary = definition.kind === "concept" ? `${definition.bindings?.length ?? 0} 个判断类型`
    : definition.kind === "relation" ? `${relationModeLabel(definition.relationMode)} · ${definition.endpoints?.length ?? 0} 个方向`
    : `${definition.refs} 个引用`;
  return (
    <article className={cn("studio-node", selected && "studio-node-selected")} data-linked={links.length > 0} data-title={displayName(definition)} data-status={definition.lifecycle}
      style={{ "--kind-color": meta.color } as React.CSSProperties}>
      {(Object.keys(handlePosition) as EdgeSide[]).flatMap(side => [
        <Handle key={`target-${side}`} id={`target-${side}`} type="target" position={handlePosition[side]} className="!size-2 !border-0 !bg-transparent !opacity-0" />,
        <Handle key={`source-${side}`} id={`source-${side}`} type="source" position={handlePosition[side]} className="!size-2 !border-0 !bg-transparent !opacity-0" />,
      ])}
      <header><span>{meta.short}</span>{meta.label}
        <small data-status={definition.lifecycle}>{lifecycleNames[definition.lifecycle]}</small>
        <GripVertical size={15} aria-hidden="true" />
      </header>
      <h3 title={`${definition.label} · ${definition.id}`}>{displayName(definition)}</h3>
      <p title={definition.description}>{definition.description}</p>
      <footer>
        <span title={links.join(" · ") || summary}>{links.join(" · ") || summary}</span>
        <div className="card-actions nodrag" onClick={event => event.stopPropagation()}>
          {!definition.readOnly && definition.kind === "concept" && <button title="管理属性" aria-label={`管理 ${definition.label} 的属性`} onClick={() => onManageBindings(definition.id)}><ListChecks /></button>}
          {!definition.readOnly && definition.kind === "relation" && <button title="关系建模" aria-label={`管理 ${definition.label} 的关系方向`} onClick={() => onManageEndpoints(definition.id)}><Network /></button>}
          <button aria-label={`聚焦 ${definition.label} 的关联`} title="聚焦关联 · F" onClick={() => onShowRelated(definition.id)}><Focus />关联</button>
        </div>
      </footer>
    </article>
  );
}

const nodeTypes = { studio: DefinitionNode };

function definitionEdges(definitions: OntologyDefinition[], showReification: boolean): typeof initialEdges {
  const ids = new Set(definitions.map((item) => item.id));
  const bindingEdges = definitions
    .filter((item) => item.kind === "concept")
    .flatMap((concept) => (concept.bindings ?? [])
      .filter((binding) => ids.has(binding.predicateId))
      .map((binding) => ({
        id: `concept-binding-${concept.id}-${binding.predicateId}`,
        source: concept.id,
        target: binding.predicateId,
        relation: "applies_to" as const,
        editable: true,
      })));
  const relationEdges = definitions
    .filter((item) => item.kind === "relation")
    .flatMap((relation) => (relation.endpoints ?? []).flatMap((endpoint, index) => [
      {
        id: `relation-source-${relation.id}-${index}`,
        source: endpoint.sourceConceptId,
        target: relation.id,
        relation: "relation_source" as const,
        editable: true,
      },
      {
        id: `relation-target-${relation.id}-${index}`,
        source: relation.id,
        target: endpoint.targetConceptId,
        relation: "relation_target" as const,
        editable: true,
      },
    ]))
    .filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  const reificationEdges = showReification ? definitions
    .filter((item) => item.kind === "relation" && item.relationMode !== "simple" && item.reification)
    .flatMap((relation) => [
      {
        id: `reifies-as-${relation.id}`,
        source: relation.id,
        target: relation.reification!.nodeType,
        relation: "reifies_as" as const,
        editable: true,
      },
      ...(relation.reification?.properties ?? []).map((binding) => ({
        id: `reification-property-${relation.id}-${binding.predicateId}`,
        source: relation.id,
        target: binding.predicateId,
        relation: "reification_property" as const,
        editable: true,
      })),
    ])
    .filter((edge) => ids.has(edge.source) && ids.has(edge.target)) : [];
  const liveEdges: typeof initialEdges = [];
  const add = (source: string, target: string, relation: typeof initialEdges[number]["relation"]) => {
    if (ids.has(source) && ids.has(target)) liveEdges.push({ id: `${source}-${relation}-${target}`, source, target, relation, editable: false });
  };
  definitions.forEach((item) => {
    if (item.kind === "domain") {
      (item.conceptScopes ?? []).forEach((id) => add(item.id, id, "domain_scope"));
      asStringArray(item.config.required_models).forEach((id) => add(item.id, `model:${id}`, "requires_model"));
      const retrieval = asRecord(item.config.retrieval);
      asStringArray(retrieval.relation_types).forEach((id) => add(item.id, id, "uses_relation"));
      asStringArray(retrieval.predicate_priority).forEach((id) => add(item.id, id, "prioritizes"));
    }
    if (item.kind === "predicate") ["authority", "freshness", "provenance"].forEach((id) => add(item.id, `policy:${id}`, "governed_by"));
    if (item.kind === "model") {
      if (item.config.applies_to) add(item.id, String(item.config.applies_to), "model_scope");
      if (item.config.output_predicate) add(item.id, String(item.config.output_predicate), "model_output");
      (Array.isArray(item.config.inputs) ? item.config.inputs : []).forEach((input) => {
        const predicate = asRecord(input).predicate;
        if (predicate) add(item.id, String(predicate), "model_input");
      });
    }
    if (item.kind === "business_constraint" || item.kind === "business_rule") {
      const scope = asRecord(item.config.scope);
      if (scope.subject_concept) add(item.id, String(scope.subject_concept), "business_scope");
      if (scope.candidate_concept) add(item.id, String(scope.candidate_concept), "business_scope");
      for (const concept of Object.values(asRecord(scope.context_concepts))) if (concept) add(item.id, String(concept), "business_scope");
      if (scope.relation_type) add(item.id, String(scope.relation_type), "business_scope");
      (Array.isArray(item.config.inputs) ? item.config.inputs : []).forEach((input) => {
        const predicate = asRecord(input).predicate;
        if (predicate) add(item.id, String(predicate), "business_input");
      });
    }
    if (item.kind === "connector") {
      add(item.id, String(asRecord(item.config.node).type), "maps_to");
      [...Object.keys(asRecord(item.config.attrs)), ...Object.keys(asRecord(item.config.assertions))].forEach((id) => add(item.id, id, "maps_to"));
    }
  });
  return uniqueEdgesById([...liveEdges, ...bindingEdges, ...relationEdges, ...reificationEdges]);
}

function DependencyEdge({ id, sourceX, sourceY, targetX, targetY, markerEnd, style, data }: EdgeProps<StudioEdge>) {
  const sourceSide = data?.sourceSide ?? "right";
  const targetSide = data?.targetSide ?? "left";
  const sourceOffset = data?.sourceOffset ?? 0;
  const targetOffset = data?.targetOffset ?? 0;
  const sourceVertical = sourceSide === "top" || sourceSide === "bottom";
  const targetVertical = targetSide === "top" || targetSide === "bottom";
  const startX = sourceX + (sourceVertical ? sourceOffset : 0);
  const startY = sourceY + (sourceVertical ? 0 : sourceOffset);
  const endX = targetX + (targetVertical ? targetOffset : 0);
  const endY = targetY + (targetVertical ? 0 : targetOffset);
  const path = data?.path ?? getSmoothStepPath({
    sourceX: startX, sourceY: startY, targetX: endX, targetY: endY,
    sourcePosition: handlePosition[sourceSide], targetPosition: handlePosition[targetSide],
    // Stagger elbows between columns while retaining the existing port fan-out.
    stepPosition: .5 + (sourceOffset - targetOffset) / 320,
    borderRadius: 9, offset: 16,
  })[0];
  return <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} interactionWidth={18} />;
}

const edgeTypes = { dependency: DependencyEdge };

function graphNodes(definitions: OntologyDefinition[], dependencyEdges: typeof initialEdges, selectedId: string | null, selectedIds: string[], positions: NodePositions, onShowRelated: (id: string) => void, onManageBindings: (id: string) => void, onManageEndpoints: (id: string) => void): StudioNode[] {
  const selected = new Set(selectedIds);
  const linked = new Map<string, Set<string>>();
  for (const edge of dependencyEdges) {
    const other = edge.source === selectedId ? edge.target : edge.target === selectedId ? edge.source : null;
    if (!other) continue;
    if (!linked.has(other)) linked.set(other, new Set());
    linked.get(other)!.add(linkNames[edge.relation]);
  }
  const nextY: Partial<Record<DefinitionKind, number>> = {};
  return definitions.map((definition) => {
    const y = nextY[definition.kind] ?? nodeLayout.top;
    nextY[definition.kind] = y + nodeSize.height + nodeLayout.verticalGap;
    return {
      id: definition.id,
      type: "studio",
      initialWidth: nodeSize.width,
      initialHeight: nodeSize.height,
      position: positions[definition.id] ?? { x: columns[definition.kind], y },
      ariaLabel: `${kindMeta[definition.kind].label} · ${displayName(definition)}`,
      data: { definition, links: [...(linked.get(definition.id) ?? [])], onShowRelated, onManageBindings, onManageEndpoints },
      draggable: true,
      selected: selected.has(definition.id),
    };
  });
}

function graphEdges(nodes: StudioNode[], selectedId: string | null, dependencyEdges: typeof initialEdges, simplified: boolean, focused: boolean): StudioEdge[] {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const visibleEdges = dependencyEdges.filter((edge) => nodeMap.has(edge.source) && nodeMap.has(edge.target));
  const routed = visibleEdges.map((edge) => {
    const source = nodeMap.get(edge.source)!;
    const target = nodeMap.get(edge.target)!;
    const sourceCenter = { x: source.position.x + nodeSize.width / 2, y: source.position.y + nodeSize.height / 2 };
    const targetCenter = { x: target.position.x + nodeSize.width / 2, y: target.position.y + nodeSize.height / 2 };
    const dx = targetCenter.x - sourceCenter.x;
    const dy = targetCenter.y - sourceCenter.y;
    const horizontal = Math.abs(dx) >= nodeSize.width || Math.abs(dx) >= Math.abs(dy) * .9;
    const sourceSide: EdgeSide = horizontal ? (dx >= 0 ? "right" : "left") : (dy >= 0 ? "bottom" : "top");
    const targetSide: EdgeSide = horizontal ? (dx >= 0 ? "left" : "right") : (dy >= 0 ? "top" : "bottom");
    const detour = focused ? relationshipPorts(source.position, target.position) : null;
    return { edge, sourceSide: detour?.sourceSide ?? sourceSide, targetSide: detour?.targetSide ?? targetSide,
      sourceCenter, targetCenter, nearby: Math.abs(dx) <= 350 && Math.abs(dy) <= 230 };
  }).filter(({ edge, nearby }) => !simplified || (selectedId ? edge.source === selectedId || edge.target === selectedId : nearby));
  // In focus mode incoming and outgoing edges can share the same gutter.
  // Allocate their ports together in spatial order, including reverse links.
  const groups = new Map<string, { id: string; band: number; coordinate: number }[]>();
  const key = (id: string, side: EdgeSide, end: "source" | "target") => [id, side, focused ? "" : end].join(":");
  for (const { edge, sourceSide, targetSide, sourceCenter, targetCenter } of routed) {
    for (const [end, side, opposite] of [["source", sourceSide, targetCenter], ["target", targetSide, sourceCenter]] as const) {
      const group = key(edge[end], side, end);
      if (!groups.has(group)) groups.set(group, []);
      const axis = side === "left" || side === "right" ? "y" : "x";
      // Nested U-turns occupy outer ports, with the shortest turn outside.
      // Through traffic keeps the middle ports, clear of the return paths.
      const home = end === "source" ? sourceCenter : targetCenter;
      const turn = sourceSide === targetSide;
      groups.get(group)!.push({ id: edge.id, band: turn ? Math.sign(opposite[axis] - home[axis]) : 0,
        coordinate: turn ? -opposite[axis] : opposite[axis] });
    }
  }
  const offsets = new Map<string, Map<string, number>>();
  for (const [group, entries] of groups) {
    entries.sort((a, b) => a.band - b.band || a.coordinate - b.coordinate);
    const pitch = focused ? Math.min(36, 72 / Math.max(1, entries.length - 1)) : 13;
    offsets.set(group, new Map(entries.map(({ id }, i) => [id, pitch * (i - (entries.length - 1) / 2)])));
  }

  const wires = routed.map(({ edge, sourceSide, targetSide }) => {
    const directionBias = edge.relation === "relation_source" ? -7 : edge.relation === "relation_target" ? 7 : 0;
    const portOffset = (group: string) => {
      const value = offsets.get(group)?.get(edge.id) ?? 0;
      return focused ? value : Math.max(-34, Math.min(34, value + directionBias));
    };
    const sourceOffset = portOffset(key(edge.source, sourceSide, "source"));
    const targetOffset = portOffset(key(edge.target, targetSide, "target"));
    return { ...edge, sourceSide, targetSide, sourceOffset, targetOffset };
  });
  const plans = focused ? routeRelationshipWires(
    new Map(nodes.map(node => [node.id, { ...node.position, ...nodeSize }])), wires,
  ) : null;
  return wires.map(edge => {
    const { sourceSide, targetSide, sourceOffset, targetOffset } = edge;
    const points = plans?.get(edge.id);
    const active = edge.source === selectedId || edge.target === selectedId;
    const stroke = active ? "var(--brand-blue)" : "var(--wire)";
    return {
      id: edge.id, source: edge.source, target: edge.target, type: "dependency",
      ariaLabel: [displayName(nodeMap.get(edge.source)!.data.definition), linkNames[edge.relation], displayName(nodeMap.get(edge.target)!.data.definition)].join(" · "),
      className: active ? "flow-current" : undefined,
      sourceHandle: `source-${sourceSide}`,
      targetHandle: `target-${targetSide}`,
      markerEnd: { type: MarkerType.ArrowClosed, width: 11, height: 11, color: stroke },
      data: {
        sourceSide,
        targetSide,
        sourceOffset,
        targetOffset,
        path: points ? roundedWire(points) : undefined,
      },
      style: {
        stroke,
        strokeWidth: focused ? (active ? 2.6 : 2) : active ? 2.1 : 1.4,
        strokeDasharray: edge.relation === "governed_by" ? "5 5" : undefined,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        opacity: focused ? 1 : selectedId && !active ? .3 : .82,
      },
    };
  });
}

function yamlPreview(operation: ChangeOperation) {
  const item = operation.after ?? operation.before;
  if (!item) return "";
  if (operation.type === "delete") return `# 删除 ${item.sourcePath}\n- ${item.id}`;
  if (item.kind === "model" || item.kind === "unit" || item.kind === "currency") return JSON.stringify({ ...item.config, id: item.id.replace(/^(model|unit|currency):/, ""), label: item.label, description: item.description }, null, 2);
  if (item.kind === "predicate") return [
    `id: ${item.id}`, `label: ${item.label}`, "value:", `  type: ${item.config.value_type}`,
    `  cardinality: ${item.config.cardinality}`, ...(item.config.dimension ? [`  dimension: ${item.config.dimension}`] : []),
    ...(Array.isArray(item.config.units) && item.config.units.length ? [`  units: [${item.config.units.join(", ")}]`] : []),
    ...(item.config.default_unit ? [`  default_unit: ${item.config.default_unit}`] : []),
    "storage:", `  mode: ${item.config.storage_mode}`,
    "policy:", `  write: ${item.config.write}`, `  freshness: ${item.config.freshness}`,
    `  authority: ${item.config.authority}`, `  provenance_tier: ${item.config.provenance_tier}`,
    "status:", `  lifecycle: ${item.lifecycle}`, `  equivalent_to: ${item.config.equivalent_to ?? ""}`,
  ].join("\n");
  if (item.kind === "concept") {
    const bindings = item.bindings ?? [];
    return [
      "concept_types:", `  - id: ${item.id}`, `    label: ${item.label}`, `    status: ${item.lifecycle} # 目标契约`,
      bindings.length ? "    properties:" : "    properties: []",
      ...bindings.flatMap((binding) => [
        `      - predicate: ${binding.predicateId}`,
        `        required: ${binding.required}`,
        `        cardinality: ${binding.cardinality}`,
        `        group: ${binding.group}`,
      ]),
    ].join("\n");
  }
  if (item.kind === "relation") {
    const endpoints = item.endpoints ?? [];
    return [
      "relation_types:", `  - id: ${item.id}`, `    label: ${item.label}`, `    status: ${item.lifecycle} # 目标契约`,
      `    mode: ${item.relationMode ?? "simple"}`,
      endpoints.length ? "    connections:" : "    connections: []",
      ...endpoints.flatMap((endpoint) => [
        `      - source_type: ${endpoint.sourceConceptId}`,
        `        target_type: ${endpoint.targetConceptId}`,
        `        source_cardinality: ${endpoint.sourceCardinality}`,
        `        target_cardinality: ${endpoint.targetCardinality}`,
      ]),
      ...(item.relationMode && item.relationMode !== "simple" && item.reification ? [
        "    reification:",
        `      node_type: ${item.reification.nodeType}`,
        `      identity: ${item.reification.identity}`,
        item.reification.properties.length ? "      properties:" : "      properties: []",
        ...item.reification.properties.flatMap((binding) => [
          `        - predicate: ${binding.predicateId}`,
          `          required: ${binding.required}`,
          `          cardinality: ${binding.cardinality}`,
          `          group: ${binding.group}`,
        ]),
      ] : []),
    ].join("\n");
  }
  return [`id: ${item.id}`, `label: ${item.label}`].join("\n");
}

function stageDefinitionOperation(items: ChangeOperation[], next: OntologyDefinition, baseline: OntologyDefinition[], preferredType?: ChangeOperationType) {
  const authored = (item: OntologyDefinition) => {
    const definition = { ...item };
    delete definition.bindingUsage;
    delete definition.endpointUsage;
    return definition;
  };
  const existing = items.find((item) => item.targetId === next.id);
  if (existing?.type === "create") return items.map((item) => item.id === existing.id ? { ...item, after: authored(next) } : item);
  const operation: ChangeOperation = {
    id: existing?.id ?? `op-${Date.now()}-${next.id}`,
    type: preferredType ?? (next.lifecycle === "deprecated" ? "deprecate" : "update"),
    targetId: next.id,
    targetKind: next.kind,
    before: (() => { const found = baseline.find((item) => item.id === next.id) ?? existing?.before; return found ? authored(found) : null; })(),
    after: authored(next),
  };
  return existing ? items.map((item) => item.id === existing.id ? operation : item) : [...items, operation];
}

function Catalog({ definitions, selectedId, onSelect, onQuickEdit, filterKind, setFilterKind }: {
  definitions: OntologyDefinition[]; selectedId: string | null; onSelect: (id: string) => void;
  onQuickEdit: (id: string) => void; filterKind: "all" | DefinitionKind; setFilterKind: (kind: "all" | DefinitionKind) => void;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="border-b border-border px-3.5 py-3">
        <div><p className="text-sm font-semibold text-foreground">定义库</p><p className="mt-0.5 text-xs text-muted-foreground">{definitions.length} 项 · ChangeSet 治理</p></div>
      </div>
      <div className="flex flex-wrap gap-1 border-b border-border p-2.5">
        <button onClick={() => setFilterKind("all")} className={cn("catalog-filter", filterKind === "all" && "catalog-filter-active")}>全部</button>
        {allKinds.map((kind) => <button key={kind} onClick={() => setFilterKind(kind)} className={cn("catalog-filter", filterKind === kind && "catalog-filter-active")}>{kindMeta[kind].label}</button>)}
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 p-2.5 pb-24">
          {allKinds.map((kind) => {
            const items = definitions.filter((item) => item.kind === kind && (filterKind === "all" || filterKind === kind));
            if (!items.length) return null;
            return <section key={kind}>
              <div className="mb-1.5 flex items-center justify-between px-2"><p className="text-xs font-semibold text-muted-foreground">{kindMeta[kind].label}</p><span className="text-xs text-muted-foreground">{items.length}</span></div>
              <div className="space-y-1">{items.map((item) => <div key={item.id} className={cn("group flex w-full items-center rounded-lg border border-transparent transition-colors hover:bg-muted", selectedId === item.id && "bg-accent shadow-[var(--selected-bar)]")}><button onClick={() => onSelect(item.id)} aria-pressed={selectedId === item.id} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-2.5 text-left">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-bold text-white" style={{ background: kindMeta[kind].color }}>{kindMeta[kind].short}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-foreground">{item.label}</span><span className="block truncate font-mono text-xs text-muted-foreground">{item.id}</span></span>
                </button>{!item.readOnly && <button aria-label={`快速编辑 ${item.label}`} title={`快速编辑 ${item.label}`} onClick={() => onQuickEdit(item.id)} className="mr-1 flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-card hover:text-primary"><PencilLine className="size-3.5" /></button>}
              </div>)}</div>
            </section>;
          })}
        </div>
      </ScrollArea>
    </div>
  );
}

function Choice({ label, value, options, onChange, optionLabels }: { label: string; value: string; options: string[]; onChange: (value: string) => void; optionLabels?: Record<string, string> }) {
  return <div className="space-y-1.5"><Label className="text-sm text-muted-foreground">{label}</Label><Select value={value} onValueChange={onChange}><SelectTrigger aria-label={label} className="w-full bg-card"><SelectValue /></SelectTrigger><SelectContent>{options.map((option) => <SelectItem key={option} value={option}>{optionLabels?.[option] ?? option}</SelectItem>)}</SelectContent></Select></div>;
}

function RegistryPicker({ label, value, options, onChange, optional = false, multiple = false, disabled = false }: {
  label: string; value: string | string[]; options: RegistryOption[]; onChange: (next: string | string[]) => void;
  optional?: boolean; multiple?: boolean; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const selected = Array.isArray(value) ? value : value ? [value] : [];
  const names = selected.map((item) => options.find((option) => option.value === item)?.label ?? item);
  const choose = (item: string) => {
    if (multiple) onChange(selected.includes(item) ? selected.filter((current) => current !== item) : [...selected, item]);
    else { onChange(item); setOpen(false); }
  };
  return <div className="min-w-0 space-y-1.5"><Label className="text-xs text-muted-foreground">{label}</Label><Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button type="button" variant="outline" role="combobox" aria-label={label} aria-expanded={open} disabled={disabled} className="h-auto min-h-9 w-full justify-between bg-card px-3 text-left font-normal">
      <span className={cn("min-w-0 truncate", selected.length === 0 && "text-muted-foreground")}>{names.length ? names.join("、") : "搜索并选择"}</span><Search className="ml-2 size-3.5 shrink-0 text-muted-foreground" />
    </Button></PopoverTrigger>
    <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] p-0"><Command><CommandInput placeholder={`搜索${label}…`} /><CommandList><CommandEmpty>没有可选项</CommandEmpty><CommandGroup>
      {optional && !multiple && <CommandItem value="清空选择" onSelect={() => { onChange(""); setOpen(false); }}><Check className={cn("size-4", selected.length ? "opacity-0" : "opacity-100")} />不指定</CommandItem>}
      {options.map((option) => <CommandItem key={option.value} value={`${option.value} ${option.label}`} onSelect={() => choose(option.value)}><Check className={cn("size-4", selected.includes(option.value) ? "opacity-100" : "opacity-0")} /><span className="truncate">{option.label}</span></CommandItem>)}
    </CommandGroup></CommandList></Command></PopoverContent>
  </Popover></div>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl border border-border bg-muted px-3 py-3"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 truncate text-sm font-semibold text-foreground">{value}</p></div>;
}

function formatConfigValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

const schemaRequiredFields = {
  required_root: ["base", "knowledge"],
  required_base: ["schema", "node", "lifecycle", "version"],
  required_node: ["id", "kind", "type", "key", "label"],
  required_knowledge: ["attrs", "assertions", "relations", "logic_refs"],
} as const;

function SchemaRequirementsEditor({ definition, onUpdate }: { definition: OntologyDefinition; onUpdate: (next: OntologyDefinition) => void }) {
  const [draft, setDraft] = useState(() => Object.fromEntries(Object.keys(schemaRequiredFields).map((key) => [key, asStringArray(definition.config[key]).join(", ")])) as Record<keyof typeof schemaRequiredFields, string>);
  const parsed = Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value.split(",").map((part) => part.trim()).filter(Boolean)])) as Record<keyof typeof schemaRequiredFields, string[]>;
  const missing = Object.entries(schemaRequiredFields).flatMap(([key, required]) => required.filter((field) => !parsed[key as keyof typeof schemaRequiredFields].includes(field)).map((field) => `${key}: ${field}`));
  const duplicated = Object.values(parsed).some((values) => new Set(values).size !== values.length);
  const changed = Object.keys(schemaRequiredFields).some((key) => JSON.stringify(parsed[key as keyof typeof schemaRequiredFields]) !== JSON.stringify(asStringArray(definition.config[key])));
  return <section className="space-y-3 rounded-2xl border border-border bg-card p-4">
    <div><p className="text-sm font-semibold">Schema 必填字段</p><p className="mt-1 text-xs text-muted-foreground">用逗号分隔字段名；核心信封字段必须保留。</p></div>
    {(Object.keys(schemaRequiredFields) as (keyof typeof schemaRequiredFields)[]).map((key) => <div key={key} className="space-y-1"><Label className="font-mono text-xs">{key}</Label><Input value={draft[key]} onChange={(event) => setDraft((current) => ({ ...current, [key]: event.target.value }))} /></div>)}
    {missing.length > 0 && <p className="text-xs text-rose-600">缺少核心字段：{missing.join("、")}</p>}
    {duplicated && <p className="text-xs text-rose-600">必填字段不能重复。</p>}
    <Button size="sm" disabled={!changed || missing.length > 0 || duplicated} onClick={() => onUpdate({ ...definition, config: { ...definition.config, ...parsed } })}>暂存 Schema 字段变更</Button>
  </section>;
}

const bindingGroupLabels: Record<ConceptBinding["group"], string> = {
  identity: "身份标识",
  profile: "基本资料",
  measurement: "度量指标",
  governance: "治理判断",
  other: "其他",
};

const bindingCardinalityLabels: Record<ConceptBinding["cardinality"], string> = {
  inherit: "继承判断类型",
  one: "单值",
  many: "多值",
  temporal_many: "多值（含时态）",
};

function ConceptBindingsDialog({ open, onOpenChange, concept, definitions, onUpdateConcept, onCreateAndBind }: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  concept: OntologyDefinition | null;
  definitions: OntologyDefinition[];
  onUpdateConcept: (next: OntologyDefinition) => void;
  onCreateAndBind: (predicate: OntologyDefinition, conceptId: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [createMode, setCreateMode] = useState(false);
  const [newId, setNewId] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newValueType, setNewValueType] = useState("string");
  const [newStorage, setNewStorage] = useState("attr");
  const predicates = definitions.filter((item) => item.kind === "predicate" && `${item.label} ${item.id} ${item.description}`.toLowerCase().includes(search.trim().toLowerCase()));
  const bindings = concept?.bindings ?? [];
  const duplicate = definitions.some((item) => item.id === newId.trim());
  const invalidId = Boolean(newId && !/^[a-z][a-z0-9_:-]*$/.test(newId));
  const createValid = Boolean(newId.trim() && newLabel.trim() && newDescription.trim() && !duplicate && !invalidId);
  const setBindings = (next: ConceptBinding[]) => {
    if (!concept) return;
    onUpdateConcept({ ...concept, bindings: next, config: { ...concept.config, schema_support: "target-contract" } });
  };
  const bind = (predicate: OntologyDefinition) => setBindings([...bindings, {
    predicateId: predicate.id,
    required: false,
    cardinality: "inherit",
    group: predicate.config.storage_mode === "attr" ? "profile" : "governance",
  }]);
  const updateBinding = (predicateId: string, patch: Partial<ConceptBinding>) => setBindings(bindings.map((item) => item.predicateId === predicateId ? { ...item, ...patch } : item));
  const unbind = (predicateId: string) => {
    const usedBy = concept?.bindingUsage?.[predicateId] ?? [];
    if (usedBy.length && bindings.length > 1) {
      toast.error(`${predicateId} 仍被实例 ${usedBy.slice(0, 3).join("、")} 使用；请先迁移这些实例的判断，再解绑`);
      return;
    }
    setBindings(bindings.filter((item) => item.predicateId !== predicateId));
  };
  const createAndBind = () => {
    if (!concept || !createValid) return;
    const id = newId.trim();
    onCreateAndBind({
      id,
      kind: "predicate",
      label: newLabel.trim(),
      description: newDescription.trim(),
      lifecycle: "draft",
      sourcePath: `control/predicates/${id}.yaml`,
      refs: 0,
      files: [],
      config: {
        value_type: newValueType,
        cardinality: "one",
        storage_mode: newStorage,
        authority: "git_authored",
        freshness: newStorage === "attr" ? "stable" : "operational_30d",
        provenance_tier: newStorage === "attr" ? "C" : "B",
        write: "reviewed",
        temporal: newStorage === "attr" ? "none" : "required",
        evidence: newStorage === "attr" ? "optional" : "required",
        history: newStorage === "attr" ? "git_only" : "full",
        embedding: false,
        equivalent_to: null,
      },
    }, concept.id);
    setNewId(""); setNewLabel(""); setNewDescription(""); setNewValueType("string"); setNewStorage("attr"); setCreateMode(false);
  };
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[88vh] overflow-hidden p-0 sm:max-w-3xl">
    <DialogHeader className="border-b px-6 py-5"><DialogTitle>{concept ? `${concept.label} · 属性与判断类型` : "属性与判断类型"}</DialogTitle><DialogDescription>声明哪些全局判断类型适用于该概念。这里只维护定义与约束，不编辑实体属性值。</DialogDescription></DialogHeader>
    <div className="flex items-center gap-2 border-b bg-card px-5 py-3"><div className="relative min-w-0 flex-1"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索判断类型" className="bg-card pl-9" /></div><Button variant={createMode ? "secondary" : "outline"} onClick={() => setCreateMode((value) => !value)}><PlusCircle />新建并绑定</Button></div>
    <ScrollArea className="max-h-[60vh]"><div className="space-y-3 p-5">
      <Alert className="border-sky-200 bg-sky-50"><ShieldCheck className="size-4" /><AlertTitle>概念形状 · 目标契约</AlertTitle><AlertDescription>判断类型仍需先注册；这里声明适用范围、必填性、概念内基数与展示分组。提交时会与概念定义一起进入 ChangeSet。</AlertDescription></Alert>
      {createMode && <div className="space-y-4 rounded-2xl border border-violet-200 bg-violet-50/50 p-4"><div className="flex items-center justify-between"><p className="font-semibold text-violet-950">新建判断类型</p><Badge variant="outline" className="border-violet-200 text-violet-700">自动绑定</Badge></div><div className="grid grid-cols-2 gap-3"><div className="space-y-1.5"><Label>稳定 ID</Label><Input value={newId} onChange={(event) => setNewId(event.target.value)} placeholder="例如 model_number" aria-invalid={duplicate || invalidId} />{duplicate && <p className="text-xs text-rose-600">该 ID 已存在。</p>}{invalidId && <p className="text-xs text-rose-600">请使用小写稳定标识。</p>}</div><div className="space-y-1.5"><Label>显示名称</Label><Input value={newLabel} onChange={(event) => setNewLabel(event.target.value)} placeholder="例如 型号" /></div></div><div className="space-y-1.5"><Label>语义说明</Label><Textarea value={newDescription} onChange={(event) => setNewDescription(event.target.value)} placeholder="说明属性边界与业务含义。" /></div><div className="grid grid-cols-2 gap-3"><Choice label="值类型" value={newValueType} options={["string", "text", "number", "quantity", "currency", "enum", "boolean", "date", "node_ref", "json"]} onChange={setNewValueType} /><Choice label="存储模式" value={newStorage} options={["attr", "assertion", "external"]} onChange={setNewStorage} /></div><div className="flex justify-end"><Button disabled={!createValid} onClick={createAndBind}>创建草稿并绑定</Button></div></div>}
      {predicates.map((predicate) => {
        const binding = bindings.find((item) => item.predicateId === predicate.id);
        return <div key={predicate.id} className={cn("rounded-2xl border bg-card p-4", binding && "border-violet-200 shadow-[0_3px_12px_rgba(85,70,180,.08)]")}><div className="flex items-start gap-3"><span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-violet-600 text-xs font-bold text-white">P</span><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><p className="font-semibold text-foreground">{predicate.label}</p><span className="font-mono text-xs text-muted-foreground">{predicate.id}</span>{predicate.lifecycle === "draft" && <Badge variant="outline">草稿</Badge>}</div><p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">{predicate.description}</p><div className="mt-2 flex flex-wrap gap-1.5"><Badge variant="secondary">{String(predicate.config.storage_mode)}</Badge><Badge variant="secondary">{String(predicate.config.value_type)}</Badge><Badge variant="secondary">{String(predicate.config.cardinality)}</Badge></div></div>{binding ? <Button variant="ghost" size="sm" className="text-rose-600" onClick={() => unbind(predicate.id)}><Unlink />解绑</Button> : <Button variant="outline" size="sm" onClick={() => bind(predicate)}><Link2 />绑定</Button>}</div>
          {binding && <div className="mt-4 grid grid-cols-[1fr_1fr_auto] items-end gap-3 border-t pt-4"><Choice label="概念内基数" value={binding.cardinality} options={["inherit", "one", "many", "temporal_many"]} optionLabels={bindingCardinalityLabels} onChange={(value) => updateBinding(predicate.id, { cardinality: value as ConceptBinding["cardinality"] })} /><Choice label="展示分组" value={binding.group} options={Object.keys(bindingGroupLabels)} optionLabels={bindingGroupLabels} onChange={(value) => updateBinding(predicate.id, { group: value as ConceptBinding["group"] })} /><label className="flex h-9 items-center gap-2 whitespace-nowrap rounded-lg border bg-muted px-3 text-xs font-medium text-slate-700"><Switch checked={binding.required} onCheckedChange={(value) => updateBinding(predicate.id, { required: value })} />必填</label></div>}
        </div>;
      })}
      {!predicates.length && <div className="rounded-2xl border border-dashed p-10 text-center text-sm text-muted-foreground">没有匹配的判断类型。</div>}
    </div></ScrollArea>
    <DialogFooter className="border-t px-6 py-4"><p className="mr-auto text-xs text-muted-foreground">已绑定 {bindings.length} 项 · 修改已自动暂存</p><Button onClick={() => onOpenChange(false)}>完成</Button></DialogFooter>
  </DialogContent></Dialog>;
}

function RelationEndpointsDialog({ open, onOpenChange, relation, definitions, onUpdateRelation, onCreateAndBind }: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  relation: OntologyDefinition | null;
  definitions: OntologyDefinition[];
  onUpdateRelation: (next: OntologyDefinition) => void;
  onCreateAndBind: (predicate: OntologyDefinition, relationId: string) => void;
}) {
  const concepts = definitions.filter((item) => item.kind === "concept");
  const predicates = definitions.filter((item) => item.kind === "predicate");
  const [sourceConceptId, setSourceConceptId] = useState("organization");
  const [targetConceptId, setTargetConceptId] = useState("market");
  const [sourceCardinality, setSourceCardinality] = useState<RelationEndpoint["sourceCardinality"]>("many");
  const [targetCardinality, setTargetCardinality] = useState<RelationEndpoint["targetCardinality"]>("many");
  const [predicateToAdd, setPredicateToAdd] = useState("");
  const [createMode, setCreateMode] = useState(false);
  const [newId, setNewId] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newValueType, setNewValueType] = useState("string");
  const [newStorage, setNewStorage] = useState("attr");
  const endpoints = relation?.endpoints ?? [];
  const mode = relation?.relationMode ?? "simple";
  const reification = relation?.reification ?? { nodeType: "relation", identity: "required" as const, properties: [] };
  const reificationProperties = reification.properties;
  const availablePredicates = predicates.filter((item) => !reificationProperties.some((binding) => binding.predicateId === item.id));
  const duplicate = endpoints.some((item) => item.sourceConceptId === sourceConceptId && item.targetConceptId === targetConceptId);
  const duplicateNewId = definitions.some((item) => item.id === newId.trim());
  const invalidNewId = Boolean(newId && !/^[a-z][a-z0-9_:-]*$/.test(newId));
  const createValid = Boolean(newId.trim() && newLabel.trim() && newDescription.trim() && !duplicateNewId && !invalidNewId);
  const conceptLabel = (id: string) => concepts.find((item) => item.id === id)?.label ?? id;
  const predicateLabel = (id: string) => predicates.find((item) => item.id === id)?.label ?? id;
  const updateRelation = (patch: Partial<OntologyDefinition>) => {
    if (!relation) return;
    onUpdateRelation({ ...relation, ...patch, config: { ...relation.config, ...(patch.config ?? {}), schema_support: "target-contract" } });
  };
  const setEndpoints = (next: RelationEndpoint[]) => {
    updateRelation({ endpoints: next, config: { ...relation?.config, domain_range: next.length ? "declared" : "undeclared" } });
  };
  const removeEndpoint = (endpoint: RelationEndpoint, index: number) => {
    const usedBy = relation?.endpointUsage?.[`${endpoint.sourceConceptId}->${endpoint.targetConceptId}`] ?? [];
    if (usedBy.length) {
      toast.error(`此连接仍被实例关系 ${usedBy.slice(0, 3).join("、")} 使用；请先迁移，再移除`);
      return;
    }
    setEndpoints(endpoints.filter((_, itemIndex) => itemIndex !== index));
  };
  const setMode = (nextMode: RelationMode) => updateRelation({
    relationMode: nextMode,
    reification: nextMode === "simple" ? relation?.reification : { ...reification, identity: nextMode === "reified" ? "required" : reification.identity },
    config: { ...relation?.config, relation_mode: nextMode },
  });
  const setReification = (patch: Partial<typeof reification>) => updateRelation({ reification: { ...reification, ...patch } });
  const setReificationProperties = (properties: ConceptBinding[]) => setReification({ properties });
  const add = () => {
    if (!sourceConceptId || !targetConceptId || duplicate) return;
    setEndpoints([...endpoints, { sourceConceptId, targetConceptId, sourceCardinality, targetCardinality }]);
  };
  const addPredicate = () => {
    if (!predicateToAdd) return;
    const predicate = predicates.find((item) => item.id === predicateToAdd);
    if (!predicate) return;
    setReificationProperties([...reificationProperties, { predicateId: predicate.id, required: false, cardinality: "inherit", group: predicate.config.storage_mode === "attr" ? "profile" : "governance" }]);
    setPredicateToAdd("");
  };
  const updateProperty = (predicateId: string, patch: Partial<ConceptBinding>) => setReificationProperties(reificationProperties.map((item) => item.predicateId === predicateId ? { ...item, ...patch } : item));
  const createAndBind = () => {
    if (!relation || !createValid) return;
    const id = newId.trim();
    onCreateAndBind({
      id, kind: "predicate", label: newLabel.trim(), description: newDescription.trim(), lifecycle: "draft",
      sourcePath: `control/predicates/${id}.yaml`, refs: 0, files: [],
      config: { value_type: newValueType, cardinality: "one", storage_mode: newStorage, authority: "git_authored", freshness: newStorage === "attr" ? "stable" : "operational_30d", provenance_tier: newStorage === "attr" ? "C" : "B", write: "reviewed", temporal: newStorage === "attr" ? "none" : "required", evidence: newStorage === "attr" ? "optional" : "required", history: newStorage === "attr" ? "git_only" : "full", embedding: false, equivalent_to: null },
    }, relation.id);
    setNewId(""); setNewLabel(""); setNewDescription(""); setNewValueType("string"); setNewStorage("attr"); setCreateMode(false);
  };
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[88vh] overflow-hidden p-0 sm:max-w-3xl">
    <DialogHeader className="border-b px-6 py-5"><DialogTitle>{relation ? `${relation.label} · 关系建模` : "关系建模"}</DialogTitle><DialogDescription>统一维护有向概念连接，以及关系是否需要升级为拥有独立身份、属性、判断和证据的实体节点。</DialogDescription></DialogHeader>
    <ScrollArea className="max-h-[62vh]"><div className="space-y-5 p-5">
      <Alert className="border-amber-200 bg-amber-50"><AlertTriangle className="size-4" /><AlertTitle>关系形状与实体化模板 · 目标契约</AlertTitle><AlertDescription>当前 core.yaml 只注册关系名称。这里的 domain/range、承载方式和实体化模板都会进入 ChangeSet，并明确标记需要编译器与校验器支持。</AlertDescription></Alert>
      <section><p className="mb-2 text-sm font-semibold">承载方式</p><div className="grid grid-cols-3 gap-2">{(["simple", "reifiable", "reified"] as RelationMode[]).map((item) => <button key={item} onClick={() => setMode(item)} className={cn("rounded-2xl border p-3 text-left", mode === item ? "border-amber-400 bg-amber-50" : "bg-card hover:border-amber-200")}><span className="block text-sm font-semibold">{relationModeLabel(item)}</span><span className="mt-1 block text-xs leading-4 text-muted-foreground">{item === "simple" ? "仅保存轻量有向边" : item === "reifiable" ? "需要属性时升级为节点" : "每个关系实例必须有独立节点"}</span></button>)}</div></section>
      <div className="rounded-2xl border bg-card p-4"><p className="mb-4 text-sm font-semibold">新增允许的连接方向</p><div className="grid grid-cols-[1fr_auto_1fr] items-end gap-3"><div className="space-y-1.5"><Label className="text-xs text-muted-foreground">源概念（domain）</Label><Select value={sourceConceptId} onValueChange={setSourceConceptId}><SelectTrigger className="w-full bg-card"><SelectValue /></SelectTrigger><SelectContent>{concepts.map((item) => <SelectItem key={item.id} value={item.id}>{item.label} · {item.id}</SelectItem>)}</SelectContent></Select></div><ArrowRight className="mb-2 size-5 text-amber-600" /><div className="space-y-1.5"><Label className="text-xs text-muted-foreground">目标概念（range）</Label><Select value={targetConceptId} onValueChange={setTargetConceptId}><SelectTrigger className="w-full bg-card"><SelectValue /></SelectTrigger><SelectContent>{concepts.map((item) => <SelectItem key={item.id} value={item.id}>{item.label} · {item.id}</SelectItem>)}</SelectContent></Select></div></div><div className="mt-3 grid grid-cols-2 gap-3"><Choice label="源端基数" value={sourceCardinality} options={["one", "many"]} optionLabels={{ one: "一个", many: "多个" }} onChange={(value) => setSourceCardinality(value as RelationEndpoint["sourceCardinality"])} /><Choice label="目标端基数" value={targetCardinality} options={["one", "many"]} optionLabels={{ one: "一个", many: "多个" }} onChange={(value) => setTargetCardinality(value as RelationEndpoint["targetCardinality"])} /></div><div className="mt-4 flex items-center justify-between"><p className={cn("text-xs", duplicate ? "text-amber-700" : "text-muted-foreground")}>{duplicate ? "该方向已经声明。" : "允许同一概念指向自身，例如任务依赖任务。"}</p><Button disabled={duplicate || !sourceConceptId || !targetConceptId} onClick={add}><Link2 />添加连接</Button></div></div>
      <section><div className="mb-2 flex items-center justify-between"><p className="text-sm font-semibold">已声明方向</p><Badge variant="outline">{endpoints.length}</Badge></div><div className="space-y-2">{endpoints.length ? endpoints.map((endpoint, index) => <div key={`${endpoint.sourceConceptId}-${endpoint.targetConceptId}-${index}`} className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-card p-3"><span className="flex size-8 items-center justify-center rounded-lg bg-blue-600 text-xs font-bold text-white">C</span><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{conceptLabel(endpoint.sourceConceptId)}</p><p className="truncate font-mono text-xs text-muted-foreground">{endpoint.sourceConceptId} · {endpoint.sourceCardinality}</p></div><div className="flex items-center gap-1 text-amber-700"><span className="h-px w-5 bg-amber-400" /><ArrowRight className="size-4" /><span className="h-px w-5 bg-amber-400" /></div><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{conceptLabel(endpoint.targetConceptId)}</p><p className="truncate font-mono text-xs text-muted-foreground">{endpoint.targetConceptId} · {endpoint.targetCardinality}</p></div><Button variant="ghost" size="icon-sm" className="text-rose-600" aria-label="移除连接" onClick={() => removeEndpoint(endpoint, index)}><Trash2 /></Button></div>) : <div className="rounded-2xl border border-dashed border-amber-200 p-8 text-center text-sm text-amber-700">尚未声明连接方向。</div>}</div></section>
      {mode !== "simple" && <section className="space-y-4 rounded-2xl border border-blue-200 bg-blue-50/40 p-4"><div><p className="text-sm font-semibold text-blue-950">实体化关系模板</p><p className="mt-1 text-xs leading-5 text-blue-800/70">关系实例将成为普通知识节点，可拥有稳定 ID、生命周期、属性、Assertion、证据与来源。</p></div><div className="grid grid-cols-2 gap-3"><div className="space-y-1.5"><Label className="text-xs text-muted-foreground">节点类型</Label><Select value={reification.nodeType} onValueChange={(value) => setReification({ nodeType: value })}><SelectTrigger className="w-full bg-card"><SelectValue /></SelectTrigger><SelectContent>{concepts.map((item) => <SelectItem key={item.id} value={item.id}>{item.label} · {item.id}</SelectItem>)}</SelectContent></Select></div><Choice label="身份要求" value={mode === "reified" ? "required" : reification.identity} options={["optional", "required"]} optionLabels={{ optional: "按需生成稳定 ID", required: "必须拥有稳定 ID" }} onChange={(value) => setReification({ identity: value as "optional" | "required" })} /></div><div className="border-t border-blue-100 pt-4"><div className="mb-2 flex items-center justify-between"><p className="text-sm font-semibold">节点属性与判断类型</p><button className="text-xs font-medium text-blue-700 hover:underline" onClick={() => setCreateMode((value) => !value)}>{createMode ? "取消新建" : "新建并绑定"}</button></div>{createMode && <div className="mb-3 space-y-3 rounded-xl border border-blue-200 bg-card p-3"><div className="grid grid-cols-2 gap-3"><Input value={newId} onChange={(event) => setNewId(event.target.value)} placeholder="稳定 ID，例如 contract_value" aria-invalid={duplicateNewId || invalidNewId} /><Input value={newLabel} onChange={(event) => setNewLabel(event.target.value)} placeholder="显示名称，例如 合同金额" /></div><Textarea value={newDescription} onChange={(event) => setNewDescription(event.target.value)} placeholder="语义说明" /><div className="grid grid-cols-2 gap-3"><Choice label="值类型" value={newValueType} options={["string", "text", "number", "quantity", "currency", "enum", "boolean", "date", "node_ref", "json"]} onChange={setNewValueType} /><Choice label="存储模式" value={newStorage} options={["attr", "assertion", "external"]} onChange={setNewStorage} /></div>{(duplicateNewId || invalidNewId) && <p className="text-xs text-rose-600">{duplicateNewId ? "ID 已存在。" : "请使用小写稳定标识。"}</p>}<div className="flex justify-end"><Button size="sm" disabled={!createValid} onClick={createAndBind}>创建草稿并绑定</Button></div></div>}<div className="flex gap-2"><Select value={predicateToAdd} onValueChange={setPredicateToAdd}><SelectTrigger className="min-w-0 flex-1 bg-card"><SelectValue placeholder="选择已注册判断类型" /></SelectTrigger><SelectContent>{availablePredicates.map((item) => <SelectItem key={item.id} value={item.id}>{item.label} · {item.id}</SelectItem>)}</SelectContent></Select><Button variant="outline" disabled={!predicateToAdd} onClick={addPredicate}><Plus />绑定</Button></div><div className="mt-3 space-y-2">{reificationProperties.map((binding) => <div key={binding.predicateId} className="rounded-xl border border-blue-100 bg-card p-3"><div className="flex items-center gap-3"><span className="flex size-7 items-center justify-center rounded-lg bg-violet-600 text-xs font-bold text-white">P</span><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{predicateLabel(binding.predicateId)}</p><p className="truncate font-mono text-xs text-muted-foreground">{binding.predicateId}</p></div><label className="flex items-center gap-2 text-xs"><Switch checked={binding.required} onCheckedChange={(value) => updateProperty(binding.predicateId, { required: value })} />必填</label><Button variant="ghost" size="icon-sm" className="text-rose-600" onClick={() => setReificationProperties(reificationProperties.filter((item) => item.predicateId !== binding.predicateId))}><Unlink /></Button></div><div className="mt-3 grid grid-cols-2 gap-3"><Choice label="节点内基数" value={binding.cardinality} options={["inherit", "one", "many", "temporal_many"]} optionLabels={bindingCardinalityLabels} onChange={(value) => updateProperty(binding.predicateId, { cardinality: value as ConceptBinding["cardinality"] })} /><Choice label="展示分组" value={binding.group} options={Object.keys(bindingGroupLabels)} optionLabels={bindingGroupLabels} onChange={(value) => updateProperty(binding.predicateId, { group: value as ConceptBinding["group"] })} /></div></div>)}{!reificationProperties.length && <p className="rounded-xl border border-dashed border-blue-200 p-5 text-center text-xs text-blue-700">尚未为实体关系节点绑定判断类型。</p>}</div></div></section>}
    </div></ScrollArea>
    <DialogFooter className="border-t px-6 py-4"><p className="mr-auto text-xs text-muted-foreground">修改已自动暂存到当前 ChangeSet</p><Button onClick={() => onOpenChange(false)}>完成</Button></DialogFooter>
  </DialogContent></Dialog>;
}

function ModelEditor({ definition, definitions, onUpdate }: { definition: OntologyDefinition; definitions: OntologyDefinition[]; onUpdate: (next: OntologyDefinition) => void }) {
  const [version, setVersion] = useState(String(definition.config.version ?? "1.0.0"));
  const [appliesTo, setAppliesTo] = useState(String(definition.config.applies_to ?? ""));
  const [outputPredicate, setOutputPredicate] = useState(String(definition.config.output_predicate ?? ""));
  const [outputUnit, setOutputUnit] = useState(String(definition.config.output_unit ?? ""));
  const [inputsText, setInputsText] = useState(JSON.stringify(definition.config.inputs ?? [], null, 2));
  const [formulaText, setFormulaText] = useState(JSON.stringify(definition.config.formula ?? {}, null, 2));
  const [sampleText, setSampleText] = useState("{}");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const candidate = () => {
    const inputs = JSON.parse(inputsText);
    const formula = JSON.parse(formulaText);
    if (!Array.isArray(inputs) || !formula || typeof formula !== "object" || Array.isArray(formula)) throw new Error("输入须为数组，公式须为对象");
    return { ...definition.config, id: definition.id.replace(/^model:/, ""), version, description: definition.description,
      applies_to: appliesTo || null, output_predicate: outputPredicate || null,
      output_unit: outputUnit, inputs, formula };
  };
  const save = () => {
    try { const config = candidate(); onUpdate({ ...definition, config }); setError(""); toast.success("模型草稿已暂存；提交后由服务端校验和审核"); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "模型配置无效"); }
  };
  const runPreview = async () => {
    try {
      const model = candidate(); const inputs = JSON.parse(sampleText);
      if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) throw new Error("试算输入须为 JSON 对象");
      setBusy(true); const result = await previewModel(model as Record<string, unknown>, inputs as Record<string, unknown>);
      setPreview(`${result.data.output.value} ${result.data.output.unit}`); setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "试算失败"); setPreview(""); }
    finally { setBusy(false); }
  };
  return <section className="space-y-3 rounded-2xl border border-rose-200 bg-card p-4">
    <div><p className="text-sm font-semibold text-rose-900">声明式公式</p><p className="mt-1 text-xs text-muted-foreground">仅支持注册的运算节点；修改公式时递增语义版本。试算不会写入结果或真源。</p></div>
    <div className="grid grid-cols-2 gap-3"><div><Label>版本</Label><Input value={version} onChange={(event) => setVersion(event.target.value)} placeholder="1.0.1" /></div><RegistryPicker label="输出单位" value={outputUnit} options={modelUnitOptions(definitions)} onChange={(next) => setOutputUnit(String(next))} /></div>
    <div className="grid grid-cols-2 gap-3"><RegistryPicker label="适用概念" value={appliesTo} options={conceptOptions(definitions)} optional onChange={(next) => { setAppliesTo(String(next)); setOutputPredicate(""); }} /><RegistryPicker label="输出判断类型" value={outputPredicate} options={outputPredicateOptions(definitions, appliesTo)} optional disabled={!appliesTo} onChange={(next) => setOutputPredicate(String(next))} /></div>
    <div><Label>输入与属性绑定 · JSON 数组</Label><Textarea className="min-h-32 font-mono text-xs" value={inputsText} onChange={(event) => setInputsText(event.target.value)} /></div>
    <div><Label>公式表达式 · JSON 对象</Label><Textarea className="min-h-40 font-mono text-xs" value={formulaText} onChange={(event) => setFormulaText(event.target.value)} /></div>
    <Button size="sm" onClick={save}>保存公式草稿</Button>
    <div className="border-t pt-3"><Label>试算输入 · JSON 对象</Label><Textarea className="min-h-24 font-mono text-xs" value={sampleText} onChange={(event) => setSampleText(event.target.value)} /><Button className="mt-2" size="sm" variant="outline" disabled={busy} onClick={() => void runPreview()}>试算当前草稿</Button>{preview && <p className="mt-2 text-sm font-semibold text-emerald-700">试算结果：{preview}</p>}</div>
    {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
  </section>;
}

function ModelHistoryPanel({ definition, onUpdate }: { definition: OntologyDefinition; onUpdate: (next: OntologyDefinition) => void }) {
  const [revisions, setRevisions] = useState<ModelRevision[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void loadModelHistory(String(definition.config.model_id ?? definition.id.replace(/^model:/, "")))
      .then((items) => { if (active) { setRevisions(items); setError(""); } })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "无法读取模型历史"); });
    return () => { active = false; };
  }, [definition.id, definition.config.model_id]);
  const restore = (revision: ModelRevision) => {
    const [major, minor, patch] = String(definition.config.version ?? "1.0.0").split(".").map(Number);
    if (![major, minor, patch].every(Number.isInteger)) return;
    const nextVersion = `${major}.${minor}.${patch + 1}`;
    onUpdate({ ...definition, lifecycle: "active", description: String(revision.definition.description ?? definition.description),
      config: { ...revision.definition, model_id: String(revision.definition.id), version: nextVersion } });
    toast.success(`已将 ${revision.version} 的公式内容暂存为 ${nextVersion} 草稿`);
  };
  return <section className="rounded-2xl border border-rose-200 bg-card p-4"><p className="text-sm font-semibold text-rose-900">已记录模型版本</p><p className="mt-1 text-xs text-muted-foreground">恢复会建立更高的新版本，并进入 ChangeSet 审核。</p>
    {error ? <p className="mt-3 text-xs text-muted-foreground">{error}</p> : revisions.length ? <div className="mt-3 space-y-2">{revisions.map((revision) => <div key={revision.id} className="flex items-center justify-between gap-2 rounded-lg border border-rose-100 p-2"><div><p className="text-xs font-medium">v{revision.version}</p><p className="text-xs text-muted-foreground">{new Date(revision.recorded_at).toLocaleString("zh-CN")}</p></div><Button size="sm" variant="outline" onClick={() => restore(revision)}>以此内容新建版本</Button></div>)}</div> : <p className="mt-3 text-xs text-muted-foreground">尚无已编译版本。</p>}
  </section>;
}

function Inspector({ navigation, definition, definitions, relatedDefinitions, expert, editSignal, relatedRequest, onUpdate, onDeprecate, onDelete, onSelectRelated, onCollapse, onManageBindings, onManageEndpoints, onAssistant }: {
  navigation: React.ReactNode; definition: OntologyDefinition | null; definitions: OntologyDefinition[]; relatedDefinitions: OntologyDefinition[]; expert: boolean; editSignal: number; relatedRequest: { id: string } | null;
  onUpdate: (next: OntologyDefinition, type?: ChangeOperationType) => void; onDeprecate: () => void; onDelete: () => void;
  onSelectRelated: (id: string) => void; onCollapse: () => void; onManageBindings: (id: string) => void; onManageEndpoints: (id: string) => void; onAssistant: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const relatedSectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (editSignal <= 0) return;
    const frame = requestAnimationFrame(() => setEditing(true));
    return () => cancelAnimationFrame(frame);
  }, [editSignal]);
  useEffect(() => {
    if (relatedRequest?.id !== definition?.id) return;
    const frame = requestAnimationFrame(() => relatedSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [definition?.id, relatedRequest]);
  if (!definition) return <div className="flex h-full items-center justify-center p-8 text-center"><div><Network className="mx-auto size-8 text-slate-300" /><p className="mt-3 text-sm font-medium">选择一个定义</p><p className="mt-1 text-xs text-muted-foreground">查看配置、引用与维护操作。</p></div></div>;
  const meta = kindMeta[definition.kind];
  const editable = !definition.readOnly;
  const conceptBindingRefs = definition.kind === "predicate" ? relatedDefinitions.filter((item) => item.kind === "concept" && (item.bindings ?? []).some((binding) => binding.predicateId === definition.id)).length : 0;
  const reificationBindingRefs = definition.kind === "predicate" ? relatedDefinitions.filter((item) => item.kind === "relation" && (item.reification?.properties ?? []).some((binding) => binding.predicateId === definition.id)).length : 0;
  const relationConstraintRefs = definition.kind === "concept" ? relatedDefinitions.filter((item) => item.kind === "relation" && (item.endpoints ?? []).some((endpoint) => endpoint.sourceConceptId === definition.id || endpoint.targetConceptId === definition.id)).length : 0;
  const reificationNodeRefs = definition.kind === "concept" ? relatedDefinitions.filter((item) => item.kind === "relation" && item.reification?.nodeType === definition.id).length : 0;
  const domainScopeRefs = definition.kind === "concept" ? relatedDefinitions.filter((item) => item.kind === "domain" && (item.conceptScopes ?? []).includes(definition.id)).length : 0;
  const deleteBlocked = definition.refs > 0 || definition.files.length > 0 || conceptBindingRefs > 0 || reificationBindingRefs > 0 || relationConstraintRefs > 0 || reificationNodeRefs > 0 || domainScopeRefs > 0;
  const update = (field: "label" | "description" | "lifecycle", value: string) => onUpdate({ ...definition, [field]: value });
  const updateConfig = (field: string, value: string | null) => onUpdate({ ...definition, config: { ...definition.config, [field]: value } });
  return <div className="relative flex h-full min-h-0 flex-col bg-card">
    <div className="border-b border-border px-4 py-3"><div className="mb-3 flex items-center justify-between gap-2"><PanelTabs active="detail" detail={{ label: definition.label, onShow: () => undefined }} onAssistant={onAssistant} />{navigation}<Button variant="ghost" size="icon-xs" onClick={onCollapse} aria-label="收起右侧详情"><PanelRightClose /></Button></div><div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 gap-3"><span className="flex size-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white" style={{ background: meta.color }}>{meta.short}</span><div className="min-w-0"><div className="flex items-center gap-2"><h2 className="truncate font-semibold">{displayName(definition)}</h2>{definition.readOnly && <Badge variant="outline">只读</Badge>}</div><p className="mt-1 truncate font-mono text-xs text-muted-foreground">{definition.id}</p></div></div>
      {editable && <Button variant={editing ? "secondary" : "outline"} size="sm" className="rounded-lg" onClick={() => setEditing(!editing)}><PencilLine />{editing ? "完成" : "编辑"}</Button>}
    </div></div>
    <ScrollArea className="min-h-0 flex-1"><div className="space-y-5 p-5 pb-28">
      {["model", "business_rule", "business_constraint", "concept", "predicate", "relation"].includes(definition.kind) && <Link className="logic-link" href={`/rules?${new URLSearchParams(["model", "business_rule", "business_constraint"].includes(definition.kind) ? { definition: definition.id } : definition.kind === "concept" ? { concept: definition.id } : { binding: definition.id })}`}>在规则与决策工作台查看关联逻辑 →</Link>}
      {["concept", "predicate"].includes(definition.kind) && <Link className="logic-link" href={`/extraction?${new URLSearchParams(definition.kind === "concept" ? { concept: definition.id } : { predicate: definition.id })}`}>{definition.kind === "concept" ? "查看文档抽取说明卡 →" : "查看该属性的抽取写法 →"}</Link>}
      {editing ? <>
        <div className="space-y-1.5"><Label>显示名称</Label><Input value={definition.label} onChange={(event) => update("label", event.target.value)} /></div>
        <div className="space-y-1.5"><Label>语义说明</Label><Textarea value={definition.description} onChange={(event) => update("description", event.target.value)} /></div>
        {definition.kind !== "schema" && <Choice label="生命周期" value={definition.lifecycle} optionLabels={lifecycleNames} options={definition.kind === "business_constraint" || definition.kind === "business_rule" ? ["draft", "active", "deprecated"] : ["draft", "active", "deprecated", "merged", "retired"]} onChange={(value) => update("lifecycle", value)} />}
        {definition.kind === "schema" && <SchemaRequirementsEditor definition={definition} onUpdate={onUpdate} />}
        {definition.kind === "predicate" && <div className="space-y-4 rounded-2xl border border-violet-100 bg-violet-50/50 p-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-violet-950"><Braces className="size-4" />判断类型配置</p>
          <div className="grid grid-cols-2 gap-3"><Choice label="值类型" value={String(definition.config.value_type)} options={["string", "text", "number", "quantity", "currency", "enum", "boolean", "date", "node_ref", "json"]} onChange={(v) => onUpdate({ ...definition, config: { ...definition.config, value_type: v, dimension: null, units: [], default_unit: null } })} /><Choice label="基数" value={String(definition.config.cardinality)} options={["one", "many", "temporal_many"]} onChange={(v) => updateConfig("cardinality", v)} /><Choice label="存储模式" value={String(definition.config.storage_mode)} options={["attr", "assertion", "external"]} onChange={(v) => updateConfig("storage_mode", v)} /><Choice label="写入策略" value={String(definition.config.write)} options={["reviewed", "auto", "prohibited"]} onChange={(v) => updateConfig("write", v)} /></div>
          <Choice label="权威来源" value={String(definition.config.authority)} options={authorityOptions} onChange={(v) => updateConfig("authority", v)} />
          <Choice label="新鲜度" value={String(definition.config.freshness)} options={freshnessOptions} onChange={(v) => updateConfig("freshness", v)} />
          <Choice label="溯源等级" value={String(definition.config.provenance_tier)} options={provenanceOptions} onChange={(v) => updateConfig("provenance_tier", v)} />
          <div className="space-y-1.5"><Label>替代判断类型</Label><Input placeholder="例如 risk_level_v2" value={String(definition.config.equivalent_to ?? "")} onChange={(event) => updateConfig("equivalent_to", event.target.value || null)} /></div>
          {(definition.config.value_type === "quantity" || definition.config.value_type === "currency") && <div className="space-y-2 border-t border-violet-100 pt-3">
            <p className="text-xs font-semibold text-violet-900">单位契约</p>
            {definition.config.value_type === "quantity" && <RegistryPicker label="量纲（物理量）" value={String(definition.config.dimension ?? "")} options={dimensionOptions(definitions)} onChange={(next) => onUpdate({ ...definition, config: { ...definition.config, dimension: String(next), units: [], default_unit: null } })} />}
            <RegistryPicker label={definition.config.value_type === "currency" ? "允许的货币单位" : "允许的物理单位"} value={asStringArray(definition.config.units)} options={definition.config.value_type === "currency" ? currencyOptions(definitions) : physicalUnitOptions(definitions, String(definition.config.dimension ?? ""))} multiple disabled={definition.config.value_type === "quantity" && !definition.config.dimension} onChange={(next) => {
              const units = next as string[];
              onUpdate({ ...definition, config: { ...definition.config, units, default_unit: units.includes(String(definition.config.default_unit ?? "")) ? definition.config.default_unit : null } });
            }} />
            <RegistryPicker label="默认单位（可留空）" value={String(definition.config.default_unit ?? "")} options={(definition.config.value_type === "currency" ? currencyOptions(definitions) : physicalUnitOptions(definitions, String(definition.config.dimension ?? ""))).filter((item) => asStringArray(definition.config.units).includes(item.value))} optional disabled={asStringArray(definition.config.units).length === 0} onChange={(next) => updateConfig("default_unit", String(next) || null)} />
          </div>}
        </div>}
        {definition.kind === "model" && <ModelEditor definition={definition} definitions={definitions} onUpdate={onUpdate} />}
        {(definition.kind === "business_constraint" || definition.kind === "business_rule") && <BusinessEditor definition={definition} definitions={definitions} onUpdate={onUpdate} />}
        {(definition.kind === "concept" || definition.kind === "relation") && <div className="space-y-4">
          <Alert className="border-sky-200 bg-sky-50"><ShieldCheck className="size-4" /><AlertTitle>目标契约字段</AlertTitle><AlertDescription>生命周期与替代项用于验证未来体验，当前 core.yaml 尚未正式声明。</AlertDescription></Alert>
          <div className="space-y-1.5"><Label>替代定义</Label><Input placeholder="例如 partner_of" value={String(definition.config.equivalent_to ?? "")} onChange={(event) => updateConfig("equivalent_to", event.target.value || null)} /></div>
          <div className="space-y-1.5"><Label>迁移说明</Label><Textarea placeholder="说明现有引用如何迁移或为何可以保留。" value={String(definition.config.migration_notes ?? "")} onChange={(event) => updateConfig("migration_notes", event.target.value || null)} /></div>
        </div>}
      </> : <>
        <section><p className="inspector-label">语义说明</p><p className="mt-2 text-sm leading-6 text-slate-700">{definition.description}</p></section>
        <div className="grid grid-cols-3 gap-2"><Metric label="生命周期" value={lifecycleNames[definition.lifecycle]} /><Metric label="引用" value={`${definition.refs}`} /><Metric label="文件" value={`${definition.files.length}`} /></div>
        {definition.kind === "relation" && !(definition.endpoints ?? []).length && <Alert className="border-amber-200 bg-amber-50"><AlertTriangle className="size-4" /><AlertTitle>未声明类型约束</AlertTitle><AlertDescription>当前关系没有 domain/range，本图不会推断起点或终点类型。</AlertDescription></Alert>}
        <section><p className="inspector-label">关键配置</p><dl className="mt-2 overflow-hidden rounded-xl border border-border bg-muted/70">{Object.entries(definition.config).filter(([key]) => definition.kind !== "predicate" || expert || ["value_type", "storage_mode", "write", "authority", "freshness", "provenance_tier"].includes(key)).map(([key, value]) => <div key={key} className="border-b border-border px-3 py-2.5 last:border-0"><dt className="font-mono text-xs text-muted-foreground">{key}</dt>{typeof value === "object" && value !== null ? <dd><pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-900 p-3 text-xs leading-5 text-cyan-100">{formatConfigValue(value)}</pre></dd> : <dd className="mt-1 break-words text-xs font-medium">{formatConfigValue(value)}</dd>}</div>)}</dl></section>
      </>}
      {definition.kind === "concept" && <section className="overflow-hidden rounded-2xl border border-violet-200 bg-card"><div className="flex items-center justify-between border-b border-violet-100 bg-violet-50/60 px-4 py-3"><div><p className="flex items-center gap-2 text-sm font-semibold text-violet-950"><ListChecks className="size-4" />属性与判断类型</p><p className="mt-1 text-xs text-violet-700/70">概念形状 · 目标契约</p></div><Button size="sm" variant="outline" className="border-violet-200 bg-card text-violet-700" disabled={!editable} onClick={() => onManageBindings(definition.id)}>管理</Button></div><div className="space-y-2 p-3">{(definition.bindings ?? []).length ? (definition.bindings ?? []).map((binding) => {
        const predicate = relatedDefinitions.find((item) => item.id === binding.predicateId);
        return <button key={binding.predicateId} onClick={() => predicate && onSelectRelated(predicate.id)} className="flex w-full items-center gap-3 rounded-xl border border-border px-3 py-2.5 text-left hover:border-violet-200 hover:bg-violet-50/40"><span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-violet-600 text-xs font-bold text-white">P</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-foreground">{predicate?.label ?? binding.predicateId}</span><span className="block truncate font-mono text-xs text-muted-foreground">{binding.predicateId}</span></span><span className="text-right"><span className="block text-xs font-medium text-slate-600">{binding.required ? "必填" : "可选"}</span><span className="block text-xs text-muted-foreground">{binding.cardinality === "inherit" ? "继承基数" : binding.cardinality}</span></span></button>;
      }) : <button disabled={!editable} onClick={() => onManageBindings(definition.id)} className="w-full rounded-xl border border-dashed border-violet-200 px-3 py-5 text-center text-sm text-violet-700 hover:bg-violet-50"><PlusCircle className="mx-auto mb-2 size-5" />绑定第一个判断类型</button>}</div></section>}
      {definition.kind === "relation" && <section className="overflow-hidden rounded-2xl border border-amber-200 bg-card"><div className="flex items-center justify-between border-b border-amber-100 bg-amber-50/70 px-4 py-3"><div><p className="flex items-center gap-2 text-sm font-semibold text-amber-950"><Network className="size-4" />关系建模</p><p className="mt-1 text-xs text-amber-700/70">{relationModeLabel(definition.relationMode)} · domain → relation → range</p></div><Button size="sm" variant="outline" className="border-amber-200 bg-card text-amber-700" disabled={!editable} onClick={() => onManageEndpoints(definition.id)}>管理</Button></div><div className="space-y-2 p-3">{(definition.endpoints ?? []).length ? (definition.endpoints ?? []).map((endpoint, index) => {
        const source = relatedDefinitions.find((item) => item.id === endpoint.sourceConceptId);
        const target = relatedDefinitions.find((item) => item.id === endpoint.targetConceptId);
        return <button key={`${endpoint.sourceConceptId}-${endpoint.targetConceptId}-${index}`} onClick={() => source && onSelectRelated(source.id)} className="flex w-full items-center gap-2 rounded-xl border border-border px-3 py-3 text-left hover:border-amber-200 hover:bg-amber-50/40"><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{source?.label ?? endpoint.sourceConceptId}</span><span className="block truncate font-mono text-xs text-muted-foreground">{endpoint.sourceConceptId}</span></span><ArrowRight className="size-4 shrink-0 text-amber-600" /><span className="min-w-0 flex-1 text-right"><span className="block truncate text-sm font-medium">{target?.label ?? endpoint.targetConceptId}</span><span className="block truncate font-mono text-xs text-muted-foreground">{endpoint.targetConceptId}</span></span></button>;
      }) : <button disabled={!editable} onClick={() => onManageEndpoints(definition.id)} className="w-full rounded-xl border border-dashed border-amber-200 px-3 py-5 text-center text-sm text-amber-700 hover:bg-amber-50"><PlusCircle className="mx-auto mb-2 size-5" />声明第一个有向连接</button>}</div>{definition.relationMode && definition.relationMode !== "simple" && definition.reification && <div className="border-t border-blue-100 bg-blue-50/50 px-4 py-3"><div className="flex items-center justify-between"><div><p className="text-xs font-semibold text-blue-950">实体化节点：{relatedDefinitions.find((item) => item.id === definition.reification?.nodeType)?.label ?? definition.reification.nodeType}</p><p className="mt-1 text-xs text-blue-700/70">{definition.reification.identity === "required" ? "必须拥有稳定 ID" : "按需生成稳定 ID"} · {definition.reification.properties.length} 个判断类型</p></div><Badge variant="outline" className="border-blue-200 text-blue-700">实体节点</Badge></div><div className="mt-2 flex flex-wrap gap-1">{definition.reification.properties.map((binding) => <span key={binding.predicateId} className="rounded-md border border-blue-100 bg-card px-2 py-1 text-xs text-blue-800">{relatedDefinitions.find((item) => item.id === binding.predicateId)?.label ?? binding.predicateId}{binding.required ? " · 必填" : ""}</span>)}</div></div>}</section>}
      {definition.kind === "domain" && <section className="overflow-hidden rounded-2xl border border-cyan-200 bg-card"><div className="border-b border-cyan-100 bg-cyan-50/70 px-4 py-3"><p className="flex items-center gap-2 text-sm font-semibold text-cyan-950"><Focus className="size-4" />入口概念</p><p className="mt-1 text-xs leading-5 text-cyan-800/70">先解析这些概念，再沿其有向关系遍历，并按判断类型优先级排序。</p></div><div className="space-y-2 p-3">{(definition.conceptScopes ?? []).map((conceptId) => {
        const concept = relatedDefinitions.find((item) => item.id === conceptId);
        return <button key={conceptId} onClick={() => concept && onSelectRelated(concept.id)} className="flex w-full items-center gap-3 rounded-xl border border-border px-3 py-2.5 text-left hover:border-cyan-200 hover:bg-cyan-50/50"><span className="flex size-7 items-center justify-center rounded-lg bg-blue-600 text-xs font-bold text-white">C</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{concept?.label ?? conceptId}</span><span className="block truncate font-mono text-xs text-muted-foreground">{conceptId}</span></span><ArrowRight className="size-4 text-cyan-600" /></button>;
      })}</div><div className="border-t border-cyan-100 px-4 py-3 text-xs leading-5 text-muted-foreground">Domain Pack 中现有 relation_types 与 predicate_priority 保留为概念解析后的遍历与排序策略。</div></section>}
      {definition.kind === "model" && <ModelHistoryPanel definition={definition} onUpdate={onUpdate} />}
      <section ref={relatedSectionRef}><div className="flex items-center justify-between"><p className="inspector-label">关联定义</p><span className="text-xs text-muted-foreground">{relatedDefinitions.length}</span></div><div className="mt-2 flex flex-wrap gap-1.5">{relatedDefinitions.length ? relatedDefinitions.map((item) => <button key={item.id} onClick={() => onSelectRelated(item.id)} className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-secondary-foreground hover:border-primary/30 hover:bg-accent"><span className="size-1.5 rounded-full" style={{ background: kindMeta[item.kind].color }} />{item.label}</button>) : <span className="text-sm text-muted-foreground">暂无已声明关联</span>}</div></section>
      <section><p className="inspector-label">影响与来源</p><div className="mt-2 space-y-2">{definition.files.length ? definition.files.map((file) => <div key={file} className="flex gap-3 rounded-xl border border-border bg-muted px-3 py-3"><FileCode2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" /><div className="min-w-0"><p className="break-all font-mono text-xs leading-5 text-slate-700">{file}</p><p className="text-xs text-muted-foreground">只读引用 · 不在本原型中修改</p></div></div>) : <div className="rounded-xl border border-dashed border-border p-5 text-center text-sm text-muted-foreground">暂未发现引用</div>}</div></section>
      {expert && <section><p className="inspector-label">源文件</p><p className="mt-2 rounded-xl bg-slate-950 p-4 font-mono text-xs text-cyan-200">{definition.sourcePath}</p></section>}
    </div></ScrollArea>
    {editable && definition.kind !== "schema" && <div className="absolute inset-x-0 bottom-0 flex justify-between border-t border-border bg-card px-5 py-3"><Button variant="ghost" size="sm" className="text-rose-600" onClick={() => setDeleteOpen(true)}><Trash2 />删除</Button><Button variant="outline" size="sm" onClick={onDeprecate} disabled={definition.lifecycle === "deprecated"}><Undo2 />标记弃用</Button></div>}
    <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{deleteBlocked ? "不能直接删除已发布或被绑定的定义" : `删除 ${definition.label}？`}</AlertDialogTitle><AlertDialogDescription>{deleteBlocked ? `该定义有 ${definition.refs} 个知识引用、${conceptBindingRefs + reificationBindingRefs} 个属性或实体关系模板绑定、${relationConstraintRefs + reificationNodeRefs} 个关系约束和 ${domainScopeRefs} 个领域入口引用，或已经发布。请先解除关联，或改为弃用并指定迁移说明。` : "此草稿尚未被引用或绑定，可以从当前 ChangeSet 中删除。"}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel>{deleteBlocked ? <AlertDialogAction onClick={onDeprecate}>改为弃用</AlertDialogAction> : <AlertDialogAction variant="destructive" onClick={onDelete}>确认删除</AlertDialogAction>}</AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}

function CreateDialog({ open, onOpenChange, definitions, onCreate }: { open: boolean; onOpenChange: (value: boolean) => void; definitions: OntologyDefinition[]; onCreate: (definition: OntologyDefinition) => void }) {
  const [kind, setKind] = useState<DefinitionKind>("concept"); const [id, setId] = useState(""); const [label, setLabel] = useState(""); const [description, setDescription] = useState("");
  const normalizedId = ["model", "unit", "currency", "business_constraint", "business_rule"].includes(kind) ? `${kind}:${id.trim()}` : id.trim();
  const duplicate = definitions.some((item) => item.id === normalizedId); const invalidId = Boolean(id && !(kind === "unit" ? /^[A-Za-z][A-Za-z0-9_]*$/ : kind === "currency" ? /^[A-Z]{3}$/ : kind === "business_constraint" || kind === "business_rule" ? /^[a-z][a-z0-9_]*$/ : /^[a-z][a-z0-9_:-]*$/).test(id)); const valid = Boolean(id.trim() && label.trim() && description.trim() && !duplicate && !invalidId);
  const submit = () => {
    if (!valid) return;
    const sourcePath = kind === "predicate" ? `control/predicates/${id}.yaml` : kind === "model" ? `control/models/${id}.yaml` : kind === "business_constraint" ? `control/constraints/business/${id}.yaml` : kind === "business_rule" ? `control/rules/business/${id}.yaml` : kind === "unit" ? `control/units/${id}.yaml` : kind === "currency" ? `control/currencies/${id}.yaml` : "control/ontology/core.yaml";
    const examplePredicate = definitions.find((item) => item.kind === "predicate" && item.id === "rated_power") ?? definitions.find((item) => item.kind === "predicate");
    const exampleConcept = definitions.find((item) => item.kind === "concept" && item.id === "equipment") ?? definitions.find((item) => item.kind === "concept");
    const businessConfig: Record<string, ConfigValue> = { format: kind === "business_rule" ? "knowledgeos.business-rule.v1" : "knowledgeos.business-constraint.v1", version: "1.0.0", scope: { subject_concept: exampleConcept?.id ?? "", ...(kind === "business_rule" ? { candidate_concept: exampleConcept?.id ?? "" } : {}) }, inputs: kind === "business_rule" ? [{ id: "required", role: "subject", predicate: examplePredicate?.id ?? "" }, { id: "available", role: "candidate", predicate: examplePredicate?.id ?? "" }] : [{ id: "measured", role: "subject", predicate: examplePredicate?.id ?? "" }], checks: kind === "business_rule" ? [{ left: "available", operator: "gte", right: { input: "required" }, message: "候选实体必须满足主体要求" }] : [{ left: "measured", operator: "gt", right: { value: { value: 0, unit: "W" } }, message: "数值必须大于零" }] };
    const config: Record<string, ConfigValue> = kind === "predicate" ? { value_type: "string", cardinality: "one", storage_mode: "attr", authority: "git_authored", freshness: "stable", provenance_tier: "C", write: "reviewed", temporal: "none", evidence: "optional", history: "git_only", embedding: false, equivalent_to: null } : kind === "model" ? { id: id.trim(), model_id: id.trim(), version: "1.0.0", inputs: [], formula: {}, output_unit: "" } : kind === "business_constraint" || kind === "business_rule" ? businessConfig : kind === "unit" ? { id: id.trim(), version: "1.0.0", dimension: "", factor_to_base: "", base: false } : kind === "currency" ? { id: id.trim(), version: "1.0.0", minor_units: 2 } : kind === "relation" ? { domain_range: "undeclared", relation_mode: "simple", schema_support: "target-contract" } : { schema_support: "target-contract" };
    const definition: OntologyDefinition = { id: normalizedId, kind, label: label.trim(), description: description.trim(), lifecycle: ["model", "unit", "currency"].includes(kind) ? "active" : "draft", sourcePath, refs: 0, files: [], endpoints: kind === "relation" ? [] : undefined, relationMode: kind === "relation" ? "simple" : undefined, config };
    onCreate(definition); setId(""); setLabel(""); setDescription(""); onOpenChange(false);
  };
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="sm:max-w-xl"><DialogHeader><DialogTitle>新增控制面定义</DialogTitle><DialogDescription>新定义先以草稿进入当前 ChangeSet，不会直接写入 Git 真源。</DialogDescription></DialogHeader><div className="space-y-4 py-2"><div className="grid grid-cols-3 gap-2">{editableKinds.map((item) => <button key={item} onClick={() => setKind(item)} className={cn("rounded-xl border px-3 py-3 text-left", kind === item ? "border-slate-950 bg-slate-950 text-white" : "border-border")}><span className="block text-sm font-semibold">{kindMeta[item].label}</span><span className="text-xs opacity-60">{item}</span></button>)}</div><div className="space-y-1.5"><Label>稳定 ID</Label><Input value={id} onChange={(e) => setId(e.target.value)} placeholder={kind === "currency" ? "例如 CNY" : kind === "unit" ? "例如 kV" : "例如 equipment_rate"} aria-invalid={duplicate || invalidId} />{duplicate && <p className="text-xs text-rose-600">该 ID 已存在。</p>}{invalidId && <p className="text-xs text-rose-600">ID 格式无效。</p>}</div><div className="space-y-1.5"><Label>显示名称</Label><Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="例如 设备折旧率" /></div><div className="space-y-1.5"><Label>语义说明</Label><Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="说明定义边界及使用场景。" /></div></div><DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button><Button disabled={!valid} onClick={submit}>添加到变更</Button></DialogFooter></DialogContent></Dialog>;
}

function SubmitDialog({ open, onOpenChange, operations, warnings, onSubmit, busy }: { busy: boolean; open: boolean; onOpenChange: (value: boolean) => void; operations: ChangeOperation[]; warnings: string[]; onSubmit: (reason: string) => void }) {
  const [reason, setReason] = useState(""); const risk = operations.some((op) => ["schema", "model", "business_constraint", "business_rule"].includes(op.targetKind)) ? "高" : warnings.length || operations.some((op) => (op.before?.refs ?? 0) > 2) ? "中" : "低";
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[88vh] overflow-hidden p-0 sm:max-w-3xl"><DialogHeader className="border-b px-6 py-5"><DialogTitle>生成 ChangeSet</DialogTitle><DialogDescription>逐项检查结构化差异，再提交给本体管理员审核。</DialogDescription></DialogHeader><ScrollArea className="max-h-[58vh]"><div className="space-y-5 p-6"><div className="flex items-center gap-3 rounded-xl border bg-muted p-4"><ShieldCheck className="size-5 text-sky-600" /><div className="flex-1"><p className="text-sm font-semibold">校验通过</p><p className="text-xs text-muted-foreground">{operations.length} 项变更 · {risk}风险 · {warnings.length} 个警告</p></div></div>{operations.map((op) => <div key={op.id} className="overflow-hidden rounded-2xl border"><div className="flex items-center justify-between px-4 py-3"><div><p className="text-sm font-semibold">{op.targetId}</p><p className="text-xs text-muted-foreground">{op.type} · {kindMeta[op.targetKind].label}</p></div><Badge variant="outline">{op.after?.sourcePath ?? op.before?.sourcePath}</Badge></div><pre className="max-h-64 overflow-auto border-t border-slate-800 bg-slate-950 p-4 text-xs leading-5 text-cyan-200">{yamlPreview(op)}</pre></div>)}<div className="space-y-1.5"><Label>变更原因</Label><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="说明为什么需要这组变更，以及预期影响。" /></div></div></ScrollArea><DialogFooter className="border-t px-6 py-4"><Button variant="outline" onClick={() => onOpenChange(false)}>返回修改</Button><Button disabled={busy || !reason.trim()} onClick={() => { onSubmit(reason.trim()); }}><Send />{busy ? "正在提交…" : "提交审核"}</Button></DialogFooter></DialogContent></Dialog>;
}

function OntologyStudio({ active, view }: { active: boolean; view: "studio" | "control" }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [definitions, setDefinitions] = useState<OntologyDefinition[]>([]); const [operations, setOperations] = useState<ChangeOperation[]>([]);
  const [baselineDefinitions, setBaselineDefinitions] = useState<OntologyDefinition[]>([]);
  const { session } = useWorkspaceSession();
  const canPropose = session.permissions.includes("propose");
  const [draftConflict, setDraftConflict] = useState("");
  const operationsRef = useRef(operations);
  const syncSequence = useRef(0);
  const proposalKey = useRef<{ signature: string; key: string } | null>(null);
  useEffect(() => { operationsRef.current = operations; }, [operations]);
  const [connection, setConnection] = useState<ApiConnectionState>("connecting"); const [metadata, setMetadata] = useState<StudioMetadata | null>(null); const [syncing, setSyncing] = useState(true); const [mutationBusy, setMutationBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null); const [search, setSearch] = useState(""); const [filterKind, setFilterKind] = useState<"all" | DefinitionKind>("all"); const [lifecycle, setLifecycle] = useState<"all" | Lifecycle>("all"); const [storage, setStorage] = useState("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selectedIdsRef = useRef(selectedIds);
  const chooseNodes = (ids: string[]) => { selectedIdsRef.current = ids; setSelectedIds(ids); setSelectedId(ids.at(-1) ?? null); };
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantTab, setAssistantTab] = useState<AssistantTab>("draft");
  const openAssistant = (tab?: AssistantTab) => { if (tab) setAssistantTab(tab); setAssistantOpen(true); };
  const toggleAssistant = useCallback(() => setAssistantOpen(value => !value), []);
  const [expert, setExpert] = useState(false); const [createOpen, setCreateOpen] = useState(false); const [submitOpen, setSubmitOpen] = useState(false); const [flow, setFlow] = useState<ReactFlowInstance<StudioNode, StudioEdge> | null>(null);
  const [workspaceLayout, dispatchLayout] = useReducer(workspaceLayoutReducer, initialWorkspaceLayout);
  const panels = visibleWorkspacePanels(workspaceLayout);
  const [compact, setCompact] = useState(false); const [focusMode, setFocusMode] = useState(false); const [marqueeMode, setMarqueeMode] = useState(false); const [nodePositions, setNodePositions] = useState<NodePositions>({}); const [focusPositions, setFocusPositions] = useState<NodePositions>({}); const [commandOpen, setCommandOpen] = useState(false); const [editSignal, setEditSignal] = useState(0); const [relatedRequest, setRelatedRequest] = useState<{ id: string } | null>(null); const [bindingConceptId, setBindingConceptId] = useState<string | null>(null); const [endpointRelationId, setEndpointRelationId] = useState<string | null>(null);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const appliedLayoutRevision = useRef(layoutRevision);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [domain, setDomain] = useState("");
  const canvasRef = useRef<HTMLElement>(null);
  const [allLinks, setAllLinks] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 1200, height: 720 });
  const [filterPositions, setFilterPositions] = useState<NodePositions>({});
  const [helpOpen, setHelpOpen] = useState(false);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const { width, height } = canvas.getBoundingClientRect();
        if (width && height) setCanvasSize(current => current.width === width && current.height === height ? current : { width, height });
      });
    });
    observer.observe(canvas);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, []);
  const refreshFromBackend = async (announce = true, discardDraft = false) => {
    const sequence = ++syncSequence.current;
    setSyncing(true);
    try {
      const snapshot = await loadStudioSnapshot();
      if (sequence !== syncSequence.current) return false;
      let rebased;
      try { rebased = rebaseDraft(snapshot.definitions, discardDraft ? [] : operationsRef.current); }
      catch (error) {
        setDraftConflict(error instanceof Error ? error.message : "草稿冲突");
        setConnection("connected");
        return false;
      }
      setDraftConflict("");
      setDefinitions(canPropose ? rebased.definitions : rebased.definitions.map(item => ({ ...item, readOnly: true })));
      operationsRef.current = rebased.operations;
      setOperations(rebased.operations);
      setBaselineDefinitions(snapshot.definitions);
      setMetadata(snapshot.metadata);
      setConnection("connected");
      const available = new Set(snapshot.definitions.map((item) => item.id));
      const retained = selectedIdsRef.current.filter((id) => available.has(id));
      chooseNodes(retained);
      if (announce) toast.success("已从 KnowledgeOS API 同步控制面");
      return true;
    } catch (error) {
      if (sequence !== syncSequence.current) return false;
      setConnection(error instanceof ApiError ? error.connectionState : "offline");
      if (announce) toast.error(error instanceof Error ? error.message : "无法连接 KnowledgeOS API");
      return false;
    } finally {
      if (sequence === syncSequence.current) setSyncing(false);
    }
  };
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => { void refreshFromBackend(false); }, 0);
    return () => window.clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, canPropose]);
  const inspectDefinition = (id: string) => {
    chooseNodes([id]); setRelatedRequest(null); setEditSignal(0); setHoveredId(null);
    dispatchLayout({ type: "select" });
    if (compact) dispatchLayout({ type: "close", side: "left" });
  };
  const selectDefinition = (id: string) => { inspectDefinition(id); setFocusPositions({}); setFocusMode(true); };
  const clearSelection = () => { setHoveredId(null); chooseNodes([]); setFocusPositions({}); setFocusMode(false); setRelatedRequest(null); };
  const changeFilter = (change: () => void) => { clearSelection(); setFilterPositions({}); dispatchLayout({ type: "close", side: "right" }); change(); };
  const clearFilters = () => changeFilter(() => { setSearch(""); setFilterKind("all"); setLifecycle("all"); setStorage("all"); setDomain(""); });
  const linkedDefinition = searchParams.get("definition") ?? "";
  const linkedAvailable = definitions.some(item => item.id === linkedDefinition);
  const followDefinition = useEffectEvent((id: string) => { clearFilters(); selectDefinition(id); });
  useEffect(() => {
    if (!active || !linkedDefinition || !linkedAvailable) return;
    // Wait for the registry projection before centering the linked card.
    const frame = requestAnimationFrame(() => followDefinition(linkedDefinition));
    return () => cancelAnimationFrame(frame);
  }, [active, linkedDefinition, linkedAvailable]);
  const quickEditDefinition = (id: string) => { selectDefinition(id); dispatchLayout({ type: "open", side: "right" }); setEditSignal((value) => value + 1); };
  const showRelatedDefinitions = (id: string) => { selectDefinition(id); setRelatedRequest({ id }); dispatchLayout({ type: "open", side: "right" }); };
  const manageBindings = (id: string) => { chooseNodes([id]); setBindingConceptId(id); };
  const manageEndpoints = (id: string) => { chooseNodes([id]); setEndpointRelationId(id); };
  const visibleDefinitions = useMemo(() => whiteboardDefinitions(definitions), [definitions]);
  const domains = useMemo(() => workDomains(definitions), [definitions]);
  const currentDomain = domains.find(item => item.id === domain);
  const domainIds = useMemo(() => domain ? domainDefinitionIds(definitions, domain) : null, [definitions, domain]);
  const domainDefinitions = useMemo(() => domainIds ? visibleDefinitions.filter(definition => domainIds.has(definition.id)) : visibleDefinitions, [visibleDefinitions, domainIds]);
  const selected = visibleDefinitions.find((item) => item.id === selectedId) ?? null;
  const bindingConcept = definitions.find((item) => item.id === bindingConceptId && item.kind === "concept") ?? null;
  const endpointRelation = definitions.find((item) => item.id === endpointRelationId && item.kind === "relation") ?? null;
  const dependencyEdges = useMemo(() => definitionEdges(definitions, true), [definitions]);
  const hasFilters = Boolean(domain || search.trim() || filterKind !== "all" || lifecycle !== "all" || storage !== "all");
  const matchingDefinitions = useMemo(() => domainDefinitions.filter(definition => matchesDefinitionFilters(definition, { search, kind: filterKind, lifecycle, storage })), [domainDefinitions, search, filterKind, lifecycle, storage]);
  const matchingIds = useMemo(() => new Set(matchingDefinitions.map(definition => definition.id)), [matchingDefinitions]);
  // Keep the selected card and the exit action visible beside or above its details.
  const stackedInspector = canvasSize.width < 760 && panels.right && !!selected && !assistantOpen;
  const canvasArea = useMemo(() => {
    const { width, height } = canvasSize;
    let left = Math.max(76, panels.left ? 92 + Math.min(300, width - 92) : 0, hasFilters && (searchOpen || filterOpen) ? 92 + Math.min(300, width - 100) : 0);
    let right = panels.right && selected && !stackedInspector ? 32 + Math.min(360, width - 92) : 16;
    // Small screens use full panel overlays, leaving no usable area beside them.
    if (width - left - right < 180) { left = 76; right = 16; }
    const top = focusMode ? (width < 768 ? 76 : 60) : 24;
    return { x: left, y: top, width: Math.max(1, width - left - right), height: Math.max(1, height - top - (focusMode ? 56 : 72)) };
  }, [canvasSize, panels.left, panels.right, selected, stackedInspector, focusMode, hasFilters, searchOpen, filterOpen]);
  const [allNodes, setAllNodes] = useState<StudioNode[]>([]);
  useEffect(() => {
    const projectedNodes = graphNodes(visibleDefinitions, dependencyEdges, selectedId, selectedIds, nodePositions, showRelatedDefinitions, manageBindings, manageEndpoints);
    const resetPositions = appliedLayoutRevision.current !== layoutRevision;
    setAllNodes((current) => reconcileCanvasNodes(current, projectedNodes, resetPositions));
    appliedLayoutRevision.current = layoutRevision;
  // These handlers are recreated during render but only carry the current definition actions.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleDefinitions, dependencyEdges, selectedId, selectedIds, nodePositions, layoutRevision]);
  const focusedEdges = useMemo(() => focusedDefinitionEdges(selectedId, visibleDefinitions, dependencyEdges), [selectedId, visibleDefinitions, dependencyEdges]);
  const relatedIds = useMemo(() => focusedDefinitionIds(selectedId, visibleDefinitions, dependencyEdges), [dependencyEdges, selectedId, visibleDefinitions]);
  const relatedDefinitions = useMemo(() => domainDefinitions.filter((item) => item.id !== selectedId && relatedIds.has(item.id)), [domainDefinitions, relatedIds, selectedId]);
  const nodes = useMemo(() => {
    const matchingNodes = hasFilters ? allNodes.filter(node => matchingIds.has(node.id)) : allNodes;
    // A type filter would otherwise hide every related card of another kind.
    // Keep the work domain and restore the filtered grid on exit.
    if (focusMode) {
      const neighbors = allNodes.filter(node => relatedIds.has(node.id) && (!domainIds || domainIds.has(node.id)));
      const order: DefinitionKind[] = selected?.kind === "concept"
        ? ["relation", "concept", "predicate", "model", "business_constraint", "business_rule"] : allKinds;
      return layoutRelatedNodes(neighbors, node => node.data.definition.kind, order, selectedId, canvasArea, focusPositions, focusedEdges);
    }
    if (domain) return layoutFocusedNodes(matchingNodes, node => node.data.definition.kind, allKinds, null, filterPositions);
    return hasFilters ? layoutFilteredNodes(matchingNodes, canvasArea, filterPositions) : allNodes;
  }, [allNodes, domain, domainIds, hasFilters, matchingIds, canvasArea, filterPositions, focusMode, relatedIds, selectedId, selected?.kind, focusPositions, focusedEdges]);
  const highlightId = nodes.some(node => node.id === selectedId) ? selectedId : !focusMode && nodes.some(node => node.id === hoveredId) ? hoveredId : null;
  const edges = useMemo(() => graphEdges(nodes, highlightId, focusMode ? focusedEdges : dependencyEdges,
    !allLinks && !focusMode && nodes.length > 12, focusMode), [nodes, highlightId, allLinks, focusMode, focusedEdges, dependencyEdges]);
  // Style only the rendered graph. Hover must not feed back into node
  // measurements, the focus layout, the inspector or the saved viewport.
  const preview = useMemo(() => {
    const trace = directRelationships(focusMode ? hoveredId : null, edges);
    if (!trace) return { nodes, edges };
    return {
      nodes: nodes.map(node => ({ ...node, className: cn(node.className, node.id === trace.id
        ? "relationship-origin" : trace.neighbors.has(node.id) ? "relationship-neighbor" : "relationship-muted") })),
      edges: edges.map(edge => {
        const direct = trace.links.has(edge.id);
        const stroke = direct ? "var(--brand-blue)" : "var(--wire)";
        return { ...edge, className: direct ? "relationship-direct" : "relationship-muted",
          zIndex: direct ? 2 : 0,
          markerEnd: { type: MarkerType.ArrowClosed, width: 11, height: 11, color: stroke },
          style: { ...edge.style, stroke, strokeWidth: direct ? 3.4 : 1.6, opacity: direct ? 1 : .22 } };
      }),
    };
  }, [nodes, edges, focusMode, hoveredId]);
  const browseItems = useMemo(() => matchingDefinitions.filter(item => item.kind === selected?.kind), [matchingDefinitions, selected?.kind]);
  const browseIndex = browseItems.findIndex(item => item.id === selectedId);
  const browseDefinition = focusMode ? selectDefinition : inspectDefinition;
  const connectionDetails = useEdgeInspector(preview.edges, edge => {
    const link = dependencyEdges.find(item => item.id === edge.id);
    const name = (id: string) => displayName(nodes.find(node => node.id === id)!.data.definition);
    return { title: link ? linkNames[link.relation] : "关联定义", source: name(edge.source), target: name(edge.target) };
  }, browseDefinition);
  useRevealCard(flow, canvasRef, active && view === "studio" && selectedIds.length === 1 ? selectedId : null,
    ".canvas-inspector-panel", String(panels.right), focusMode);
  const fitVisibleCanvas = () => {
    const viewport = focusMode ? relationshipViewport(nodes, canvasArea) : canvasViewportForNodes(nodes, canvasArea);
    if (viewport) void flow?.setViewport(viewport, { duration: 220 });
  };
  const errors = useMemo(() => definitions.flatMap((item) => {
    const itemErrors: string[] = [];
    if (!item.label.trim()) itemErrors.push(`${item.id} 缺少显示名称`);
    if (item.lifecycle === "deprecated" && item.refs > 0 && !item.config.equivalent_to && !item.config.migration_notes) itemErrors.push(`${item.id} 被引用，弃用时需要替代项或迁移说明`);
    if (item.kind === "concept") {
      const ids = (item.bindings ?? []).map((binding) => binding.predicateId);
      if (new Set(ids).size !== ids.length) itemErrors.push(`${item.id} 存在重复的判断类型绑定`);
      (item.bindings ?? []).forEach((binding) => {
        const predicate = definitions.find((definition) => definition.id === binding.predicateId);
        if (!predicate || predicate.kind !== "predicate") itemErrors.push(`${item.id} 引用了未注册的判断类型 ${binding.predicateId}`);
      });
    }
    if (item.kind === "predicate") {
      if (!authorityOptions.includes(String(item.config.authority))) itemErrors.push(`${item.id} 引用了未知权威策略 ${String(item.config.authority)}`);
      if (!freshnessOptions.includes(String(item.config.freshness))) itemErrors.push(`${item.id} 引用了未知新鲜度策略 ${String(item.config.freshness)}`);
      if (!provenanceOptions.includes(String(item.config.provenance_tier))) itemErrors.push(`${item.id} 引用了未知溯源等级 ${String(item.config.provenance_tier)}`);
    }
    if (item.kind === "relation") {
      const keys = (item.endpoints ?? []).map((endpoint) => `${endpoint.sourceConceptId}->${endpoint.targetConceptId}`);
      if (new Set(keys).size !== keys.length) itemErrors.push(`${item.id} 存在重复的有向概念连接`);
      (item.endpoints ?? []).forEach((endpoint) => {
        const source = definitions.find((definition) => definition.id === endpoint.sourceConceptId);
        const target = definitions.find((definition) => definition.id === endpoint.targetConceptId);
        if (!source || source.kind !== "concept") itemErrors.push(`${item.id} 的源概念 ${endpoint.sourceConceptId} 不存在`);
        if (!target || target.kind !== "concept") itemErrors.push(`${item.id} 的目标概念 ${endpoint.targetConceptId} 不存在`);
      });
      const relationMode = item.relationMode ?? "simple";
      if (relationMode !== "simple") {
        if (!item.reification) itemErrors.push(`${item.id} 缺少实体化关系模板`);
        else {
          const nodeType = definitions.find((definition) => definition.id === item.reification?.nodeType);
          if (!nodeType || nodeType.kind !== "concept") itemErrors.push(`${item.id} 的实体化节点类型 ${item.reification.nodeType} 不存在`);
          if (relationMode === "reified" && item.reification.identity !== "required") itemErrors.push(`${item.id} 设置为必须实体化时必须拥有稳定 ID`);
          const propertyIds = item.reification.properties.map((binding) => binding.predicateId);
          if (new Set(propertyIds).size !== propertyIds.length) itemErrors.push(`${item.id} 的实体化模板存在重复判断类型`);
          propertyIds.forEach((predicateId) => {
            const predicate = definitions.find((definition) => definition.id === predicateId);
            if (!predicate || predicate.kind !== "predicate") itemErrors.push(`${item.id} 的实体化模板引用了未注册判断类型 ${predicateId}`);
          });
        }
      }
    }
    if (item.kind === "domain") {
      const retrieval = asRecord(item.config.retrieval);
      asStringArray(retrieval.relation_types).forEach((id) => {
        if (!definitions.some((definition) => definition.kind === "relation" && definition.id === id)) itemErrors.push(`${item.id} 引用了未知关系 ${id}`);
      });
      asStringArray(retrieval.predicate_priority).forEach((id) => {
        if (!definitions.some((definition) => definition.kind === "predicate" && definition.id === id)) itemErrors.push(`${item.id} 引用了未知判断类型 ${id}`);
      });
      asStringArray(item.config.required_models).forEach((id) => {
        if (!definitions.some((definition) => definition.kind === "model" && definition.config.model_id === id)) itemErrors.push(`${item.id} 引用了未知模型 ${id}`);
      });
    }
    if (item.kind === "connector") {
      const node = asRecord(item.config.node);
      if (!definitions.some((definition) => definition.kind === "concept" && definition.id === node.type)) itemErrors.push(`${item.id} 映射到未知概念 ${String(node.type)}`);
      const mapped = [...Object.keys(asRecord(item.config.attrs)), ...Object.keys(asRecord(item.config.assertions))];
      mapped.forEach((id) => { if (!definitions.some((definition) => definition.kind === "predicate" && definition.id === id)) itemErrors.push(`${item.id} 映射到未知判断类型 ${id}`); });
    }
    if (item.kind === "model") {
      if (!item.config.model_id || !/^\d+\.\d+\.\d+$/.test(String(item.config.version ?? "")) || !item.config.output_unit || !Array.isArray(item.config.inputs) || !item.config.inputs.length || !asRecord(item.config.formula).op) itemErrors.push(`${item.id} 缺少有效的版本、输入、公式或输出单位`);
    }
    if (item.kind === "business_constraint" || item.kind === "business_rule") {
      const scope = asRecord(item.config.scope);
      const inputRows = Array.isArray(item.config.inputs) ? item.config.inputs.map(asRecord) : [];
      const checkRows = Array.isArray(item.config.checks) ? item.config.checks.map(asRecord) : [];
      const subject = definitions.find((definition) => definition.kind === "concept" && definition.id === scope.subject_concept);
      const candidate = definitions.find((definition) => definition.kind === "concept" && definition.id === scope.candidate_concept);
      if (!/^\d+\.\d+\.\d+$/.test(String(item.config.version ?? ""))) itemErrors.push(`${item.id} 需要有效语义版本`);
      if (!subject || (item.kind === "business_rule" && !candidate)) itemErrors.push(`${item.id} 缺少已注册的适用概念`);
      if (!inputRows.length || inputRows.length > 20 || !checkRows.length || checkRows.length > 20) itemErrors.push(`${item.id} 需要 1–20 个输入和条件`);
      const names = inputRows.map((input) => String(input.id ?? ""));
      if (new Set(names).size !== names.length || names.some((name) => !/^[a-z][a-z0-9_]*$/.test(name))) itemErrors.push(`${item.id} 输入变量名重复或格式无效`);
      inputRows.forEach((input) => {
        const context = asRecord(scope.context_concepts)[String(input.role)];
        const concept = input.role === "candidate" ? candidate : input.role === "subject" ? subject : definitions.find(definition => definition.kind === "concept" && definition.id === context);
        const predicate = definitions.find((definition) => definition.kind === "predicate" && definition.id === input.predicate);
        if (!predicate || !concept || (input.role !== "subject" && (item.kind !== "business_rule" || input.role !== "candidate" && !context)) || ((concept.bindings ?? []).length > 0 && !(concept.bindings ?? []).some((binding) => binding.predicateId === input.predicate))) itemErrors.push(`${item.id} 的输入 ${String(input.id)} 未绑定到适用概念的注册判断类型`);
      });
      checkRows.forEach((check) => {
        const right = asRecord(check.right);
        if (!names.includes(String(check.left)) || !["eq", "ne", "gt", "gte", "lt", "lte"].includes(String(check.operator)) || !(Object.keys(right).length === 1 && ("value" in right || ("input" in right && names.includes(String(right.input)))))) itemErrors.push(`${item.id} 存在不完整的比较条件`);
      });
      if (scope.relation_type && !definitions.some((definition) => definition.kind === "relation" && definition.id === scope.relation_type && (definition.endpoints ?? []).some((edge) => edge.sourceConceptId === scope.subject_concept && edge.targetConceptId === scope.candidate_concept))) itemErrors.push(`${item.id} 的关系类型不允许当前概念方向`);
      const baseline = baselineDefinitions.find((definition) => definition.id === item.id);
      if (baseline && operations.some((operation) => operation.targetId === item.id) && String(baseline.config.version) === String(item.config.version)) itemErrors.push(`${item.id} 修改后必须递增语义版本`);
    }
    if (item.kind === "unit") {
      if (!/^\d+\.\d+\.\d+$/.test(String(item.config.version ?? "")) || !item.config.dimension || !Number.isFinite(Number(item.config.factor_to_base)) || Number(item.config.factor_to_base) <= 0) itemErrors.push(`${item.id} 缺少有效的版本、量纲或正数换算系数`);
    }
    if (item.kind === "currency") {
      if (!/^\d+\.\d+\.\d+$/.test(String(item.config.version ?? "")) || !Number.isInteger(item.config.minor_units) || Number(item.config.minor_units) < 0 || Number(item.config.minor_units) > 6) itemErrors.push(`${item.id} 缺少有效版本或货币小数位`);
    }
    if (item.id === "schema:canonical_node" && !asStringArray(item.config.required_knowledge).includes("logic_refs")) itemErrors.push(`${item.id} 缺少 logic_refs 契约`);
    return itemErrors;
  }), [definitions, baselineDefinitions, operations]);
  const warnings = useMemo(() => Array.from(new Set(operations.flatMap((op) => {
    const itemWarnings: string[] = [];
    if (op.targetKind === "relation" && op.after?.config.domain_range === "undeclared") itemWarnings.push(`${op.targetId} 尚未声明 domain/range`);
      if ((op.before?.refs ?? 0) > 2) itemWarnings.push(`${op.targetId} 的引用范围较大`);
      if (op.targetKind === "business_constraint" || op.targetKind === "business_rule") itemWarnings.push(`${op.targetId} 需递增版本、试算回归并由独立审核人批准`);
    if (op.targetKind === "concept" && JSON.stringify(op.before?.bindings ?? []) !== JSON.stringify(op.after?.bindings ?? [])) {
      itemWarnings.push(`${op.targetId} 的概念形状属于目标契约，发布前需要编译器支持`);
      if ((op.before?.bindings?.length ?? 0) > (op.after?.bindings?.length ?? 0) && (op.before?.refs ?? 0) > 0) itemWarnings.push(`${op.targetId} 已解绑判断类型，请核对现有实体影响`);
    }
    if (op.targetKind === "relation" && JSON.stringify(op.before?.endpoints ?? []) !== JSON.stringify(op.after?.endpoints ?? [])) itemWarnings.push(`${op.targetId} 的 domain/range 属于目标契约，发布前需要校验器支持`);
    if (op.targetKind === "relation" && (op.before?.relationMode !== op.after?.relationMode || JSON.stringify(op.before?.reification ?? null) !== JSON.stringify(op.after?.reification ?? null))) itemWarnings.push(`${op.targetId} 的实体化关系模板属于目标契约，发布前需要节点编译支持`);
    if (op.targetKind === "model" || op.targetKind === "unit" || op.targetKind === "currency") itemWarnings.push(`${op.targetId} 需递增版本、试算回归并由独立审核人批准`);
    return itemWarnings;
  }))), [operations]);

  const stageUpdate = (next: OntologyDefinition, preferredType?: ChangeOperationType) => {
    setDefinitions((items) => items.map((item) => item.id === next.id ? next : item));
    setOperations((items) => stageDefinitionOperation(items, next, baselineDefinitions, preferredType));
  };
  const handleNodeChanges = (changes: NodeChange<StudioNode>[]) => {
    if (focusMode || hasFilters) {
      const moved = changes.filter((change): change is Extract<NodeChange<StudioNode>, { type: "position" }> => change.type === "position" && !!change.position);
      if (moved.length) (focusMode ? setFocusPositions : setFilterPositions)((current) => {
        const next = { ...current };
        moved.forEach((change) => { next[change.id] = change.position!; });
        return next;
      });
    }
    const persistentChanges = focusMode || hasFilters ? changes.filter((change) => change.type !== "position") : changes;
    if (persistentChanges.length) setAllNodes((current) => applyNodeChanges(persistentChanges, current));
    if (changes.some((change) => change.type === "select")) {
      const next = selectionAfterChanges(selectedIdsRef.current, changes);
      selectedIdsRef.current = next;
      setSelectedIds(next);
      const latest = [...changes].reverse().find((change): change is Extract<NodeChange<StudioNode>, { type: "select" }> => change.type === "select" && change.selected);
      setSelectedId(latest?.id ?? next.at(-1) ?? null);
      if (next.length === 0) { setFocusPositions({}); setFocusMode(false); }
    }
  };
  const handleNodeDragStop = () => {
    if (focusMode || hasFilters) return;
    const dragged = flow?.getNodes() ?? [];
    setNodePositions((current) => {
      const next = { ...current };
      dragged.forEach((node) => { next[node.id] = node.position; });
      return next;
    });
  };
  const resetLayout = () => {
    canvasEntered.current = false;
    setNodePositions({}); setFocusPositions({}); setFilterPositions({}); setLayoutRevision(value => value + 1);
  };
  const createDefinition = (definition: OntologyDefinition) => { setDefinitions((items) => [...items, definition]); setOperations((items) => [...items, { id: `op-${Date.now()}`, type: "create", targetId: definition.id, targetKind: definition.kind, before: null, after: definition }]); selectDefinition(definition.id); toast.success(`${definition.label} 已加入当前变更`); };
  const createAndBindPredicate = (predicate: OntologyDefinition, conceptId: string) => {
    const concept = definitions.find((item) => item.id === conceptId && item.kind === "concept");
    if (!concept) return;
    const nextConcept = { ...concept, bindings: [...(concept.bindings ?? []), { predicateId: predicate.id, required: false, cardinality: "inherit" as const, group: predicate.config.storage_mode === "attr" ? "profile" as const : "governance" as const }] };
    setDefinitions((items) => [...items.map((item) => item.id === conceptId ? nextConcept : item), predicate]);
    setOperations((items) => stageDefinitionOperation(stageDefinitionOperation(items, predicate, baselineDefinitions, "create"), nextConcept, baselineDefinitions, "update"));
    chooseNodes([conceptId]); setFocusMode(true); toast.success(`${predicate.label} 已创建并绑定到 ${concept.label}`);
  };
  const createAndBindReificationPredicate = (predicate: OntologyDefinition, relationId: string) => {
    const relation = definitions.find((item) => item.id === relationId && item.kind === "relation");
    if (!relation) return;
    const currentReification = relation.reification ?? { nodeType: "relation", identity: "required" as const, properties: [] };
    const nextRelation = { ...relation, relationMode: relation.relationMode === "simple" || !relation.relationMode ? "reifiable" as const : relation.relationMode, reification: { ...currentReification, properties: [...currentReification.properties, { predicateId: predicate.id, required: false, cardinality: "inherit" as const, group: predicate.config.storage_mode === "attr" ? "profile" as const : "governance" as const }] }, config: { ...relation.config, relation_mode: relation.relationMode === "simple" || !relation.relationMode ? "reifiable" : relation.relationMode } };
    setDefinitions((items) => [...items.map((item) => item.id === relationId ? nextRelation : item), predicate]);
    setOperations((items) => stageDefinitionOperation(stageDefinitionOperation(items, predicate, baselineDefinitions, "create"), nextRelation, baselineDefinitions, "update"));
    chooseNodes([relationId]); setFocusMode(true); toast.success(`${predicate.label} 已创建并绑定到 ${relation.label} 的实体化模板`);
  };
  const deleteSelected = () => { if (!selected) return; setDefinitions((items) => items.filter((item) => item.id !== selected.id)); setOperations((items) => { const existing = items.find((item) => item.targetId === selected.id); if (existing?.type === "create") return items.filter((item) => item.id !== existing.id); const op: ChangeOperation = { id: existing?.id ?? `op-${Date.now()}`, type: "delete", targetId: selected.id, targetKind: selected.kind, before: baselineDefinitions.find((item) => item.id === selected.id) ?? selected, after: null }; return existing ? items.map((item) => item.id === existing.id ? op : item) : [...items, op]; }); chooseNodes([]); toast.success("草稿已删除"); };
  const deprecateSelected = () => {
    if (!selected) return;
    const versioned = ["model", "unit", "currency", "business_constraint", "business_rule"].includes(selected.kind);
    const parts = String(selected.config.version ?? "1.0.0").split(".").map(Number);
    const config = versioned && parts.length === 3 && parts.every(Number.isInteger)
      ? { ...selected.config, version: `${parts[0]}.${parts[1]}.${parts[2] + 1}` } : selected.config;
    stageUpdate({ ...selected, lifecycle: "deprecated", config }, "deprecate");
    toast.message(versioned ? "已标记弃用并递增版本；请提交审核" : "已标记弃用，请补充替代项或迁移说明");
  };
  const submit = async (reason: string) => {
    const title = operations.length === 1 ? `${operations[0].targetId} 本体变更` : `${operations.length} 项本体定义变更`;
    const targetSource = Array.from(new Set(operations.map((op) => op.after?.sourcePath ?? op.before?.sourcePath).filter((path): path is string => Boolean(path)))).join(", ");
    const risk = operations.some((op) => ["schema", "model", "business_constraint", "business_rule"].includes(op.targetKind)) ? "high" as const : warnings.length || operations.some((op) => (op.before?.refs ?? 0) > 2) ? "normal" as const : "low" as const;
    if (connection === "connected") {
      if (draftConflict) { toast.error(draftConflict); return; }
      if (!canPropose) { toast.error("当前身份没有提案权限"); return; }
      setMutationBusy(true);
      try {
        const signature = JSON.stringify({ operations, reason, baseline: metadata?.registryFingerprint });
        if (proposalKey.current?.signature !== signature) proposalKey.current = { signature, key: crypto.randomUUID() };
        await proposeChangeSet({ title, reason, risk, targetSource, operations, baseRevision: metadata?.registryFingerprint, idempotencyKey: proposalKey.current.key });
        operationsRef.current = [];
        setOperations([]); setSubmitOpen(false); router.push("/changesets");
        if (!await refreshFromBackend(false, true)) toast.warning("提交已成功；请重新同步审核记录");
        toast.success("ChangeSet 已写入 KnowledgeOS 审核队列");
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "ChangeSet 提交失败");
      } finally {
        setMutationBusy(false);
      }
      return;
    }
    toast.error("连接恢复后才能提交，草稿已保留");
  };
  const reset = () => {
    operationsRef.current = []; setOperations([]); setDraftConflict(""); clearFilters();
    void refreshFromBackend(true, true);
  };
  const connectionLabel = { connecting: "正在连接", connected: "已连接", demo: "演示模式", unauthorized: "会话失效", forbidden: "权限不足", offline: "连接中断", unconfigured: "后端未配置" }[connection];

  const visibleNodeIds = nodes.map((node) => node.id).join("|");
  const canvasEntered = useRef(false);
  const viewportContext = useRef("");
  const unfilteredViewport = useRef<Viewport | null>(null);
  const unfocusedViewport = useRef<Viewport | null>(null);
  useEffect(() => {
    if (!active || view !== "studio" || !flow) return;
    if (focusMode && !unfocusedViewport.current) unfocusedViewport.current = flow.getViewport();
    if (hasFilters && !unfilteredViewport.current) unfilteredViewport.current = unfocusedViewport.current ?? flow.getViewport();
    if (!hasFilters && unfilteredViewport.current) {
      const viewport = unfilteredViewport.current;
      unfilteredViewport.current = null; viewportContext.current = "";
      if (!focusMode) unfocusedViewport.current = null;
      void flow.setViewport(viewport, { duration: 220 });
      return;
    }
    if (!focusMode && unfocusedViewport.current) {
      const viewport = unfocusedViewport.current;
      unfocusedViewport.current = null; viewportContext.current = "";
      // Filtered cards refit their temporary grid below; the full board returns
      // to the viewport that was visible before selecting a card.
      if (!hasFilters) { void flow.setViewport(viewport, { duration: 220 }); return; }
    }
    if (!nodes.length) return;
    const context = JSON.stringify([focusMode, selectedId, visibleNodeIds, canvasArea, domain, search, filterKind, lifecycle, storage, layoutRevision]);
    if (context === viewportContext.current) return;
    // Debounce typing, then fit the projected result positions rather than the
    // previous React Flow store. Overlay panels are excluded from the fit area.
    const timer = window.setTimeout(() => {
      viewportContext.current = context;
      if (!focusMode && !hasFilters && canvasEntered.current) return;
      // Start at a readable part of the model. A full registry can have hundreds
      // of definitions; fitting all of them would turn each card into a speck.
      const first = nodes.find(node => node.data.definition.kind === "concept") ?? nodes[0];
      const viewport = focusMode ? relationshipViewport(nodes, canvasArea)
        : hasFilters ? canvasViewportForNodes(nodes, canvasArea, 1)
        : registryEntryViewport(canvasArea, first.position, columns.relation - columns.concept, nodeSize.width);
      canvasEntered.current = true;
      if (viewport) void flow.setViewport(viewport, { duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 220 });
    }, focusMode ? 20 : 100);
    return () => window.clearTimeout(timer);
  // Refit when the visible set or canvas width changes, but not while dragging.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, view, flow, focusMode, selectedId, visibleNodeIds, canvasArea, domain, search, filterKind, lifecycle, storage, hasFilters, layoutRevision]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1179px)");
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    const typing = target?.closest("input, textarea, select, [contenteditable='true']");
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); setCommandOpen(true); return; }
    if (isAssistantShortcut(event)) { event.preventDefault(); toggleAssistant(); return; }
    if (typing || view !== "studio" || target?.closest("[role='dialog'],[role='menu'],[role='listbox']")) return;
    if (event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key) && browseIndex >= 0 && !assistantOpen) {
      const next = browseItems[browseIndex + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) { event.preventDefault(); browseDefinition(next.id); }
      return;
    }
    if (event.shiftKey && event.key.toLowerCase() === "f") { event.preventDefault(); dispatchLayout({ type: "toggle-focus" }); return; }
    if (event.key === "/") { event.preventDefault(); setSearchOpen(true); }
    else if (canPropose && event.key.toLowerCase() === "n") { event.preventDefault(); setCreateOpen(true); }
    else if (event.key.toLowerCase() === "b") { event.preventDefault(); setMarqueeMode((value) => !value); }
    else if (event.key.toLowerCase() === "v") { event.preventDefault(); setMarqueeMode(false); }
    else if (event.key.toLowerCase() === "f" && selectedId) { event.preventDefault(); setFocusMode((value) => !value); }
    else if (event.key === "[") { event.preventDefault(); dispatchLayout({ type: "toggle", side: "left" }); }
    else if (event.key === "]" && selectedId) { event.preventDefault(); dispatchLayout({ type: "toggle", side: "right" }); }
    else if (event.key === "Escape") { if (target?.closest(".assistant-dock")) return; if (workspaceLayout.focused) dispatchLayout({ type: "toggle-focus" }); else clearSelection(); }
    else if (event.shiftKey && event.code === "Digit1") { event.preventDefault(); fitVisibleCanvas(); }
    else if (event.shiftKey && event.code === "Digit2" && selectedId) { event.preventDefault(); const node = allNodes.find((item) => item.id === selectedId); if (node) flow?.fitView({ nodes: [node], padding: .7, duration: 320, maxZoom: 1.15 }); }
  });
  useEffect(() => {
    if (!active || view !== "studio") return;
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, view]);

  useEffect(() => {
    const modelContext = (document as Document & { modelContext?: ModelContextRegistration }).modelContext;
    if (!active || view !== "studio" || !modelContext) return;
    const controller = new AbortController();
    void Promise.all([
      modelContext.registerTool({
        name: "search_ontology",
        description: "按 ID、中文名称或语义说明搜索 KnowledgeOS 本体定义。",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string", description: "搜索词" } },
          required: ["query"],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute: ({ query }) => {
          const q = String(query ?? "").toLowerCase();
          const matches = definitions.filter((item) => `${item.id} ${item.label} ${item.description}`.toLowerCase().includes(q)).slice(0, 20);
          return { content: [{ type: "text", text: JSON.stringify(matches.map(({ id, kind, label, lifecycle, refs }) => ({ id, kind, label, lifecycle, refs }))) }] };
        },
      }, { signal: controller.signal }),
      canPropose && modelContext.registerTool({
        name: "create_ontology_draft",
        description: "在原型内创建概念类型、关系类型或判断类型草稿，并加入当前 ChangeSet。",
        inputSchema: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["concept", "relation", "predicate"] },
            id: { type: "string" },
            label: { type: "string" },
            description: { type: "string" },
          },
          required: ["kind", "id", "label", "description"],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false },
        execute: ({ kind, id, label, description }) => {
          const normalizedKind = String(kind) as DefinitionKind;
          const normalizedId = String(id).trim();
          if (!editableKinds.includes(normalizedKind) || !/^[a-z][a-z0-9_:-]*$/.test(normalizedId)) throw new Error("定义类型或 ID 格式无效");
          if (definitions.some((item) => item.id === normalizedId)) throw new Error(`ID 已存在：${normalizedId}`);
          createDefinition({
            id: normalizedId,
            kind: normalizedKind,
            label: String(label).trim(),
            description: String(description).trim(),
            lifecycle: "draft",
            sourcePath: normalizedKind === "predicate" ? `control/predicates/${normalizedId}.yaml` : "control/ontology/core.yaml",
            refs: 0,
            files: [],
            endpoints: normalizedKind === "relation" ? [] : undefined,
            relationMode: normalizedKind === "relation" ? "simple" : undefined,
            config: normalizedKind === "predicate" ? { value_type: "string", cardinality: "one", storage_mode: "attr", authority: "git_authored", freshness: "stable", provenance_tier: "C", write: "reviewed", equivalent_to: null } : normalizedKind === "relation" ? { domain_range: "undeclared", relation_mode: "simple", schema_support: "target-contract" } : { schema_support: "target-contract" },
          });
          return { content: [{ type: "text", text: `已创建草稿 ${normalizedId}，尚未写入真实 KnowledgeOS。` }] };
        },
      }, { signal: controller.signal }),
    ]).catch(() => undefined);
    return () => controller.abort();
  // The tool registration is intentionally refreshed only when its captured catalog changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, view, definitions, canPropose]);

  const workspaceMenu = <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="更多工作台操作"><MoreHorizontal /></Button></DropdownMenuTrigger><DropdownMenuContent side="right" align="start" className="w-60">
          <DropdownMenuLabel>本体建模 · {connectionLabel}</DropdownMenuLabel>
          <DropdownMenuLabel className="text-xs text-muted-foreground">视图</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => setExpert((value) => !value)}><Code2 />{expert ? "关闭专家模式" : "开启专家模式"}</DropdownMenuItem>
          {view === "studio" && <DropdownMenuItem onSelect={() => dispatchLayout({ type: "toggle-auto-hide" })}><PanelLeftClose />{workspaceLayout.autoHide ? "关闭侧栏自动收起" : "开启侧栏自动收起"}</DropdownMenuItem>}
          <DropdownMenuItem onSelect={resetLayout}><RotateCcw />复位白板布局</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs text-muted-foreground">数据</DropdownMenuLabel>
          <DropdownMenuItem disabled={syncing} onSelect={() => void refreshFromBackend(true)}><RefreshCw />重新同步 · {connectionLabel}</DropdownMenuItem>
          <DropdownMenuItem onSelect={reset}><RotateCcw />放弃草稿并重新载入</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setHelpOpen(true)}><CircleHelp />白板操作与快捷键</DropdownMenuItem>
        </DropdownMenuContent></DropdownMenu>;

  const catalog = <Catalog definitions={matchingDefinitions} selectedId={selectedId} onSelect={selectDefinition} onQuickEdit={quickEditDefinition} filterKind={filterKind} setFilterKind={kind => changeFilter(() => setFilterKind(kind))} />;
  const inspector = <Inspector navigation={<CardStepper label="定义" index={browseIndex} items={browseItems} onPick={browseDefinition} />} key={selected?.id ?? "empty"} definition={selected} definitions={definitions} relatedDefinitions={relatedDefinitions} expert={expert} editSignal={editSignal} relatedRequest={relatedRequest} onUpdate={stageUpdate} onDeprecate={deprecateSelected} onDelete={deleteSelected} onSelectRelated={selectDefinition} onCollapse={() => dispatchLayout({ type: "close", side: "right" })} onManageBindings={manageBindings} onManageEndpoints={manageEndpoints} onAssistant={() => openAssistant()} />;

  return <TooltipProvider><div className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
    <a className="skip-link" href="#workspace-content">跳到工作区</a>
    <div id="workspace-content" tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
    {draftConflict && <Alert variant="destructive"><AlertTitle>编辑冲突</AlertTitle><AlertDescription>{draftConflict}<Button variant="outline" onClick={reset}>放弃草稿并重新载入</Button></AlertDescription></Alert>}
    <div data-ontology-view="control" hidden={view !== "control"} className="min-h-0 flex-1"><ControlCenter actions={<><NavigationToggle />{workspaceMenu}</>} definitions={definitions} errors={errors} metadata={metadata} connection={connection} onOpenDefinition={(id) => { clearFilters(); selectDefinition(id); router.push("/"); }} onOpenKind={(kind) => { changeFilter(() => { setSearch(""); setFilterKind(kind); setLifecycle("all"); setStorage("all"); }); dispatchLayout({ type: "open", side: "left" }); router.push("/"); }} /></div>
    <div data-ontology-view="studio" hidden={view !== "studio"} className="flex min-h-0 flex-1 flex-col">
      <WorkspaceTitleBar title="本体建模" context={selected ? <><span className="size-2 flex-none rounded-full" style={{ background: kindMeta[selected.kind].color }} aria-hidden="true" /><small>{kindMeta[selected.kind].label}</small><strong>{displayName(selected)}</strong></> : <small>{currentDomain ? `${workDomainLabel(currentDomain)} · ` : ""}{domainDefinitions.length} 项定义</small>}
        assistant={{ open: assistantOpen, onToggle: toggleAssistant }}>
        {operations.length > 0 && <Button size="sm" disabled={errors.length > 0} onClick={() => setSubmitOpen(true)}><Send />提交 {operations.length} 项变更</Button>}
      </WorkspaceTitleBar>
      <div className="studio-workspace relative min-h-0 flex-1" data-workspace-focus={workspaceLayout.focused} data-stacked-inspector={stackedInspector}>
        <main ref={canvasRef} className="@container absolute inset-0 min-w-0 min-h-0 overflow-hidden bg-background">
          <div className="canvas-dock" role="toolbar" aria-label="本体白板工具" aria-orientation="vertical">
            <NavigationToggle />
            <ToolHint label="平移与选择" shortcut="V"><Button variant={!marqueeMode ? "secondary" : "ghost"} size="icon-sm" aria-label="平移与选择" aria-pressed={!marqueeMode} onClick={() => setMarqueeMode(false)}><MousePointer2 /></Button></ToolHint>
            <ToolHint label="框选" shortcut="B"><Button variant={marqueeMode ? "secondary" : "ghost"} size="icon-sm" aria-label="框选工具" aria-pressed={marqueeMode} onClick={() => setMarqueeMode(true)}><Scan /></Button></ToolHint>
            <span className="canvas-dock-separator" />
            {canPropose && <ToolHint label="新增定义" shortcut="N"><Button size="icon-sm" aria-label="新增定义" onClick={() => setCreateOpen(true)}><Plus /></Button></ToolHint>}
            <span className="canvas-dock-separator" />
            <Popover open={active && searchOpen} onOpenChange={setSearchOpen}><PopoverTrigger asChild><ToolHint label="搜索白板" shortcut="/"><Button variant={search ? "secondary" : "ghost"} size="icon-sm" aria-label="搜索当前白板"><Search /></Button></ToolHint></PopoverTrigger><PopoverContent side="right" align="start" className="canvas-tool-popover space-y-3"><h2 className="text-sm font-medium">搜索白板</h2><Input ref={searchInputRef} autoFocus aria-label="搜索当前白板" placeholder="搜索名称、ID 或说明…" value={search} onChange={event => changeFilter(() => setSearch(event.target.value))} />{search && <Button variant="ghost" size="sm" onClick={() => changeFilter(() => setSearch(""))}>清空搜索</Button>}<Button variant="outline" size="sm" className="w-full" aria-label="搜索定义与快速命令" onClick={() => { setSearchOpen(false); setCommandOpen(true); }}>定义与快捷命令<span className="ml-auto text-xs text-muted-foreground">⌘ / Ctrl K</span></Button></PopoverContent></Popover>
            <Popover open={active && filterOpen} onOpenChange={setFilterOpen}><ToolHint label={currentDomain ? `视图：${workDomainLabel(currentDomain)}` : "视图与筛选"}><PopoverTrigger asChild><Button variant={domain || filterKind !== "all" || lifecycle !== "all" || storage !== "all" ? "secondary" : "ghost"} size="icon-sm" aria-label="视图与筛选"><SlidersHorizontal /></Button></PopoverTrigger></ToolHint><PopoverContent side="right" align="start" className="canvas-tool-popover space-y-4"><h2 className="text-sm font-medium">视图与筛选</h2>
              <section className="space-y-2"><h3 className="text-xs font-medium text-muted-foreground">工作领域</h3><div role="group" aria-label="工作领域选项" className="space-y-1">{[{ id: "", label: "全部领域" }, ...domains].map(item => <Button key={item.id} variant={domain === item.id ? "secondary" : "ghost"} size="sm" className="w-full justify-between" aria-pressed={domain === item.id} onClick={() => changeFilter(() => setDomain(item.id))}>{workDomainLabel(item)}{domain === item.id && <Check />}</Button>)}</div>{!domains.length && <p className="text-xs text-muted-foreground">{definitions.length ? "当前知识库尚未配置工作领域。" : "连接知识库后可选择工作领域。"}</p>}</section>
              <section className="space-y-2"><h3 className="text-xs font-medium text-muted-foreground">类型</h3><div className="canvas-kind-options" role="group" aria-label="本体类型图例">{allKinds.map(kind => <button key={kind} aria-label={`按类型筛选${kindMeta[kind].label}`} aria-pressed={filterKind === kind} onClick={() => changeFilter(() => setFilterKind(filterKind === kind ? "all" : kind))}><span style={{ background: kindMeta[kind].color }} />{kindMeta[kind].label}</button>)}</div></section>
              <Choice label="生命周期" value={lifecycle} options={["all", "draft", "active", "deprecated", "merged", "retired"]} optionLabels={{all:"全部状态",draft:"草稿",active:"已启用",deprecated:"已弃用",merged:"已合并",retired:"已退役"}} onChange={value => changeFilter(() => setLifecycle(value as "all" | Lifecycle))} />
              <Choice label="存储模式" value={storage} options={["all","attr","assertion"]} optionLabels={{all:"全部存储",attr:"Attribute · 稳定属性",assertion:"Assertion · 判断断言"}} onChange={value => changeFilter(() => setStorage(value))} /><Button variant="ghost" size="sm" className="w-full" onClick={() => changeFilter(() => { setDomain(""); setFilterKind("all"); setLifecycle("all"); setStorage("all"); })}>清除全部</Button>
            </PopoverContent></Popover>
            <span className="canvas-dock-separator" />
            <ToolHint label="定义目录" shortcut="["><Button variant={panels.left ? "secondary" : "ghost"} size="icon-sm" aria-label={panels.left ? "收起左侧目录" : "展开左侧目录"} aria-pressed={panels.left} onClick={() => dispatchLayout({ type: "toggle", side: "left" })}><LayoutGrid /></Button></ToolHint>
            {selected && <ToolHint label="属性详情" shortcut="]"><Button variant={panels.right ? "secondary" : "ghost"} size="icon-sm" aria-label={panels.right ? "隐藏属性详情" : "显示属性详情"} aria-pressed={panels.right} onClick={() => dispatchLayout({ type: "toggle", side: "right" })}><PanelRightClose /></Button></ToolHint>}
            <ToolHint label={workspaceLayout.focused ? "退出专注" : "专注工作区"} shortcut="⇧F"><Button variant={workspaceLayout.focused ? "secondary" : "ghost"} size="icon-sm" aria-label={workspaceLayout.focused ? "退出专注工作区" : "专注工作区"} aria-pressed={workspaceLayout.focused} onClick={() => dispatchLayout({ type: "toggle-focus" })}><Focus /></Button></ToolHint>
            <span className="canvas-dock-separator" />
            {workspaceMenu}
          </div>
          <div className="absolute inset-0">
            {!definitions.length && <div className="canvas-empty-state"><div><Network className="mx-auto size-8 text-muted-foreground" strokeWidth={1.2} /><h2>从清晰的知识结构开始</h2><p>{syncing ? "正在连接知识库…" : connection === "unconfigured" ? "配置后端连接后，即可维护概念、关系与判断类型。" : "暂时无法加载知识结构，请检查连接后重试。"}</p><Button disabled={syncing} onClick={() => void refreshFromBackend()}>重新加载</Button></div></div>}
            <MeasurementBoundary><ReactFlow<StudioNode, StudioEdge>
              nodes={preview.nodes}
              edges={connectionDetails.displayedEdges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onInit={setFlow}
              onNodesChange={handleNodeChanges}
              className="ontology-board" data-relationship-focus={focusMode} onEdgeClick={connectionDetails.onClick}
              onNodeMouseEnter={(_, node) => setHoveredId(node.id)}
              onFocusCapture={event => {
                const target = event.target as Element;
                if (focusMode && target.matches(":focus-visible")) {
                  setHoveredId(target.closest<HTMLElement>(".react-flow__node")?.dataset.id ?? null);
                }
              }}
              onBlurCapture={() => setHoveredId(null)}
              onNodeDragStart={() => setHoveredId(null)}
              onNodeMouseLeave={() => setHoveredId(null)}
              onKeyDownCapture={event => {
                connectionDetails.onKey(event);
                const target = event.target as HTMLElement;
                if (event.key === "Enter" && target.matches(".react-flow__node") && target.dataset.id) {
                  event.stopPropagation(); event.preventDefault(); selectDefinition(target.dataset.id);
                }
              }}
              onNodeClick={(event, node) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                event.stopPropagation();
                requestAnimationFrame(() => selectDefinition(node.id));
              }}
              onNodeDragStop={handleNodeDragStop}
              onPaneClick={(event) => { clearSelection(); dispatchLayout({ type: "canvas-focus" }); if (canPropose && event.detail === 2) setCreateOpen(true); }}
              onMoveStart={(event) => { connectionDetails.close(); if (event) dispatchLayout({ type: "canvas-focus" }); }}
              fitView
              fitViewOptions={{ padding: .18, maxZoom: .9 }}
              minZoom={.01}
              maxZoom={1.5}
              nodesDraggable
              nodesConnectable={false}
              panOnDrag={!marqueeMode}
              selectionOnDrag={marqueeMode}
              selectionKeyCode="Shift" multiSelectionKeyCode={["Meta", "Control", "Shift"]} panActivationKeyCode="Space"
              deleteKeyCode={null}
              aria-label="KnowledgeOS 本体依赖图"
            >
              <Background color="var(--grid)" gap={20} size={1} />
              <BoardNavigator onAlign={moves => {
                handleNodeChanges(Array.from(moves, ([id, position]) => ({ type: "position", id, position })));
                if (!focusMode && !hasFilters) setNodePositions(current => ({ ...current, ...Object.fromEntries(moves) }));
              }} />
              {!focusMode && !hasFilters && <ViewportPortal>
                {allKinds.map(kind => {
                  const count = nodes.filter(node => node.data.definition.kind === kind).length;
                  return count > 0 && <button className="column-heading nodrag nopan" key={kind}
                    style={{ left: columns[kind], top: nodeLayout.top - 56, "--kind-color": kindMeta[kind].color } as React.CSSProperties}
                    title={`只看${kindMeta[kind].label}`} onClick={() => changeFilter(() => setFilterKind(kind))}>
                    <i />{kindMeta[kind].label}<span>{count}</span><SlidersHorizontal size={15} />
                  </button>;
                })}
              </ViewportPortal>}
              <Controls onFitView={fitVisibleCanvas} className="!overflow-hidden !rounded-lg !border !border-border !bg-card" />
              {focusMode && selected && <Panel position="top-center"
                style={{ left: canvasArea.x + canvasArea.width / 2, maxWidth: canvasArea.width, marginInline: 0 }}>
                <div className="canvas-focus-banner" role="status">正在查看 <strong>{displayName(selected)}</strong> 的关联{hasFilters
                ? <Button variant="ghost" size="sm" className="h-7" onClick={() => setFocusMode(false)}>返回筛选</Button>
                : <Button variant="ghost" size="sm" className="h-7" onClick={() => setFocusMode(false)}>显示全部</Button>}</div></Panel>}
              {hasFilters && !focusMode && <Panel position="top-right"><div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-xs"><span role="status">{currentDomain && `${workDomainLabel(currentDomain)} · `}显示 {nodes.length} / {domainDefinitions.length} 项</span><Button variant="ghost" size="icon-sm" aria-label="清除搜索与筛选" title="清除搜索与筛选" onClick={clearFilters}><X /></Button></div></Panel>}
              {!focusMode && nodes.length > 12 && <Panel position="bottom-left" className="board-links-panel">
                <div className="board-actions link-options">
                  <button aria-pressed={allLinks} title="切换精简连线与全部连线" onClick={() => setAllLinks(value => !value)}>
                    <Network />{allLinks ? "全部连线" : "精简连线"}
                  </button>
                  <span>单击卡片聚焦关联 · F 切换</span>
                </div>
              </Panel>}
            </ReactFlow></MeasurementBoundary>
            {connectionDetails.panel}
            {hasFilters && !nodes.length && <div className="absolute inset-0 flex items-center justify-center pl-16 pointer-events-none"><div role="status" className="pointer-events-auto rounded-xl border border-border bg-card p-6 text-center"><h2 className="text-sm font-medium">没有匹配的定义</h2><p className="mt-2 text-xs text-muted-foreground">请调整搜索词或筛选条件。</p><Button variant="outline" size="sm" className="mt-4" onClick={clearFilters}>清除搜索与筛选</Button></div></div>}
          </div>
          {operations.length > 0 && <div className="absolute bottom-4 left-1/2 z-20 flex w-[min(480px,calc(100%-24px))] -translate-x-1/2 items-center gap-3 rounded-xl border border-white/10 bg-ink p-3 text-white"><div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/10"><GitCompareArrows className="size-4 text-blue-200" /></div><div className="min-w-0 flex-1"><p className="text-xs font-semibold">{operations.length} 项变更待提交</p><p className="truncate text-xs text-slate-300">{errors.length ? `${errors.length} 个错误需要修复` : warnings.length ? `${warnings.length} 个警告` : "校验通过"}</p></div><Button size="sm" disabled={errors.length > 0} onClick={() => setSubmitOpen(true)} className="h-8 rounded-lg bg-primary text-white hover:bg-primary">查看并提交<ArrowRight /></Button></div>}
        </main>
        <aside hidden={!panels.left} className="canvas-catalog-panel canvas-context-panel" aria-label="本体定义目录">{catalog}</aside>
        {selected && <aside hidden={!panels.right || assistantOpen} className="canvas-inspector-panel canvas-context-panel" aria-label={`${selected.label} 属性详情`}>{inspector}</aside>}
        <SemanticAssistant open={active && assistantOpen} onOpenChange={setAssistantOpen} initialTab={assistantTab} onTabChange={setAssistantTab} definitions={baselineDefinitions} canPropose={connection === "connected" && canPropose} onSubmitted={() => refreshFromBackend(false)}
          detail={selected ? { label: selected.label, onShow: () => { setAssistantOpen(false); dispatchLayout({ type: "open", side: "right" }); } } : undefined} />
      </div>
    </div>
    </div>
    <Dialog open={active && helpOpen} onOpenChange={setHelpOpen}><DialogContent><DialogHeader><DialogTitle>白板操作与快捷键</DialogTitle><DialogDescription>单击卡片或按 Enter 查看详情并聚焦关联。悬停或按 Tab 定位卡片可突出直接关联的卡片和连线。继续点击关联卡片可切换焦点，按 F 返回原视图。精简模式默认只显示相邻卡片的连线，悬停或选中后显示该卡片的直接关联。拖动空白平移，拖动卡片调整位置。</DialogDescription></DialogHeader><div className="flex items-center justify-between gap-3 border-y border-border py-3"><Label htmlFor="canvas-auto-hide">工作区操作时自动收起面板</Label><Switch id="canvas-auto-hide" checked={workspaceLayout.autoHide} onCheckedChange={() => dispatchLayout({ type: "toggle-auto-hide" })} /></div><div className="grid grid-cols-[1fr_auto] gap-3 text-sm"><span>专注工作区 / 返回</span><kbd>⇧F / Esc</kbd><span>新增定义</span><kbd>N</kbd><span>同类上一项 / 下一项</span><kbd>Alt ↑ / ↓</kbd><span>框选 / 平移</span><kbd>B / V</kbd><span>对齐所选卡片</span><kbd>⇧ A</kbd><span>搜索白板 / 命令</span><kbd>/ / ⌘ K</kbd><span>切换目录 / 详情</span><kbd>[ / ]</kbd></div></DialogContent></Dialog>
    <CommandDialog open={active && commandOpen} onOpenChange={setCommandOpen} title="快速命令" description="搜索定义或执行当前白板操作" className="sm:max-w-xl">
      <CommandInput placeholder="搜索定义或输入命令…" />
      <CommandList>
        <CommandEmpty>没有匹配的定义或命令。</CommandEmpty>
        <CommandGroup heading="白板动作">
          {canPropose && <CommandItem onSelect={() => { setCreateOpen(true); setCommandOpen(false); }}><Plus />新增本体定义<CommandShortcut>N</CommandShortcut></CommandItem>}
          <CommandItem onSelect={() => { openAssistant(); setCommandOpen(false); }}><Sparkles />打开助手<CommandShortcut>⌘J</CommandShortcut></CommandItem>
          <CommandItem onSelect={() => { clearFilters(); setCommandOpen(false); requestAnimationFrame(() => flow?.fitView({ padding: .18, duration: 320, maxZoom: .9 })); }}><LayoutGrid />显示全部定义<CommandShortcut>Esc</CommandShortcut></CommandItem>
          <CommandItem disabled={!selectedId} onSelect={() => { if (selectedId) setFocusMode(true); setCommandOpen(false); }}><Focus />聚焦所选关联<CommandShortcut>F</CommandShortcut></CommandItem>
          <CommandItem onSelect={() => { dispatchLayout({ type: "toggle", side: "left" }); setCommandOpen(false); }}><PanelLeftClose />切换左侧栏<CommandShortcut>[</CommandShortcut></CommandItem>
          <CommandItem disabled={!selectedId} onSelect={() => { dispatchLayout({ type: "toggle", side: "right" }); setCommandOpen(false); }}><PanelRightClose />切换右侧详情<CommandShortcut>]</CommandShortcut></CommandItem>
          <CommandItem onSelect={() => { dispatchLayout({ type: "toggle-focus" }); setCommandOpen(false); }}><Scan />{workspaceLayout.focused ? "退出专注工作区" : "专注工作区"}<CommandShortcut>⇧F</CommandShortcut></CommandItem>
        </CommandGroup>
        <CommandGroup heading="本体定义">
          {domainDefinitions.map((item) => <CommandItem key={item.id} value={`${item.label} ${item.id} ${kindMeta[item.kind].label}`} onSelect={() => { selectDefinition(item.id); setCommandOpen(false); }}><span className="flex size-6 items-center justify-center rounded-md text-xs font-bold text-white" style={{ background: kindMeta[item.kind].color }}>{kindMeta[item.kind].short}</span><span>{item.label}</span><CommandShortcut>{item.id}</CommandShortcut></CommandItem>)}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
    <CreateDialog open={active && createOpen} onOpenChange={setCreateOpen} definitions={definitions} onCreate={createDefinition} /><ConceptBindingsDialog open={active && Boolean(bindingConceptId)} onOpenChange={(value) => { if (!value) setBindingConceptId(null); }} concept={bindingConcept} definitions={definitions} onUpdateConcept={stageUpdate} onCreateAndBind={createAndBindPredicate} /><RelationEndpointsDialog open={active && Boolean(endpointRelationId)} onOpenChange={(value) => { if (!value) setEndpointRelationId(null); }} relation={endpointRelation} definitions={definitions} onUpdateRelation={stageUpdate} onCreateAndBind={createAndBindReificationPredicate} /><SubmitDialog busy={mutationBusy} open={active && submitOpen} onOpenChange={setSubmitOpen} operations={operations} warnings={warnings} onSubmit={submit} />
  </div></TooltipProvider>;
}

export default function OntologyWorkspace({ active, view }: { active: boolean; view: "studio" | "control" }) { return <ReactFlowProvider><OntologyStudio active={active} view={view} /></ReactFlowProvider>; }
