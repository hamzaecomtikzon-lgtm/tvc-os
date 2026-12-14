// Theme tokens: every colour the code uses is defined, light and dark define the same set, and the
// main text/background pairs meet WCAG AA (4.5:1) in both themes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const css = fs.readFileSync(path.join(SRC, "theme.css"), "utf8");
const darkAt = css.indexOf(':root[data-theme="dark"]');

function block(text) {
  const vars = {};
  for (const m of text.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) vars[m[1]] = m[2].trim();
  return vars;
}
const light = block(css.slice(0, darkAt));
const dark = { ...light, ...block(css.slice(darkAt)) };

function hex(v, vars) {
  const ref = v.match(/^var\((--[a-z0-9-]+)\)$/);
  if (ref) return hex(vars[ref[1]], vars);
  return v;
}
function rgb(c, vars, under) {
  c = hex(c, vars);
  const m = c.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  const a = c.match(/^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/);
  if (a) { // translucent: blend over the surface it sits on
    const base = rgb(under, vars);
    return [1, 2, 3].map((i, j) => Math.round(+a[i] * +a[4] + base[j] * (1 - +a[4])));
  }
  throw new Error("not a colour: " + c);
}
function contrast(fg, bg, vars, under = "--color-surface") {
  const lum = (c) => {
    const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const surface = vars[under];
  const a = lum(rgb(vars[fg], vars, surface)), b = lum(rgb(vars[bg], vars, surface));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const PAIRS = [
  ["--color-text", "--color-surface"],
  ["--color-heading", "--color-background"],
  ["--color-text-muted", "--color-surface"],
  ["--color-text-muted", "--color-background"],
  ["--color-primary", "--color-surface"],              // links and active labels
  ["--color-primary-foreground", "--color-primary"],   // primary buttons
  ["--color-primary", "--color-primary-tint"],         // selected nav item
  ["--color-primary-text", "--color-primary-tint"],
  ["--color-accent", "--color-accent-tint"],           // secondary buttons and pills
  ["--color-success-text", "--color-surface"],
  ["--color-danger-text", "--color-surface"],
  ["--color-warning-text", "--color-warning-tint"],
  ["--color-surface-inverse-foreground", "--color-surface-inverse"],
];

for (const [name, vars] of [["light", light], ["dark", dark]]) {
  test(`${name} theme: text and controls meet WCAG AA`, () => {
    const low = PAIRS.map(([f, b]) => [f, b, contrast(f, b, vars)]).filter(([, , r]) => r < 4.5);
    assert.deepEqual(low.map(([f, b, r]) => `${f} on ${b}: ${r.toFixed(2)}`), []);
  });
}

test("dark mode overrides every colour that has a light value", () => {
  const darkOnly = block(css.slice(darkAt));
  // Kept the same on purpose in both themes: Discord previews, the logo purple and chart-1 (which points at primary).
  const same = (k) => k.startsWith("--color-discord-") || ["--color-brand", "--color-chart-1", "--rail-hover", "--shadow-2xl", "--shadow-dialog"].includes(k);
  const missing = Object.keys(light).filter((k) => !same(k) && !(k in darkOnly));
  assert.deepEqual(missing, []);
});

test("every colour token the code uses is defined", () => {
  const defined = new Set();
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const all = walk(SRC).filter((f) => /\.(css|jsx?)$/.test(f));
  for (const f of all.filter((f) => f.endsWith(".css"))) for (const m of fs.readFileSync(f, "utf8").matchAll(/(--[a-z0-9-]+)\s*:/g)) defined.add(m[1]);
  const used = new Set();
  for (const f of all) for (const m of fs.readFileSync(f, "utf8").matchAll(/var\((--(?:color|shadow|av)-[a-z0-9-]+)/g)) used.add(m[1]);
  assert.deepEqual([...used].filter((v) => !defined.has(v)), []);
});

test("the theme never sets workspace card colours", () => {
  // Card colours come from each workspace's logo or manual choice (inline --c1/--c2), never from the theme.
  assert.doesNotMatch(css, /--c[12]\s*:/);
});
