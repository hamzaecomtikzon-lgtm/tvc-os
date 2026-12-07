import { useApp } from "../context/app.js";
import { auth, useAuth } from "../services/auth.js";
import { BRAND } from "../lib/brand.js";
import { AUTOS } from "../lib/constants.js";
import { STEPS } from "../lib/setup.js";
import { Icon } from "../components/site.jsx";
import StepBrand from "../components/SetupBrand.jsx";
import { StepBot } from "./setup/StepBot.jsx";
import { StepChannels } from "./setup/StepChannels.jsx";
import { StepCrm } from "./setup/StepCrm.jsx";

/**
 * First-run setup shown over the locked dashboard: your brand (name, logo, time zone),
 * add the bot, pick channels, connect a CRM. Progress is kept in `workspace/main`, so it survives a reload;
 * the dashboard unlocks when the last step sets `done`.
 */
export default function SetupOverlay() {
  const app = useApp();
  const user = useAuth();
  const { ws, guild, autos, cfg, saveWs, saveCfg, saveAutos } = app;

  const bot = { name: ws.bot?.name ?? `${user?.brand || BRAND} Bot`, avatar: ws.bot?.avatar || "" };
  const botName = bot.name.trim() || `${BRAND} Bot`;
  const map = ws.map || {};
  const crm = ws.crm || { id: null, ok: false };
  // Workspaces that got past the bot step before the brand step existed count it as done.
  const done = { 1: !!(ws.brandDone || guild), 2: !!guild, 3: !!map.mod, 4: !!crm.ok };
  const nDone = [1, 2, 3, 4].filter((n) => done[n]).length;
  const canOpen = (n) => n === 1 || Array.from({ length: n - 1 }, (_, i) => done[i + 1]).every(Boolean);
  let step = ws.step || 1;
  while (step > 1 && !canOpen(step)) step--;
  const goStep = (n) => saveWs({ step: n });

  /** Write the chosen channels into the automations, the mod channel and the allowlist. */
  const commitChannels = async () => {
    const next = {};
    AUTOS.forEach((a) => (next[a.key] = { ...autos[a.key], channel: map[a.key] || "", enabled: !!map[a.key] }));
    const nextCfg = { ...cfg, botName, modChannel: map.mod || "" };
    return (await saveCfg(nextCfg, { sync: false })) && (await saveAutos(next, nextCfg)) && (await saveWs({ channelsDone: true }));
  };

  const ctx = { ...app, user, bot, botName, map, crm, done, goStep, commitChannels };

  return (
    <div className="site k-overlay" role="dialog" aria-modal="true" aria-labelledby="setupTitle">
      <div className="k-setup">
        <div className="k-srail">
          <div>
            <h2 id="setupTitle">Set up {BRAND}</h2>
            <p>Finish these 4 steps to unlock your dashboard.</p>
          </div>
          <div>
            <div className="k-prog"><i style={{ width: (nDone / 4) * 100 + "%" }} /></div>
            <p className="k-micro" style={{ marginTop: 8 }}>{nDone} of 4 done</p>
          </div>
          <ol className="k-stepper">
            {STEPS.map((st) => (
              <li key={st.n}>
                <button
                  type="button" disabled={!canOpen(st.n)} onClick={() => goStep(st.n)}
                  className={(step === st.n ? "cur " : "") + (done[st.n] ? "done" : "")} aria-current={step === st.n ? "step" : undefined}
                >
                  <span className="k-sn">{done[st.n] ? <Icon name="check" size={16} /> : st.n}</span>
                  <div><b>{st.t}</b><span>{st.s}</span></div>
                </button>
              </li>
            ))}
          </ol>
          <p className="k-help">
            Stuck? Every step can be changed later in Settings.
            {user && <><br />Signed in as {user.email}. <button type="button" className="k-linkbtn" onClick={() => { auth.signOut(); location.hash = "#home"; }}>Sign out</button></>}
          </p>
        </div>
        <div className="k-sbody">
          {step === 1 && <StepBrand ctx={ctx} />}
          {step === 2 && <StepBot ctx={ctx} />}
          {step === 3 && <StepChannels ctx={ctx} />}
          {step === 4 && <StepCrm ctx={ctx} />}
        </div>
      </div>
    </div>
  );
}
