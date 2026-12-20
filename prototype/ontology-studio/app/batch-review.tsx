'use client';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { previewBatchReview, submitBatchReview, type BatchPreview, type ReviewDecision } from './semantic-api';
import type { ChangeSet } from './studio-data';
import { actorText, type ChangeRecord } from './changesets/changesets-api';
import { ProposalChanges } from './changesets/proposal-changes';

export function BatchReview({ changeSets, records, enabled, onUpdated }: { changeSets: ChangeSet[]; records: ChangeRecord[]; enabled: boolean; onUpdated: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false); const [ids, setIds] = useState<string[]>([]); const [decision, setDecision] = useState<ReviewDecision>('approved');
  const [preview, setPreview] = useState<BatchPreview | null>(null); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const pending = changeSets.filter(c => ['proposed', 'review_required'].includes(c.status));
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); } catch (e) { setError(e instanceof Error ? e.message : '操作失败'); } finally { setBusy(false); } };
  return <>
    <Button size="sm" variant="outline" disabled={!enabled || !pending.length} onClick={() => { setOpen(true); setPreview(null); setIds([]); setNote(''); setDecision('approved'); setError(''); }}>批量审核</Button>
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}>
      <DialogContent className="batch-review-dialog flex max-h-[90dvh] flex-col overflow-hidden">
        <DialogHeader className="shrink-0"><DialogTitle>批量审核</DialogTitle><DialogDescription>选择提案，预览具体更改，再确认审核决定。每次最多处理 50 项。</DialogDescription></DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain pr-1">
        <fieldset disabled={busy} className="max-h-52 space-y-2 overflow-auto rounded-lg border p-3"><legend className="sr-only">待审核记录</legend>
          {pending.map(change => { const record = records.find(item => item.id === change.id); return <label key={change.id} className="flex cursor-pointer items-start gap-3 rounded p-2 hover:bg-muted">
            <input className="mt-1 size-4" type="checkbox" aria-label={`选择 ${change.title}`} checked={ids.includes(change.id)} onChange={event => { setIds(values => event.target.checked ? [...values, change.id] : values.filter(id => id !== change.id)); setPreview(null); }} />
            <span className="text-base"><span className="font-medium">{change.title}</span><span className="block text-sm text-muted-foreground">{record ? actorText(record) : change.actor} · {change.risk === 'high' ? '需独立审核' : '普通风险'}</span></span>
          </label>; })}
        </fieldset>
        {ids.length > 50 && <p role="alert" className="text-sm text-rose-800">已选择 {ids.length} 项，请减少至 50 项以内。</p>}
        <Label htmlFor="batch-decision">本次决定</Label>
        <select id="batch-decision" disabled={busy} className="h-10 rounded-lg border bg-background px-3 text-base" value={decision} onChange={event => { setDecision(event.target.value as ReviewDecision); setPreview(null); }}><option value="approved">批准</option><option value="changes_requested">要求修改</option><option value="rejected">驳回</option></select>
        <Label htmlFor="batch-note">审核意见（必填）</Label><Textarea id="batch-note" aria-required="true" disabled={busy} value={note} onChange={event => setNote(event.target.value)} placeholder="请说明本次审核的判断依据" />
        {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
        {preview && <div className="space-y-3 text-base" aria-label="批量更改预览">
          <p className="font-medium">本次{decision === 'approved' ? '批准' : decision === 'rejected' ? '驳回' : '要求修改'} {preview.items.length} 项提案</p>
          {preview.items.map(item => { const record = records.find(change => change.id === item.id); return <details key={item.id} open className="rounded-lg border p-3">
            <summary className="cursor-pointer font-medium">{item.title}</summary>
            {item.blockers.map(blocker => <p key={blocker} className="mt-2 text-sm text-rose-800">{blocker}</p>)}
            {record ? <><p className="mt-3 text-sm text-muted-foreground">更改原因：{record.reason || '未填写'}</p><ProposalChanges change={record} /></> : <p role="alert" className="mt-2 text-sm text-rose-800">无法读取具体更改，请关闭窗口并刷新后重试。</p>}
          </details>; })}
          {preview.can_review && <p className="text-sm text-emerald-800">权限与版本检查通过。请核对以上更改后确认。</p>}
        </div>}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t pt-3">
          <Button variant="outline" disabled={busy || !ids.length || ids.length > 50} onClick={() => void run(async () => { setPreview((await previewBatchReview(ids, decision)).data); })}>{busy ? '处理中…' : `预览更改${ids.length ? `（${ids.length}）` : ''}`}</Button>
          <Button disabled={busy || !preview?.can_review || !note.trim() || preview.items.some(item => !records.some(record => record.id === item.id))} onClick={() => void run(async () => { await submitBatchReview(ids, decision, preview!.preview_hash, note.trim()); toast.success('批量审核已记录'); await onUpdated(); setOpen(false); })}>确认{decision === 'approved' ? '批准' : decision === 'rejected' ? '驳回' : '要求修改'}{preview ? ` ${preview.items.length} 项` : ''}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
