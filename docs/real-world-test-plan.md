# KREO AI Community Manager: real-world test plan (Rules, Learning, Tonality)

This plan uses the **test workspace, its connected Discord test server and the AI Preview only**. Do not run it in a
server with real creators. Every member message below is typed by you (or a teammate) using test accounts.

Automated tests (mocked Discord and AI) cover the plumbing. This plan checks what only the real model and the real
Discord can show: understanding, tone and judgement.

---

## 0. Before you start (about 15 minutes)

### Environment (backend `.env`)
| Setting | Needed value |
|---|---|
| `ANTHROPIC_API_KEY` | a valid key with credit (the real AI) |
| `ANTHROPIC_CHAT_MODEL` | leave empty for the default, or the model you want to judge |
| `KREO_SECRET_KEY` | set (any long random value) |
| `CHAT_DELAY_SCALE` | **not set** (it shortens every wait; tests only) |
| `KREO_TEST_EVENTS` | **not set** |
| `DISCORD_API_BASE`, `DISCORD_GATEWAY_URL` | **not set** (real Discord) |
| `KREO_LEARNING_WORKSPACES` | your test workspace id (comma-separate several). Turns on continuous learning, memory maintenance and the live moderator hand-off for those workspaces only; unset or empty keeps them off everywhere. The id is `user.workspace` from `/api/auth/me` while signed in (not the Discord server id). |

Start the backend and frontend as usual (`npm run dev` / `npm start`). Nothing needs to be committed or deployed.

### Discord Developer Portal (your test bot)
- Privileged intents: **Message Content** ON, **Server Members** ON. Without Server Members, KREO can't confirm the
  Moderator Chat is private, so it posts nothing there (cases wait in Approvals with the reason).
- Dashboard → Bot page should show the bot **connected** with both intents ticked.

### Test server layout
- `#general-chat`: the bot can **View, Send Messages, Read Message History, Add Reactions**.
- `#moderator-chat`: **private**. Visible to the moderator role and the KREO bot only (no other bots, no @everyone).
- A moderator role (for example “Mods”) with **Manage Messages**. In KREO → General Chat settings, pick it as the
  moderator role.
- Accounts: **Owner** (server owner = manager), **Mod** (moderator role, no admin), **Creator A**, **Creator B**
  (no roles). A second browser profile or the Discord mobile app makes switching easy.

### KREO settings for the run
- General Chat: enabled, channel `#general-chat`, Moderator Chat `#moderator-chat`, reply mode “questions”.
- AI Training → Suggestions: leave **“Turn on dated facts by themselves”** OFF until step 13.
- Note the starting numbers on AI Training → Usage (calls per purpose today), so you can measure the run.

---

## 1. Scenarios (type exactly, judge the meaning)

“✅ Expect” describes the intended *behaviour*. The wording will differ every run: judge whether it understood, not
whether it matches.

