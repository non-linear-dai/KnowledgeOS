import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
const theme = readFileSync(new URL('../app/theme.css', import.meta.url), 'utf8');
function readPalette(files) {
  const tokens = Object.fromEntries([...files.matchAll(/--([\w-]+):\s*(#[\da-f]{6}|var\(--[\w-]+\));/g)].map(([, key, value]) => [key, value]));
  return Object.fromEntries(Object.entries(tokens).map(([key, value]) =>
    [key, value.startsWith('var(') ? tokens[value.slice(6, -1)] : value]));
}
const palette = readPalette(css);
const dark = readPalette(css + theme.split('}')[0]);
function luminance(hex) {
  const rgb = hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255);
  const linear = rgb.map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((a, b) => b - a);
  return (values[0] + .05) / (values[1] + .05);
}

test('workbench semantic foreground pairs meet WCAG AA normal-text contrast', () => {
  for (const [mode, colors] of Object.entries({ light: palette, dark })) {
    for (const [text, background] of [['foreground', 'background'], ['card-foreground', 'card'], ['muted-foreground', 'muted'], ['muted-foreground', 'card'], ['primary-foreground', 'primary'], ['accent-foreground', 'accent'], ['secondary-foreground', 'secondary'],
      ['sidebar-muted', 'sidebar'], ['sidebar-foreground', 'sidebar'], ['sidebar-primary-foreground', 'sidebar-primary'],
      ['sidebar-accent-foreground', 'sidebar-accent'], ['success-text', 'success-bg'], ['warning-text', 'warning-bg'], ['destructive', 'danger-bg'], ['primary', 'card']]) {
      assert(contrast(colors[text], colors[background]) >= 4.5, `${mode} ${text} on ${background} needs 4.5:1`);
    }
  }
});

test('definition category badges retain readable white labels', () => {
  const data = readFileSync(new URL('../app/studio-data.ts', import.meta.url), 'utf8').split('export const kindMeta:')[1];
  for (const [, hex] of data.matchAll(/color: "(#[\da-f]{6})"/g)) assert(contrast('#ffffff', hex) >= 4.5, `${hex} category badge needs 4.5:1`);
});

test('reference blue and its text-safe variant remain in the same blue family', () => {
  assert.equal(palette['brand-blue'], '#0066ff');
  assert.equal(dark['brand-blue'], '#00e5ff');
  assert.equal(dark.primary, dark['brand-blue']);
  const rgb = hex => hex.slice(1).match(/../g).map(value => parseInt(value, 16));
  for (const color of [palette['brand-blue'], palette.primary]) {
    const [red, green, blue] = rgb(color);
    assert(blue > green && green > red, 'brand and primary actions should share the reference blue family');
  }
  assert(luminance(palette.primary) < luminance(palette['brand-blue']), 'small white button labels use a darker blue');
});

test('whiteboard types have distinct category colors as well as text labels', () => {
  const data = readFileSync(new URL('../app/studio-data.ts', import.meta.url), 'utf8').split('export const kindMeta:')[1].split('export const initialChangeSets')[0];
  const categories = Object.fromEntries([...data.matchAll(/^\s+(\w+):.*?color: "(#[\da-f]{6})"/gm)].map(([, kind, color]) => [kind, color]));
  const kinds = ['schema', 'concept', 'relation', 'predicate', 'model', 'business_constraint', 'business_rule'];
  const colors = kinds.map(kind => categories[kind]);
  assert.equal(new Set(colors).size, kinds.length, 'every whiteboard type needs its own color');
  const rgb = colors.map(hex => hex.slice(1).match(/../g).map(value => parseInt(value, 16)));
  assert(rgb.filter(values => (Math.max(...values) - Math.min(...values)) / Math.max(...values) > .35).length >= 6, 'classification must not regress to an all-grey palette');
  for (let a = 0; a < rgb.length; a++) for (let b = a + 1; b < rgb.length; b++) {
    assert(Math.hypot(...rgb[a].map((value, index) => value - rgb[b][index])) >= 48, `${kinds[a]} and ${kinds[b]} need visibly distinct colors`);
  }
});

test('shared styles preserve text sizing, keyboard focus and reduced motion', () => {
  assert(!/font:\s*inherit/.test(css), 'font shorthand must not override component text size');
  assert(css.includes(':focus-visible'));
  assert(css.includes('prefers-reduced-motion: reduce'));
  assert(css.includes('color-scheme: light'));
  assert(theme.includes('color-scheme: dark'));
  assert(contrast(dark['border-strong'], dark.card) > contrast(dark.border, dark.card));
});

test('no stylesheet sets text smaller than 12px', () => {
  for (const file of ['../app/globals.css', '../app/theme.css', '../app/extraction/instruction-panel.css', '../app/boards.css', '../app/directory.css', '../app/rules/rules.css', '../app/assistant/assistant.css', '../app/agents/agents.css']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const [, value, unit] of source.matchAll(/font-size:\s*([\d.]+)(rem|px)/g)) {
      const px = unit === 'rem' ? Number(value) * 16 : Number(value);
      assert(px >= 12, `${file} sets font-size ${value}${unit}; the smallest step is 12px`);
    }
  }
});

test('white panels and canvas use borders to separate layers from the navy navigation', () => {
  assert.equal(palette.background, '#ffffff');
  assert.equal(palette.card, palette.background);
  assert(contrast(palette.sidebar, palette.background) >= 12);
  assert(luminance(palette['surface-sunken']) < luminance(palette.card));
  assert(contrast(palette.border, palette.card) >= 1.3, 'dividers must remain visible on white');
  assert(contrast(palette['border-strong'], palette.card) > contrast(palette.border, palette.card), 'floating panels use the stronger edge');
});

test('light diagram nodes keep readable text and a distinct selection border', () => {
  for (const [fill, caption] of [['node-fill', 'node-caption'], ['node-selected', 'node-selected-caption']]) {
    for (const text of ['node-text', caption]) assert(contrast(palette[text], palette[fill]) >= 4.5, text + ' on ' + fill);
  }
  for (const fill of ['node-fill', 'node-selected']) {
    assert(luminance(palette[fill]) > .8);
    assert(contrast(palette.primary, palette[fill]) >= 3);
  }
  assert.notEqual(palette['node-selected'], palette['node-fill']);
});
