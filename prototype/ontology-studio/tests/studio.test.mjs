import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
function load(relative, overrides = {}) {
  const file = fileURLToPath(new URL(relative, import.meta.url));
  const mod = new Module(file);
  mod.filename = file;
  mod.paths = Module._nodeModulePaths(dirname(file));
  const defaultRequire = mod.require.bind(mod);
  mod.require = (name) => {
    if (name in overrides) return overrides[name];
    if (name.startsWith('.') && !name.endsWith('.json')) {
      return load(pathToFileURL(`${resolve(dirname(file), name)}.ts`).href, overrides);
    }
    return defaultRequire(name);
  };
  const output = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  mod._compile(output.outputText, file);
  return mod.exports;
}

const { rebaseDraft } = load('../app/draft-state.ts');
const { initialWorkspaceLayout, visibleWorkspacePanels, workspaceLayoutReducer } = load('../app/workspace-layout.ts');
const { canvasViewportForNodes, focusedDefinitionEdges, focusedDefinitionIds, layoutFilteredNodes, layoutFocusedNodes, matchesDefinitionFilters, reconcileCanvasNodes, selectionAfterChanges, uniqueEdgesById } = load('../app/canvas-state.ts');
const { wireSnapshot, connectionFailure } = load('../app/studio-contract.ts');
const { authorityOptions, initialDefinitions } = load('../app/studio-data.ts');
const { whiteboardDefinitions, whiteboardKinds } = load('../app/whiteboard-scope.ts');
const { domainDefinitionIds, workDomainLabel, workDomains } = load('../app/work-domains.ts');
const { dimensionOptions, physicalUnitOptions, currencyOptions, modelUnitOptions, conceptOptions, outputPredicateOptions } = load('../app/registered-options.ts');
const base = { id: 'org', kind: 'concept', label: 'Original', description: 'Before', lifecycle: 'active', sourcePath: 'control/ontology/extension.yaml', config: {}, refs: 0, files: [] };

test('workspaces start with only their primary content and automatic panel hiding enabled', () => {
  assert.deepEqual(visibleWorkspacePanels(initialWorkspaceLayout), { left: false, right: false });
  assert.equal(initialWorkspaceLayout.autoHide, true);
});

test('selection reveals the inspector and dismisses an automatically managed catalog', () => {
  const next = workspaceLayoutReducer({ ...initialWorkspaceLayout, leftOpen: true }, { type: 'select' });
  assert.deepEqual(visibleWorkspacePanels(next), { left: false, right: true });
});

test('focused workspace restores previous panels without altering selection or draft data', () => {
  const before = { ...initialWorkspaceLayout, leftOpen: true, rightOpen: true };
  const focused = workspaceLayoutReducer(before, { type: 'toggle-focus' });
  assert.deepEqual(visibleWorkspacePanels(focused), { left: false, right: false });
  assert.deepEqual(workspaceLayoutReducer(focused, { type: 'toggle-focus' }), before);
});

test('selecting a card does not interrupt explicit focused mode', () => {
  const next = workspaceLayoutReducer({ ...initialWorkspaceLayout, focused: true }, { type: 'select' });
  assert.equal(next.focused, true);
  assert.deepEqual(visibleWorkspacePanels(next), { left: false, right: false });
});

test('manual inspector toggle is reversible and can recall a panel from focused mode', () => {
  const open = workspaceLayoutReducer(initialWorkspaceLayout, { type: 'open', side: 'right' });
  const closed = workspaceLayoutReducer(open, { type: 'toggle', side: 'right' });
  assert.equal(closed.rightOpen, false);
  assert.deepEqual(workspaceLayoutReducer(closed, { type: 'toggle', side: 'right' }), open);
  const recalled = workspaceLayoutReducer({ ...open, focused: true }, { type: 'toggle', side: 'right' });
  assert.equal(recalled.focused, false);
  assert.equal(recalled.rightOpen, true);
});

test('canvas focus hides both panels but can be disabled independently of manual focus', () => {
  const open = { ...initialWorkspaceLayout, leftOpen: true, rightOpen: true };
  const hidden = workspaceLayoutReducer(open, { type: 'canvas-focus' });
  assert.deepEqual(visibleWorkspacePanels(hidden), { left: false, right: false });
  const pinned = workspaceLayoutReducer(open, { type: 'toggle-auto-hide' });
  assert.equal(workspaceLayoutReducer(pinned, { type: 'canvas-focus' }), pinned);
  assert.equal(workspaceLayoutReducer(pinned, { type: 'select' }).leftOpen, true);
  assert.equal(workspaceLayoutReducer(pinned, { type: 'close', side: 'right' }).rightOpen, false);
});

test('panel reducer preserves unrelated caller state and never mutates its input', () => {
  const state = { ...initialWorkspaceLayout, selectedId: 'org', draft: { label: 'Unsaved' } };
  const next = workspaceLayoutReducer(state, { type: 'open', side: 'left' });
  assert.equal(state.leftOpen, false);
  assert.equal(next.selectedId, 'org');
  assert.equal(next.draft, state.draft);
});

test('overview navigation is not duplicated in its hero and hidden inspectors remain mounted', () => {
  const overview = readFileSync(new URL('../app/control-center.tsx', import.meta.url), 'utf8');
  const studio = readFileSync(new URL('../app/ontology-workspace.tsx', import.meta.url), 'utf8');
  const template = readFileSync(new URL('../app/templates/template-workspace.tsx', import.meta.url), 'utf8');
  assert(!overview.includes('onOpenStudio'));
  assert(!overview.includes('onOpenReview'));
  assert(!overview.includes('进入结构白板'));
  assert(studio.includes('hidden={!panels.right || assistantOpen}'), 'the inspector stays mounted while the assistant takes its slot');
  assert(template.includes('hidden={!showInspector || (canEdit && interviewOpen)}'));
  assert(!studio.includes('onCollapse={clearSelection}'));
});

test('Studio accepts the governed FX market authority', () => {
  assert(authorityOptions.includes('fx_market'));
});

test('whiteboard shows editable ontology and schema cards, excluding fixed registries and operations', () => {
  const definitions = ['schema', 'domain', 'concept', 'relation', 'predicate', 'model', 'business_constraint', 'business_rule', 'unit', 'currency', 'policy', 'connector']
    .map((kind) => ({ ...base, id: kind, kind }));
  assert.deepEqual(whiteboardDefinitions(definitions).map((item) => item.kind), whiteboardKinds);
  assert(!whiteboardKinds.includes('unit'));
  assert(!whiteboardKinds.includes('currency'));
  assert(whiteboardDefinitions(initialDefinitions).every((item) => !item.readOnly));
});

