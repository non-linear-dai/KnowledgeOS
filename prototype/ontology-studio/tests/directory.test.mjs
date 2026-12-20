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
  const original = mod.require.bind(mod);
  mod.require = name => name in overrides ? overrides[name] : original(name);
  const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX };
  mod._compile(ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions }).outputText, file);
  return mod.exports;
}
const steps = load('../app/step-buttons.tsx');
const { RecordValue } = load('../app/instances/record-value.tsx', {
  './instances-api': load('../app/instances/instances-api.ts', { '../knowledgeos-api': {} }),
});
const render = (component, props) => renderToStaticMarkup(createElement(component, props));

test('directory controls reflect absolute position across pages and disable unavailable navigation', () => {
  const bar = (index, disabled) => render(steps.StepButtons, { index, label: '实例', total: 26, disabled });
  assert.equal(bar(-1), '');
  assert.equal((bar(0).match(/disabled=""/g) ?? []).length, 1);
  assert.match(bar(24), /25 \/ 26/);
  assert.match(bar(24), /下一页首项/);
  assert.match(bar(25), /disabled="" aria-label="下一个实例"/);
  assert.equal((bar(10, true).match(/disabled=""/g) ?? []).length, 2);
});

test('instance values retain precision, provenance, zero and false without a raw object dump', () => {
  assert.equal(render(RecordValue, { value: { literal: '0.00000000000001', type: 'decimal', unit: 'kW' } }), '0.00000000000001 kW');
  const html = render(RecordValue, { value: [{ ref: 'enterprise', locator: 'row:42', value: 0, enabled: false, quote: '<sample>' }] });
  for (const text of ['引用', 'enterprise', '位置', 'row:42', '>0<', 'false', '&lt;sample&gt;']) assert(html.includes(text));
  assert(!html.includes('{'));
});
