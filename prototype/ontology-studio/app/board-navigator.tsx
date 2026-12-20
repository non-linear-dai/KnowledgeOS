"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { MiniMap, Panel, useReactFlow, useStore } from "@xyflow/react";
import { AlignStartVertical, Map as MapIcon, Scan, Minimize, Minus, Plus } from "lucide-react";
import { toast } from "sonner";
import { alignSelection, type FocusScope, type Point, type Trace } from "./board-layout";

type FocusControls = {
  active: boolean; scope: FocusScope; span: Trace["span"];
  toggle: () => void; update: (next: FocusScope) => void;
};

const directions = [
  ["upstream", "仅看上游", "上游"],
  ["both", "同时查看上下游", "上下游"],
  ["downstream", "仅看下游", "下游"],
] as const;

function ScopeControls({ scope, span, update }: FocusControls) {
  const { direction, depth } = scope;
  const max = direction === "both" ? Math.max(span.upstream, span.downstream) : span[direction];
  // Retain the requested depth when traversing a shorter branch.
  const visible = Math.min(depth ?? max, max);
  const changeDepth = (value: number | null) => update({ direction, depth: value });
  const empty = direction === "both" ? "无连接" : direction === "upstream" ? "无上游" : "无下游";
  return <div className="focus-scope" role="group" aria-label="聚焦范围">
    <div className="focus-direction" role="group" aria-label="展示方向">
      {directions.map(([value, label, text]) => <button key={value} type="button" data-direction={value}
        aria-pressed={direction === value} aria-label={label} title={label}
        onClick={() => update({ ...scope, direction: value })}>
        {value === "upstream" && <span aria-hidden="true">←</span>}{text}
        {value === "downstream" && <span aria-hidden="true">→</span>}
      </button>)}
    </div>
    <div className="focus-depth">
      <button type="button" aria-label="减少一层" title="减少一层" disabled={visible <= 1}
        onClick={() => changeDepth(visible - 1)}><Minus size={15} /></button>
      <select aria-label="展示层级" title={max ? `第 1 层是直接相连的节点，共 ${max} 层` : empty}
        value={depth === null || !max ? "" : visible} disabled={!max}
        onChange={event => changeDepth(event.target.value ? Number(event.target.value) : null)}>
        <option value="">{max ? "全部层级" : empty}</option>
        {Array.from({ length: max }, (_, index) => <option value={index + 1} key={index}>{index + 1} 层</option>)}
      </select>
      <button type="button" aria-label="增加一层" title="增加一层" disabled={visible >= max}
        onClick={() => changeDepth(visible + 1)}><Plus size={15} /></button>
    </div>
  </div>;
}

/** Only the navigator subscribes to zoom. Nodes keep their measured bounds and ports. */
export function BoardNavigator({ onAlign, focus }: {
  onAlign?: (moves: Map<string, Point>) => void;
  focus?: FocusControls;
}) {
  const focusButton = useRef<HTMLButtonElement>(null);
  const focusLabel = focus?.active ? "退出聚焦" : "聚焦上下游";
  const canFocus = !!focus;
  const onFocusKey = useEffectEvent((event: KeyboardEvent) => {
    if (!focus || !focusButton.current?.getClientRects().length || event.defaultPrevented || event.isComposing ||
        event.repeat || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key.toLowerCase() !== "f" && !(focus.active && event.key === "Escape")) return;
    if (event.target instanceof Element && event.target.closest(
      "input, textarea, select:not(.focus-depth select), [contenteditable=true], [role=dialog], [role=menu], [role=listbox], .edge-inspector"
    )) return;
    event.preventDefault();
    event.stopPropagation();
    focus.toggle();
  });
  useEffect(() => {
    if (!canFocus) return;
    window.addEventListener("keydown", onFocusKey, true);
    return () => window.removeEventListener("keydown", onFocusKey, true);
  }, [canFocus]);
  const button = useRef<HTMLButtonElement>(null);
  const canAlign = Boolean(onAlign);
  const multiple = useStore(state => state.nodes.filter(node => node.selected && !node.hidden).length >= 2);
  const [open, setOpen] = useState(false);
  const zoom = useStore(state => Math.round(state.transform[2] * 100));
  const flow = useReactFlow();
  function align() {
    const result = alignSelection(flow.getNodes().filter(node => !node.hidden).map(node => ({
      id: node.id, parentId: node.parentId, selected: node.selected, ...node.position,
      width: node.measured?.width ?? node.width ?? 0, height: node.measured?.height ?? node.height ?? 0,
    })));
    if (typeof result === "string") toast.info(result);
    else if (!result.size) toast.info("所选卡片已对齐");
    else onAlign?.(result);
  }
  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!button.current?.getClientRects().length || event.defaultPrevented || event.isComposing || event.repeat ||
        !event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.code !== "KeyA") return;
    if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu]")) return;
    event.preventDefault();
    button.current.focus({ preventScroll: true });
    align();
  });
  useEffect(() => {
    if (!multiple || !canAlign) return;
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [multiple, canAlign]);
  return <>
    <Panel className="board-navigator" position="bottom-left" data-overview={zoom < 58} data-small={zoom < 40} data-compact={zoom >= 58 && zoom < 73}
      data-summary={zoom >= 58 && zoom < 86}>
      <button type="button" aria-label="切换小地图" title="小地图 · 拖动平移，滚轮缩放" aria-pressed={open} onClick={() => setOpen(!open)}>
        <MapIcon size={16} />
      </button>
      <button type="button" aria-label={`当前缩放 ${zoom}%，恢复原始比例`} title="恢复 100% 缩放"
        onClick={() => void flow.zoomTo(1, { duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 170 })}>{zoom}%</button>
      {focus && <button ref={focusButton} className="board-focus" type="button" aria-pressed={focus.active}
        aria-keyshortcuts={focus.active ? "F Escape" : "F"} aria-label={focusLabel} onClick={focus.toggle}
        title={focus.active ? "聚焦期间自动排列，退出后可拖动卡片并恢复原视角 · Esc" : "只看当前节点和全部上下游 · F"}>
        {focus.active ? <Minimize size={15} /> : <Scan size={15} />}{focusLabel}
        <kbd aria-hidden="true">{focus.active ? "Esc" : "F"}</kbd>
      </button>}
      {focus?.active && <ScopeControls {...focus} />}
      {multiple && canAlign && <button ref={button} className="align-selection" type="button" onClick={align}
        aria-keyshortcuts="Shift+A" title="按排列方向对齐所选卡片 · Shift + A"><AlignStartVertical size={15} />对齐</button>}
    </Panel>
    {open && <MiniMap pannable zoomable position="bottom-left" ariaLabel="画布小地图" nodeBorderRadius={2}
      nodeColor={node => node.selected ? "var(--brand-blue)" : "var(--wire)"}
      bgColor="var(--card)" maskColor="color-mix(in srgb, var(--background) 76%, transparent)"
      maskStrokeColor="var(--brand-blue)" maskStrokeWidth={1.25} />}
  </>;
}