test('work domain selection uses registered scopes without expanding through shared predicates', () => {
  const definitions = [
    { ...base, id: 'domain:cost', kind: 'domain', label: 'Cost analysis', config: { definition_scope: ['org', 'summary', 'model:cost'] } },
    { ...base, id: 'org' }, { ...base, id: 'project' },
    { ...base, id: 'summary', kind: 'predicate' }, { ...base, id: 'model:cost', kind: 'model' },
  ];
  assert.deepEqual([...domainDefinitionIds(definitions, 'cost')], ['org', 'summary', 'model:cost']);
  assert(!domainDefinitionIds(definitions, 'cost').has('project'));
  assert.deepEqual([...domainDefinitionIds(definitions, 'missing')], []);
  assert.equal(workDomainLabel(workDomains(definitions)[0]), '成本分析');
  assert.equal(workDomainLabel({ id: 'custom', label: '自定义领域' }), '自定义领域');
  const demoIds = domainDefinitionIds(initialDefinitions, 'cost');
  assert(demoIds.has('product') && demoIds.has('organization') && demoIds.has('model:cost_rollup'));
  assert(!demoIds.has('project') && !demoIds.has('task') && !demoIds.has('model:project_risk_score'));
});

test('registered selectors restrict dimensions, currencies and model outputs to valid definitions', () => {
  const definitions = [
    { ...base, id: 'unit:kW', kind: 'unit', label: 'Kilowatt', config: { id: 'kW', dimension: 'power' } },
    { ...base, id: 'unit:hour', kind: 'unit', label: 'Hour', config: { id: 'hour', dimension: 'duration' } },
    { ...base, id: 'currency:CNY', kind: 'currency', label: 'Chinese yuan', config: { id: 'CNY' } },
    { ...base, id: 'equipment', kind: 'concept', label: 'Equipment', bindings: [{ predicateId: 'rated_power' }, { predicateId: 'equipment_name' }] },
    { ...base, id: 'rated_power', kind: 'predicate', label: 'Rated power', config: { storage_mode: 'assertion' } },
    { ...base, id: 'equipment_name', kind: 'predicate', label: 'Name', config: { storage_mode: 'attr' } },
  ];
  assert.deepEqual(dimensionOptions(definitions).map((item) => item.value), ['duration', 'power']);
  assert.deepEqual(physicalUnitOptions(definitions, 'power').map((item) => item.value), ['kW']);
  assert.deepEqual(currencyOptions(definitions).map((item) => item.value), ['CNY']);
  assert(modelUnitOptions(definitions).some((item) => item.value === 'currency_per_hour'));
  assert(modelUnitOptions(definitions).some((item) => item.value === 'kW'));
  assert.equal(modelUnitOptions([...definitions, { ...base, id: 'unit:one', kind: 'unit', label: 'Ratio', config: { id: 'one', dimension: 'dimensionless' } }]).filter((item) => item.value === 'one').length, 1);
  assert(!modelUnitOptions(definitions).some((item) => item.value === 'CNY'));
  assert.deepEqual(conceptOptions(definitions).map((item) => item.value), ['equipment']);
  assert.deepEqual(outputPredicateOptions(definitions, 'equipment').map((item) => item.value), ['rated_power']);
  assert.deepEqual(outputPredicateOptions(definitions, 'missing'), []);
});

test('canvas keeps measured nodes and dragged positions while definitions update', () => {
  const current = [{ id: 'concept:organization', position: { x: 420, y: 260 }, measured: { width: 248, height: 148 }, selected: true, data: { label: 'Old' } }];
  const projected = [{ id: 'concept:organization', position: { x: 80, y: 60 }, selected: false, data: { label: 'New' } }];
  assert.deepEqual(reconcileCanvasNodes(current, projected)[0].position, { x: 420, y: 260 });
  assert.deepEqual(reconcileCanvasNodes(current, projected)[0].measured, { width: 248, height: 148 });
  assert.equal(reconcileCanvasNodes(current, projected)[0].data.label, 'New');
  assert.deepEqual(reconcileCanvasNodes(current, projected, true)[0].position, { x: 80, y: 60 });
});

test('canvas filters intersect search, type, lifecycle and storage without keeping unmatched cards', () => {
  const definitions = [
    { ...base, id: 'equipment', label: 'Equipment', description: '设备', kind: 'concept' },
    { ...base, id: 'rated_power', label: 'Rated power', description: 'Equipment power', kind: 'predicate', config: { storage_mode: 'assertion' } },
    { ...base, id: 'equipment_name', label: 'Name', kind: 'predicate', lifecycle: 'draft', config: { storage_mode: 'attr' } },
  ];
  const all = { search: '', kind: 'all', lifecycle: 'all', storage: 'all' };
  const ids = filters => definitions.filter(definition => matchesDefinitionFilters(definition, { ...all, ...filters })).map(definition => definition.id);
  assert.deepEqual(ids({}), ['equipment', 'rated_power', 'equipment_name']);
  assert.deepEqual(ids({ kind: 'concept' }), ['equipment']);
  assert.deepEqual(ids({ search: '  EQUIPMENT ', kind: 'predicate', lifecycle: 'active', storage: 'assertion' }), ['rated_power']);
  assert.deepEqual(ids({ search: '设备' }), ['equipment']);
  assert.deepEqual(ids({ lifecycle: 'draft', storage: 'assertion' }), []);
  assert.deepEqual(ids({ search: 'not found' }), []);
});

test('filtered cards use a compact grid and preserve both global and temporary dragged positions', () => {
  const original = Array.from({ length: 34 }, (_, index) => ({ id: `p${index}`, position: { x: 2200, y: index * 212 }, data: {} }));
  const before = structuredClone(original);
  const result = layoutFilteredNodes(original, { width: 1100, height: 620 });
  assert.equal(new Set(result.map(node => `${node.position.x},${node.position.y}`)).size, 34);
  assert(new Set(result.map(node => node.position.x)).size > 1);
  assert(Math.max(...result.map(node => node.position.y)) < 1500);
  assert.deepEqual(original, before);
  assert.deepEqual(layoutFilteredNodes(original, { width: 1100, height: 620 }, { p0: { x: 15, y: 23 } })[0].position, { x: 15, y: 23 });
  assert.deepEqual(layoutFilteredNodes([], { width: 390, height: 740 }), []);
});

test('filtered viewport centers every result inside the free canvas on desktop, phone and overlay layouts', () => {
  for (const area of [
    { x: 76, y: 24, width: 1124, height: 624 },
    { x: 392, y: 24, width: 432, height: 624 },
    { x: 76, y: 24, width: 298, height: 748 },
  ]) {
    const nodes = layoutFilteredNodes(Array.from({ length: 34 }, (_, index) => ({ id: `p${index}`, position: { x: 2000, y: index * 1000 }, data: {} })), area);
    const view = canvasViewportForNodes(nodes, area);
    const bounds = nodes.map(node => ({ left: view.x + node.position.x * view.zoom, top: view.y + node.position.y * view.zoom, right: view.x + (node.position.x + 248) * view.zoom, bottom: view.y + (node.position.y + 160) * view.zoom }));
    assert(bounds.every(box => box.left >= area.x && box.right <= area.x + area.width && box.top >= area.y && box.bottom <= area.y + area.height));
    assert(Math.abs((Math.min(...bounds.map(box => box.left)) + Math.max(...bounds.map(box => box.right))) / 2 - (area.x + area.width / 2)) < .001);
    assert(Math.abs((Math.min(...bounds.map(box => box.top)) + Math.max(...bounds.map(box => box.bottom))) / 2 - (area.y + area.height / 2)) < .001);
  }
  const single = canvasViewportForNodes([{ id: 'one', position: { x: 10000, y: 20000 }, data: {} }], { x: 76, y: 24, width: 1000, height: 624 });
  assert.equal(single.zoom, .9);
  assert.equal(canvasViewportForNodes([], { x: 0, y: 0, width: 1000, height: 720 }), null);
});

