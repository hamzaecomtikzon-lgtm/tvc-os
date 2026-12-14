/*
 * The Viral Hooks Discord report, built from a finished run's insights. It never contains a TikTok handle,
 * a TikTok link or any URL (so Discord shows no identifying link preview): reference videos are anonymous
 * labels with their numbers and the pattern they show. Each message stays under Discord's 2,000 characters.
 */
const k = (n) => (n == null ? "–" : n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e3 ? Math.round(n / 1e3) + "K" : String(Math.round(n)));
const pct = (x) => (x == null ? "–" : (x * 100).toFixed(1) + "%");
const ANGLE = { "problem-solution": "Problem → solution", "before-after": "Before / after", demo: "Product demo", "story-testimonial": "Personal story", routine: "Routine", comparison: "Comparison", "first-impression": "First impression", "myth-busting": "Myth-busting", "ingredient-focus": "Ingredient focus", "trend-humor": "Trend / humour", other: "Other" };
export const angleName = (a) => ANGLE[a] || a;
const NOLINK = (s) => String(s || "").replace(/https?:\/\/\S+/g, "").replace(/@[\w.]{2,30}/g, "@…");

/** Split lines into messages of at most `max` characters, never cutting a line. */
export function chunk(lines, max = 1900) {
  const out = [];
  let cur = "";
  for (const l of lines.filter((x) => x != null)) {
    const add = (cur ? "\n" : "") + l;
    if (cur && cur.length + add.length > max) { out.push(cur); cur = l.slice(0, max); } else cur += add;
  }
  if (cur.trim()) out.push(cur);
  return out.map((text) => ({ text }));
}

/**
 * `hooks` are the hooks chosen for this report. Returns `[{ text }]` messages.
 * `brand` is the platform name for the footer ("circl").
 */
export function buildReport({ product, run, insights, hooks, delivery, mention = "", brand = "circl", periodLabel }) {
  const s = insights.stats, pat = insights.patterns || {}, rec = insights.recommendations || {};
  const lines = [
    mention || null,
    `# 🔥 VIRAL HOOKS REPORT`,
    `**Product: ${NOLINK(product.name)}**`,
    `-# ${periodLabel} · Social Intelligence via ${run.provider === "reacher" ? "Reacher" : run.provider === "euka" ? "Euka" : "Cruva"}`,
    "",
    "## 📊 Research summary",
    `- **${s.researched.toLocaleString("en-US")}** relevant videos researched`,
    `- **${s.qualifying.toLocaleString("en-US")}** met your viral criteria (median ${k(s.metrics.views.median)} views${s.metrics.engagement.median != null ? `, ${pct(s.metrics.engagement.median)} engagement` : ""})`,
    ...(pat.angles || []).slice(0, 3).map((a) => `- ${angleName(a.key)}: ${a.share}% of the analysed top videos (median ${k(a.medianViews)} views)`),
    pat.modes && !pat.modes.transcript ? "-# Patterns come from captions and hashtags only: spoken hooks and visuals weren’t analysed." : null,
    "",
    "## 🪝 Today’s hooks",
    ...hooks.flatMap((h, i) => [`**${i + 1}- “${NOLINK(h.text)}”**`, h.visual ? `Visual: ${NOLINK(h.visual)}` : null, h.why ? `-# ${angleName(h.angle)} · ${NOLINK(h.why)}` : null]),
  ];
  const angle = rec.angles?.[0];
  if (angle) lines.push("", "## 🎯 Recommended angle", `**${angleName(angle.angle)}**: ${NOLINK(angle.why)}`);
  if (delivery.includeScript && rec.script?.length) lines.push("", "## 🎬 Suggested structure", ...rec.script.map((b, i) => `**${i + 1}- ${NOLINK(b.label)}:** ${NOLINK(b.line)}`));
  if (rec.duration) lines.push(`-# Length that performed best: ${rec.duration}`);
  if (rec.usps?.length || rec.ingredients?.length) lines.push("", "## ✅ Mention", ...[...(rec.usps || []), ...(rec.ingredients || [])].map((x) => `- ${NOLINK(x)}`));
  if (rec.cta) lines.push(`**Call to action:** ${NOLINK(rec.cta)}`);
  if (delivery.includePosting) {
    const p = rec.posting;
    lines.push("", "## 🕒 Posting window");
    if (p?.days?.length || p?.windows?.length) lines.push(`${[p.days.join(", "), p.windows.join(", ")].filter(Boolean).join(" · ")} (${p.timezone})`, `-# From ${p.basedOn.toLocaleString("en-US")} researched videos with a post time. A pattern, not a guarantee.`);
    else lines.push("-# Not enough videos with a post time to recommend one yet.");
  }
  if (delivery.includeHashtags && rec.hashtags?.length) lines.push("", "## #️⃣ Hashtags", rec.hashtags.join(" "));
  if (delivery.includeReferences && pat.references?.length) {
    lines.push("", "## 🔎 Reference videos");
    for (const r of pat.references.slice(0, 3)) lines.push(`**${r.label}** · ${k(r.views)} views${r.gmv ? ` · ${k(r.gmv)} GMV` : ""} · ${angleName(r.angle)}${r.durationSec ? ` · ${Math.round(r.durationSec)}s` : ""}`);
    lines.push("-# Creators and links are kept private.");
  }
  lines.push("", `-# Powered by ${brand} — Social Intelligence`);
  return chunk(lines);
}

/** The hooks for a report: approved first, then new ones, never rejected or already sent; `n` of them. */
export function chooseHooks(rec, n) {
  const hooks = rec?.hooks || [];
  const fresh = (st) => hooks.filter((h) => h.status === st);
  return [...fresh("approved"), ...fresh("saved"), ...fresh("new")].slice(0, n);
}
