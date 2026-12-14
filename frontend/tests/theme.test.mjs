// Theme logic: saved choice, System mode, blocked storage, and the pre-paint script in index.html.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { THEME_KEY, THEMES, applyTheme, resolveTheme, themePref } from "../src/lib/theme.js";

const store = (v) => ({ getItem: (k) => (k === THEME_KEY ? v : null) });
const blocked = { getItem() { throw new Error("SecurityError"); } };

test("the saved choice is read, and anything unknown means System", () => {
  assert.deepEqual(THEMES, ["light", "dark", "system"]);
  assert.equal(themePref(store("light")), "light");
  assert.equal(themePref(store("dark")), "dark");
  assert.equal(themePref(store("system")), "system");
  assert.equal(themePref(store(null)), "light");
  assert.equal(themePref(store("purple")), "light");
  assert.equal(themePref(blocked), "light");
});

test("System follows the device; Light and Dark ignore it", () => {
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
});

test("applying a theme sets data-theme on <html> and the browser colour", () => {
  const meta = { content: "", setAttribute(_, v) { this.content = v; } };
  const doc = { documentElement: { dataset: {} }, querySelector: () => meta };
  applyTheme("dark", doc);
  assert.equal(doc.documentElement.dataset.theme, "dark");
  assert.equal(meta.content, "#0e0f13");
  applyTheme("light", doc);
  assert.equal(doc.documentElement.dataset.theme, "light");
  assert.equal(meta.content, "#f7f8fc");
});

// The inline script in index.html runs before the bundle so the first paint has the right theme.
// It must agree with lib/theme.js for every saved choice and device setting.
test("index.html's pre-paint script matches lib/theme.js", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(script.includes(`"${THEME_KEY}"`), "uses the same storage key");
  for (const saved of ["light", "dark", "system", null, "junk"]) {
    for (const deviceDark of [true, false]) {
      const attrs = {}, meta = {};
      const ctx = {
        localStorage: { getItem: () => saved },
        window: { matchMedia: true },
        matchMedia: () => ({ matches: deviceDark }),
        document: {
          documentElement: { setAttribute: (k, v) => (attrs[k] = v) },
          querySelector: () => ({ setAttribute: (k, v) => (meta[k] = v) }),
        },
      };
      vm.runInNewContext(script, ctx);
      assert.equal(attrs["data-theme"], resolveTheme(themePref(store(saved)), deviceDark), `saved=${saved} deviceDark=${deviceDark}`);
      assert.equal(meta.content, attrs["data-theme"] === "dark" ? "#0e0f13" : "#f7f8fc");
    }
  }
});

test("the pre-paint script falls back to light when storage is blocked, even on a dark device", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const attrs = {};
  vm.runInNewContext(script, {
    localStorage: blocked,
    window: { matchMedia: true },
    matchMedia: () => ({ matches: true }),
    document: { documentElement: { setAttribute: (k, v) => (attrs[k] = v) }, querySelector: () => ({ setAttribute() {} }) },
  });
  assert.equal(attrs["data-theme"], "light");
});

test("first visit is light on a dark device; a saved choice is never overridden", () => {
  assert.equal(resolveTheme(themePref(store(null)), true), "light");
  assert.equal(resolveTheme(themePref(store("dark")), false), "dark");
  assert.equal(resolveTheme(themePref(store("system")), true), "dark");
  assert.equal(resolveTheme(themePref(store("light")), true), "light");
});