test('focus layout fits types into compact vertical columns without changing global positions', () => {
  const global = [
    { id: 'concept:a', position: { x: 900, y: 200 }, data: { kind: 'concept' } },
    { id: 'predicate:p', position: { x: 2400, y: 900 }, data: { kind: 'predicate' } },
    { id: 'concept:b', position: { x: 900, y: 2400 }, data: { kind: 'concept' } },
    { id: 'relation:r', position: { x: 1800, y: 500 }, data: { kind: 'relation' } },
  ];
  const focused = layoutFocusedNodes(global, (node) => node.data.kind, whiteboardKinds, 'concept:b');
  const byId = Object.fromEntries(focused.map((node) => [node.id, node.position]));
  assert.equal(byId['concept:a'].x, byId['concept:b'].x);
  assert(byId['concept:b'].y < byId['concept:a'].y);
  assert(byId['concept:a'].x < byId['relation:r'].x);
  assert(byId['relation:r'].x < byId['predicate:p'].x);
  assert(Math.max(...focused.map((node) => node.position.x)) - Math.min(...focused.map((node) => node.position.x)) < 700);
  assert.deepEqual(global[2].position, { x: 900, y: 2400 });
  assert.deepEqual(layoutFocusedNodes(global, (node) => node.data.kind, whiteboardKinds, 'concept:b', { 'concept:a': { x: 42, y: 43 } })[0].position, { x: 42, y: 43 });
});

const { directRelationships, layoutRelatedNodes, relationshipPorts, relationshipViewport } = load('../app/canvas-state.ts');
const relatedGrid = (nodes, area, positions = {}, edges = []) => layoutRelatedNodes(
  nodes, node => node.data.kind, ['relation', 'concept', 'predicate'], 'org', area, positions, edges);

test('relationship focus fills the tall area next to details and restores type columns on desktop', () => {
  const nodes = ['org','c1','c2','c3','r1','r2','r3','r4','p1','p2','p3','p4'].map(id => ({
    id, data: { kind: id.startsWith('p') ? 'predicate' : id.startsWith('r') ? 'relation' : 'concept' },
    position: { x: 2030, y: 1300 },
  }));
  const before = structuredClone(nodes);
  const narrow = { x: 76, y: 60, width: 362, height: 664 };
  const edges = [1, 2, 3].map(i => ({ source: 'r' + i, target: 'c' + i }));
  const compact = relatedGrid(nodes, narrow, {}, edges);
  const byId = Object.fromEntries(compact.map(node => [node.id, node.position]));
  assert.equal(new Set(compact.map(node => node.position.x)).size, 2);
  assert.equal(byId.r1.x, byId.c1.x);
  assert(Math.abs(byId.r1.y - byId.c1.y) <= 228);
  const view = relationshipViewport(compact, narrow);
  assert(view.zoom >= .58);
  const height = Math.max(...compact.map(node => node.position.y)) + 160;
  assert(height * view.zoom > narrow.height * .94);
  const wide = { x: 76, y: 60, width: 908, height: 720 };
  const full = relatedGrid(nodes, wide);
  assert.equal(new Set(full.map(node => node.position.x)).size, 3);
  for (const kind of ['relation','concept','predicate']) {
    assert.equal(new Set(full.filter(n => n.data.kind === kind).map(n => n.position.x)).size, 1);
  }
  assert(relationshipViewport(full, wide).zoom > .95);
  assert.deepEqual(relatedGrid(nodes, narrow, { org: { x: 14, y: 19 } })[0].position, { x: 14, y: 19 });
  assert.deepEqual(nodes, before);
});

test('focused cards untangle reversed endpoints without moving the center or changing type columns', () => {
  const nodes = ['org','a','b','r1','r2','r3','p1','p2','p3'].map(id => ({
    id, data: { kind: id.startsWith('p') ? 'predicate' : id.startsWith('r') ? 'relation' : 'concept' },
  }));
  const links = [
    {source: 'org', target: 'r1'}, {source: 'r2', target: 'org'}, {source: 'org', target: 'r3'},
    {source: 'r1', target: 'b'}, {source: 'a', target: 'r3'},
  ];
  const area = { width: 960, height: 680 };
  const positions = edges => Object.fromEntries(relatedGrid(nodes, area, {}, edges).map(n => [n.id, n.position]));
  const before = positions([]), after = positions(links);
  assert.deepEqual(after.org, before.org);
  for (const node of nodes) assert.equal(after[node.id].x, before[node.id].x);
  assert((before.r1.y - before.r3.y) * (before.b.y - before.a.y) < 0);
  assert((after.r1.y - after.r3.y) * (after.b.y - after.a.y) > 0);
  assert.deepEqual(positions(links), after);
});

test('relationship preview follows only visible direct links in both directions, including parallel edges', () => {
  const edges = [
    {id: 'from', source: 'org', target: 'relation'}, {id: 'to', source: 'relation', target: 'market'},
    {id: 'other', source: 'org', target: 'country'}, {id: 'parallel', source: 'relation', target: 'market'},
  ];
  const relation = directRelationships('relation', edges);
  assert.deepEqual(relation.neighbors, new Set(['org', 'market']));
  assert.deepEqual(relation.links, new Set(['from', 'to', 'parallel']));
  assert.deepEqual(directRelationships('market', edges).neighbors, new Set(['relation']));
  assert.equal(directRelationships(null, edges), null);
  assert.equal(directRelationships('missing', edges), null);
});

test('relationship fit keeps every card clear of the inspector and controls, even for uneven groups', () => {
  for (const [width, height] of [[228, 197], [283, 326], [362, 664], [892, 560], [1560, 620]]) {
    const area = { x: 76, y: 76, width, height };
    for (const count of [1, 2, 3, 4, 7, 12, 19, 37, 71]) {
      const nodes = Array.from({ length: count }, (_, i) => ({ id: i ? String(i) : 'org', data: { kind: i ? 'predicate' : 'concept' } }));
      const grid = relatedGrid(nodes, area);
      const view = relationshipViewport(grid, area);
      assert(view.zoom > 0 && view.zoom <= 1.35);
      if (count === 1 && width > 350) assert.equal(view.zoom, 1.35);
      for (const [i, { position: { x, y } }] of grid.entries()) {
        assert(view.x + x * view.zoom >= area.x && view.x + (x + 248) * view.zoom <= area.x + width);
        assert(view.y + y * view.zoom >= area.y && view.y + (y + 160) * view.zoom <= area.y + height);
        assert(grid.slice(0, i).every(({ position }) => Math.abs(position.x - x) >= 248 || Math.abs(position.y - y) >= 160));
      }
    }
  }
});

