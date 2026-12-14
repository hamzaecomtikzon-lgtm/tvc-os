/* Theme controls: a sun/moon button for headers, and a Light / Dark / System choice for menus. */
import { setThemePref, useTheme } from "../lib/theme.js";
import { PATHS } from "./site.jsx";

const Svg = ({ name }) => <svg className="ts-ico" viewBox="0 0 24 24" aria-hidden="true">{PATHS[name]}</svg>;
const OPTIONS = [["light", "Light", "sun"], ["dark", "Dark", "moon"], ["system", "System", "monitor"]];

/** One click between light and dark (an explicit choice; System is in the account menu). */
export function ThemeToggle({ className = "" }) {
  const { theme } = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  const label = `Switch to ${next} mode`;
  return (
    <button className={"ts-toggle " + className} type="button" onClick={() => setThemePref(next)} aria-label={label} title={label}>
      <Svg name={theme === "dark" ? "sun" : "moon"} />
    </button>
  );
}

/** Light, Dark or System (follows the device). */
export function ThemeSwitch({ className = "" }) {
  const { pref } = useTheme();
  return (
    <div className={"ts-seg " + className} role="radiogroup" aria-label="Theme">
      {OPTIONS.map(([value, label, icon]) => (
        <button key={value} type="button" role="radio" aria-checked={pref === value} className={pref === value ? "on" : ""} onClick={() => setThemePref(value)} title={value === "system" ? "Match your device" : label + " mode"}>
          <Svg name={icon} /><span>{label}</span>
        </button>
      ))}
    </div>
  );
}
