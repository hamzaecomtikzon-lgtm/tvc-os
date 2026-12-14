/*
 * What every research adapter has, and the pacing they share.
 *
 * An adapter:
 *   name                       "reacher" | "cruva" | "euka"
 *   caps                       what it can do (shown in the app, so missing features are explained, never faked)
 *   catalog({ q, page, size }) the brand's own products: { products: [{ id, name, category, description, image }], page, pages }
 *   session(fn)                run fn() with one open connection (MCP providers); others just call fn()
 *   search(term, state, ctx)   one page of videos for a search term → { videos, state, done }.
 *                              `state` is opaque and saved in the run's checkpoint, so a restart continues where it stopped.
 *   transcript?(video)         the spoken transcript, or null
 *
 * `ctx` = { criteria, onCall }: onCall() is called once per provider request so the run can count and cap calls.
 */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Minimum gap between a provider's requests (per process), e.g. Cruva's market tools allow about 2 a second. */
export function pacer(gapMs) {
  let last = 0;
  let chain = Promise.resolve();
  return () => (chain = chain.then(async () => {
    const wait = last + gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
  }));
}

export const researchError = (message, code = "research_error", extra = {}) => Object.assign(new Error(message), { status: 400, code, ...extra });

/** Days in a criteria window and its start/end dates (YYYY-MM-DD, ending yesterday: today's data is incomplete). */
export function windowOf(criteria, today = new Date()) {
  const ymd = (d) => d.toISOString().slice(0, 10);
  if (criteria.dateFrom && criteria.dateTo) {
    const days = Math.round((Date.parse(criteria.dateTo) - Date.parse(criteria.dateFrom)) / 864e5) + 1;
    return { from: criteria.dateFrom, to: criteria.dateTo, days };
  }
  const days = Number(criteria.days) || 30;
  const end = new Date(today.getTime() - 864e5);
  return { from: ymd(new Date(end.getTime() - (days - 1) * 864e5)), to: ymd(end), days };
}

/** Rows from an answer whose list field name isn't documented: the first array found under the usual names. */
export function rowsOf(j) {
  if (Array.isArray(j)) return j;
  for (const k of ["data", "videos", "items", "results", "rows", "products"]) {
    const v = j?.[k];
    if (Array.isArray(v)) return v;
    if (v && typeof v === "object") { const inner = rowsOf(v); if (inner.length) return inner; }
  }
  return [];
}
