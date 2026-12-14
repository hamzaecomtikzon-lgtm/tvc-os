/*
 * One researched video in one shape, whatever provider it came from:
 *
 *   { provider, id, productId, productName, category, caption, hashtags[], durationSec, postedAt,
 *     views, likes, comments, shares, engagement, gmv, units, period, thumbnail, transcript,
 *     providerInsight: { hook, sellingPoints[], overview } | null,
 *     handle, url }   ← internal only: never sent to the browser or to Discord (see publicVideo)
 *
 * `period` says what the metrics cover: "range" (the research dates), "lifetime", "last365" or
 * "unknown". A metric the provider didn't send stays null; it is never turned into 0.
 */
import { createHash } from "node:crypto";

const num = (v) => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : null;
};
/** The first present value among several possible field names (providers name the same thing differently). */
export const pick = (o, ...keys) => {
  for (const k of keys) {
    const v = k.split(".").reduce((a, p) => (a == null ? a : a[p]), o);
    if (v != null && v !== "") return v;
  }
  return null;
};
export const hashtagsIn = (text) => [...new Set((String(text || "").match(/#[\p{L}\p{N}_]+/gu) || []).map((h) => h.toLowerCase()))];

function isoDate(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  const d = new Date(String(v).length === 10 ? v + "T00:00:00Z" : v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Normalise a provider row. `raw` field names are tried in order; unknown fields are left out. */
export function toVideo(provider, raw, { period = "unknown", product = null } = {}) {
  const id = String(pick(raw, "video_id", "videoId", "id", "aweme_id") ?? "");
  if (!/^[\w-]{4,40}$/.test(id)) return null;
  const caption = String(pick(raw, "caption", "description", "desc", "title", "video_description") || "").slice(0, 2000);
  const tags = pick(raw, "hashtags", "tags");
  const hashtags = Array.isArray(tags) ? [...new Set(tags.map((t) => "#" + String(t?.name ?? t).replace(/^#/, "").toLowerCase()).filter((t) => t.length > 1))] : hashtagsIn(caption);
  const views = num(pick(raw, "views", "view_count", "play_count", "plays", "metrics.views"));
  const likes = num(pick(raw, "likes", "like_count", "digg_count", "metrics.likes"));
  const comments = num(pick(raw, "comments", "comment_count", "metrics.comments"));
  const shares = num(pick(raw, "shares", "share_count", "metrics.shares"));
  let engagement = num(pick(raw, "engagement_rate", "engagementRate", "engagement"));
  if (engagement != null && engagement > 1) engagement /= 100; // providers send 0–100 or 0–1
  if (engagement == null && views && likes != null) engagement = (likes + (comments || 0) + (shares || 0)) / views;
  const hook = pick(raw, "hook", "top_hook", "hookType", "content_analysis.hook", "contentInsight.hooks.0.text", "hooks.0.hook", "hooks.0.text");
  const sellingPoints = pick(raw, "sellingPoints", "selling_points", "contentInsight.sellingPoints");
  const overview = pick(raw, "content_overview", "overview", "contentAnalysis", "contentInsight.keyIdea");
  return {
    provider, id,
    productId: String(pick(raw, "product_id", "productId", "product.id") ?? product?.id ?? "") || null,
    productName: String(pick(raw, "product_name", "productName", "product", "product.title", "product.name") ?? product?.name ?? "").slice(0, 200) || null,
    category: String(pick(raw, "category", "category_name", "product.category") ?? product?.category ?? "").slice(0, 120) || null,
    caption, hashtags,
    durationSec: num(pick(raw, "duration", "duration_sec", "durationSec", "video_duration")),
    postedAt: isoDate(pick(raw, "post_time", "posted_at", "postedAt", "create_time", "created_at", "posted", "publish_time")),
    views, likes, comments, shares, engagement: engagement == null ? null : Math.round(engagement * 10000) / 10000,
    gmv: num(pick(raw, "gmv", "revenue", "video_gmv", "metrics.revenue")),
    units: num(pick(raw, "units_sold", "unitsSold", "items_sold", "itemsSold", "units")),
    period,
    thumbnail: String(pick(raw, "thumbnail", "thumbnail_url", "cover", "cover_url", "coverUrl", "cover_image") || "") || null,
    transcript: String(pick(raw, "transcript") || "").slice(0, 6000) || null,
    providerInsight: hook || sellingPoints || overview ? {
      hook: hook ? String(typeof hook === "object" ? hook.hook || hook.text || "" : hook).slice(0, 300) : null,
      sellingPoints: Array.isArray(sellingPoints) ? sellingPoints.map((s) => String(s?.text ?? s?.point ?? s).slice(0, 160)).slice(0, 6) : [],
      overview: overview ? String(typeof overview === "object" ? JSON.stringify(overview) : overview).slice(0, 400) : null,
    } : null,
    handle: String(pick(raw, "handle", "creator_handle", "creatorHandle", "creator.handle", "author.unique_id") || "").replace(/^@/, "") || null,
    url: String(pick(raw, "link", "video_url", "videoUrl", "url", "tiktok_url") || "") || null,
  };
}

/** A stable, opaque reference for a video in one workspace: what the browser uses instead of ids, links or handles. */
export const refOf = (ns, productKey, provider, id) => createHash("sha256").update(`${ns}|${productKey}|${provider}|${id}`).digest("base64url").slice(0, 16);

/** Anonymous label for a reference video ("Video A", "Video B" … "Video AA"). */
export const labelOf = (i) => "Video " + (i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(65 + Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));

const HANDLE_RE = /@[\w.]{2,30}/g;
/** Remove @mentions from caption text shown to users (captions often tag creators or other brands). */
export const scrub = (text) => String(text || "").replace(HANDLE_RE, "@…").replace(/https?:\/\/\S+/g, "[link]");

/**
 * What a user may see about a video: no handle, no TikTok link, no provider video id, no raw image URL
 * (thumbnails go through /api/viral/thumb/<ref>). Captions have mentions and links removed.
 */
export function publicVideo(v, i = null) {
  return {
    ref: v.ref, label: i == null ? null : labelOf(i),
    productName: v.productName, category: v.category, caption: scrub(v.caption).slice(0, 300), hashtags: v.hashtags.slice(0, 12),
    durationSec: v.durationSec, postedAt: v.postedAt, views: v.views, likes: v.likes, comments: v.comments, shares: v.shares,
    engagement: v.engagement, gmv: v.gmv, units: v.units, period: v.period, qualifies: v.qualifies ?? null,
    hasThumbnail: !!v.thumbnail, hasTranscript: !!v.transcript, score: v.score ?? null,
  };
}
