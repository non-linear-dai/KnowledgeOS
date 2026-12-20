import { ChevronLeft, ChevronRight } from "lucide-react";

export function StepButtons({ label, index, total, previous, next, onStep, disabled }: {
  label: string; index: number; total: number; previous?: string; next?: string;
  onStep: (direction: -1 | 1) => void; disabled?: boolean;
}) {
  if (index < 0 || total < 2) return null;
  return <div className="card-stepper" role="group" aria-label={`浏览${label}`}>
    <button type="button" disabled={disabled || !index} aria-label={`上一个${label}`} title={`${previous || (index ? "上一页末项" : "已到开头")} · Alt ↑`}
      onClick={() => onStep(-1)}><ChevronLeft /></button>
    <span aria-live="polite">{index + 1} / {total}</span>
    <button type="button" disabled={disabled || index >= total - 1} aria-label={`下一个${label}`} title={`${next || (index < total - 1 ? "下一页首项" : "已到末尾")} · Alt ↓`}
      onClick={() => onStep(1)}><ChevronRight /></button>
  </div>;
}
