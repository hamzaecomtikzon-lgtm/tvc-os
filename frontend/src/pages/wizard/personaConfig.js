/*
 * Content for "Create a custom automation" page 3 (Persona & Rules), kept in one place so it can be updated
 * without touching the page. The SOP text is a temporary overview: the final SOP is decided separately, and the
 * live chat manager does not read anything from this file yet.
 */

/** The same creator question for every persona, so their styles can be compared fairly. */
export const SAMPLE_QUESTION = { author: "Maya Lopez", initial: "M", text: "I've been posting videos for three weeks, getting good views but no sales. What am I doing wrong?" };

export const PERSONAS = [
  {
    key: "friendly", icon: "chat", name: "Friendly Community Manager",
    desc: "Warm, approachable, casual and helpful. Suited to everyday creator conversations and community support.",
    traits: ["Warm", "Casual", "Helpful"],
    sample: "Ahh, that's frustrating! Good views are a promising sign. What product are you promoting? Let's figure out why those views aren't turning into sales.",
  },
  {
    key: "coach", icon: "spark", name: "Supportive Coach",
    desc: "Empathetic, encouraging and guidance-focused. Helps creators overcome difficulties and improve their performance.",
    traits: ["Empathetic", "Encouraging", "Guiding"],
    sample: "Sorry to hear that! Putting in the work without seeing sales can be discouraging. Since you're getting views, let's look at how clearly your videos explain why someone should buy the product.",
  },
  {
    key: "advisor", icon: "chart", name: "Direct Performance Advisor",
    desc: "Concise, practical and results-focused. Gives actionable advice on content, views, conversions and sales.",
    traits: ["Concise", "Practical", "Results-focused"],
    sample: "Good views but no sales could indicate a conversion issue. Start by checking product clicks, your product pitch and your call to action.",
  },
  {
    key: "calm", icon: "shield", name: "Calm Moderator",
    desc: "Neutral, patient and professional. Keeps conversations respectful, clear and in line with community guidelines.",
    traits: ["Neutral", "Patient", "Professional"],
    sample: "I understand your concern. Since your videos are receiving views, it would be useful to review product clicks and conversions before recommending changes.",
  },
];
export const DEFAULT_PERSONA = "friendly";

/** KREO's predefined Standard Operating Procedure: read-only, followed by every persona. */
export const SOP = {
  title: "KREO community manager SOP",
  version: "Draft overview",
  summary: "KREO provides a ready-made Standard Operating Procedure, so you don’t need to write your own. Every persona follows it; the persona only changes communication style and tone.",
  // Same ids as the backend SOP (backend/src/chat/sop.js). Mandatory ones can't be overridden by a custom rule.
  items: [
    { id: "intent", text: "Understand creator intent and conversation context." },
    { id: "value", text: "Respond only when the response adds value." },
    { id: "empathy", text: "Show empathy when creators are struggling." },
    { id: "repeat", text: "Avoid repetitive or unnecessary responses." },
    { id: "context", text: "Maintain individual creator conversation context." },
    { id: "moderators", text: "Respect human moderator involvement." },
    { id: "wait24", text: "Allow moderators up to 24 hours to handle unresolved conversations." },
    { id: "ack", text: "Send a brief public acknowledgment (or a 👀 reaction) when escalating a creator's question to the team." },
    { id: "verified", text: "Use verified brand information.", mandatory: true },
    { id: "flag", text: "Flag risky, tricky or unverified questions.", mandatory: true },
    { id: "privacy", text: "Maintain workspace privacy and security.", mandatory: true },
  ],
};
SOP.core = SOP.items.map((i) => i.text);

/** Shown as ideas only: none of these is added until the user adds it. */
export const RULE_EXAMPLES = [
  "If a product is getting negative reviews, flag it to Moderator Chat.",
  "Show sympathy before advising creators who are struggling with sales.",
  "Use only verified commission information.",
  "Include direct video links when recommending winning content, if available.",
  "Avoid public acknowledgments when a question is flagged.",
];

/** An illustration of how a custom rule changes behaviour. Not evaluated by the AI. */
export const RULE_PREVIEW = {
  rule: RULE_EXAMPLES[0],
  matches: /negative review/i,
  author: "Jordan Park", initial: "J",
  message: "I've seen several negative reviews about keto shampoo recently.",
  outcome: "Flagged for moderator review",
  reason: "Negative product reviews",
  reply: "None",
};