test('long focus connections use the gutters while immediate neighbors keep direct ports', () => {
  const a = { x: 0, y: 0 };
  assert.equal(relationshipPorts(a, { x: 0, y: 188 }), null);
  assert.equal(relationshipPorts(a, { x: 312, y: 564 }), null);
  assert.equal(relationshipPorts(a, { x: 0, y: 564 }).sourceSide, 'right');
  assert.equal(relationshipPorts({ x: 312, y: 564 }, { x: 312, y: 0 }).targetSide, 'left');
  assert.equal(relationshipPorts(a, { x: 624, y: 0 }).targetSide, 'bottom');
  assert.equal(relationshipPorts(a, { x: 624, y: 376 }).bridge, true);
});

test('concept focus includes the opposite concept of each connected relation only', () => {
  const definitions = [
    { ...base, id: 'organization', kind: 'concept' },
    { ...base, id: 'market', kind: 'concept' },
    { ...base, id: 'product', kind: 'concept' },
    { ...base, id: 'task', kind: 'concept' },
    { ...base, id: 'participates_in', kind: 'relation', endpoints: [
      { sourceConceptId: 'organization', targetConceptId: 'market' },
      { sourceConceptId: 'product', targetConceptId: 'market' },
    ] },
    { ...base, id: 'finding', kind: 'predicate' },
  ];
  const edges = [
    { id: 'relation-source-participates_in-0', source: 'organization', target: 'participates_in' },
    { id: 'relation-target-participates_in-0', source: 'participates_in', target: 'market' },
    { id: 'relation-source-participates_in-1', source: 'product', target: 'participates_in' },
    { id: 'relation-target-participates_in-1', source: 'participates_in', target: 'market' },
    { id: 'd', source: 'organization', target: 'finding' },
  ];
  const focused = focusedDefinitionIds('organization', definitions, edges);
  assert.deepEqual([...focused].sort(), ['finding', 'market', 'organization', 'participates_in']);
  assert(!focused.has('product'));
  assert(!focused.has('task'));
  assert.deepEqual(focusedDefinitionEdges('organization', definitions, edges).map((edge) => edge.id).sort(), [
    'd', 'relation-source-participates_in-0', 'relation-target-participates_in-0',
  ]);
  assert.deepEqual([...focusedDefinitionIds('participates_in', definitions, edges)].sort(), ['market', 'organization', 'participates_in', 'product']);
});

test('marquee and modifier selections track all selected ontology cards', () => {
  assert.deepEqual(selectionAfterChanges(['a'], [{ type: 'select', id: 'a', selected: false }, { type: 'select', id: 'b', selected: true }, { type: 'select', id: 'c', selected: true }]), ['b', 'c']);
  assert.deepEqual(selectionAfterChanges(['a', 'b'], [{ type: 'select', id: 'b', selected: false }]), ['a']);
});

test('shared business scope and predicate inputs create one visible edge per id', () => {
  const edges = [
    { id: 'rule-business_scope-equipment', source: 'rule', target: 'equipment', role: 'subject' },
    { id: 'rule-business_scope-equipment', source: 'rule', target: 'equipment', role: 'candidate' },
    { id: 'rule-business_input-rated_power', source: 'rule', target: 'rated_power', role: 'subject' },
    { id: 'rule-business_input-rated_power', source: 'rule', target: 'rated_power', role: 'candidate' },
  ];
  assert.deepEqual(uniqueEdgesById(edges).map((edge) => edge.id), [
    'rule-business_scope-equipment', 'rule-business_input-rated_power',
  ]);
});

test('rebase preserves local edits while accepting independent server changes', () => {
  const local = { ...base, label: 'Local' };
  const remote = { ...base, description: 'Server' };
  const result = rebaseDraft([remote], [{ targetId: base.id, before: base, after: local, type: 'update' }]);
  assert.equal(result.definitions[0].label, 'Local');
  assert.equal(result.definitions[0].description, 'Server');
  assert.deepEqual(result.operations[0].before, remote);
});

test('same-field and deletion conflicts preserve inputs and reject rebase', () => {
  const operations = [{ targetId: base.id, before: base, after: { ...base, label: 'Local' } }];
  assert.throws(() => rebaseDraft([{ ...base, label: 'Remote' }], operations), /冲突/);
  assert.throws(() => rebaseDraft([], operations), /冲突/);
  assert.equal(operations[0].after.label, 'Local');
});

test('connection failures never enter demo mode', () => {
  assert.equal(connectionFailure(401), 'unauthorized');
  assert.equal(connectionFailure(403), 'forbidden');
  assert.equal(connectionFailure(503, 'BACKEND_NOT_CONFIGURED'), 'unconfigured');
  assert.equal(connectionFailure(502), 'offline');
});

test('wire contract rejects silently lost definitions and missing baseline', () => {
  const data = { contract_version: '3.4', registry_fingerprint: 'hash', definitions: [], changesets: [], coverage: {}, extensions: {}, capabilities: {} };
  assert(wireSnapshot.safeParse({ data }).success);
  assert(!wireSnapshot.safeParse({ data: { ...data, registry_fingerprint: undefined } }).success);
  assert(!wireSnapshot.safeParse({ data: { ...data, definitions: [{ ...base, kind: 'invented' }] } }).success);
  assert(wireSnapshot.safeParse({ data: { ...data, definitions: ['business_constraint', 'business_rule'].map((kind) => ({ ...base, kind, source_path: `control/${kind}.yaml` })) } }).success);
});

