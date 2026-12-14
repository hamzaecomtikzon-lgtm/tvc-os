// Branding: the product is "circl" everywhere people see it, and the old name only survives where it
// must (internal ids, the official Discord bot's own name, data values from the backend).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAst } from "rolldown/parseAst";
import { BRAND, brandCopy } from "../src/lib/brand.js";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
// Any case counts in copy ("app.kreo.so" in a sentence). A lowercase "kreo" with no spaces around it is an
// internal id (the "kreo" source, "kreo.theme" key, "/kreo/..." API paths) and is left alone.
const OLD = /\b(KREO|Kreo|kreo)\b/;

// Each kept use, and why. Text is matched inside the string or JSX text that contains it.
const ALLOWED = [
  ["components/KreoConnect.jsx", 'bot?.name || "KREO"'],          // the official bot's Discord name until it loads
  ["pages/KreoBot.jsx", 'bot?.name || "KREO"'],
  ["components/KreoInbox.jsx", '"KREO"'],                          // backend data value (m.sentBy === "KREO")
  ["pages/KreoBot.jsx", "named KREO"],                             // the Discord application's name
  ["components/KreoCreators.jsx", "for the KREO app in the Discord Developer Portal"],
  ["components/KreoCreators.jsx", "Join KREO"],                     // label of the backend's DM button
  ["pages/KreoBot.jsx", "Join KREO"],
];

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? files(p) : /\.(jsx?|mjs)$/.test(d.name) ? [p] : [];
  });
}

/** Every string literal, template chunk and JSX text that still says KREO/Kreo. */
function oldNameInCopy() {
  const found = [];
  for (const file of files(SRC)) {
    const rel = path.relative(SRC, file).replace(/\\/g, "/");
    const src = fs.readFileSync(file, "utf8");
    if (!OLD.test(src)) continue;
    const ast = parseAst(src, { lang: "jsx", sourceType: "module" });
    (function visit(node, parent) {
      if (!node || typeof node.type !== "string") return;
      if (node.type === "ImportDeclaration") return;
      const isText = node.type === "JSXText" || node.type === "TemplateElement" || (node.type === "Literal" && typeof node.value === "string");
      const raw = src.slice(node.start, node.end);
      const lowerOnly = !/\b(KREO|Kreo)\b/.test(raw);
      const isId = lowerOnly && !/\s/.test(raw.trim());
      if (isText && OLD.test(raw) && !isId) {
        const around = parent ? src.slice(parent.start, parent.end) : src.slice(node.start, node.end);
        const ok = ALLOWED.some(([f, t]) => f === rel && (around.includes(t) || src.slice(node.start, node.end).includes(t)));
        if (!ok) found.push(`${rel}: ${src.slice(node.start, node.end).trim().slice(0, 80)}`);
      }
      for (const [k, v] of Object.entries(node)) {
        if (k === "parent") continue;
        if (Array.isArray(v)) v.forEach((c) => visit(c, node));
        else if (v && typeof v.type === "string") visit(v, node);
      }
    })(ast.program ?? ast, null);
  }
  return found;
}

test("the brand name is circl, in lowercase", () => {
  assert.equal(BRAND, "circl");
  assert.equal(BRAND, BRAND.toLowerCase());
});

test("no user-facing copy still says KREO or Kreo", () => {
  assert.deepEqual(oldNameInCopy(), []);
});

test("the browser tab, metadata and favicon say circl", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /<title>circl<\/title>/);
  assert.match(html, /name="application-name" content="circl"/);
  assert.doesNotMatch(html, /KREO|Kreo|TVC Creator OS/);
  const icon = fs.readFileSync(new URL("../public/favicon.svg", import.meta.url), "utf8");
  assert.match(icon, /#5865f2/i, "favicon uses the logo purple");
  assert.doesNotMatch(icon, />TVC</);
});

test("the logo is one drawing that follows the theme through CSS variables", () => {
  const src = fs.readFileSync(path.join(SRC, "components/brandmark.jsx"), "utf8");
  assert.match(src, /--color-logo-ink/);
  assert.match(src, /--color-brand/);
  const theme = fs.readFileSync(path.join(SRC, "theme.css"), "utf8");
  const dark = theme.slice(theme.indexOf(':root[data-theme="dark"]'));
  assert.match(dark, /--color-logo-ink:\s*#f6f5f1/, "light letters on dark backgrounds");
  assert.match(theme.slice(0, theme.indexOf(':root[data-theme="dark"]')), /--color-logo-ink:\s*#121214/, "dark letters on light backgrounds");
});

test("platform copy from the backend is shown with the current name, other values untouched", () => {
  assert.equal(brandCopy("Try KREO with one community."), "Try circl with one community.");
  assert.equal(brandCopy("Kreo drafts it"), "circl drafts it");
  assert.equal(brandCopy("kreo-bot"), "kreo-bot", "ids are not copy");
  assert.equal(brandCopy("KREOS fans"), "KREOS fans", "whole words only");
  assert.equal(brandCopy(undefined), undefined);
});

test("backend messages: product copy is renamed, the Discord bot and identifiers are not", () => {
  assert.equal(brandCopy("That person already has a Kreo account."), "That person already has a circl account.");
  assert.equal(brandCopy("This bot is already connected to another KREO workspace."), "This bot is already connected to another circl workspace.");
  assert.equal(brandCopy("KREO doesn’t know the app’s address. Set KREO_APP_URL on the backend."), "circl doesn’t know the app’s address. Set KREO_APP_URL on the backend.");
  assert.equal(brandCopy("AI creator search (Discord, KREO, TikTok)"), "AI creator search (Discord, circl, TikTok)");
  for (const bot of [
    "Message KREO “join” on Discord to get a new one.",
    "If that’s yours, message KREO on Discord.",
    "Delivered to Sam’s DMs from KREO.",
    "turned off DMs from server members (or blocked KREO).",
    "KREO isn’t in that server.",
    "That person isn’t in this server, so KREO can’t message them.",
    "Discord is limiting how fast KREO can open new DMs.",
    "That’s the KREO platform bot.",
    "The KREO bot token isn’t set. Add KREO_DISCORD_BOT_TOKEN to the backend’s environment.",
    "KREO sent your message to Sam, so they can only reply to KREO for now.",
  ]) assert.equal(brandCopy(bot), bot);
});
