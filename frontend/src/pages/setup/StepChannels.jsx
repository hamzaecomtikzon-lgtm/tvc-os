// Setup step 3: pick the channel each automation posts in, or build them with the community builder.
import { useState } from "react";
import { BRAND } from "../../lib/brand.js";
import { SLOTS, autoMatch, baseName } from "../../lib/setup.js";
import { Icon } from "../../components/site.jsx";
import CommunityBuilder from "../../components/CommunityBuilder.jsx";
import { Footer } from "./parts.jsx";

/* ---------- Step 2: one channel per automation ---------- */
export function StepChannels({ ctx }) {
  const { ws, guild, channels, user, map, saveWs, requestWait, toast, goStep, commitChannels } = ctx;
  const [building, setBuilding] = useState(false);
  const [saving, setSaving] = useState(false);
  const sparse = channels.length < 6;

  const groups = [];
  channels.forEach((c) => {
    const cat = c.category || "No category";
    let g = groups.find((x) => x[0] === cat);
    if (!g) groups.push((g = [cat, []]));
    g[1].push(c);
  });
  const nameOf = (id) => channels.find((c) => c.id === id)?.name || "";

  const setSlot = (key, id) => {
    const next = { ...map };
    if (id) next[key] = id;
    else delete next[key];
    saveWs({ map: next });
  };

  /* The bot creates the channels in Discord, then each automation is pointed at its new channel. */
  const onCreate = async (todo) => {
    const r = await requestWait("create_channels", { channels: todo });
    setBuilding(false);
    if (!r.ok) return toast(r.error);
    const all = r.result.guild.channels;
    const nextMap = { ...map };
    SLOTS.forEach((s) => {
      const want = todo.find((x) => x.auto === s.key);
      const hit = want && all.find((c) => baseName(c.name) === baseName(want.name));
      if (hit) nextMap[s.key] = hit.id;
    });
    await saveWs({ map: autoMatch(all, nextMap), newChannels: [...(ws.newChannels || []), ...r.result.created] });
    toast(r.result.created.length ? `${r.result.created.length} channels created in ${guild.guildName}` : "Those channels already exist. Nothing was created.");
  };

  const next = async () => {
    setSaving(true);
    if (await commitChannels()) goStep(4);
    setSaving(false);
  };

  return (
    <>
      <div className="k-eyebrow">Step 3 of 4</div>
      <h3>Choose where each automation posts</h3>
      <p className="k-intro">{BRAND} found {channels.length} channels in {guild.guildName}. {sparse ? "That’s not enough for every automation yet." : "We matched the ones that fit."}</p>
      <div className="k-ai-cta">
        <div className="k-ai"><Icon name="spark" /></div>
        <div>
          <b>AI Community Builder</b>
          <span>{sparse ? "Your server is new. Preview a full creator community and create every channel, with permissions, in one click." : "Want the full layout? Preview the creator community template and add what’s missing."}</span>
        </div>
        <button className={"k-btn " + (sparse ? "primary" : "subtle")} type="button" onClick={() => setBuilding(true)}><Icon name="spark" />Build my community</button>
      </div>
      <div className="k-maphead">
        <b>Channels per automation</b>
        <button className="k-btn sm ghost" type="button" onClick={() => { saveWs({ map: autoMatch(channels, {}, true) }); toast("Channels matched"); }}><Icon name="redo" />Auto-match again</button>
      </div>
      <div className="k-maptable">
        {SLOTS.map((s) => (
          <div className="k-maprow" key={s.key}>
            <div style={{ minWidth: 0 }}>
              <b>
                {s.name}
                {s.req && <span className="k-pill rose">Required</span>}
                {map[s.key] && s.hint.includes(baseName(nameOf(map[s.key]))) && <span className="k-pill good">Matched</span>}
              </b>
              <span>{s.what}</span>
            </div>
            <select className="k-input" value={map[s.key] || ""} onChange={(e) => setSlot(s.key, e.target.value)} aria-label={"Channel for " + s.name}>
              <option value="">Off for now</option>
              {groups.map(([cat, chs]) => (
                <optgroup key={cat} label={cat}>
                  {chs.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
                </optgroup>
              ))}
            </select>
          </div>
        ))}
      </div>
      <Footer back={() => goStep(2)}>
        <button className="k-btn primary" type="button" disabled={!map.mod || saving} onClick={next}>Continue <Icon name="arrow" /></button>
      </Footer>
      {building && <CommunityBuilder guild={guild} brand={user?.brand} onCreate={onCreate} onClose={() => setBuilding(false)} />}
    </>
  );
}