test('Studio proxy never substitutes a service token and rejects cross-site writes', async () => {
  const route = load('../app/api/knowledgeos/[...path]/route.ts', { 'cloudflare:workers': { env: { KNOWLEDGEOS_API_BASE_URL: 'https://backend.test', KNOWLEDGEOS_API_TOKEN: 'unused-admin-secret' } } });
  const context = { params: Promise.resolve({ path: ['v1', 'studio'] }) };
  const make = (headers = {}, method = 'GET') => ({ method, headers: new Headers(headers), nextUrl: new URL('https://studio.test/api/knowledgeos/v1/studio'), text: async () => '{}' });
  assert.equal((await route.GET(make(), context)).status, 401);
  const originalFetch = globalThis.fetch;
  let authorization;
  let redirect;
  globalThis.fetch = async (_url, init) => { authorization = init.headers.Authorization; redirect = init.redirect; return Response.json({ data: {} }); };
  try {
    assert.equal((await route.GET(make({ authorization: 'Bearer reader-personal' }), context)).status, 200);
    assert.equal(authorization, 'Bearer reader-personal');
    assert.equal(redirect, 'manual');
    globalThis.fetch = async () => new Response(null, { status: 302, headers: { Location: 'https://other.test/' } });
    assert.equal((await route.GET(make({ authorization: 'Bearer reader-personal' }), context)).status, 502);
    const writeContext = { params: Promise.resolve({ path: ['v1', 'propose'] }) };
    assert.equal((await route.POST(make({ authorization: 'Bearer user', origin: 'https://other.test', 'content-type': 'application/json' }, 'POST'), writeContext)).status, 403);
    globalThis.fetch = async (url, init) => { authorization = init.headers.Authorization; return Response.json({ data: { results: [] }, path: String(url) }); };
    for (const endpoint of ['preview', 'impact', 'evaluate']) {
      const businessContext = { params: Promise.resolve({ path: ['v1', 'business', endpoint] }) };
      assert.equal((await route.POST(make({ authorization: 'Bearer author', origin: 'https://studio.test', 'content-type': 'application/json' }, 'POST'), businessContext)).status, 200);
      assert.equal(authorization, 'Bearer author');
    }
    const extractionContext = { params: Promise.resolve({ path: ['v1', 'extraction', 'request'] }) };
    assert.equal((await route.POST(make({ authorization: 'Bearer agent', origin: 'https://studio.test', 'content-type': 'application/json' }, 'POST'), extractionContext)).status, 404);
  } finally { globalThis.fetch = originalFetch; }
});

test('Studio product surface excludes the knowledge extraction workspace', () => {
  const page = readFileSync(fileURLToPath(new URL('../app/ontology-workspace.tsx', import.meta.url)), 'utf8');
  const control = readFileSync(fileURLToPath(new URL('../app/control-center.tsx', import.meta.url)), 'utf8');
  assert(!page.includes('ExtractionCenter'));
  assert(!page.includes('知识抽取'));
  assert(!control.includes('onOpenExtraction'));
});

test('live metadata takes priority over demo content and personal credentials stay in request headers', async () => {
  const api = load('../app/knowledgeos-api.ts');
  const originalFetch = globalThis.fetch;
  const headers = [];
  globalThis.fetch = async (_url, init) => {
    headers.push(init.headers.Authorization);
    return Response.json({ data: { contract_version: '3.4', registry_fingerprint: 'current',
      definitions: [
        { ...base, id: 'organization', source_path: base.sourcePath, label: 'Live backend label', binding_usage: { finding: ['org:acme'] } },
        { ...base, id: 'supplies', kind: 'relation', source_path: base.sourcePath, endpoint_usage: { 'organization->product': ['org:acme → product:servo-module'] },
          reification: { node_type: 'relation', identity: 'required', properties: [{ predicate: 'lead_time_days', required: false, cardinality: 'inherit', group: 'measurement' }] } },
      ],
      changesets: [], coverage: {}, extensions: {}, capabilities: {} } });
  };
  try {
    api.setSessionToken('personal');
    const definitions = (await api.loadStudioSnapshot()).definitions;
    assert.equal(definitions[0].label, 'Live backend label');
    assert.deepEqual(definitions[0].bindingUsage.finding, ['org:acme']);
    assert.deepEqual(definitions[1].endpointUsage['organization->product'], ['org:acme → product:servo-module']);
    assert.equal(definitions[1].reification.properties[0].predicateId, 'lead_time_days');
    assert.equal(headers[0], 'Bearer personal');
    api.setSessionToken('');
    await api.loadStudioSnapshot();
    assert.equal(headers[1], undefined);
  } finally { globalThis.fetch = originalFetch; }
});

const { alignSelection, arrangeColumns, arrangeDecision, diagramViewport, branchViewport, focusBranches, focusMask, traceConnections, revealCard, wireEmphasis } = load('../app/board-layout.ts');
const { routeRelationshipWires, routeWires, roundedWire } = load('../app/wire-routing.ts');
const { registryEntryViewport } = load('../app/canvas-state.ts');

test('unequal decision cards clear one another, preserve branch order and center the join', () => {
  const item = (id, level, height, ...parents) => ({ id, level, height, width: 240, parents });
  const items = [item('input', 0, 180), item('a', 1, 580, 'input'), item('b', 1, 170, 'input'),
    item('d', 2, 180, 'b'), item('c', 2, 230, 'a'), item('result', 3, 190, 'd', 'c')];
  const original = structuredClone(items);
  const positions = arrangeColumns(items);
  assert.deepEqual(items, original);
  assert.deepEqual(arrangeColumns(items), positions);
  assert(positions.get('a').y + 580 < positions.get('b').y);
  assert(positions.get('c').y + 230 < positions.get('d').y);
  assert.equal(positions.get('result').y + 95, positions.get('input').y + 90);
  assert.equal(positions.get('input').y + 90, (positions.get('b').y + 170) / 2);
});

test('ontology wiring separates parallel tracks and routes across columns inside an empty row gap', () => {
  const box = (x, y) => ({ x, y, width: 248, height: 160 });
  const boxes = new Map([['org', box(0, 0)], ['first', box(312, 188)], ['second', box(312, 376)],
    ['blocker', box(312, 0)], ['far', box(624, 188)]]);
  const wires = ['first', 'second', 'far'].map((target, i) => ({
    id: target, source: 'org', target, sourceSide: 'right', targetSide: i === 2 ? 'top' : 'left',
    sourceOffset: i * 18 - 18, targetOffset: 0,
  }));
  const routes = routeRelationshipWires(boxes, wires);
  assert.deepEqual(routeRelationshipWires(boxes, wires), routes);
  const [first, second] = ['first','second'].map(id => routes.get(id)[1].x);
  assert(Math.abs(first - second) >= 9);
  assert([first, second].every(x => x > 248 && x < 312));
  const far = routes.get('far');
  assert(far[1].x > 248 && far[1].x < 312);
  assert(far[2].y > 160 && far[2].y < 188);
  assert.equal(far[2].y, far[3].y);
  assert(far[3].x > 624);
});

test('skipping a column reserves distinct tracks beyond the cards, short links stay direct', () => {
  const boxes = new Map([['a', { x: 0, y: 30, width: 230, height: 100 }],
    ['b', { x: 320, y: 0, width: 230, height: 480 }], ['c', { x: 640, y: 50, width: 230, height: 100 }]]);
  const links = ['b', 'c', 'c', 'c'].map((target, i) => ({ id: String(i), source: 'a', target }));
  const paths = routeWires(boxes, links);
  assert.deepEqual(routeWires(boxes, links), paths);
  assert.equal(paths.get('0').length, 4);
  const tracks = links.slice(1).map(link => paths.get(link.id));
  assert.equal(new Set(tracks.map(track => track[2].y)).size, 3);
  for (const track of tracks) {
    assert(track[2].y < 0 || track[2].y > 480);
    assert(track[1].x < 320 && track[4].x > 550);
    const path = roundedWire(track);
    assert.match(path, /^M230 .*Q.*L640 /);
    assert(!path.includes('NaN'));
  }
});

