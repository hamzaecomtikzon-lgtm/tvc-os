/*
 * Viral Hooks (Social Intelligence research automation). server.js calls startViralHooks() once:
 * it continues research that a restart interrupted and starts the delivery schedule.
 */
import { resumeResearch, setRulesSource } from "./engine.js";
import { startViralSchedule } from "./delivery.js";
import { brandRules } from "./knowledge.js";

export { viralRoute } from "./routes.js";

export function startViralHooks() {
  setRulesSource(brandRules);
  resumeResearch();
  startViralSchedule();
}
