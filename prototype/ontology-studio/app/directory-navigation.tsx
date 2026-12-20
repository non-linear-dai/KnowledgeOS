"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, Search, X, type LucideIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { NavigationToggle } from "./workspace-navigation-context";
import { StepButtons } from "./step-buttons";

type Entry = { id: string; label: string };
type Tone = "blue" | "teal" | "violet" | "amber" | "gray" | "red";

export function DirectoryCard({ id, label, icon: Icon, tone = "blue", status, meta, badge, foot, title, selected, disabled, onPick }: Entry & {
  icon: LucideIcon; tone?: Tone; status?: "ok" | "warning" | "error" | "neutral"; meta: ReactNode; badge?: ReactNode; foot?: ReactNode; title?: string;
  selected: boolean; disabled?: boolean; onPick: (id: string) => void;
}) {
  return <button type="button" className="directory-card" data-entry={id} data-tone={tone} title={title ?? label}
    aria-pressed={selected} disabled={disabled} onClick={() => onPick(id)}>
    <span className="directory-icon"><Icon size={17} strokeWidth={1.75} aria-hidden="true" /></span>
    <span className="directory-copy">
      <span className="directory-title"><strong>{label}</strong>{badge && <span className="directory-badge" data-status={status}>{badge}</span>}</span>
      <span className="directory-meta">{meta}</span>
      {foot && <span className="directory-meta">{foot}</span>}
    </span>
  </button>;
}

type Navigation = {
  active: boolean; items: Entry[]; current: string; blocked?: boolean;
  onPick: (id: string) => void; onClose?: () => void;
  pagination?: { offset: number; total: number; onBoundary: (direction: -1 | 1) => void };
};

/** Only the active workspace owns shortcuts. Keep the directory mounted under narrow details. */
export function useDirectoryNavigation({ active, items, current, blocked, onPick, onClose, pagination }: Navigation) {
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const index = items.findIndex(item => item.id === current);
  const position = index < 0 ? -1 : (pagination?.offset ?? 0) + index;
  const total = pagination?.total ?? items.length;
  function step(direction: -1 | 1) {
    if (blocked || position < 0 || position + direction < 0 || position + direction >= total) return;
    const target = items[index + direction];
    if (target) onPick(target.id);
    else pagination?.onBoundary(direction);
  }
  function close() {
    const selected = root.current?.querySelector<HTMLElement>('.directory-card[aria-pressed="true"]');
    onClose?.();
    requestAnimationFrame(() => (selected?.isConnected ? selected : search.current)?.focus());
  }
  useEffect(() => {
    if (!active || !current) return;
    const card = root.current?.querySelector<HTMLElement>('.directory-card[aria-pressed="true"]');
    // Scroll only the local catalogue, never a parent workspace or the page.
    const list = card?.closest<HTMLElement>("[data-directory-list]");
    if (!card || !list) return;
    const bounds = list.getBoundingClientRect(), row = card.getBoundingClientRect();
    if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom + 8;
    else if (row.top < bounds.top) list.scrollTop -= bounds.top - row.top + 8;
  }, [active, current, index]);
  useEffect(() => {
    if (!active) return;
    function shortcut(event: KeyboardEvent) {
      const target = event.target;
      if (event.defaultPrevented || event.isComposing || !(target instanceof HTMLElement)
        || (target !== document.body && !root.current?.contains(target))
        || target.closest('[role="dialog"],[role="menu"],[role="listbox"],[contenteditable="true"],textarea,select')) return;
      if (target instanceof HTMLInputElement && target !== search.current) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (search.current && getComputedStyle(search.current).visibility === "hidden") onClose?.();
        requestAnimationFrame(() => { search.current?.focus(); search.current?.select(); });
      } else if (target !== search.current && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && ["ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        step(event.key === "ArrowUp" ? -1 : 1);
      } else if (target !== search.current && event.key === "Escape" && current && onClose) {
        event.preventDefault();
        close();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  return {
    root, search, close,
    first: () => { if (!blocked && items.length) onPick(items[0].id); },
    controls: { index: position, total, previous: items[index - 1]?.label, next: items[index + 1]?.label, onStep: step, disabled: blocked },
  };
}

export type DirectoryNavigation = Omit<ReturnType<typeof useDirectoryNavigation>, "root">;

export function DirectorySearch({ label, placeholder, value, onChange, navigation, onEnter = navigation.first }: {
  label: string; placeholder: string; value: string; onChange: (value: string) => void;
  navigation: DirectoryNavigation; onEnter?: () => void;
}) {
  const { search } = navigation;
  function clear() { onChange(""); search.current?.focus(); }
  return <div className="instance-search-input">
    <Search size={16} aria-hidden="true" />
    <Input ref={search} aria-label={label} placeholder={placeholder} value={value}
      aria-keyshortcuts="Meta+k Control+k" onChange={event => onChange(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") { event.preventDefault(); onEnter(); }
        if (event.key === "Escape" && value) { event.preventDefault(); clear(); }
      }} />
    {value ? <button type="button" aria-label={`清空${label}`} onClick={clear}><X size={16} /></button>
      : <kbd title="⌘ / Ctrl K 搜索，回车打开首项">⌘ K</kbd>}
  </div>;
}

export function DetailToolbar({ title, label, navigation, children, onBack }: {
  title: string; label: string; navigation: DirectoryNavigation; children?: ReactNode; onBack?: () => void;
}) {
  return <div className="directory-toolbar" data-back={!!onBack}>
    <span className="detail-navigation-access"><NavigationToggle /></span>
    {onBack && <Button size="sm" variant="ghost" onClick={onBack} aria-label="返回" title="返回上一条记录"><ArrowLeft /><span>返回</span></Button>}
    <span className="directory-context" title={title}>{title}</span>
    <StepButtons label={label} {...navigation.controls} />
    {children}
    <Button variant="ghost" size="icon-sm" aria-label={`关闭${label}详情`} title="返回目录 · Esc" onClick={navigation.close}><X /></Button>
  </div>;
}