test('branches follow both source and destination port order without mutating business inputs', () => {
  const item = (id, level, ...parents) => ({ id, level, height: 120, width: 240, parents });
  const items = [item('input', 0), item('b', 1, 'input'), item('a', 1, 'input'), item('out', 2, 'a', 'b')];
  items[3].inputs = ['a', 'b'];
  const sorted = arrangeColumns(items);
  assert(sorted.get('a').y < sorted.get('b').y);
  delete items[3].inputs;
  items[0].outputs = ['a', 'b'];
  assert.deepEqual(arrangeColumns(items), sorted);
  assert.equal(items[1].id, 'b');
});

test('parallel wires keep their measured ports and use separate elbows; process forks spread out', () => {
  const boxes = new Map([['a', { x: 0, y: 0, width: 240, height: 260 }], ['b', { x: 330, y: 0, width: 240, height: 260 }]]);
  const wires = [0, 1, 2].map(i => ({id:String(i), source:'a', target:'b', sourceY:35+i*24, targetY:162+i*24}));
  const paths = [...routeWires(boxes, wires).values()];
  assert.equal(new Set(paths.map(path => path[1].x)).size, 3);
  assert.deepEqual(paths.map(path => path[0].y), [35, 59, 83]);
  assert.deepEqual(paths.map(path => path.at(-1).y), [162, 186, 210]);
  assert(paths[0][1].x > paths[1][1].x && paths[1][1].x > paths[2][1].x);
  boxes.set('c', { x: 330, y: 300, width: 240, height: 260 });
  const fork = routeWires(boxes, [{id:'ab', source:'a', target:'b'}, {id:'ac', source:'a', target:'c'}]);
  assert(fork.get('ab')[0].y < fork.get('ac')[0].y);
});

test('tracing keeps ancestors and descendants distinct and ignores siblings at a join', () => {
  const edges = ['ab', 'bc', 'cd', 'de', 'xd', 'by'].map(id => ({id, source:id[0], target:id[1]}));
  const result = traceConnections(edges, ['c']);
  assert.deepEqual([...result.neighbors.upstream], ['b']);
  assert.deepEqual([...result.neighbors.downstream], ['d']);
  assert.equal(result.nodes.get('a'), 'upstream');
  assert.equal(result.edges.get('de'), 'downstream');
  assert.equal(result.nodes.has('x'), false);
  assert.equal(result.nodes.has('y'), false);
  assert.deepEqual([...result.direct], ['bc', 'cd']);
  assert.equal(wireEmphasis(result, 'bc', true).style.stroke, 'var(--upstream)');
  assert.equal(wireEmphasis(result, 'cd', true).style.stroke, 'var(--brand-blue)');
  assert.equal(wireEmphasis(result, 'xd', true).style.stroke, 'var(--wire-muted)');
  assert.equal(wireEmphasis(result, 'xd', true, true).style.stroke, 'var(--warning)');
  assert.equal(wireEmphasis(result, 'xd', false).style.stroke, 'var(--wire)');
  assert.equal(traceConnections([...edges, {id:'ea', source:'e',target:'a'}], ['c']).nodes.has('c'), false);
});

test('focus keeps complete paths through one node and drops parallel branches and bypasses', () => {
  const edges = ['ab', 'bc', 'cd', 'de', 'bd', 'bx', 'xd', 'xy', 'uv'].map(id => ({id, source:id[0], target:id[1]}));
  const mask = id => focusMask(id, traceConnections(edges, [id]), edges);
  assert.deepEqual(mask('c').nodes, new Set(['a', 'b', 'c', 'd', 'e']));
  assert.deepEqual(mask('c').edges, new Set(['ab', 'bc', 'cd', 'de']));
  assert.deepEqual(mask('x').edges, new Set(['ab', 'bx', 'xd', 'de', 'xy']));
  assert.deepEqual(mask('z'), { nodes: new Set(['z']), edges: new Set() });
});

test('focus limits each direction by hop count and excludes side branches and cross-links', () => {
  const links = ['ab','bc','cd','de','ef','fg','xc','by','be','az'].map(id => ({id,source:id[0],target:id[1]}));
  const trace = traceConnections(links, ['d']);
  const show = (direction, depth) => focusMask('d', trace, links, [], {direction, depth});
  assert.deepEqual(trace.span, { upstream: 3, downstream: 3 });
  assert.deepEqual(show('upstream', 1).nodes, new Set(['d','c']));
  assert.deepEqual(show('upstream', 2).edges, new Set(['cd','bc','xc']));
  assert.deepEqual(show('downstream', 1).edges, new Set(['de']));
  assert.deepEqual(show('downstream', null).nodes, new Set(['d','e','f','g']));
  assert.deepEqual(show('both', 2).edges, new Set(['cd','bc','xc','de','ef']));
  assert.deepEqual(show('both', null), focusMask('d', trace, links));
  assert(!show('both', null).edges.has('be'));
});

test('one hop keeps direct connections only, including parallel ports and shortcuts', () => {
  const links = ['ab','bc','cd','ac','ac2'].map(id => ({id,source:id[0],target:id[1]}));
  const trace = traceConnections(links, ['a']);
  const show = (direction, depth) => focusMask('a', trace, links, [], {direction, depth});
  assert.deepEqual(trace.span, {upstream:0,downstream:2});
  assert.deepEqual(show('both', 1).edges, new Set(['ab','ac','ac2']));
  assert.deepEqual(show('downstream', 2).edges, new Set(['ab','bc','cd','ac','ac2']));
  assert.deepEqual(show('upstream', null), {nodes:new Set(['a']),edges:new Set()});
});

test('branch controls deduplicate parallel connections and preserve a join reached by another path', () => {
  const links = ['ia','ab','ab2','ac','bd','cd','de','bf'].map(id => ({id,source:id[0],target:id[1]}));
  const trace = traceConnections(links, ['a']);
  const changes = new Map([['downstream:b', false]]);
  const show = () => focusBranches('a', trace, links, [], undefined, changes);
  const branch = (id, direction = 'downstream') => show().controls.get(id).find(item => item.direction === direction);
  assert.deepEqual(show().nodes, new Set(['i','a','b','c','d','e']));
  assert.deepEqual(show().edges, new Set(['ia','ab','ab2','ac','cd','de']));
  assert.equal(branch('b').hidden, 1);
  changes.set('downstream:c', false);
  assert.deepEqual(show().nodes, new Set(['i','a','b','c']));
  assert.equal(branch('b').hidden, 3);
  assert.equal(branch('c').hidden, 2);
  changes.set('downstream:a', false);
  assert.equal(branch('a').hidden, 5);
  changes.set('upstream:a', false);
  assert.equal(branch('a', 'upstream').hidden, 1);
  assert.deepEqual(show().nodes, new Set(['a']));
  changes.set('downstream:a', true);
  assert.deepEqual(show().nodes, new Set(['a','b','c']));
  assert.equal(branch('b').expanded, false);
});

