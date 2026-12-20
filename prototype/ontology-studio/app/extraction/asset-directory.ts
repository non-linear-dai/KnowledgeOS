import { assetVersion, object, pendingFor, strings, type AssetFile, type AssetKind, type ExtractionAssets, type JsonRecord } from "./extraction-api";

export type Selection = { kind: AssetKind; id: string; isNew?: boolean };
export type AssetGroup = "all" | "card" | "recipe" | "drafts";
export type AssetEntry = {
  id: string; selection: Selection; label: string; meta: string; badge: string;
  keywords: string; dirty: boolean; excluded?: boolean;
};

export function selectionKey(selection: Selection) { return `${selection.kind}:${selection.id}`; }

export function assetDirectory(assets: ExtractionAssets | null, drafts: Record<string, JsonRecord>): AssetEntry[] {
  if (!assets) return [];
  const entries: AssetEntry[] = [];
  function add(selection: Selection, file: AssetFile | undefined, label: string, meta: string, keywords: string, excluded = false) {
    const { kind, id } = selection;
    const key = selectionKey(selection), dirty = !!drafts[key];
    const pending = file && pendingFor(assets, file.source_path).length > 0;
    const version = assetVersion(kind, drafts[key] ?? file?.document);
    const badge = dirty ? "草稿" : excluded ? "未开放" : pending ? "待处理" : file?.exists ? "已配置" : "未配置";
    const detail = [meta, version && `v${version}`, pending && dirty && "已有提案"].filter(Boolean).join(" · ");
    entries.push({ id: key, selection, label, meta: detail, badge, dirty, excluded, keywords: `${id} ${label} ${keywords} ${detail}`.toLowerCase() });
  }
  for (const item of assets.concepts) {
    const label = item.terms.pref.zh || item.label;
    const meta = [item.label !== label && item.label, `${item.properties.length} 个属性`].filter(Boolean).join(" · ");
    add({ kind: "card", id: item.id }, item.card, label, meta, [...Object.values(item.terms.pref), ...strings(item.terms.alt),
      ...item.properties.flatMap(property => [property.label, property.predicate])].join(" "), item.excluded);
  }
  const recipes = new Map<string, AssetFile | undefined>(assets.recipes.map(item => [item.id, item]));
  // New recipes do not exist in the server snapshot until publication.
  for (const key of Object.keys(drafts)) if (key.startsWith("recipe:") && !recipes.has(key.slice(7))) recipes.set(key.slice(7), undefined);
  for (const [id, file] of recipes) {
    const document = drafts[`recipe:${id}`] ?? object(file?.document);
    const types = strings(document.document_types);
    add({ kind: "recipe", id, isNew: !file }, file, String(document.id || id), `抽取方案 · ${types.length} 类文档`, types.join(" "));
  }
  add({ kind: "profile", id: "profile" }, assets.profile, "全局配置", "验收口径、时区与单位写法", "币种 协议");
  return entries;
}

export function filterAssets(entries: AssetEntry[], group: AssetGroup, query: string) {
  const text = query.trim().toLowerCase();
  return entries.filter(entry => (group === "all" || (group === "drafts" ? entry.dirty : group === entry.selection.kind))
    && entry.keywords.includes(text));
}
