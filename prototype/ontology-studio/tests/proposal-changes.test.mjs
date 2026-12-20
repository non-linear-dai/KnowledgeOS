import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
const require = createRequire(import.meta.url), ts = require('typescript');
function load(relative, overrides = {}) {
  const file = fileURLToPath(new URL(relative, import.meta.url)), mod = new Module(file);
  mod.filename = file; mod.paths = Module._nodeModulePaths(dirname(file));
  const original = mod.require.bind(mod); mod.require = name => name in overrides ? overrides[name] : original(name);
  mod._compile(ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, file);
  return mod.exports;
}
const diff = load('../app/changesets/change-diff.ts');
const ui = load('../app/changesets/proposal-changes.tsx', { './change-diff': diff });
const sections = patch => diff.proposalSections({ operations: [], patch });
const render = change => renderToStaticMarkup(createElement(ui.ProposalChanges, { change }));

test('nested edits expose the precise field; object key order does not create false changes', () => {
  const before = { config: { scope: { subject_concept: 'part', candidate_concept: 'machine' }, checks: [{ left: 'size', operator: 'lte', right: { literal: '100', unit: 'mm' } }] } };
  const after = { config: { checks: [{ left: 'size', operator: 'lte', right: { unit: 'mm', literal: '120' } }], scope: { candidate_concept: 'machine', subject_concept: 'part' } } };
  const changed = diff.operationRows({ type: 'update', before, after }).filter(row => row.changed);
  assert.deepEqual(changed, [{ field: '配置 · 校验条件 · 第 1 项 · 比较值', before: '100 mm', after: '120 mm', changed: true }]);
});

test('precision, zero, false, absence, empty values and type changes remain distinguishable', () => {
  const rows = diff.valueRows({ amount: { literal: '0.00000000000000001', unit: 'kW' }, enabled: true, zero: '0', absent: null, empty: 'x', removed: 'old' },
    { amount: { literal: '0.00000000000000002', unit: 'kW' }, enabled: false, zero: 0, empty: '', added: null });
  assert.equal(rows.length, 7);
  assert(rows.every(row => row.changed));
  assert.equal(rows.find(row => row.field === '用量').after, '0.00000000000000002 kW');
  assert.equal(rows.find(row => row.field === '启用').after, '否');
  assert.equal(rows.find(row => row.field === 'zero').before, '0（文本）');
  assert.equal(rows.find(row => row.field === 'zero').after, '0（数字）');
  assert.equal(rows.find(row => row.field === 'empty').after, '空文本');
  assert.equal(rows.find(row => row.field === 'added').before, '未设置');
  assert.equal(rows.find(row => row.field === 'absent').after, '已移除');
});

test('list items match by stable ID and preserve meaningful changes to rule order', () => {
  const a = { id: 'a', label: '小件', value: '10' }, b = { id: 'b', label: '大件', value: '20' };
  const inserted = diff.valueRows({ rules: [a, b] }, { rules: [{ id: 'new', label: '新增', value: '5' }, a, b] }).filter(row => row.changed);
  assert(inserted.length > 0);
  assert(inserted.every(row => row.field.includes('新增')));
  const reordered = diff.valueRows({ rules: [a, b] }, { rules: [b, a] }).filter(row => row.changed);
  assert.deepEqual(reordered, [{ field: '规则 · 排列顺序', before: 'a、b', after: 'b、a', changed: true }]);
  const removed = diff.valueRows({ rules: [a, b] }, { rules: [a] }).filter(row => row.changed);
  assert(removed.every(row => row.field.includes('大件') && row.after === '已移除'));
});

test('creation and deletion are explicit, with no invented original snapshot', () => {
  const created = diff.proposalSections({ operations: [{ type: 'create', before: null, after: { label: '新属性', description: '', config: { required: false } } }], patch: {} })[0];
  assert.equal(created.created, true); assert.equal(created.beforeKnown, true);
  assert.deepEqual(created.rows.map(row => row.after), ['新属性', '否']);
  const deleted = diff.proposalSections({ operations: [{ type: 'delete', before: { label: '旧属性' } }], patch: {} })[0];
  assert.equal(deleted.type, '删除'); assert.equal(deleted.rows[0].after, '已移除');
  const unknown = diff.proposalSections({ operations: [{ type: 'update', after: { label: '新版' } }], patch: {} })[0];
  assert.equal(unknown.beforeKnown, false); assert.equal(unknown.rows[0].before, '未记录原内容');
});