test('a local expansion can cross the depth limit without expanding siblings or the opposite direction', () => {
  const links = ['ia','ab','ac','bd','ce','df'].map(id => ({id,source:id[0],target:id[1]}));
  const trace = traceConnections(links, ['a']);
  const view = focusBranches('a', trace, links, [], {direction:'downstream',depth:1}, new Map([['downstream:b',true]]));
  assert.deepEqual(view.nodes, new Set(['a','b','c','d']));
  assert.equal(view.controls.get('c')[0].hidden, 1);
  assert.equal(view.controls.get('d')[0].hidden, 1);
  assert.deepEqual(view.controls.get('a').map(item => item.direction), ['downstream']);
});

test('branch expansion pins the center and preserves zoom when space allows', () => {
  const view = { x: 420, y: 320, zoom: .8 };
  const area = { x: 80, y: 60, width: 700, height: 500 };
  assert.deepEqual(branchViewport(view, area, {x:-200,y:-150,width:500,height:300}), view);
  const wide = { x:-220, y:-200, width:1260, height:380 };
  const next = branchViewport(view, area, wide);
  assert(next.zoom < view.zoom);
  assert.equal(next.y, view.y);
  assert(next.x + wide.x * next.zoom >= area.x - .01);
  assert(next.x + (wide.x + wide.width) * next.zoom <= area.x + area.width + .01);
});

test('focused view fits the whole branch unless the path is too long to read', () => {
  const area = {x:80, y:72, width:700, height:540};
  const cards = new Map(Array.from({length: 32}, (_,i) => [String(i), {x:i*330, y:0, width:240, height:180}]));
  const links = Array.from({length: 31}, (_,i) => ({id:'e'+i,source:String(i),target:String(i+1)}));
  const view = (count, mode) => diagramViewport(area, new Map([...cards].slice(0,count)),
    links.slice(0,count-1), new Map(), [String(count-2)], mode);
  assert.deepEqual(view(5,'focus'), view(5,'fit'));
  const focused = view(32,'focus');
  assert(focused.zoom > view(32,'fit').zoom);
  for (const id of ['29','30','31']) {
    const card = cards.get(id);
    assert(card.x * focused.zoom + focused.x >= area.x - .01);
    assert((card.x + card.width) * focused.zoom + focused.x <= area.x + area.width + .01);
  }
});

test('the panel-safe viewport contains the selection, direct neighbors and detours, including narrow boards', () => {
  const cards = new Map(['a','b','c','d'].map((id,i) => [id, {x: i*330, y: 0, width:240, height:280}]));
  const links = [{ id:'ac',source:'a',target:'c' }, { id:'cd',source:'c',target:'d' }];
  const routes = routeWires(cards,links);
  for (const area of [{x:82,y:78,width:820,height:600},{x:68,y:64,width:283,height:230}]) {
    const view = diagramViewport(area,cards,links,routes,['c'],'inspect');
    const inside = ({x,y}) => x * view.zoom + view.x >= area.x - .01 && x * view.zoom + view.x <= area.x + area.width + .01 &&
      y * view.zoom + view.y >= area.y - .01 && y * view.zoom + view.y <= area.y + area.height + .01;
    assert([...routes.values()].flat().every(inside));
    assert(inside({x:0,y:0}) && inside({x:1230,y:280}));
  }
});

test('opening an inspector only pans enough to reveal the selected card, preserving zoom', () => {
  const view = { x: 40, y: 60, zoom: .8 };
  const area = { x: 80, y: 60, width: 650, height: 500 };
  const box = { x: 180, y: 90, width: 240, height: 180 };
  assert.deepEqual(revealCard(view, box, area), view);
  const next = revealCard(view, { ...box, x: 800 }, area);
  assert.equal(next.x + (800 + box.width) * next.zoom, area.x + area.width);
  assert.equal(next.zoom, view.zoom);
  assert.equal(next.y, view.y);
  assert.deepEqual(revealCard(view, box, { ...area, width: 80 }), view);
});

test('the default viewport keeps whole readable business columns on narrow and desktop boards', () => {
  for (const width of [298, 690, 1284]) {
    const first = { x: 360, y: 84 };
    const viewport = registryEntryViewport({ x: 76, width }, first, 330, 248);
    const left = viewport.x + first.x * viewport.zoom;
    assert(viewport.zoom >= .86 && viewport.zoom <= 1.05);
    assert(left >= 76 && left + 248 * viewport.zoom <= 76 + width);
    assert(viewport.y + first.y * viewport.zoom >= 70);
  }
});

test('a focused concept sits between relations and attributes, short columns center vertically', () => {
  const nodes = ['concept', 'relation', 'predicate', 'predicate', 'predicate'].map((kind, i) => ({ id: String(i), data: { kind } }));
  const result = layoutFocusedNodes(nodes, node => node.data.kind, ['relation','concept','predicate'], '0', {}, true);
  const [concept, relation, attribute, middle] = result.map(item => item.position);
  assert(relation.x < concept.x && concept.x < attribute.x);
  assert.equal(concept.y, middle.y);
  assert.equal(relation.y, middle.y);
});

test('long route viewport starts at the first step and reveals a jumped-to child at reading size', () => {
  const { routeViewport } = load('../app/board-layout.ts');
  const first = { x: 0, y: 70, width: 240, height: 132 };
  const group = { x: 316, y: 0, width: 4800, height: 272 };
  const child = { x: 3700, y: 86, width: 240, height: 132 };
  for (const width of [286, 1240]) {
    const area = { x: 82, y: 76, width, height: 620 };
    const entry = routeViewport([first, group], area);
    assert.equal(entry.x, area.x);
    assert(entry.zoom >= .86);
    const jump = routeViewport([first, group], area, child);
    assert.equal(jump.zoom, entry.zoom);
    assert(jump.x + child.x * jump.zoom >= area.x);
    assert(jump.x + (child.x + child.width) * jump.zoom <= area.x + area.width + .01);
  }
  assert.equal(routeViewport([], { width: 1000, height: 500 }), null);
});

test('alignment respects the dominant axis, existing gaps, node sizes and input order', () => {
  const a = { id: 'a', x: 0, y: 12, width: 120, height: 90, selected: true };
  const b = { ...a, id: 'b', x: 110, y: 0 };
  const c = { ...a, id: 'c', x: 340, y: 20 };
  const cards = [c, a, b];
  const before = structuredClone(cards);
  const aligned = alignSelection(cards);
  assert.deepEqual([...aligned], [['a', { x: 0, y: 0 }], ['b', { x: 144, y: 0 }], ['c', { x: 340, y: 0 }]]);
  assert.deepEqual(cards, before);
  assert.equal(alignSelection(cards.map(card => ({ ...card, ...aligned.get(card.id) }))).size, 0);
  assert.deepEqual([...alignSelection([a, { ...b, x: 12, y: 170 }])], [['b', { x: 0, y: 170 }]]);
});

