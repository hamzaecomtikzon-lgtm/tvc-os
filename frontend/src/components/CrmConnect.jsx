import { useEffect, useRef, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { CRMS } from "../lib/setup.js";
import { useEuka } from "./EukaConnect.jsx";
import { BRAND } from "../lib/brand.js";

/** What each CRM's key looks like, for the placeholder. Euka has no key: you sign in on Euka's page. */
const PLACEHOLDER = { cruva: "cruva_live_••••••••••••••••", reacher: "rk_live_••••••••••••••••" };

/**
 * One row to connect whichever CRM the brand uses: pick Cruva, Euka or Reacher, paste the key
 * (Cruva, Reacher) or sign in with Euka, press Connect. The server checks it before saving.
 * `ui` switches between the Settings look and the setup look; `onConnected(result, provider)` runs after.
 */
export default function CrmConnect({ ui = "settings", initial, onConnected, onBusy, disabled }) {
  const { connectCrm, crmConn, toast } = useApp();
  const euka = useEuka();
  const [provider, setProvider] = useState(initial || crmConn?.provider || "cruva");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef(null);
  const c = CRMS.find((x) => x.id === provider) || CRMS[0];
  const isEuka = provider === "euka";
  const s = ui === "setup"
    ? { row: "k-keyrow", input: "k-input", select: "k-input crm-sel", btn: "k-btn primary", err: "k-err", note: "k-micro" }
    : { row: "crm-row", input: "input", select: "input crm-sel", btn: "btn primary", err: "err", note: "muted crm-note" };
  useEffect(() => { onBusy?.(busy); }, [busy, onBusy]);

  const choose = (id) => {
    setProvider(id);
    setKey("");
    setError("");
    if (id !== "euka") setTimeout(() => input.current?.focus(), 0);
  };

  const connect = async () => {
    setError("");
    if (isEuka && !euka.on) {
      // Euka's own sign-in page; coming back, the server makes Euka this workspace's data source.
      setBusy(true);
      try {
        const r = await api("POST", "/euka/connect", { origin: location.origin, forData: true });
        location.href = r.url;
      } catch (e) {
        setError(e.message);
        setBusy(false);
      }
      return;
    }
    if (!isEuka && !key.trim()) {
      setError(`Paste your ${c.name} API key first.`);
      return input.current?.focus();
    }
    setBusy(true);
    try {
      const r = await connectCrm(provider, isEuka ? undefined : key.trim());
      setKey("");
      await onConnected?.(r, provider);
      const n = r.shops?.length || 0;
      toast(`${c.name} connected: ${n} shop${n === 1 ? "" : "s"} found. Your data now comes from ${c.name}.`);
    } catch (e) {
      setError(e.message || "Couldn’t connect. Try again.");
      if (!isEuka) setTimeout(() => input.current?.focus(), 0);
    }
    setBusy(false);
  };

  const off = busy || disabled;
  return (
    <div className="crm-connect">
      <div className={s.row}>
        <select className={s.select} aria-label="CRM" value={provider} disabled={off} onChange={(e) => choose(e.target.value)}>
          {CRMS.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        {isEuka ? (
          <div className={s.input + " crm-euka"} aria-live="polite">
            {euka.on ? <>Signed in with Euka as <b>{euka.conn.brandName}</b></> : "No key needed: you sign in on Euka’s page"}
          </div>
        ) : (
          <input
            ref={input} className={s.input} type="password" autoComplete="off" spellCheck={false} value={key} disabled={off}
            placeholder={PLACEHOLDER[provider]} aria-label={`${c.name} API key`} aria-invalid={error ? "true" : undefined}
            onChange={(e) => { setKey(e.target.value); setError(""); }} onKeyDown={(e) => { if (e.key === "Enter") connect(); }}
          />
        )}
        <button className={s.btn} type="button" disabled={off} onClick={connect}>
          {busy ? (isEuka && !euka.on ? "Opening Euka…" : "Checking…") : isEuka && !euka.on ? "Connect with Euka" : "Connect"}
        </button>
      </div>
      {error && <p className={s.err} role="alert">{error}</p>}
      <p className={s.note}>
        {isEuka ? `Reads your Euka dashboard: sales, creators, videos, products and samples. Needs a Euka plan with MCP access (Growth, Business or Autopilot). ${BRAND} never sees your Euka password.`
          : <>{c.how} Reads {c.reads.toLowerCase()}. {BRAND} only reads data; the key is checked with {c.name}, stored encrypted and never shown again.</>}
      </p>
    </div>
  );
}
