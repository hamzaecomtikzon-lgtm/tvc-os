/*
 * The research adapter for a workspace: the CRM it connected, never another one. A workspace on sample
 * data (no CRM) gets no adapter: research is unavailable rather than filled with sample videos.
 */
import { crmFor, crmSource, cruvaKeyFor, shopFor } from "../../crm.js";
import { crmKeys } from "../../crmKeys.js";
import { eukaBrand } from "../../euka.js";
import { store } from "../../store.js";
import { reacherAdapter } from "./reacher.js";
import { cruvaAdapter } from "./cruva.js";
import { eukaAdapter } from "./euka.js";

let override = null;
/** Tests replace the adapter lookup. */
export const _setAdapter = (fn) => { override = fn; };

export const NO_PROVIDER = "Viral Hooks researches with your connected CRM’s Social Intelligence data. Connect Cruva, Reacher or Euka in Settings → CRM & data. Sample data is never used for research.";

/** `{ adapter }` or `{ adapter: null, reason }`. */
export async function adapterFor(ns) {
  if (override) return override(ns);
  const src = crmSource(ns);
  const crm = crmFor(ns);
  const topProducts = (range) => crm.topProducts({ shop_id: store.get(ns, "workspace/main")?.shopId, ...range });
  if (src === "reacher") {
    const shop = await shopFor(ns, store.get(ns, "workspace/main")?.shopId);
    return { adapter: Object.assign(reacherAdapter({ key: crmKeys.key(ns, "reacher"), shopId: shop?.id }), { region: shop?.region || "us" }) };
  }
  if (src === "euka") {
    const b = eukaBrand(ns);
    if (!b?.brandId) return { adapter: null, reason: "Pick your Euka brand in Settings → CRM & data first." };
    return { adapter: Object.assign(eukaAdapter({ ns, brandId: b.brandId, topProducts }), { region: String(b.store?.region || "us").toLowerCase() }) };
  }
  if (src === "cruva" && cruvaKeyFor(ns)) {
    const shop = await shopFor(ns, store.get(ns, "workspace/main")?.shopId);
    return { adapter: Object.assign(cruvaAdapter({ key: cruvaKeyFor(ns), region: shop?.region || "us", topProducts: (r) => crm.topProducts({ shop_id: shop?.id, ...r }) }), { region: shop?.region || "us" }) };
  }
  return { adapter: null, reason: NO_PROVIDER };
}