test('alignment is atomic across groups, obstacles and the group footer', () => {
  const group = { id: 'stage', x: 0, y: 0, width: 500, height: 250 };
  const a = { id: 'a', x: 25, y: 86, width: 140, height: 100, selected: true, parentId: group.id };
  const b = { ...a, id: 'b', x: 200, y: 74 };
  const obstacle = { ...a, id: 'other', y: 20, height: 64, selected: false };
  assert.equal(typeof alignSelection([a, group]), 'string');
  assert.equal(typeof alignSelection([a, b, group, obstacle]), 'string');
  assert.equal(typeof alignSelection([a, { ...b, parentId: 'other' }, group]), 'string');
  assert.equal(typeof alignSelection([a, { ...b, x: 25, y: 122 }, group]), 'string');
  assert.deepEqual([...alignSelection([a, b, group])], [['a', { x: 25, y: 74 }]]);
});


test('five decision ranks use two rows on a panel-sized board, without folding a wide shallow board', () => {
  const items = Array.from({ length: 5 }, (_, level) => ({
    id: String(level), level, parents: level ? [String(level - 1)] : [], width: 240, height: 300,
  }));
  const area = { x: 82, y: 96, width: 900, height: 630 };
  const layout = arrangeDecision(items, area, true);
  assert.deepEqual(layout, arrangeDecision(items, area, true));
  assert.equal(new Set([...layout.values()].map(p => p.x)).size, 3);
  assert.equal(layout.get('0').x, layout.get('1').x);
  assert.equal(layout.get('3').x, layout.get('4').x);
  const cards = new Map(items.map(item => [item.id, {...item, ...layout.get(item.id)}]));
  const view = diagramViewport(area, cards, [], new Map(), ['2'], 'focus');
  assert(view.zoom > .85 && view.zoom < 1);
  assert.equal((cards.get('1').y + 300) * view.zoom, area.height);
  assert.equal(new Set([...arrangeDecision(items, {width: 1900, height: 400}).values()].map(p => p.x)).size, 5);
  assert(diagramViewport({ ...area, width: 1900, height: 1100 }, cards, [], new Map(), [], 'fit').zoom > 1);
});

test('stacked DAG wires keep their measured endpoints and run below the first card and above branch controls', () => {
  const cards = new Map([['a', {x:0,y:0,width:240,height:300}], ['b', {x:0,y:396,width:240,height:290}]]);
  const path = routeWires(cards, [{id:'ab',source:'a',target:'b',sourceY:200,targetY:570}], new Map([['b', []]])).get('ab');
  assert.deepEqual(path[0], {x:240,y:200});
  assert.deepEqual(path.at(-1), {x:0,y:570});
  assert(path[2].y > 300 && path[2].y < 336);
  assert.equal(path[2].y, path[3].y);
  assert(path[1].x > 240 && path[4].x < 0);
});

test('a folded decision leaves forks in separate ranks with stable port order', () => {
  const rows = [['start',0],['prep',1,'start'],['second',2,'prep'],['first',2,'prep'],['end',3,'first','second']];
  const items = rows.map(([id, level, ...parents]) => ({ id, level, parents, inputs: parents, width: 240, height: 190 }));
  const layout = arrangeDecision(items, {width: 760,height: 650});
  assert.equal(layout.get('start').x, layout.get('prep').x);
  assert(layout.get('prep').x < layout.get('first').x);
  assert(layout.get('first').y < layout.get('second').y);
  assert(layout.get('second').x < layout.get('end').x);
});

test('a rejected request rechecks the current account, stale responses cannot invalidate another login', async () => {
  const api = load('../app/knowledgeos-api.ts');
  const original = globalThis.fetch;
  let checks = 0;
  api.accessChanged.addEventListener('recheck', () => checks++);
  try {
    api.setSessionToken('first');
    globalThis.fetch = async () => Response.json({}, { status: 403 });
    await assert.rejects(api.request('/v1/participants'), { status: 403 });
    assert.equal(checks, 1);
    await assert.rejects(api.loadSession(), { status: 403 });
    assert.equal(checks, 1);
    globalThis.fetch = async () => Response.json({}, { status: 401 });
    await assert.rejects(api.request('/v1/studio'), { status: 401 });
    assert.equal(checks, 2);
    const stale = api.request('/v1/instances');
    api.setSessionToken('second');
    await assert.rejects(stale, { name: 'AbortError' });
    assert.equal(checks, 2);
    assert.equal(api.sessionAuthorization().Authorization, 'Bearer second');
    globalThis.fetch = async () => { throw new Error('offline'); };
    await assert.rejects(api.signOut(), /offline/);
    assert.deepEqual(api.sessionAuthorization(), {});
  } finally { globalThis.fetch = original; }
});

test('a role name alone cannot open the product when session grants are missing or restricted', async () => {
  const api = load('../app/knowledgeos-api.ts');
  const original = globalThis.fetch;
  try {
    for (const permissions of [undefined, [], 'read', ['manage']]) {
      globalThis.fetch = async () => Response.json({ principal: 'example', roles: ['admin'], permissions });
      await assert.rejects(api.loadSession(), { status: 403 });
    }
    globalThis.fetch = async () => Response.json({ principal: 'example', roles: ['admin'], permissions: ['read'] });
    assert.deepEqual((await api.loadSession()).permissions, ['read']);
  } finally { globalThis.fetch = original; }
});

test('library connections are memory-only, scoped and abort prior drafts on switch', async () => {
  const api = load('../app/knowledgeos-api.ts');
  const original = globalThis.fetch;
  const session = id => ({ principal: 'user:owner', library: { id, name: id, kind: id }, permissions: ['read'] });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(init.headers);
    return Response.json(url.endsWith('/login') ? { data: { token: 'kos_team.local' } } : session('team'));
  };
  try {
    api.setSessionToken('original');
    api.rememberLibrary(session('personal'));
    const signal = api.sessionSignal();
    await api.connectLibrary('team', 'owner', 'temporary');
    assert.equal(calls[0]['X-KnowledgeOS-Library'], 'team');
    assert.equal(calls[1].Authorization, 'Bearer kos_team.local');
    assert.equal(api.sessionAuthorization().Authorization, 'Bearer original');
    assert.equal(JSON.stringify(api.connectedLibraries()).includes('kos_'), false);
    api.setSessionToken(api.libraryToken('team'));
    assert.equal(signal.aborted, true);
    assert.equal(api.libraryToken('personal'), 'original');
    await api.signOut();
    assert.deepEqual(api.connectedLibraries(), []);
    assert.throws(() => api.libraryToken('team'));
  } finally { globalThis.fetch = original; }
});
