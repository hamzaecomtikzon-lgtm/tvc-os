/* Creator search's own number, time and query formatters (differ from lib/format.js on purpose). */
import { COUNTRIES } from "./constants.js";

const compact = (n) => (n == null ? "–" : n >= 1e6 ? +(n / 1e6).toFixed(1) + "M" : n >= 1e3 ? +(n / 1e3).toFixed(1) + "k" : String(Math.round(n)));
const usd = (n) => (n == null ? "–" : "$" + compact(n));
const ago = (iso) => {
  if (!iso) return "";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " d ago";
};
const country = (c) => COUNTRIES.find(([x]) => x === c)?.[1] || c || "";
const toQuery = (f) => new URLSearchParams(Object.entries({ ...f, levels: f.levels.join(","), niches: f.niches.join(","), countries: f.countries.join(","), samples: f.samples ? "1" : "0" }).filter(([, v]) => v !== "" && v != null));

export { compact, usd, ago, country, toQuery };