test('all package kinds show submitted content without fabricating a diff or exposing envelopes', () => {
  for (const [op, field] of [['template_package', 'template'], ['extraction_asset', 'document'], ['logic_asset', 'definition'], ['semantic_control', 'vocabulary']]) {
    const [section] = sections({ op, [field]: { label: '样例', version: '1.0.1', config: { required: true } } });
    assert.equal(section.beforeKnown, false); assert.equal(section.created, false);
    assert.equal(section.label, '样例'); assert(section.rows.some(row => row.after === '是'));
    const html = render({ operations: [], patch: { op, [field]: { label: '样例' } } });
    assert.match(html, /未保存修改前快照/); assert(!html.includes('修改前</th>'));
    assert(!html.includes(op)); assert(!html.includes('<pre'));
  }
});

test('knowledge patches decode locations, show recorded originals and explain removals', () => {
  const [updated, removed, moved] = sections({ ops: [
    { op: 'replace', path: '/properties/a~1b~0c', before: false, value: true },
    { op: 'remove', path: '/description' },
    { op: 'move', from: '/steps/1', path: '/steps/0' },
  ] });
  assert.equal(updated.label, '属性 · a/b~c'); assert.equal(updated.beforeKnown, true);
  assert.equal(updated.rows[0].before, '否'); assert.equal(updated.rows[0].after, '是');
  assert.equal(removed.beforeKnown, false); assert.equal(removed.rows[0].after, '已移除');
  assert(moved.rows.some(row => row.field === '来源位置' && row.after === '工序 · 第 2 项'));
});

test('different lists with identical compact text still expose the exact typed change', () => {
  const [row] = diff.valueRows({ allowed: ['1', 2] }, { allowed: [1, '2'] });
  assert.equal(row.changed, true); assert.notEqual(row.before, row.after);
  assert.match(row.before, /第 1 项：1（文本）/); assert.match(row.after, /第 1 项：1（数字）/);
  const [section] = sections({ before: { enabled: true }, after: { enabled: false } });
  assert.equal(section.beforeKnown, true); assert.equal(section.rows[0].before, '是'); assert.equal(section.rows[0].after, '否');
});

test('review HTML leads with changed content, omits unchanged values and escapes user text', () => {
  const html = render({ operations: [{ type: 'update', targetKind: 'predicate', before: { label: '额定功率', lifecycle: 'active', config: { minimum: '1' } }, after: { label: '额定功率', lifecycle: 'active', config: { minimum: '<script>alert(1)</script>' } } }], patch: {} });
  assert.match(html, /1 个对象 · 1 处更改/);
  assert.match(html, /修改前/); assert.match(html, /修改后/); assert.match(html, /配置 · 最小值/);
  assert(!html.includes('已启用')); assert(!html.includes('<pre')); assert(!html.includes('<code'));
  assert(!html.includes('<script>')); assert.match(html, /&lt;script&gt;/);
  assert.match(html, /显示未变化内容（2）/);
});

test('long comparisons provide field navigation without omitting any changed values', () => {
  const operations = ['泵', '风机'].map((label, index) => ({
    type: 'update', targetKind: 'concept', targetId: String(index),
    before: { label, description: '旧说明' }, after: { label, description: '新说明' },
  }));
  const html = render({ operations, patch: {} });
  assert.match(html, /aria-label="定位更改项"/);
  assert.match(html, /optgroup label="泵"/);
  assert.match(html, /value="1:0"/);
  assert.equal(html.match(/旧说明/g).length, 2);
  assert.equal(html.match(/新说明/g).length, 2);
  assert(!render({ operations: [operations[0]], patch: {} }).includes('定位更改项'));
});

test('review keeps changed fields first and presents the business meaning before file metadata', () => {
  const document = { format: 'schema.v1', id: 'part', version: '1.0.0', description: '机加工件', label: '零件' };
  const rows = sections({ op: 'extraction_asset', document })[0].rows;
  assert.deepEqual(rows.map(row => row.field), ['名称', '说明', '版本', '格式版本', '标识']);
  const compared = diff.valueRows(document, { ...document, format: 'schema.v2' });
  assert.equal(compared[0].after, 'schema.v2');
  assert.equal(compared[1].after, '零件');
});
