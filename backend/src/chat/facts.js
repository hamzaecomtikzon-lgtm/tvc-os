/*
 * Verified information the chat manager may quote, picked for the questions at hand.
 *
 * The only source is what the brand already approved and posted publicly in this server through KREO (hooks,
 * the winning angle, leaderboards, announcements): nothing from the CRM, no private creator data, no costs or
 * margins. A post is included only when it shares words with the new messages, so most model calls carry none.
 */
import { store } from "../store.js";

const DAYS = 14, MAX = 3, CLIP = 600;
const fold = (t) => String(t || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const STOP = new Set(["this", "that", "what", "when", "where", "which", "have", "with", "from", "your", "there", "about", "does", "como", "esto", "para", "donde", "cuando", "hola", "gracias", "alguien", "puede", "aqui", "today", "anyone", "thanks", "please", "hello"]);
const tokens = (t) => new Set(fold(t).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w)));
/** Topic words (English and Spanish) that point at one kind of KREO post, whatever words the post itself uses. */
const TOPICS = [
  [/\b(hooks?|ganchos?)\b/, "viral_hooks"],
  [/\b(winning|angle|script|guion|top video|best video|mejor video)\b/, "winning_content"],
  [/\b(leaderboard|ranking|top creators?|tabla)\b/, "leaderboard"],
  [/\b(tiers?|level|nivel(es)?|rank up)\b/, "tiers"],
];

/** Up to three recent approved posts relevant to `text`, as `[{ name, posted, text }]`. */
export function verifiedFor(ns, gid, text) {
  const asked = fold(text), words = tokens(text);
  if (!words.size) return [];
  const from = new Date(Date.now() - DAYS * 864e5).toISOString();
  const topics = new Set(TOPICS.filter(([re]) => re.test(asked)).map(([, key]) => key));
  return store.list(ns, "drafts", (d) => d.guild === gid && d.status === "posted" && !d.test && d.channel && d.channel !== "dm" && (d.postedAt || "") >= from && d.text)
    .map((d) => {
      const own = tokens(d.name + " " + d.text);
      let score = topics.has(d.automation) ? 3 : 0;
      for (const w of words) if (own.has(w)) score++;
      return { d, score };
    })
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score || (b.d.postedAt > a.d.postedAt ? 1 : -1))
    .slice(0, MAX)
    .map(({ d }) => ({ name: d.name || d.automation || "Announcement", posted: d.postedAt.slice(0, 10), text: d.text.slice(0, CLIP) }));
}
