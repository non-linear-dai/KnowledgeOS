"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { BookOpen, ChevronDown, Pencil } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import "./instruction-panel.css";

export type Instruction = {
  id: string;
  title: string;
  purpose: string;
  guidance: string;
  example?: string;
  summary: string;
  configured: boolean;
  value: unknown;
  onSave: (value: unknown) => void;
  render: (value: unknown, onChange: (value: unknown) => void) => ReactNode;
};

export type InstructionGroup = { id: string; title: string; purpose: string; items: Instruction[] };

function InstructionRow({ item, disabled, context }: { item: Instruction; disabled: boolean; context: string }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<unknown>();
  const editorRef = useRef<HTMLDivElement>(null);
  const changed = JSON.stringify(value) !== JSON.stringify(item.value);
  function retain() {
    if (disabled || !changed) return;
    item.onSave(value);
    setOpen(false);
  }
  function openChange(next: boolean) {
    if (next) setValue(structuredClone(item.value));
    setOpen(next);
  }
  const description = useId();
  return <Dialog open={open} onOpenChange={openChange}>
      <DialogTrigger asChild>
        <button type="button" className="instruction-row" aria-label={`${disabled ? "查看" : "编辑"}${item.title}`} aria-describedby={description}>
          <span className="instruction-row-content">
            <span className="instruction-row-title">
              <strong>{item.title}</strong>
              <span className="instruction-state" data-configured={item.configured}>{item.configured ? "已填写" : "未补充"}</span>
            </span>
            <span id={description} className="instruction-purpose">{item.purpose}</span>
            <span className="instruction-summary" title={item.summary}>{item.summary}</span>
          </span>
          <span className={buttonVariants({ variant: "outline", size: "sm", className: "instruction-action" })}>
            {!disabled && <Pencil aria-hidden="true" />}{disabled ? "查看" : item.configured ? "编辑" : "补充"}
          </span>
        </button>
      </DialogTrigger>
      <DialogContent ref={editorRef} className="instruction-dialog" onPointerDownOutside={event => event.preventDefault()} onEscapeKeyDown={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
            event.preventDefault(); retain();
          }
        }}
        onOpenAutoFocus={event => {
          const input = editorRef.current?.querySelector<HTMLElement>(".instruction-input textarea:not(:disabled), .instruction-input input:not(:disabled), .instruction-input select:not(:disabled)")
            ?? editorRef.current?.querySelector<HTMLElement>(".instruction-input button:not(:disabled)");
          if (input) { event.preventDefault(); input.focus(); }
        }}>
        <DialogHeader>
          <p className="instruction-context">{context}</p>
          <DialogTitle>{item.title}</DialogTitle>
          <DialogDescription>{item.purpose}</DialogDescription>
        </DialogHeader>
        <div className="instruction-guidance"><BookOpen size={18} aria-hidden="true" /><div><strong>怎么填写</strong><p>{item.guidance}</p></div></div>
        {item.example && <details className="instruction-example"><summary>查看填写示例</summary><p>{item.example}</p><small>示例仅用于说明写法，请按当前概念填写。</small></details>}
        <div className="instruction-input">{open && item.render(value, setValue)}</div>
        <p className="instruction-draft-note">{disabled ? "当前账号仅可查看说明。" : "保留后仅更新本页草稿；检查、提交审核并发布后才生效。取消或关闭会丢弃本次输入。"}</p>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>{disabled ? "关闭" : "取消"}</Button>
          {!disabled && <Button type="button" disabled={!changed} onClick={retain} title="⌘ / Ctrl + Enter" aria-keyshortcuts="Meta+Enter Control+Enter">保留到草稿<kbd className="instruction-key" aria-hidden="true">⌘ / Ctrl ↵</kbd></Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>;
}

/** Only one group is expanded; individual fields are edited in an isolated dialog. */
export function InstructionPanel({ groups, context, disabled }: { groups: InstructionGroup[]; context: string; disabled: boolean }) {
  const id = useId();
  const [expanded, setExpanded] = useState<string | null>(groups[0]?.id ?? null);
  return <div className="instruction-groups">{groups.map(group => {
    const open = expanded === group.id;
    const headingId = `${id}-${group.id}-heading`, bodyId = `${id}-${group.id}-body`;
    return <section className="instruction-group" key={group.id} data-open={open}>
      <h3><button type="button" id={headingId} aria-expanded={open} aria-controls={bodyId} onClick={() => setExpanded(open ? null : group.id)}>
        <span><strong>{group.title}</strong><span className="instruction-group-purpose">{group.purpose}</span></span>
        <span className="instruction-group-count">已填写 {group.items.filter(item => item.configured).length} / {group.items.length} 项</span>
        <ChevronDown size={18} aria-hidden="true" />
      </button></h3>
      <div id={bodyId} role="region" aria-labelledby={headingId} hidden={!open}>
        {group.items.map(item => <InstructionRow key={item.id} item={item} context={context} disabled={disabled} />)}
      </div>
    </section>;
  })}</div>;
}
