/*
 * KREO's global intelligence documents: the built-in SOP (docs/kreo-rules.md) and the predefined persona tones
 * (docs/personas/*.md). They are versioned with the code and the same for every workspace; nothing a workspace
 * does ever writes to them (its rules, training and tone preferences live in the database).
 *
 * Both are read once when the server starts. A malformed document stops the start with a clear error instead of
 * running with a partial SOP. Nothing here depends on Discord or on an AI model.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "docs");
const FLAGS = new Set(["delivery", "handoff"]);
/** Prompt sections an instruction's wording can go to (prompt.js places each section). */
export const SECTIONS = ["talk", "speak", "know", "flag", "flagField", "safety"];
const PLACEHOLDERS = new Set(["escalate", "ack"]);
const strip = (t) => t.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
const bad = (file, why) => new Error(`[intelligence] ${file}: ${why}`);

/**
 * The SOP: `{ version, items, summaries, lines }`.
 *   items      `[{ id, kind, text, summary, prompt?, enforced? }]`, mandatory first, then customizable (document order)
 *   summaries  `[{ id, title, text, items }]`, the five summaries customers see
 *   lines      `[{ id, section, text }]` in document order: the wording the AI receives (`prompt` marks an
 *              instruction that has some, so leaving it out changes the prompt)
 */
export function parseRules(source, file = "kreo-rules.md") {
  let version = "";
  const summaries = [], items = [], lines = [], ids = new Set();
  for (const raw of strip(source).split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("# ")) continue;
    let m;
    if ((m = line.match(/^version:\s*(\S+)$/))) version = m[1];
    else if ((m = line.match(/^##\s+(.+)$/))) summaries.push({ id: m[1].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), title: m[1], text: "", items: [] });
    else if ((m = line.match(/^summary:\s*(.+)$/))) {
      if (!summaries.length) throw bad(file, "a summary before any ## section");
      summaries.at(-1).text = m[1];
    } else if ((m = line.match(/^- `([A-Za-z0-9]+)` · (mandatory|customizable)(?: · ([a-z, ]+))? — (.+)$/))) {
      const [, id, kind, flags = "", text] = m;
      if (!summaries.length) throw bad(file, `instruction "${id}" is outside a ## section`);
      if (ids.has(id)) throw bad(file, `instruction "${id}" appears twice`);
      const f = flags.split(",").map((x) => x.trim()).filter(Boolean);
      for (const x of f) if (!FLAGS.has(x)) throw bad(file, `unknown flag "${x}" on "${id}"`);
      if (kind === "mandatory" && f.length) throw bad(file, `mandatory instruction "${id}" can't have flags`);
      ids.add(id);
      const s = summaries.at(-1);
      s.items.push(id);
      items.push({ id, kind, ...(f[0] ? { enforced: f[0] } : {}), text, summary: s.id });
    } else if ((m = line.match(/^- ([A-Za-z]+): (.+)$/))) {
      const [, section, text] = m;
      if (!SECTIONS.includes(section)) throw bad(file, `unknown prompt section "${section}"`);
      const item = items.at(-1);
      if (!item) throw bad(file, "a prompt line before any instruction");
      for (const [, k] of text.matchAll(/\{([a-z]+)\}/g)) if (!PLACEHOLDERS.has(k)) throw bad(file, `unknown placeholder {${k}} under "${item.id}"`);
      item.prompt = true;
      lines.push({ id: item.id, section, text });
    } else throw bad(file, `can't read this line: ${line.slice(0, 80)}`);
  }
  if (!version) throw bad(file, "no version line");
  if (!items.length) throw bad(file, "no instructions");
  for (const s of summaries) if (!s.text || !s.items.length) throw bad(file, `section "${s.title}" needs a summary and at least one instruction`);
  return { version, items: [...items.filter((x) => x.kind === "mandatory"), ...items.filter((x) => x.kind !== "mandatory")], summaries, lines };
}

/** One persona tone document: `{ key, name, tone }`. The tone is everything under "## Tone", comments removed. */
export function parsePersona(source, file) {
  const text = strip(source);
  const name = text.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const key = text.match(/^key:\s*([a-z0-9_-]+)\s*$/m)?.[1];
  const tone = text.split(/^##\s+Tone\s*$/m)[1]?.split(/^##\s/m)[0]?.trim().replace(/\n{3,}/g, "\n\n");
  if (!name || !key || !tone) throw bad(file, "needs a # name, a key: line and a ## Tone section");
  return { key, name, tone };
}

const read = (...p) => readFileSync(join(DIR, ...p), "utf8");
export const RULES = parseRules(read("kreo-rules.md"));
export const PERSONA_DOCS = Object.fromEntries(
  readdirSync(join(DIR, "personas")).filter((f) => f.endsWith(".md")).sort().map((f) => {
    const p = parsePersona(read("personas", f), "personas/" + f);
    return [p.key, { ...p, file: "personas/" + f }];
  }),
);
