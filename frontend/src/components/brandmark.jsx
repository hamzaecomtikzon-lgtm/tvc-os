/* The circl logo as vector art, redrawn from the supplied light and dark logos so it stays sharp at
   any size. One drawing serves both themes: the letters use --color-logo-ink (near-black in light
   mode, off-white in dark mode) and the brand marks (first "c" with its speech-bubble corner, the dot
   of the "i", the "l") use --color-brand, the logo purple. Both are set per theme in theme.css. */

const INK = { fill: "var(--color-logo-ink, currentColor)" };
const BRAND = { fill: "var(--color-brand, #5865f2)" };

// Shapes on a 52 × 19 grid: x-height 5–19, ascenders from 0.
export const C_BUBBLE = "M13.837 10.5A7 7 0 1 0 13.837 13.5L9.364 13.5A2.8 2.8 0 1 1 9.364 10.5Z M0 12V19H7A7 7 0 0 1 0 12Z";
const R = "M21.8 5H26V7.4C27.2 5.7 28.9 4.9 31 4.9V9.2C28.7 9.2 26.8 10 26 11.8V19H21.8Z";
const C = "M46.037 10.5A7 7 0 1 0 46.037 13.5L41.564 13.5A2.8 2.8 0 1 1 41.564 10.5Z";

/** The full "circl" wordmark. */
export function Wordmark({ className = "brand-wm" }) {
  return (
    <svg className={className} viewBox="0 0 52 19" aria-hidden="true" focusable="false">
      <path d={C_BUBBLE} style={BRAND} />
      <rect x="15.6" y="0" width="4.4" height="4" rx="1" style={BRAND} />
      <rect x="15.6" y="5" width="4.4" height="14" style={INK} />
      <path d={R} style={INK} />
      <path d={C} style={INK} />
      <rect x="47.6" y="0" width="4.4" height="19" style={BRAND} />
    </svg>
  );
}

/** The compact mark: the speech-bubble "c". For tight spaces (collapsed sidebar, badges). */
export function Mark({ className = "brand-mk", color }) {
  return (
    <svg className={className} viewBox="0 5 14 14" aria-hidden="true" focusable="false">
      <path d={C_BUBBLE} style={color ? { fill: color } : BRAND} />
    </svg>
  );
}
