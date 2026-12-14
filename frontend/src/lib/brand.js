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
/** Platform-written product copy the backend still words with the old name (such as plan taglines),
    shown with the current one. The stored value is unchanged. Use only on text the platform wrote:
    never on user content, conversation history or Discord names (the official bot is still "Kreo" there). */
export const brandCopy = (text) => (typeof text === "string" ? text.replace(/\b(KREO|Kreo)\b/g, BRAND) : text);
