import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
function load(relative) {
  const file = fileURLToPath(new URL(relative, import.meta.url));
  const mod = new Module(file); mod.filename = file; mod.paths = Module._nodeModulePaths(dirname(file));
  mod._compile(ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return mod.exports;
}
const source = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');
const navigation = load('../app/workspace-navigation.ts');

test('navigation groups follow the work: author, look up, then govern', () => {
  const { navigationGroups, workspaces } = navigation;
  assert.deepEqual(navigationGroups.map(group => group.label), ['建模', '查阅', '治理']);
  const members = id => workspaces.filter(item => item.group === id).map(item => item.id);
  assert.deepEqual(members('model'), ['ontology', 'rules', 'templates', 'extraction']);
  assert.deepEqual(members('browse'), ['instances', 'overview']);
  assert.deepEqual(members('govern'), ['changesets', 'agents']);
  assert(workspaces.every(item => navigationGroups.some(group => group.id === item.group)), 'every workspace sits in a group');
  const order = workspaces.map(item => navigationGroups.findIndex(group => group.id === item.group));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'workspaces are listed group by group');
});

test('the review badge shows only a positive count and caps long numbers', () => {
  const { reviewBadge } = navigation;
  assert.equal(reviewBadge(null), '');
  assert.equal(reviewBadge(undefined), '');
  assert.equal(reviewBadge(0), '');
  assert.equal(reviewBadge(4), '4');
  assert.equal(reviewBadge(120), '99+');
});

test('review actions announce a change so the navigation count refreshes', () => {
  const shell = source('../app/workspace-shell.tsx');
  assert.match(shell, /addEventListener\(reviewChangedEvent, load\)/);
  assert.match(shell, /"\/v1\/inbox"/);
  assert(source('../app/changesets/changesets-workspace.tsx').match(/announceReviewChange\(\)/g).length >= 2, 'decisions and batch review both announce');
});

test('one product login gates the shell before any workspace can mount', () => {
  const session = source('../app/workspace-session.tsx');
  assert.match(session, /if \(!session\) return <ProductLogin/);
  assert.match(session, /<Context.Provider key=\{key\}/);
  assert.match(source('../app/product-login.tsx'), /个人访问凭证/);
  assert.doesNotMatch(source('../app/account-dialog.tsx'), /signIn|setupOwner|setSessionToken/);
  for (const file of ['ontology-workspace', 'instances/instances-workspace', 'templates/template-workspace',
    'rules/rules-workspace', 'agents/agents-workspace', 'changesets/changesets-workspace', 'extraction/extraction-workspace']) {
    assert.doesNotMatch(source(`../app/${file}.tsx`), /SignInPrompt|SignInButton|ConnectionForm|loadSession\(|setSessionToken|setAccountOpen|enterDemo/, file);
  }
});

test('navigation and direct URLs respect effective permissions, including restricted credentials', () => {
  const { canAccessWorkspace, workspaceForPath, workspaces } = navigation;
  for (const item of workspaces) {
    assert.equal(canAccessWorkspace(item.id, []), false);
    assert.equal(canAccessWorkspace(item.id, ['read']), item.id !== 'agents');
    assert.equal(canAccessWorkspace(item.id, ['read', 'manage']), true);
  }
  assert.equal(canAccessWorkspace(workspaceForPath('/agents/'), ['read', 'review', 'template_review']), false);
  assert.equal(canAccessWorkspace(workspaceForPath('/agents'), ['manage']), false);
  assert.equal(canAccessWorkspace(workspaceForPath('/inbox'), ['read']), true);
  const shell = source('../app/workspace-shell.tsx');
  assert.match(shell, /canAccessWorkspace\(requested, session.permissions\)/);
  assert.match(shell, /accessible.filter\(workspace => workspace.group/);
  assert.match(shell, /accessible.filter\(\(\{ id \}\) => id !== "overview"/);
});

test('the whiteboard keeps one add action and one combined view control', () => {
  const page = source('../app/ontology-workspace.tsx');
  assert(!page.includes('aria-label="新增本体定义"'), 'the catalog no longer repeats the add button');
  assert(page.includes('aria-label="新增定义"'));
  assert(!page.includes('aria-label="选择工作领域"'), 'work domain moved into the view control');
  assert(page.includes('aria-label="视图与筛选"'));
  assert(!page.includes('domainOpen'));
});

test('ontology card click and Enter focus relationships while modifier clicks preserve multi-selection', () => {
  const page = source('../app/ontology-workspace.tsx');
  const keyboard = page.slice(page.indexOf('onKeyDownCapture='), page.indexOf('onNodeClick='));
  const click = page.slice(page.indexOf('onNodeClick='), page.indexOf('onNodeDragStop='));
  assert.match(keyboard, /event\.key === "Enter"[\s\S]*selectDefinition\(target\.dataset\.id\)/);
  assert.match(click, /if \(event\.metaKey \|\| event\.ctrlKey \|\| event\.shiftKey\) return;[\s\S]*selectDefinition\(node\.id\)/);
  assert.match(page, /const selectDefinition = [^}]*inspectDefinition\(id\)[\s\S]*?setFocusMode\(true\)/);
});

test('leaving ontology focus gives viewport restoration priority over the inspector reveal', () => {
  const page = source('../app/ontology-workspace.tsx');
  const navigation = source('../app/board-navigation.tsx');
  assert.match(page, /useRevealCard\([^;]+String\(panels\.right\), focusMode\)/);
  assert.match(navigation, /const restoring = wasFocused\.current && !focusMode;/);
  assert.match(navigation, /if \([^)]*focusMode \|\| restoring\) return;\s*let frame = requestAnimationFrame/);
});

test('icon-only workspace tools name themselves on hover, with shortcuts where they exist', () => {
  const page = source('../app/ontology-workspace.tsx');
  for (const [label, shortcut] of [['平移与选择', 'V'], ['框选', 'B'], ['新增定义', 'N'], ['搜索白板', '/'], ['定义目录', '[']]) {
    assert(page.includes(`<ToolHint label="${label}" shortcut="${shortcut}">`), `${label} shows its shortcut`);
  }
  const dock = page.slice(page.indexOf('aria-label="本体白板工具"'), page.indexOf('{workspaceMenu}', page.indexOf('aria-label="本体白板工具"')));
  assert(!/<Button[^>]* title=/.test(dock), 'whiteboard tools use hover hints instead of title attributes');
  const template = source('../app/templates/template-workspace.tsx');
  assert(template.includes('<ToolHint label="工艺目录" shortcut="⌘K">'));
  assert(template.includes('<ToolHint label="路线模板">'));
});

test('templates open on the template list after signing in unless a template link is followed', () => {
  const page = source('../app/templates/template-workspace.tsx');
  assert.match(page, /if \(!params\.get\("template"\)\) setPanel\("templates"\);/);
});

test('in-workspace navigation toggles appear only on compact screens', () => {
  const css = source('../app/globals.css');
  assert.match(css, /@media \(min-width: 901px\) \{ \.workspace-surfaces \.workspace-navigation-toggle \{ display: none; \} \}/);
});
