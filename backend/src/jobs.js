/*
 * The work the bot does for an account: sync its server, set its profile,
 * create channels, build drafts, post approved ones and send DMs. Each job is
 * recorded in the account's `requests` collection so the UI can show progress.
 * Also runs the schedule (see startScheduler).
 *
 * The code lives in jobs/: shared.js (settings, the chosen server, posting messages),
 * review.js (showing drafts to the moderators), approve.js (approving now or spaced out),
 * handlers/ (each job type: setup, posts, dms), run.js (startJob), auditJob.js (audit
 * entries for jobs) and schedule.js (the scheduler). This file only re-exports them.
 */
export { autosOf, botNameOf, cfgOf, claimedByOther, obOf, tellMods } from "./jobs/shared.js";
export { reviewPrompt } from "./jobs/review.js";
export { approveDrafts, postDue, reviewable } from "./jobs/approve.js";
export { replyDm } from "./jobs/handlers/dms.js";
export { startJob } from "./jobs/run.js";
export { startScheduler } from "./jobs/schedule.js";
