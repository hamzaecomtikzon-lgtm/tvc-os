/*
 * Sandbox identities and sample prompts for "Create a custom automation" Step 5 (Interactive Preview).
 *
 * Replies come from the real chat manager with the wizard draft applied (POST /api/chat/test with `draft`).
 * These are only the fake people in that sandbox and the example messages offered to the user.
 */

export const FAKE_CREATORS = [
  { key: "alex", name: "Alex", note: "New creator", color: "#5865f2" },
  { key: "sofia", name: "Sofia", note: "Struggling with sales", color: "#eb459e" },
  { key: "mike", name: "Mike", note: "Experienced creator", color: "#3ba55c" },
  { key: "elena", name: "Elena", note: "Spanish-speaking", color: "#f0b232" },
  { key: "daniel", name: "Daniel", note: "Product-focused", color: "#00a8fc" },
  { key: "sarah", name: "Sarah", note: "Wants content guidance", color: "#9b59b6" },
];
export const MODERATOR = { key: "sam", name: "Sam", note: "Moderator", color: "#ed4245" };
export const EXAMPLE_QUESTIONS = ["Can you help me set up my TikTok shop?", "I get views but no sales, any tips?", "How do I request a free sample?", "When do commissions get paid?"];
export const SPANISH_QUESTIONS = ["¿Cómo pido una muestra gratis?", "Tengo vistas pero no ventas, ¿algún consejo?", "¿Cuándo se pagan las comisiones?"];
export const RISKY_EXAMPLE = "Is the company giving every creator a $1,000 bonus for posting 20 videos?";
/** What a second creator says in the "Multiple creators" scenario, sent in the same batch as the first message. */
export const SAME_QUESTION = (text) => (text.length > 90 ? "Same question here, I'd like to know too 🙏" : `Same question here: ${text.replace(/[?!.]+$/, "")}? 🙏`);
