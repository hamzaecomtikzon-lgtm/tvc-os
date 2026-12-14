/* Light / dark / system theme. The choice is kept in localStorage on this browser (it survives
   reloads and signing out), and the resolved theme is set as data-theme on <html>, which theme.css
   reads. index.html runs the same steps inline before the first paint, so pages never flash the
   wrong theme; keep THEME_KEY and the logic there in step with this file. */
import { useSyncExternalStore } from "react";

export const THEME_KEY = "kreo.theme"; // internal storage key, same prefix as the app's other keys
export const THEMES = ["light", "dark", "system"];
const META = { light: "#f7f8fc", dark: "#0e0f13" }; // browser UI colour, the theme's canvas

const media = () => (typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null);

let memory = null; // the choice for this visit when storage is blocked

/** The saved choice: "light", "dark" or "system". Light is the default: a first visit (nothing saved),
    an unknown value or blocked storage all give "light", whatever the device theme. A saved choice is kept. */
export function themePref(storage = globalThis.localStorage) {
  let v = memory;
  try { v = storage?.getItem(THEME_KEY) ?? memory; } catch { /* storage blocked */ }
  return THEMES.includes(v) ? v : "light";
}

/** The theme to show: a choice of "system" follows the operating system. */
export function resolveTheme(pref, systemDark = !!media()?.matches) {
  if (pref === "light" || pref === "dark") return pref;
  return systemDark ? "dark" : "light";
}

/** Put a resolved theme on the page. */
export function applyTheme(theme, doc = globalThis.document) {
  if (!doc?.documentElement) return;
  doc.documentElement.dataset.theme = theme;
  doc.querySelector?.('meta[name="theme-color"]')?.setAttribute("content", META[theme]);
}

const listeners = new Set();
const snapshot = () => themePref() + ":" + resolveTheme(themePref());
const notify = () => {
  applyTheme(resolveTheme(themePref()));
  listeners.forEach((fn) => fn());
};

/** Save a choice and switch to it at once (no reload). */
export function setThemePref(pref) {
  if (!THEMES.includes(pref)) return;
  memory = pref;
  try { localStorage.setItem(THEME_KEY, pref); } catch { /* storage blocked: still switch for this visit */ }
  notify();
}

let started = false;
/** Follow OS changes (System mode) and choices made in other tabs. Called once by main.jsx. */
export function startTheme() {
  if (started || typeof window === "undefined") return;
  started = true;
  applyTheme(resolveTheme(themePref()));
  media()?.addEventListener?.("change", notify);
  window.addEventListener("storage", (e) => { if (e.key === THEME_KEY) notify(); });
}

/** `{ pref, theme }` for components: the saved choice and what is showing. */
export function useTheme() {
  const snap = useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    snapshot,
  );
  const [pref, theme] = snap.split(":");
  return { pref, theme };
}
