// Creator identity on screen: names, never TikTok handles.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { creatorName, hideHandles, NO_NAME, tiktokUrl } from "../src/lib/identity.js";

test("creatorName prefers a real name and never returns the handle", () => {
  assert.equal(creatorName({ name: "Hamza Ali", tiktok: "luckymichkey" }), "Hamza Ali");
  assert.equal(creatorName({ name: "hayfa.", user: "hayfaahmad." }), "hayfa.");
  assert.equal(creatorName({ name: "moazzam.golra", handle: "moazzam.golra" }), NO_NAME, "a name that is just the handle");
  assert.equal(creatorName({ name: "@Moazzam.Golra", tiktok: "moazzam.golra" }), NO_NAME);
  assert.equal(creatorName({ name: "sam", handle: "sam", member: { name: "Sam K" } }), "Sam K", "falls back to the linked Discord name");
  assert.equal(creatorName({ discordName: "Mike" }), "Mike");
  assert.equal(creatorName({}, "Discord member"), "Discord member");
  assert.equal(creatorName(null), NO_NAME);
  assert.equal(tiktokUrl("@Sam.Makes"), "https://www.tiktok.com/@sam.makes");
});

test("hideHandles takes handles out of backend text, keeping the sentence readable", () => {
  assert.equal(hideHandles("Sent to @sam.makes as a TikTok Shop message from Acme.", { "sam.makes": "Sam" }), "Sent to Sam as a TikTok Shop message from Acme.");
  assert.equal(hideHandles("Sent @sam.makes a TikTok Shop DM through Euka (Acme)"), "Sent a creator a TikTok Shop DM through Euka (Acme)");
  assert.equal(hideHandles("Linked Ann to TikTok @ann_ugc"), "Linked Ann to TikTok");
  assert.equal(hideHandles("Ann → @ann_ugc"), "Ann → TikTok");
  assert.equal(hideHandles("Ann (@ann_ugc) finished onboarding (TikTok @ann_ugc)"), "Ann finished onboarding");
  assert.equal(hideHandles("@ann_ugc"), "A creator");
  assert.equal(hideHandles("Pinged @here and mail ops@acme.com"), "Pinged @here and mail ops@acme.com", "mentions and emails stay");
  assert.equal(hideHandles(undefined), undefined);
});

// Brand-facing screens must not render a handle. Platform-admin pages (circl bot), the creator's own
// Join page, the TikTok link editor, moderation flags (Discord username, to act in Discord) and the
// Onboarding CSV export are the kept exceptions.
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const EXEMPT = new Set(["components/KreoCreators.jsx", "components/KreoInbox.jsx", "pages/Join.jsx"]);
const SHOWN = /<[^>]*>[^<{]*@\{[^}]*\.(tiktok|handle|user|username)\}|"@" \+ [a-z?.]+\.(tiktok|handle|user)\b(?![^\n]*setLinking)|`@\$\{[a-z?.]+\.(tiktok|handle)\}(?![^`]*\/video)/;
test("brand-facing screens don't render TikTok handles or Discord usernames", () => {
  const hits = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (f.name.endsWith(".jsx")) {
    const rel = path.relative(SRC, p).replace(/\\/g, "/"); if (EXEMPT.has(rel)) continue;
    fs.readFileSync(p, "utf8").split(/\r?\n/).forEach((l, i) => { if (SHOWN.test(l) && !/approvals\/Flags\.jsx/.test(rel) && !/downloadCsv|const lines = dms\.map/.test(l)) hits.push(`${rel}:${i + 1}`); });
  } } };
  walk(SRC);
  assert.deepEqual(hits, []);
});