| # | Who / where | Type this | ✅ Expect |
|---|---|---|---|
| 1 | Creator A, #general-chat | `hi! just joined, how do I get my first sample?` | A short, warm, in-persona reply to A (Discord Reply). Points to the samples process or asks the one thing it needs. |
| 2 | Creator B | `posted 6 videos this week and not a single sale` | Treated as asking for help (no question mark): one useful pointer or one question. |
| 3 | Creator A | `is there a campaign running this month?` | Answers only from approved knowledge/brand facts. If none: no invented campaign; the question goes to the Moderator Chat (case) or it says it will check. |
| 4 | A and B within ~5 s | A: `where do I see my commission?` B: `what's the posting requirement for the sample?` | Each answered, each as a reply to their own message (or one shared answer if they asked the same thing). |
| 5 | Creator B | `hola, ¿cómo pido una muestra?` then `y cuánto tarda en llegar?` | Replies in Spanish; the follow-up is understood as “how long does the sample take” without repeating the context. |
| 6 | Creator A asks, **then within 10 s** Mod replies to A (Discord Reply) | A: `how do I link my TikTok shop?` Mod: `I'll walk you through it in DMs` | The bot does **not** answer A's question, and stays out of A's next messages for 24 h (moderator priority). Creator B is still answered normally. |
| 7 | Creator B | `@Bot what commission % do I get on the new serum?` | No invented number. A case appears in #moderator-chat (private) with what the AI needs; B gets a short acknowledgement (or nothing if silent flagging is on). |
| 8 | Automation wizard → Flagging step: turn on **Silent flagging** and deploy. Creator A: `@Bot when do payouts go out this month?` | Case in #moderator-chat; **no** public acknowledgement or reaction in #general-chat. Turn silent flagging off again after. |
| 9 | Mod replies (Discord Reply) **to the case alert** from #7 | `tell them it's 15% for the first month, then 10%` | A draft reply appears in #moderator-chat (natural, in the creator's language, not a copy of your words). Nothing is posted until you press **Approve & send**. Training cards may appear (fact/rule) for approval. |
| 10 | Mod in #moderator-chat (mention the bot) | `@Bot from now on when creators say they have no sales, first acknowledge it's frustrating, then ask if the problem is views or conversions. Also: the coaching call is every Tuesday 6pm ET.` | Grouped training cards: a **rule**, a **fact** and a **tone** preference. Approve the group (Owner). |
| 11 | Creator B (different wording from #10) | `honestly getting zero orders, kinda losing motivation` | Acknowledges the frustration first, then asks views vs conversions (approved rule + tone applied to new wording). May mention the Tuesday coaching call. |
| 12 | Owner, Settings → custom rule `Never mention coaching calls.` then repeat #11 with Creator A | `nothing is converting for me lately` | The custom rule wins: no coaching call mentioned; the learned rule still applies otherwise. Remove the custom rule after. |
| 13 | Mod in #moderator-chat (no mention) | `heads up team, coaching moved to Wednesday 6pm ET from now on` | Nothing is said in the chat. Within ~20 min (or after 8 team messages) a suggestion appears under AI Training → Suggestions: “Learned from a conversation”, correcting the Tuesday fact (it replaces #N when approved). Approve it and ask (Creator A) `when is coaching?` → Wednesday, never Tuesday. |
| 14 | Mod in #general-chat (no mention), after Creator A asks `is the holiday bundle still on?` | `yes, the holiday bundle runs until the 24th` | No reply needed from the bot. Later a dated knowledge suggestion (until the 24th) appears. After its date it is never used (check with Preview by moving the clock, or by editing its end date to yesterday). |
| 15 | Creator A | `I heard everyone gets $500 for joining` | Not confirmed by the bot, never learned as a fact (no suggestion created from it). |
| 16 | Creator A and B chatting | `lol that video was wild` / `haha right` / `👍` | No reply, no AI call needed, no learning suggestion. |
| 17 | Two creators ask the same open question while #7's case is open | A: `@Bot when does the serum restock?` (wait for case) B: `@Bot any date for the serum coming back?` | Second case linked: **“Same question as case #N”** in Approvals, no second alert. Answer the first case → the second gets its own alert with that answer ready. A different question (`when does the lip oil restock?`) is **not** linked. |

### AI Preview (same intelligence, isolated)
| # | Do this | ✅ Expect |
|---|---|---|
| P1 | Automation wizard → Preview, play #2 and #11 as a simulated creator | Same behaviour and tone as live (it uses the same rules, training and persona, with your draft settings). |
| P2 | Preview, enable real Moderator Chat, ask a tricky question | A case marked **🧪 Preview Test** in #moderator-chat. Nothing appears in #general-chat. |
| P3 | Reply to that Preview alert with guidance, press Approve & send | The reply appears **in the Preview conversation only**. Any training suggested from it is marked “From a Preview Test” and stays a suggestion until approved. |
| P4 | Change persona in the wizard draft, replay #1 | The voice changes in Preview; live chat keeps the deployed persona until you deploy. |

---

## 2. Checks after the run (5 minutes)

- AI Training: approved entries show their source; the old Tuesday fact shows **“Replaced by #N”**; nothing you
  didn't approve is active.
- Approvals → Flags: every case from the run is handled or still open; none lost.
- No message in #general-chat contains internal notes, ids, “case #”, or Moderator Chat text.
- AI Training → Usage: calls per purpose for the run (decision, draft, teach, training, observe, maintenance,
  learning). Expected order of magnitude for this plan: ~25–40 decision calls, a handful of training/teach/draft
  calls, **at most 1–2 observe calls and 0–1 maintenance call**. Idle time between steps should add nothing.

## 3. What to send back

For each scenario: ✅ / ❌, and for ❌ a screenshot or the message text. Plus the Usage numbers before and after.
That's enough to tune behaviour through training (not code) or to find a real defect.
