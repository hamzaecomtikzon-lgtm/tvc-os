/* What to call a creator on screen. TikTok handles and Discord usernames are never shown in the
   standard UI: they stay in the data, where search, matching, outreach, linking and "Open on TikTok"
   links still use them, but people see a name instead.
   Some sources fill `name` with the TikTok handle when they have nothing better (CRM rows, TikTok
   Shop search), so a name that is really the handle counts as no name. */

const bare = (h) => String(h ?? "").trim().replace(/^@/, "").toLowerCase();

/** The label shown for a creator when they have no usable name. */
export const NO_NAME = "TikTok creator";

/**
 * The creator's display name, never their handle. Tries, in order: their name, display name,
 * Discord name and linked Discord member's name; any of these that is just the TikTok handle
 * (or starts with "@") is skipped. Falls back to `fallback`.
 */
export function creatorName(c, fallback = NO_NAME) {
  if (!c) return fallback;
  const handles = new Set([c.tiktok, c.handle].map(bare).filter(Boolean));
  for (const v of [c.name, c.displayName, c.discordName, c.member?.name]) {
    const s = typeof v === "string" ? v.trim() : "";
    if (s && !s.startsWith("@") && !handles.has(bare(s))) return s;
  }
  return fallback;
}

/** A profile link for a TikTok handle (the handle is in the address only, not shown as text). */
export const tiktokUrl = (handle) => "https://www.tiktok.com/@" + bare(handle);

// "@handle" inside a sentence. Handles can contain dots, but not end with one ("…to @sam.makes." ends the sentence).
const AT = /(^|[\s(“"'])@(?!here\b|everyone\b)([A-Za-z0-9._]*[A-Za-z0-9_])/g;

/**
 * Backend-written text (send results, audit entries) with any @handle taken out of what's shown.
 * `names` maps known handles to the creator's name ({ "sam.makes": "Sam" }); other handles read
 * "a creator". "Sam (@sam.makes)" → "Sam", "TikTok @x" → "TikTok", "Ann → @x" → "Ann → TikTok".
 * The stored text is unchanged. Use on platform text only, never on what people wrote.
 */
export function hideHandles(text, names = {}) {
  if (typeof text !== "string" || !text.includes("@")) return text;
  const known = new Map(Object.entries(names).map(([h, n]) => [bare(h), n]));
  return text
    .replace(/\s*\((?:TikTok )?@[A-Za-z0-9._]*[A-Za-z0-9_]\)/g, "")
    .replace(/\bTikTok @[A-Za-z0-9._]*[A-Za-z0-9_]/g, "TikTok")
    .replace(/→ @[A-Za-z0-9._]*[A-Za-z0-9_]/g, "→ TikTok")
    .replace(AT, (m, pre, h) => pre + (known.get(bare(h)) || (pre === "" ? "A creator" : "a creator")));
}
