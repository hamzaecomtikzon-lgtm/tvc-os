/*
 * What to search for, and whether a found video is relevant: plain code, no AI.
 *
 * Terms come from the approved product intelligence, in this order: the product name, its type, category,
 * ingredients, USPs, pain points, similar products, competitor products, then the keywords and hashtags
 * (AI-suggested and user-added). Excluded keywords are never searched, and videos that mention them are
 * dropped as irrelevant.
 */
const norm = (s) => String(s || "").toLowerCase().replace(/[#_]/g, " ").replace(/[^\p{L}\p{N}\s'-]/gu, " ").replace(/\s+/g, " ").trim();
const SOURCES = [
  ["name", (p) => [p.name]], ["type", (i) => [i.productType]], ["category", (i) => [i.subcategory, i.category]],
  ["ingredient", (i) => i.ingredients?.map((x) => x.name ?? x)], ["usp", (i) => i.usps?.map((x) => x?.text ?? x)], ["pain", (i) => i.painPoints],
  ["similar", (i) => i.similarProducts], ["competitor", (i) => i.competitors], ["keyword", (i) => i.keywords], ["hashtag", (i) => i.hashtags],
];

/** Ordered, de-duplicated search terms: `[{ term, kind }]`. */
export function planTerms(product, intel = {}, { max = 60 } = {}) {
  const excluded = new Set((intel.excluded || []).map(norm));
  const seen = new Set();
  const out = [];
  for (const [kind, get] of SOURCES) {
    for (const raw of (kind === "name" ? get(product) : get(intel)) || []) {
      const term = norm(raw).slice(0, 80);
      if (term.length < 3 || seen.has(term) || excluded.has(term)) continue;
      seen.add(term);
      out.push({ term, kind });
    }
  }
  return out.slice(0, max);
}

/** Words that say what a product is about (for relevance), from the terms; short common words are skipped. */
const STOP = new Set(["the", "and", "for", "with", "your", "you", "this", "that", "best", "new", "care", "free", "pack", "set"]);
export const vocabulary = (terms) => new Set(terms.flatMap(({ term }) => [term, ...term.split(" ").filter((w) => w.length > 3 && !STOP.has(w))]));

/**
 * Relevance of a video to the product: 0 means irrelevant. It counts the product words found in its caption,
 * hashtags, product name and category, plus a point for having come from a search for the product.
 * Returns -1 when the video mentions an excluded keyword.
 */
export function relevance(video, vocab, excluded = []) {
  const text = " " + norm([video.caption, video.hashtags?.join(" "), video.productName, video.category].join(" ")) + " ";
  for (const x of excluded) { const t = norm(x); if (t && text.includes(" " + t + " ")) return -1; }
  let hits = 0;
  for (const w of vocab) if (text.includes(" " + w + " ")) hits += w.includes(" ") ? 2 : 1;
  return hits + 1;
}

/** Does a video meet the user's viral criteria? Unknown metrics never pass a minimum. */
export function qualifies(v, c = {}) {
  if (c.minViews && !(v.views >= c.minViews)) return false;
  if (c.minGmv && !(v.gmv >= c.minGmv)) return false;
  if (c.minEngagement && !(v.engagement >= c.minEngagement / 100)) return false;
  if (c.dateFrom && v.postedAt && v.postedAt.slice(0, 10) < c.dateFrom) return false;
  if (c.dateTo && v.postedAt && v.postedAt.slice(0, 10) > c.dateTo) return false;
  return true;
}

/** Ranking score: views, GMV, engagement or all three combined (log-scaled, so one outlier doesn't swamp the rest). */
export function score(v, rank = "combined") {
  const lv = Math.log10((v.views || 0) + 1), lg = Math.log10((v.gmv || 0) + 1), e = Math.min(v.engagement || 0, 0.5) * 20;
  if (rank === "views") return lv;
  if (rank === "gmv") return lg;
  if (rank === "engagement") return e;
  return lv * 0.5 + lg * 0.35 + e * 0.15;
}
