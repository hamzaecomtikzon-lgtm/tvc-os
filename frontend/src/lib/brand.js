/* Frontend branding in one place. The product is called "circl", always lowercase, even at the start
   of a sentence. Change the name here (and in index.html, which can't import it).
   Only what people see is renamed: internal identifiers that still say "kreo" (API routes, storage
   keys, the "kreo" inbox/search source id, CSS classes, backend data) stay as they are on purpose. */
export const BRAND = "circl";
/** The people behind the product, as named in the app ("set by the circl team"). */
export const BRAND_TEAM = `${BRAND} team`;
export const APP_HOME = "dashboard";
/** Hashes that scroll to a section of the home page. */
export const HOME_SECTIONS = ["features", "how", "approvals-info", "integrations"];
/* Where the old name means the Discord bot people actually see and message (its Discord identity is
   still "KREO"), it stays: "message KREO", "DMs from KREO", "the KREO bot", "KREO isn’t in that server"... */
const BOT_REFS = /\b(?:[Mm]essage|[Ff]rom|blocked|reply to|Join|Open) KREO\b|\bKREO(?= (?:platform |system )?bot\b| isn’t in that server| can’t message| can open| sent your message)/g;
const rename = (s) => s.replace(/\b(KREO|Kreo)\b/g, BRAND);

/** Platform-written product copy the backend still words with the old name (plan labels, error and status
    messages), shown with the current one. The stored value is unchanged, and so are identifiers such as
    KREO_APP_URL and references to the Discord bot (see BOT_REFS). Use only on text the platform wrote:
    never on user content, conversation history or Discord names. */
export function brandCopy(text) {
  if (typeof text !== "string" || !/\b(KREO|Kreo)\b/.test(text)) return text;
  let out = "", last = 0;
  for (const m of text.matchAll(BOT_REFS)) { out += rename(text.slice(last, m.index)) + m[0]; last = m.index + m[0].length; }
  return out + rename(text.slice(last));
}
