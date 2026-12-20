import { tierNames, type ExtractionFeedback, type Replay } from "./extraction-api";

function costs(values: Record<string, string>) {
  return Object.entries(values).map(([currency, amount]) => `${amount} ${currency}`).join(" · ") || "未上报";
}

const stageNames: Record<string, string> = {
  deterministic: "规则处理", llm: "语言模型", ocr: "文字识别", asr: "语音识别", human: "人工复核",
};

export function RunReport({ feedback }: { feedback: ExtractionFeedback }) {
  const { reviews, usage } = feedback;
  return <>
    {reviews && <section className="change-section">
      <h3>实例提案审核</h3>
      <p>待审 {reviews.pending} · 已通过 {reviews.approved} · 已发布 {reviews.published} · 退回修改 {reviews.changes_requested} · 已拒绝 {reviews.rejected}</p>
      <p className="change-section-note">按关联的变更单统计。退回原因明确时，会在下方生成说明卡建议。{reviews.unclassified > 0 && `有 ${reviews.unclassified} 条未能确定原因，未生成建议。`}</p>
    </section>}
    {usage && <section className="change-section">
      <h3>运行费用 · {costs(usage.costs)}</h3>
      <p className="change-section-note">{usage.runs} 次运行，共 {usage.stages} 个阶段，其中 {usage.priced} 个上报费用。只汇总提案中的自报数据，缺报不计为零。跨概念运行按整次统计。</p>
      <details><summary>查看模型用量与缓存命中</summary>
        {usage.groups.map((g, index) => <div className="py-2 text-sm break-words" key={index}>
          <strong>{[g.model.provider, g.model.name, g.model.version, g.tier && tierNames[g.tier]].filter(Boolean).join(" · ") || stageNames[g.kind]}</strong>
          <p>{stageNames[g.kind]} · {g.stages} 个阶段 · 已报费用 {costs(g.costs)}（{g.priced} / {g.stages}）</p>
          <p className="change-section-note">{g.token_reports ? `输入 ${g.input_tokens} 个词元，含缓存命中 ${g.cached_input_tokens} 个，输出 ${g.output_tokens} 个。共 ${g.token_reports} 个阶段上报。` : "未上报词元用量"}</p>
        </div>)}
      </details>
    </section>}
  </>;
}

export function ReplayReport({ replay }: { replay: Replay }) {
  const { totals: t, cases, skipped, status } = replay;
  return <div className="max-h-44 overflow-auto text-sm break-words" role="status">
    {status === "no_samples" ? <p>没有可回放的历史样本，暂时只能检查配置。</p> : <>
      {status === "review" && <strong className="text-destructive">发现可能退化的变化，请核对差异后再提交。</strong>}
      <details open={status === "review"}>
        <summary>回放 {cases.length} 份历史样本 · 通过字段 {t.before} → {t.after} · 新增 {t.gained}，丢失 {t.lost}，改值 {t.changed}，新增待核对 {t.new_routes}</summary>
        <p className="change-section-note">用相同候选对比当前配置与草稿，并重新匹配表格和键值对。未重跑模型，无法评估提示词效果或实际准确率。</p>
        {cases.map(c => <p key={JSON.stringify([c.document_id, c.document_version])}>
          {c.title} · {c.document_version} · 字段 {c.before} → {c.after}，改值 {c.changed}，丢失 {c.lost}，
          身份变化 {c.identity_changes}，新增待核对 {c.new_routes}，核对项变化 {c.route_changes}，映射新增 {c.mapping_gained}、丢失 {c.mapping_lost}，未覆盖线索块 {c.uncovered_before} → {c.uncovered_after}
        </p>)}
      </details>
    </>}
    {skipped > 0 && <p>另有 {skipped} 条记录因快照不完整、超限或配置不兼容而跳过。</p>}
  </div>;
}
