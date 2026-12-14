/*
 * The numbers of a research run, computed in plain code (no AI): totals, top hashtags, products
 * found, posting days and hours, video length, and the shortlist / representative picks for analysis.
 *
 * Posting times are read in the marketplace's time zone. Day/hour cells report how many videos they
 * hold, and cells with too few videos are marked so nobody reads a trend into three videos.
 * These are associations, not causes: a time slot can look strong because of who posts then.
 */
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MIN_CELL = 20;
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = (n, d = 0) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);

export const ZONES = { us: "America/New_York", uk: "Europe/London", mx: "America/Mexico_City", es: "Europe/Madrid", fr: "Europe/Paris", de: "Europe/Berlin", it: "Europe/Rome", ie: "Europe/Dublin", jp: "Asia/Tokyo", br: "America/Sao_Paulo" };

function localParts(iso, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { day: p.weekday, hour: Number(p.hour) };
}
/** True when a post time has a time of day (a bare date at 00:00Z carries none). */
const hasTime = (iso) => iso && !/T00:00:00(\.000)?Z$/.test(iso);

/** Performance by day of week and 3-hour window, for qualifying videos with a real post time. */
export function postingTimes(videos, tz) {
  const timed = videos.filter((v) => hasTime(v.postedAt) && v.views != null);
  const byDay = Object.fromEntries(DAYS.map((d) => [d, []]));
  const byWindow = Array.from({ length: 8 }, () => []);
  for (const v of timed) {
    const { day, hour } = localParts(v.postedAt, tz);
    byDay[day]?.push(v.views);
    byWindow[Math.floor(hour / 3)].push(v.views);
  }
  const cell = (xs) => ({ videos: xs.length, medianViews: round(median(xs)), enough: xs.length >= MIN_CELL });
  const days = DAYS.map((d) => ({ day: d, ...cell(byDay[d]) }));
  const windows = byWindow.map((xs, i) => ({ window: `${String(i * 3).padStart(2, "0")}:00–${String(i * 3 + 3).padStart(2, "0")}:00`, ...cell(xs) }));
  const best = (rows) => rows.filter((r) => r.enough).sort((a, b) => b.medianViews - a.medianViews).slice(0, 2);
  return { timezone: tz, timedVideos: timed.length, untimedVideos: videos.length - timed.length, days, windows, bestDays: best(days).map((r) => r.day), bestWindows: best(windows).map((r) => r.window), minPerCell: MIN_CELL };
}

function topCounts(items, n = 15) {
  const m = new Map();
  for (const { key, views } of items) { const r = m.get(key) || { key, videos: 0, views: [] }; r.videos++; if (views != null) r.views.push(views); m.set(key, r); }
  return [...m.values()].sort((a, b) => b.videos - a.videos).slice(0, n).map((r) => ({ key: r.key, videos: r.videos, medianViews: round(median(r.views)) }));
}

const BUCKETS = [[0, 15, "under 15s"], [15, 30, "15–30s"], [30, 60, "30–60s"], [60, 120, "1–2 min"], [120, Infinity, "over 2 min"]];

/** Everything numeric about a product's researched videos. `qualifying` are those meeting the criteria. */
export function researchStats({ videos, qualifying, terms, region = "us", period }) {
  const tz = ZONES[region] || ZONES.us;
  const dur = qualifying.filter((v) => v.durationSec > 0);
  const buckets = BUCKETS.map(([a, b, label]) => { const xs = dur.filter((v) => v.durationSec >= a && v.durationSec < b).map((v) => v.views || 0); return { label, videos: xs.length, medianViews: round(median(xs)) }; });
  const bestBucket = buckets.filter((b) => b.videos >= MIN_CELL).sort((a, b) => b.medianViews - a.medianViews)[0] || null;
  const metric = (k) => { const xs = qualifying.map((v) => v[k]).filter((x) => x != null); return { known: xs.length, median: round(median(xs), k === "engagement" ? 4 : 0), total: k === "engagement" ? null : round(xs.reduce((a, b) => a + b, 0), 2) }; };
  const termHits = terms.map(({ term, kind }) => ({ term, kind, videos: videos.filter((v) => v.query === term).length }));
  return {
    researched: videos.length, qualifying: qualifying.length, period,
    metrics: { views: metric("views"), gmv: metric("gmv"), engagement: metric("engagement"), units: metric("units") },
    hashtags: topCounts(qualifying.flatMap((v) => v.hashtags.map((h) => ({ key: h, views: v.views })))),
    products: topCounts(qualifying.filter((v) => v.productName).map((v) => ({ key: v.productName, views: v.views })), 10),
    terms: termHits,
    posting: postingTimes(qualifying, tz),
    duration: { known: dur.length, buckets, recommended: bestBucket?.label || null },
    withTranscript: qualifying.filter((v) => v.transcript).length,
    withProviderInsight: qualifying.filter((v) => v.providerInsight).length,
  };
}

/**
 * The analysis picks: the top `shortlist` qualifying videos by score, then `analyse` representative ones
 * spread across products and opening hashtags so one viral product doesn't fill every slot.
 */
export function pickForAnalysis(qualifying, { shortlist = 400, analyse = 60 } = {}) {
  const top = [...qualifying].sort((a, b) => b.score - a.score).slice(0, shortlist);
  const perGroup = new Map();
  const picks = [];
  const cap = Math.max(2, Math.ceil(analyse / 10));
  for (const v of top) {
    if (picks.length >= analyse) break;
    const g = (v.productName || v.hashtags[0] || "other").toLowerCase();
    if ((perGroup.get(g) || 0) >= cap) continue;
    perGroup.set(g, (perGroup.get(g) || 0) + 1);
    picks.push(v);
  }
  for (const v of top) { if (picks.length >= analyse) break; if (!picks.includes(v)) picks.push(v); }
  return { shortlist: top, picks };
}
